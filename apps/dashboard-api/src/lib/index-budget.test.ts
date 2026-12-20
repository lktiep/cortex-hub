import { expect, it } from 'vitest'
import { indexBudget } from './index-budget.js'

it('serves projects in arrival order and releases a slot after a failed job', async()=>{
  const gate=indexBudget(1)
  const seen:number[]=[]
  const results=[1,2,3].map(i=>gate.run(async()=>{
    seen.push(i)
    if(i===1) throw Error('failed checkout')
    return i
  }))
  expect(gate.stats()).toEqual({active:1,limit:1,waiting:2})
  expect((await Promise.allSettled(results)).map(r=>r.status)).toEqual(['rejected','fulfilled','fulfilled'])
  expect(seen).toEqual([1,2,3])
  expect(gate.stats().active).toBe(0)
})
