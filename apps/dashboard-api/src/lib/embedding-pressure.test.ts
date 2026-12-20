import { expect, it, vi } from 'vitest'
import { pressureMonitor } from './embedding-pressure.js'

it('shares overlapping requests within a scope and counts usage only once', async () => {
  const p = pressureMonitor(2)
  const fn = vi.fn(async () => ({ vectors: [[1]], tokens: 3 }))
  const results = await Promise.all(Array.from({length:12}, () => p.share(['a','q'],fn)).concat(p.share(['b','q'],fn)))
  expect(fn).toHaveBeenCalledTimes(2)
  expect(results.reduce((n,x) => n+x.tokens,0)).toBe(6)
  expect(p.stats().joined).toBe(11)
  await expect(p.share(['a','q'],async () => { throw Error('retry') })).rejects.toThrow()
  expect((await p.share(['a','q'],fn)).tokens).toBe(3)
})

it('measures backpressure and prioritizes queries while shrinking the next batch', async () => {
  const p = pressureMonitor(1)
  const order: string[] = []
  let release = () => {}
  const blocker = new Promise<void>(resolve => { release = resolve })
  const first = p.run(() => blocker,'background','test')
  const next = p.run(async () => order.push('index'),'background','test')
  expect(p.batchSize(8)).toBe(8)
  const query = p.run(async () => order.push('query'),'query','test')
  expect(p.batchSize(8)).toBe(4)
  expect(p.stats()).toMatchObject({ waitingQueries:1, waitingBackground:1 })
  release()
  await Promise.all([first,next,query])
  expect(order).toEqual(['query','index'])
  await expect(p.run(async () => { throw Error('busy') },'query','test')).rejects.toThrow()
  expect(p.stats().lanes[0]).toMatchObject({count:2,errors:1})
})
