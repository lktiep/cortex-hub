import { createHash } from 'node:crypto'
import { createEmbedGate, type EmbedLane } from './embed-gate.js'

interface Sample {
  ts: number
  lane: EmbedLane
  wait: number
  service: number
  failed: boolean
  model: string
}
interface Result { vectors: number[][]; tokens: number }

export function pressureMonitor(limit: number) {
  const gate = createEmbedGate(limit)
  const recent: Sample[] = []
  const joined: number[] = []
  const pending = new Map<string, Promise<Result>>()
  let busyUntil = 0

  async function run<T>(fn: () => Promise<T>, lane: EmbedLane, model: string): Promise<T> {
    const queued = performance.now()
    if (lane === 'query') busyUntil = Date.now() + 2500
    return gate.run(async () => {
      const start = performance.now()
      let failed = true
      try {
        const value = await fn()
        failed = false
        return value
      } finally {
        recent.push({ ts: Date.now(), lane, model, failed, wait: start - queued, service: performance.now() - start })
        if (recent.length > 4096) recent.shift()
      }
    }, lane)
  }

  async function share(parts: string[], fn: () => Promise<Result>): Promise<Result> {
    const id = createHash('sha256').update(JSON.stringify(parts)).digest('hex')
    const prior = pending.get(id)
    if (prior) {
      joined.push(Date.now())
      if (joined.length > 4096) joined.shift()
      return { vectors: (await prior).vectors, tokens: 0 }
    }
    const request = fn()
    pending.set(id, request)
    try { return await request } finally { pending.delete(id) }
  }

  function batchSize(normal: number) {
    const state = gate.stats()
    return state.waitingQueries || state.inFlight > state.backgroundInFlight || Date.now() < busyUntil
      ? Math.min(4, normal) : normal
  }

  function stats() {
    const cutoff = Date.now() - 900000
    const samples = recent.filter(s => s.ts >= cutoff)
    const lanes = (['query','background'] as const).map(lane => {
      const set = samples.filter(s => s.lane === lane)
      const p95 = (key: 'wait'|'service') => set.length
        ? Math.round(set.map(s => s[key]).sort((a,b) => a-b)[Math.ceil(set.length * .95)-1] ?? 0) : null
      return { lane, count: set.length, errors: set.filter(s => s.failed).length, wait: p95('wait'), service: p95('service') }
    })
    return { ...gate.stats(), limit, lanes, joined: joined.filter(t => t >= cutoff).length,
      models: [...new Set(samples.map(s => s.model))], batch: batchSize(normalBatch()) }
  }
  return { run, share, stats, batchSize }
}

export const normalBatch = () => Math.max(1, Math.floor(Number(process.env['MEM9_BATCH_SIZE']) || 8))
export const pressure = pressureMonitor(Math.max(1, Math.floor(Number(process.env['EMBED_MAX_CONCURRENCY']) || 2)))
