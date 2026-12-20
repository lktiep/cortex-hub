// Operate on a single copy of the outgoing Messages request. Never alter files,
// tool inputs, signed reasoning, user instructions, or the CLI's own history.
export type RecordValue = Record<string, unknown>;
export const record = (v: unknown): v is RecordValue => typeof v === 'object' && v !== null && !Array.isArray(v);
const numberLine = /^\s*(\d+)(?:→|\t|\||: ?| {2,})(.*)$/;
const declaration = /(?:^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|const|class|interface|type|def|fn|func|enum|let|var)\s+([\w$]+)|\b\w+\.(?:post|get|put|delete|patch)\(\s*['"]([^'"]+))/;
const words = (s: string) => s.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? [];
const stop = new Set('the for only that and return this const from with import function export false true string number'.split(' '));

function clipped(s: string, n: number) {
  if (s.length <= n) return s;
  const cut = Math.floor((n - 48) / 2);
  return s.slice(0, cut) + '\n[… Cortex omitted middle …]\n' + s.slice(-cut);
}

// Use line numbers emitted by Read. Return ranked windows around symbol matches
// and a short index for follow-up offset/limit reads.
export function focusRead(text: string, query: string, cap: number): string {
  if (text.length <= cap) return text;
  const rows = text.split('\n');
  const terms = new Set(words(query.slice(0, 3500)).filter(x => !stop.has(x)));
  const index: string[] = [];
  const candidates: { i: number; score: number }[] = [];
  for (const [i, line] of rows.entries()) {
    const match = numberLine.exec(line);
    if (!match) continue;
    const value = (match[2] ?? '').slice(0, 500);
    const decl = declaration.exec(value);
    const name = decl?.[1] ?? decl?.[2];
    const parts = [...new Set(words(name ?? value))];
    const found = parts.filter(w => terms.has(w)).length;
    const score = found * (name ? 5 : 2) + (name ? 1 : 0);
    if (name && index.length < 60) index.push(match[1] + ':' + name.slice(0, 60));
    if (score) candidates.push({ i, score });
  }
  if (!candidates.length) return clipped(text, cap);
  const heading = '[Cortex excerpts, gaps omitted. Read missing lines with offset and limit.]\n' +
    index.join(' ').slice(0, Math.floor(cap / 6)) + '\n';
  const picked = new Set<number>();
  let remaining = cap - heading.length;
  for (const { i } of candidates.sort((a, b) => b.score - a.score || a.i - b.i)) {
    if (remaining < 100) break;
    if (picked.has(i)) continue;
    for (let k = Math.max(0, i - 3); k <= Math.min(i + 7, rows.length - 1); k++) {
      const line = rows[k];
      if (line === undefined || picked.has(k) || line.length + 1 > remaining) continue;
      picked.add(k);
      remaining -= line.length + 1;
    }
  }
  return picked.size ? heading + [...picked].sort((a, b) => a - b).map(i => rows[i]).join('\n') : clipped(text, cap);
}

type Entry = { block: RecordValue; name: string; input: RecordValue; text: string; epoch: number };
export function compactHistory(body: RecordValue, query: string, allowance = 48000) {
  const calls = new Map<string, { name: string; input: RecordValue; epoch: number }>();
  const entries: Entry[] = [];
  let epoch = 0;
  const stats = { redirects: 0, results: 0, duplicates: 0, before: 0, after: 0 };
  for (const msg of Array.isArray(body.messages) ? body.messages : []) {
    if (!record(msg) || !Array.isArray(msg.content)) continue;
    for (const block of msg.content) {
      if (!record(block)) continue;
      if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        if (!['Read','Grep','Glob'].includes(block.name)) epoch++;
        calls.set(block.id, { name: block.name, input: record(block.input) ? block.input : {}, epoch });
      }
      if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      const call = calls.get(block.tool_use_id);
      if (!call || !['Read','Grep','Glob','Bash','Edit','Write'].includes(call.name)) continue;
      const target = Array.isArray(block.content) && block.content.length === 1 && record(block.content[0]) &&
        block.content[0].type === 'text' ? block.content[0] : block;
      const text = target === block ? block.content : target.text;
      if (typeof text === 'string' && text) entries.push({ ...call, block: target, text });
    }
  }
  // Stable excerpts keep Splash's prompt prefix reusable. When the window fills,
  // retire a batch instead of shifting every earlier excerpt at every turn.
  const window: Array<{ key: string; size: number }> = [];
  const active = new Set<string>();
  const omitted = '[Cortex: old tool output omitted. Request a narrow range if needed.]';
  let used = 0;
  let first = 0;
  // Recompute from each request so token counts, replays and prefix caching agree.
  let phase = -1;
  let reads = 0;
  const visits = new Map<string, number>();
  const prepared = entries.map(({ block, name, input, text, epoch }) => {
    const key = name === 'Read' && typeof input.file_path === 'string'
      ? JSON.stringify([epoch, input.file_path, input.offset, input.limit, text]) : '';
    if (phase !== epoch) { phase = epoch; reads = 0; visits.clear(); }
    const lookup = ['Read', 'Grep', 'Glob'].includes(name);
    if (lookup) reads++;
    if (name === 'Read' && typeof input.file_path === 'string') {
      visits.set(input.file_path, (visits.get(input.file_path) ?? 0) + 1);
    }
    const stalled = lookup && reads >= 6 && (reads >= 10 || [...visits.values()].some(n => n >= 3));
    const narrow = name === 'Read' && typeof input.limit === 'number' && input.limit <= 80;
    const cap = Math.min(allowance, stalled && !narrow ? (name === 'Read' ? 3400 : 900) : Infinity, name === 'Read' ? 5600 : name === 'Grep' ? 2400 : name === 'Bash' ? 3200 : 1300);
    const excerpt = name === 'Read' ? focusRead(text, query, cap) : clipped(text, cap);
    if (used + (key && active.has(key) ? 48 : excerpt.length) > allowance) {
      const target = Math.min(allowance / 2, allowance - excerpt.length);
      while (used > target && first < window.length) {
        const old = window[first++];
        if (old) {
          used -= old.size;
          if (old.key) active.delete(old.key);
        }
      }
    }
    // A duplicate always carries a pointer to an earlier live result or an
    // explicit omission if its original was retired in a subsequent batch.
    const duplicate = !!key && active.has(key);
    if (!duplicate && key) active.add(key);
    let value = duplicate ? '[Cortex: identical Read already shown above]' : excerpt;
    if (stalled && (reads === 6 || reads % 5 === 0)) {
      stats.redirects++;
      value += '\n[Cortex: ' + reads + ' lookups without a change. Reuse evidence above. Avoid more broad searches. ' +
        'If an edit was requested and verified, apply the smallest safe change now. Otherwise identify the missing evidence and read only that range. Respect read-only tasks.]';
    }
    window.push({ key: duplicate ? '' : key, size: value.length });
    used += value.length;
    return { block, text, value, duplicate, key };
  });
  const visible = new Set<string>();
  prepared.forEach(({ block, text, value, duplicate, key }, i) => {
    if (i < first || (duplicate && !visible.has(key))) value = omitted;
    else if (duplicate) stats.duplicates++;
    else if (key) visible.add(key);
    if (block.type === 'text') block.text = value;
    else block.content = value;
    stats.results++;
    stats.before += text.length;
    stats.after += value.length;
  });
  return stats;
}
