import { git } from './git.js';
import type { Candidate } from './auto-context.js';

const LIMIT = 2200;
const SOURCE = /\.(?:[cm]?[jt]sx?|py|java|swift|kt|go|rs|rb|cs|cpp|c|h|json)$/i;
const EXCLUDE = /(?:^|\/)(?:\.|node_modules\/|vendor\/|dist\/|build\/)|secret|credentials?|private[-_]?key|password|token|\.min\.|\.lock\./i;
const SENSITIVE = /(?:password|secret|api[_-]?key|access[_-]?token|bearer\s|BEGIN .*KEY|:\/\/[^\s/]+@|[\w+/=]{48})/i;
const WORD = /[\p{L}_][\p{L}\p{N}_]{2,}|\d+/gu;
const STOP = new Set('the in with this only both edit when that from into preserve file files existing module and for code any return add change should where missing task using'.split(' '));

function keywords(query: string) {
  const words = query.slice(0, 1000).match(WORD) ?? [];
  return [...new Set(words.filter(w => !STOP.has(w.toLowerCase())))].slice(0, 48);
}

// The vector index can omit large configuration files. Look for exact keys only
// when the task asks about JSON. This is deliberately narrower than a repo-wide grep.
async function configFiles(cwd: string, query: string, words: string[]): Promise<string[]> {
  if (!/\bjson\b/i.test(query)) return [];
  const keys = words.filter(w => /[a-z][A-Z]|_/.test(w)).slice(0, 4);
  if (!keys.length) return [];
  const result = await git(['grep', '-Ilz', '-F', ...keys.flatMap(k => ['-e', '"' + k + '"']),
    'HEAD', '--', 'config/*.json', 'configs/*.json'], { cwd, timeoutMs: 1000 });
  if (result.code !== 0) return [];
  return result.stdout.split('\0').filter(s => s.startsWith('HEAD:')).map(s => s.slice(5))
    .filter(p => /^configs?\/[\w.-]+\.json$/.test(p) && !EXCLUDE.test(p)).slice(0, 2);
}

interface Row { index: number; score: number; text: string }

export function selectLines(source: string, words: string[], json: boolean, hint?: number): string {
  const lines = source.split(/\r?\n/);
  const terms = new Set(words.map(w => w.toLowerCase()));
  const ids = new Set(words.filter(w => /[a-z][A-Z]|_/.test(w)));
  const phrases = words.join(' ').toLowerCase();
  const rows: Row[] = [];
  for (const [index, text] of lines.entries()) {
    if (!text.trim() || text.length > 220 || SENSITIVE.test(text)) continue;
    // Keep JSON values numeric or structural. Avoid arbitrary free text from configs.
    if (json && /:\s*"/.test(text)) continue;
    if (/^\s*(?:\*|\/\/|\/\*)/.test(text)) continue;
    const tokens = new Set(text.match(WORD) ?? []);
    let score = 0;
    for (const token of tokens) {
      if (ids.has(token)) score += 8;
      else if (terms.has(token.toLowerCase())) score += /^\d+$/.test(token) ? 4 : 2;
      else if (/[a-z][A-Z]|_/.test(token)) {
        const parts = token.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[ _]/);
        if (parts.length > 1 && parts.every(p => terms.has(p))) score += phrases.includes(parts.join(' ')) ? 10 : 3;
      }
    }
    if (!json && score && text.length < 48 && /[{}]/.test(text)) score += 4;
    if (hint === index + 1) score += 3;
    if (score > 0) rows.push({ index, score, text });
  }
  const picked = new Map<number, string>();
  let selected = 0;
  for (const row of rows.sort((a, b) => b.score - a.score || a.index - b.index)) {
    if (selected++ >= 10) break;
    if (row.score < 4 && picked.size >= 4) break;
    picked.set(row.index, row.text);
    if (!json && row.score >= 5 && row.text.length < 100) {
      for (const i of [row.index - 1, row.index + 1]) {
        const nearby = lines[i];
        if (nearby?.trim() && nearby.length <= 110 && !SENSITIVE.test(nearby)) picked.set(i, nearby);
      }
    }
  }
  return [...picked].sort(([a], [b]) => a - b).map(([i, s]) => `${i + 1}|${s}`).join('\n');
}

// Only read immutable, regular, size-bounded blobs in HEAD. Never follow a link
// into the user's checkout. The derived context stays local to this engine run.
export async function localEvidence(cwd: string, query: string, hits: Candidate[], signal: AbortSignal) {
  const words = keywords(query);
  const extra = await configFiles(cwd, query, words);
  const normalized = query.slice(0, 1000).toLowerCase().replace(/[^a-z0-9]/g, '');
  const nameMatch = (p: string) => {
    const stem = p.split('/').at(-1)?.split('.')[0]?.replace(/[-_]/g, '').toLowerCase() ?? '';
    return stem.length >= 4 && normalized.includes(stem);
  };
  const ranked = hits.map(h => h.path)
    .filter(p => SOURCE.test(p) && !EXCLUDE.test(p) && !/\.(test|spec)\./.test(p));
  const names = ranked.filter(nameMatch);
  const paths = [...new Set([...extra, ...(names.length ? names.slice(0, 2) : ranked.slice(0, 1))])];
  if (!paths.length || signal.aborted) return { extra: [], text: '' };
  const tree = await git(['--literal-pathspecs', 'ls-tree', '-lz', 'HEAD', '--', ...paths], { cwd, timeoutMs: 1000 });
  const objects = new Map<string, string>();
  for (const row of tree.stdout.split('\0')) {
    const m = /^100(?:644|755) blob ([0-9a-f]{40,64}) +([0-9]+)\t(.+)$/.exec(row);
    if (m && Number(m[2]) <= 512 * 1024 && m[3] && m[1]) objects.set(m[3], m[1]);
  }
  const excerpts = [];
  let left = LIMIT;
  for (const path of paths) {
    const oid = objects.get(path);
    if (!oid || signal.aborted) continue;
    const raw = await git(['cat-file', 'blob', oid], { cwd, timeoutMs: 1000 });
    if (raw.code !== 0 || raw.stdout.includes('\0')) continue;
    const sample = selectLines(raw.stdout, words, path.endsWith('.json'), hits.find(h => h.path === path)?.line);
    if (!sample) continue;
    const block = [path, ...sample.split('\n')];
    while (block.length > 1 && block.join('\n').length > Math.min(1100, left)) block.pop();
    if (block.length > 1) {
      const text = block.join('\n');
      excerpts.push(text);
      left -= text.length + 1;
    }
    if (excerpts.length === 3) break;
  }
  return { extra: extra.filter(p => objects.has(p)), text: excerpts.join('\n') };
}
