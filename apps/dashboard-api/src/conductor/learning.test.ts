import { it, expect, vi } from 'vitest'
import { aggregate, prefer, adaptive } from './learning.js'
import type { TaskRow } from './rows.js'
vi.mock('../db/client.js', () => ({ db: {} }))
const a = { executor: 'codex' as const, model: 'a', effort: null }
const b = { ...a, model: 'b' }
const chain = [a, b]
function samples(route: typeof a, n: number, ms: number) {
  return Array.from({ length: n }, () => ({ ...route, workload: 'code', ms, passed: true }))
}
it('prefers speed only at comparable quality and with enough same-class evidence', () => {
  const stats = aggregate([...samples(a, 10, 500), ...samples(b, 10, 300)])
  expect(prefer(chain, 'code', stats)).toEqual([b, a])
  expect(prefer(chain, 'plan', stats)).toEqual(chain)
  expect(prefer(chain, 'code', aggregate([...samples(a, 10, 500), ...samples(b, 7, 300)]))).toEqual(
    chain,
  )
  expect(
    prefer(
      chain,
      'code',
      aggregate([
        ...samples(a, 10, 500),
        ...samples(b, 9, 300),
        { ...samples(b, 1, 1)[0]!, passed: false },
      ]),
    ),
  ).toEqual(chain)
  expect(
    adaptive(
      {
        pinned_agent: 'worker',
        project_id: 'x',
        context: '{"harness":"v2","workload":"code"}',
      } as TaskRow,
      chain,
      new Map([['x', stats]]),
    ),
  ).toEqual(chain)
})
it('withdraws a promotion after consecutive regressions', () => {
  const failures = samples(b, 2, 10).map((s) => ({ ...s, passed: false }))
  const stats = aggregate([
    ...failures,
    ...samples(b, 40, 10),
    ...samples(a, 8, 50),
    ...failures.map((s) => ({ ...s, ...a })),
  ])
  expect(stats[0]).toMatchObject({ samples: 30, passed: 28, blocked: true })
  expect(prefer(chain, 'code', stats)).toEqual(chain)
})
