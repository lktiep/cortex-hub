import { history } from '../conductor/learning.js'
import { fileState } from '../services/file-recall.js'
import { indexSlots } from '../lib/index-budget.js'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { db } from '../db/client.js'
import { currentGrant, projectAllowed } from '../lib/key-grant.js'
import { pressure } from '../lib/embedding-pressure.js'
import { embeddingModels } from './llm.js'

export const insightsRouter = new Hono()
const counts = ['turns','measured','tokens','cached','timed','ms','graded','passed','checks','hits','stale','graph','memory']
const labels = ['ide','model','kind','effort']
export function validRows(rows: unknown): boolean {
  return Array.isArray(rows) && rows.length <= 1500 && rows.every(r =>
    r && typeof r === 'object' && Object.keys(r).length === counts.length + labels.length + 1 &&
    typeof r.day === 'string' && /^\d{4}-\d\d-\d\d$/.test(r.day) &&
    labels.every(k => typeof r[k] === 'string' && /^[\w.:+/-]{1,100}$/.test(r[k])) &&
    counts.every(k => Number.isSafeInteger(r[k]) && r[k] >= 0 && r[k] <= 1e12) &&
    r.cached <= r.tokens && r.passed <= r.graded && r.hits + r.stale <= r.checks &&
    Math.max(r.graded,r.timed,r.measured) <= r.turns)
}
function exists(id: string) {
  return projectAllowed(currentGrant(),id) && db.prepare('SELECT id FROM projects WHERE id=? AND enabled=1').get(id)
}
interface Job {
  branch:string; status:string; progress:number; mem9_status:string|null; mem9_progress:number|null
  created_at:string; started_at:string|null; completed_at:string|null; tail:string
}
export function summarize({tail,...job}:Job) {
  const match = /(?:✅|⚠️) mem9 \w+: \d+ chunks — (\d+) embedded, (\d+) reused, (\d+) unchanged, (\d+) removed(?: in (\d+) ms)?/.exec(tail)
  const files=/(\d+) shared, (\d+) files read, (\d+) cached/.exec(tail)
  return { ...job, shared:files?Number(files[1]):null,filesRead:files?Number(files[2]):null,cachedFiles:files?Number(files[3]):null, skipped: tail.includes('— nothing to do'), embedded:match ? Number(match[1]) : null,
    reused:match ? Number(match[2]) : null, unchanged:match ? Number(match[3]) : null,
    embedMs:match?.[5] ? Number(match[5]) : null }
}
function jobs(id:string) {
  return (db.prepare(`SELECT branch,status,progress,mem9_status,mem9_progress,created_at,started_at,
    completed_at,substr(coalesce(log,''),-4096) AS tail FROM index_jobs WHERE project_id=?
    ORDER BY created_at DESC,rowid DESC LIMIT 20`).all(id) as Job[]).map(summarize)
}
insightsRouter.post('/',bodyLimit({maxSize:524288}),async c => {
  const data = await c.req.json().catch(() => null)
  if (!data || typeof data.projectId !== 'string' || typeof data.machine !== 'string' ||
    !/^[a-f0-9]{32}$/.test(data.machine) || !Number.isSafeInteger(data.observed) ||
    Math.abs(Date.now()-data.observed)>600000 || !validRows(data.rows)) return c.json({error:'Invalid counters'},400)
  const {projectId,machine,observed,rows} = data
  if (!exists(projectId)) return c.json({error:'Unknown project'},404)
  const result = db.prepare(`INSERT INTO efficiency_snapshots(project_id,machine,observed,payload) VALUES(?,?,?,?)
    ON CONFLICT(project_id,machine) DO UPDATE SET observed=excluded.observed,payload=excluded.payload
    WHERE excluded.observed > efficiency_snapshots.observed`).run(projectId,machine,observed,JSON.stringify(rows))
  return c.json({updated:result.changes,received:rows.length,models:embeddingModels(),latest:jobs(projectId)[0]})
})
insightsRouter.get('/',c => {
  const id=c.req.query('projectId')
  if (!id || !exists(id)) return c.json({error:'Unknown project'},404)
  const sources=db.prepare('SELECT observed,payload FROM efficiency_snapshots WHERE project_id=? AND observed>?')
    .all(id,Date.now()-90*86400000) as {observed:number;payload:string}[]
  return c.json({ jobs:jobs(id), routes:history(id), fileRecall:fileState(id), indexSlots:indexSlots.stats(), live:pressure.stats(), configured:embeddingModels(),
    synced:sources.length ? Math.max(...sources.map(s=>s.observed)) : null,
    rows:sources.flatMap(s=>JSON.parse(s.payload)) })
})
