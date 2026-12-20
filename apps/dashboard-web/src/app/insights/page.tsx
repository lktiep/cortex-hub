'use client'

import { useState } from 'react'
import useSWR from 'swr'
import DashboardLayout from '@/components/layout/DashboardLayout'
import { getAllProjects, getInsights, type EfficiencyRow } from '@/lib/api'
import s from './page.module.css'

const num = (n:number|null) => n === null ? '—' : Math.round(n).toLocaleString()
const duration = (n:number|null) => n === null ? '—' : n < 1000 ? num(n)+' ms' : (n/1000).toFixed(1)+' s'
const elapsed = (a:string|null,b:string|null) => duration(a && b ? Math.max(0,Date.parse(b)-Date.parse(a)) : null)
const ratio = (a:number,b:number) => b ? num(a)+' / '+num(b) : '—'
function group(rows:EfficiencyRow[], daily:boolean) {
  const groups = new Map<string,EfficiencyRow>()
  for (const row of rows) {
    const key = daily ? row.day : [row.ide,row.model,row.effort,row.kind].join(' · ')
    const prev = groups.get(key)
    if (!prev) groups.set(key,{...row})
    else for (const field of ['turns','measured','tokens','cached','timed','ms','graded','passed','checks','hits','stale','graph','memory'] as const)
      prev[field]+=row[field]
  }
  return Array.from(groups).sort(([a],[b])=>daily ? b.localeCompare(a) : a.localeCompare(b))
}

