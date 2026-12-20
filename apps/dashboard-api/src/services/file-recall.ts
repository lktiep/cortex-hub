// Optional second space. Read only administrator-selected paths on the default
// branch. A model failure cannot disable the primary Qdrant search.
import { createHash } from 'node:crypto'
import {
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
  lstatSync,
  realpathSync,
} from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const run = promisify(execFile)
const data = dirname(process.env.DATABASE_PATH ?? join(process.cwd(), 'data', 'cortex.db'))
const repos = process.env.REPOS_DIR ?? join(data, 'repos')
const model = 'embeddinggemma'
const endpoint = 'http://cortex-file-encoder:11434/api/embed'
type Config = { project: string; branch: string; prefix: string }
type Entry = { path: string; hash: string; vector: number[] }
type Snapshot = Config & { revision: string; model: string; entries: Entry[] }
const active = new Map<string, Snapshot>()
const building = new Set<string>()
const pending = new Set<string>()
const states = new Map<string, { done: number; total: number; failed: boolean }>()
const file = (id: string) => join(data, 'recall-' + id + '.json')
function configs(): Config[] {
  const location = join(data, 'file-recall.json')
  if (!existsSync(location)) return []
  try {
    const list = JSON.parse(readFileSync(location, 'utf8'))
    return Array.isArray(list)
      ? list.filter(
          (c) =>
            c &&
            typeof c.project === 'string' &&
            /^proj-[\w-]+$/.test(c.project) &&
            typeof c.branch === 'string' &&
            c.branch.length &&
            typeof c.prefix === 'string' &&
            /^[\w./-]+\/$/.test(c.prefix) &&
            !c.prefix.startsWith('/') &&
            !c.prefix.includes('..'),
        )
      : []
  } catch {
    return []
  }
}
const metrics = new Map<
  string,
  { calls: number; hits: number; fallbacks: number; times: number[] }
>()
function counters(id: string) {
  let m = metrics.get(id)
  if (!m) {
    m = { calls: 0, hits: 0, fallbacks: 0, times: [] }
    metrics.set(id, m)
  }
  return m
}
const memo = new Map<string, { expires: number; value: Promise<string[]> }>()
export function fileState(id: string) {
  const snap = active.get(id)
  const m = metrics.get(id)
  const sorted = m?.times.slice().sort((a, b) => a - b) ?? []
  return {
    calls: m?.calls ?? 0,
    hits: m?.hits ?? 0,
    fallbacks: m?.fallbacks ?? 0,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null,
    files: snap?.entries.length ?? 0,
    revision: snap?.revision.slice(0, 10) ?? null,
    building: building.has(id),
    model,
    ...states.get(id),
  }
}
export function synopsis(path: string, src: string) {
  const names: string[] = [],
    notes: string[] = []
  for (const line of src.split('\n')) {
    const t = line.trim()
    if (/^export |^(?:async )?function |^class |^interface |^(?:pub |def |func )/.test(t))
      names.push(t.slice(0, 150))
    if (/^(?:\/\/|\/\*|\*|# )/.test(t)) notes.push(t.slice(0, 150))
  }
  return (
    '// File: ' +
    path +
    '\n' +
    names.join('\n').slice(0, 420) +
    '\n' +
    notes.join('\n').slice(0, 480) +
    '\n' +
    src.slice(0, 100)
  )
}
async function vector(input: string, timeout: number) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    redirect: 'error',
    body: JSON.stringify({
      model,
      input,
      options: { num_thread: 3, num_ctx: 2048 },
      keep_alive: '12h',
    }),
    signal: AbortSignal.timeout(timeout),
  })
  if (!res.ok) throw Error('file encoder unavailable')
  const v = ((await res.json()) as { embeddings: number[][] }).embeddings[0]
  if (!v || v.length !== 768 || !v.every(Number.isFinite)) throw Error('invalid file vector')
  return v
}
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const head = async (cwd: string) => (await run('git', ['rev-parse', 'HEAD'], { cwd })).stdout.trim()

