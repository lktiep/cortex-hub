import { expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { insightsRouter, validRows } from './insights.js'

vi.mock('../db/client.js', () => ({ get db(){return testDb} }))
vi.mock('../conductor/learning.js',()=>({history:()=>[]}))
vi.mock('./llm.js',()=>({embeddingModels:()=>['test']}))
const testDb=new Database(':memory:')
const schema=readFileSync(new URL('../db/schema.sql', import.meta.url),'utf8')
testDb.exec(`
  CREATE TABLE projects(id TEXT PRIMARY KEY,enabled INTEGER);
  INSERT INTO projects VALUES ('a',1),('b',1);
  CREATE TABLE index_jobs(project_id,branch,status,progress,mem9_status,mem9_progress,created_at,started_at,completed_at,log);
  INSERT INTO index_jobs VALUES ('a','main','done',100,'done',100,'today',null,null,
    'private output ✅ mem9 done: 10 chunks — 2 embedded, 3 reused, 5 unchanged, 0 removed in 140 ms');
  ${schema.slice(schema.indexOf('CREATE TABLE IF NOT EXISTS efficiency_snapshots'))}
`)
const row={day:'2026-01-01',ide:'test',kind:'code',model:'sample',effort:'high',turns:2,measured:1,
  tokens:100,cached:10,timed:0,ms:0,graded:0,passed:0,checks:0,hits:0,stale:0,graph:1,memory:0}
it('rejects private fields and impossible counters',()=>{
  expect(validRows([{...row,prompt:'no'}])).toBe(false)
  expect(validRows([{...row,measured:3}])).toBe(false)
})
it('replaces a machine snapshot without replay or cross-project data',async()=>{
  const now=Date.now()
  const send=(observed:number)=>insightsRouter.request('/',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({machine:'a'.repeat(32),observed,projectId:'a',rows:[row]})})
  expect(await (await send(now)).json()).toMatchObject({updated:1,latest:{embedMs:140,reused:3,unchanged:5}})
  expect(await (await send(now-1)).json()).toMatchObject({updated:0})
  const data=await (await insightsRouter.request('/?projectId=a')).json()
  expect(data).toMatchObject({rows:[row]})
  expect(JSON.stringify(data)).not.toContain('private output')
  expect(await (await insightsRouter.request('/?projectId=b')).json()).toMatchObject({rows:[],jobs:[]})
  expect((await insightsRouter.request('/?projectId=c')).status).toBe(404)
})