export default function Insights() {
  const [choice,choose] = useState('')
  const [daily,setDaily] = useState(true)
  const {data:projects,error:failed} = useSWR('insights-projects',getAllProjects)
  const id = choice || projects?.projects[0]?.id || ''
  const {data,error,mutate} = useSWR(id ? ['insights',id] : null,()=>getInsights(id),{refreshInterval:10000})
  const live = data?.live
  return <DashboardLayout title="Insights" subtitle="Index performance and context quality">
    <main className={s.page}>
      <div className={s.row}>
        <select aria-label="Project" value={id} onChange={e=>choose(e.target.value)}>
          {projects?.projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <span>Updates every 10 seconds</span>
        <button disabled={!id} onClick={()=>void mutate()}>Refresh</button>
      </div>
      {(failed || error) && <p role="alert">Could not refresh insights. Check your connection and access.</p>}
      {!data && !failed && !error && <p>{projects && !id ? 'Add a project to begin.' : 'Loading insights…'}</p>}
      {data && live && <>
        <section>
          <div className={s.row}><h2>Embedding pressure</h2><span>Hub-wide · last 15 min · up to 4,096 samples per process</span></div>
          <p>Observed models · {live.models.join(', ') || 'No recent calls'}　 Configured · {data.configured.join(', ') || '—'}</p>
          {data.indexSlots && <p>Index workers · {data.indexSlots.active} / {data.indexSlots.limit} active · {data.indexSlots.waiting} other projects waiting</p>}
          <div className={s.metrics}>
            {Object.entries({'Active slots':live.inFlight+' / '+live.limit,'Queries waiting':live.waitingQueries,'Index batches waiting':live.waitingBackground,'Shared queries':live.joined,'Next batch size':live.batch}).map(([k,v])=><div key={k}>{k}<strong>{v}</strong></div>)}
          </div>
          <table><thead><tr><th>Lane</th><th>Calls</th><th>Queue p95</th><th>Provider p95</th><th>Errors</th></tr></thead>
            <tbody>{live.lanes.map(l=><tr key={l.lane}><td>{l.lane==='query'?'Interactive':'Indexing'}</td><td>{num(l.count)}</td><td>{duration(l.wait)}</td><td>{duration(l.service)}</td><td>{l.errors}</td></tr>)}</tbody></table>
          <p>Queue covers time waiting for a Cortex slot. Provider includes network and upstream queue time. Shared queries avoided a duplicate request.</p>
        </section>
        <section>
          <div className={s.row}><h2>Index history</h2><span>Selected project · latest 20 jobs</span></div>
          {data.jobs.length ? <table><thead><tr>{['Created','Branch','Graph','Embeddings','Queue','Before embed','Embed time','New','Reused','Shared','Unchanged','Read','Cached'].map(t=><th key={t}>{t}</th>)}</tr></thead>
            <tbody>{data.jobs.map((j,i)=><tr key={i}><td>{new Date(j.created_at).toLocaleString()}</td><td>{j.branch}</td><td>{j.skipped?'Skipped':j.status}</td>
              <td>{j.mem9_status==='embedding' ? num(j.mem9_progress)+'%' : j.mem9_status || '—'}</td>
              <td>{elapsed(j.created_at,j.started_at)}</td><td>{elapsed(j.started_at,j.completed_at)}</td><td>{duration(j.embedMs)}</td>
              <td>{num(j.embedded)}</td><td>{num(j.reused)}</td><td>{num(j.shared??null)}</td><td>{num(j.unchanged)}</td><td>{num(j.filesRead??null)}</td><td>{num(j.cachedFiles??null)}</td></tr>)}</tbody></table> : <p>No indexing jobs recorded for this project.</p>}
          <p>Shared vectors count toward reuse. Read and cached count source files. A dash means no measurement was recorded.</p>
        </section>
        {data.fileRecall && <section>
          <div className={s.row}><h2>Multilingual search</h2><span>{data.fileRecall.failed?'Refresh failed':data.fileRecall.building?ratio(data.fileRecall.done??0,data.fileRecall.total??0):data.fileRecall.files?data.fileRecall.model:'Primary search only'}</span></div>
          <table><thead><tr><th>Files</th><th>Queries</th><th>Cache hits or joined</th><th>Fallbacks</th><th>Lookup p95</th></tr></thead>
          <tbody><tr><td>{num(data.fileRecall.files)}</td><td>{num(data.fileRecall.calls)}</td><td>{num(data.fileRecall.hits)}</td><td>{num(data.fileRecall.fallbacks)}</td><td>{duration(data.fileRecall.p95)}</td></tr></tbody></table>
          <p>Since API start. Lookup latency covers up to 200 uncached file searches.</p>
        </section>}
        <section>
          <div className={s.row}><h2>Reviewed routes</h2><span>30 days · first attempts</span></div>
          {data.routes?.length ? <table><thead><tr><th>Workload</th><th>Executor / model</th><th>Effort</th><th>Approved</th><th>Median to approval</th><th>Promotion</th></tr></thead>
          <tbody>{data.routes.map((r,i)=><tr key={i}><td>{r.workload}</td><td>{r.executor} / {r.model}</td><td>{r.effort??'—'}</td><td>{ratio(r.passed,r.samples)}</td><td>{duration(r.medianMs)}</td><td>{r.blocked?'Paused':r.samples<8 || r.workload==='other'?'Insufficient data':r.passed/r.samples<.8?'Below 80%':'Eligible'}</td></tr>)}</tbody></table> : <p>Waiting for graded tasks. Configured route order stays in effect.</p>}
          <p>Up to 30 observations per route from the latest 500 grades. Failures and rejections count against approval. Time includes review.</p>
        </section>
        <section>
          <div className={s.row}><h2>Context efficiency</h2>
            <button aria-pressed={daily} onClick={()=>setDaily(true)}>Daily</button>
            <button aria-pressed={!daily} onClick={()=>setDaily(false)}>By model</button>
          </div>
          <p>{data.synced?'Last sync · '+new Date(data.synced).toLocaleString():'Waiting for an opted-in agent to sync counters.'}</p>
          {!!data.rows.length && <table><thead><tr>{[daily?'Day':'Agent · Model · Effort · Task','Turns','Metered','Tokens / turn','Cached tokens','Avg. wall','Timed','Passed / graded','Recall hits','Stale','Graph reads','Memory reads'].map(t=><th key={t}>{t}</th>)}</tr></thead>
            <tbody>{group(data.rows,daily).map(([k,r])=><tr key={k}><td>{k}</td><td>{r.turns}</td><td>{ratio(r.measured,r.turns)}</td>
              <td>{num(r.measured?r.tokens/r.measured:null)}</td><td>{num(r.measured?r.cached:null)}</td><td>{duration(r.timed?r.ms/r.timed:null)}</td>
              <td>{ratio(r.timed,r.turns)}</td><td>{ratio(r.passed,r.graded)}</td><td>{ratio(r.hits,r.checks)}</td><td>{num(r.checks?r.stale:null)}</td><td>{r.graph}</td><td>{r.memory}</td></tr>)}</tbody></table>}
          <p>Only metered turns count toward token averages. Recall probes check saved knowledge separately from human grades. Cached tokens do not measure savings.</p>
        </section>
      </>}
    </main>
  </DashboardLayout>
}