async function refresh(cfg: Config) {
  const { project, branch, prefix } = cfg
  const root = resolve(repos, project)
  const revision = await head(root)
  if ((await run('git', ['branch', '--show-current'], { cwd: root })).stdout.trim() !== branch)
    return
  let old = active.get(project)
  if (!old && existsSync(file(project))) {
    const saved = JSON.parse(readFileSync(file(project), 'utf8')) as Snapshot
    if (
      saved.project === project &&
      saved.branch === branch &&
      saved.prefix === prefix &&
      saved.model === model
    )
      old = saved
  }
  if (
    old?.revision === revision &&
    old.model === model &&
    old.branch === branch &&
    old.prefix === prefix
  ) {
    active.set(project, old)
    states.set(project, { done: old.entries.length, total: old.entries.length, failed: false })
    return
  }
  active.delete(project)
  const list = await run('git', ['ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', prefix], {
    cwd: root,
    maxBuffer: 8 * 1024 * 1024,
  })
  const paths = list.stdout
    .split('\0')
    .filter(
      (p) =>
        p.startsWith(prefix) &&
        /\.(ts|tsx|js|py|go|rs|swift|java|cs)$/.test(p) &&
        !/\.(spec|test)\./.test(p) &&
        !p.split('/').some((part) => part.startsWith('.') || part === 'node_modules'),
    )
  if (paths.length > 2500) throw Error('narrow the file recall prefix')
  const state = { done: 0, total: paths.length, failed: false }
  states.set(project, state)
  const byPath = new Map(old?.entries.map((e) => [e.path, e]))
  const entries: Entry[] = []
  for (const path of paths) {
    if (pending.has(project)) return
    const full = resolve(root, path)
    if (
      !full.startsWith(root + sep) ||
      realpathSync(full) !== full ||
      !lstatSync(full).isFile() ||
      lstatSync(full).size > 512000
    )
      continue
    const text = synopsis(path, readFileSync(full, 'utf8'))
    const digest = hash(text)
    const cached = byPath.get(path)
    if (cached?.hash === digest) entries.push(cached)
    else {
      entries.push({ path, hash: digest, vector: await vector(text, 30000) })
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    state.done++
    if (state.done % 32 === 0) await new Promise<void>((resolve) => setImmediate(resolve))
  }
  if ((await head(root)) !== revision) return
  const snapshot = { ...cfg, model, revision, entries }
  const dest = file(project)
  writeFileSync(dest + '.tmp', JSON.stringify(snapshot), { mode: 0o600 })
  renameSync(dest + '.tmp', dest)
  active.set(project, snapshot)
}
export function queueRecall(id?: string) {
  for (const cfg of configs()) {
    const project = cfg.project
    if (id && id !== project) continue
    if (building.has(project)) {
      pending.add(project)
      continue
    }
    building.add(project)
    void refresh(cfg)
      .catch(() => {
        const state = states.get(project) ?? { total: 0, done: 0, failed: false }
        states.set(project, { ...state, failed: true })
      })
      .finally(() => {
        building.delete(project)
        if (pending.delete(project)) queueRecall(project)
      })
  }
}
export async function rankedFiles(
  project: string,
  branch: string | undefined,
  query: string,
): Promise<string[]> {
  const snapshot = active.get(project)
  if (
    !snapshot ||
    snapshot.branch !== branch ||
    !snapshot.entries.length ||
    !/[^\x00-\x7f]/.test(query) ||
    !configs().some(
      (c) => c.project === project && c.branch === branch && c.prefix === snapshot.prefix,
    )
  )
    return []
  const m = counters(project)
  m.calls++
  const key = hash(JSON.stringify([project, snapshot.revision, snapshot.prefix, query]))
  const prev = memo.get(key)
  if (prev && prev.expires > Date.now()) {
    m.hits++
    return prev.value
  }
  if (memo.size >= 256) memo.delete(memo.keys().next().value!)
  const start = Date.now()
  const value = rank(snapshot, project, query).then((paths) => {
    if (!paths.length) {
      m.fallbacks++
      memo.delete(key)
    }
    m.times.push(Date.now() - start)
    if (m.times.length > 200) m.times.shift()
    return paths
  })
  memo.set(key, { expires: start + 60000, value })
  return value
}
async function rank(snapshot: Snapshot, project: string, query: string) {
  try {
    const q = await vector(query.slice(0, 1500), 450)
    if (active.get(project) !== snapshot) return []
    return snapshot.entries
      .map((e) => ({ path: e.path, score: e.vector.reduce((s, x, i) => s + x * (q[i] ?? 0), 0) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 6)
      .map((e) => e.path)
  } catch {
    return []
  }
}

// Fuse by file. Retain original scores as provenance and keep secondary chunks after file candidates.
export function mergeFiles<T extends { filePath?: string; score: number }>(
  base: T[],
  extra: T[],
  files: string[],
): T[] {
  if (!files.length || !base.length) return base
  const seen = new Map<string, T>()
  for (const hit of [...base, ...extra])
    if (hit.filePath && !seen.has(hit.filePath)) seen.set(hit.filePath, hit)
  const scores = new Map<string, number>()
  for (const arm of [Array.from(new Set(base.map((r) => r.filePath))), files]) {
    arm.forEach((p, i) => {
      if (p) scores.set(p, (scores.get(p) ?? 0) + 1 / (i + 2))
    })
  }
  const unique = Array.from(seen.values()).sort(
    (a, b) => (scores.get(b.filePath ?? '') ?? 0) - (scores.get(a.filePath ?? '') ?? 0),
  )
  const used = new Set(unique)
  return [...unique, ...base.filter((h) => !used.has(h))]
}
