// One FIFO shared by all per-project queues. Only the head job of each project
// may compete for a slot, so a burst on one repo cannot monopolize the queue.
export function indexBudget(limit: number) {
  let active = 0
  const waiting: Array<() => void> = []
  async function run<T>(fn:()=>Promise<T>) {
    if (active < limit) active++
    else await new Promise<void>(resolve=>waiting.push(resolve))
    try { return await fn() }
    finally {
      const next=waiting.shift()
      if (next) next()
      else active--
    }
  }
  return {run,stats:()=>({active,limit,waiting:waiting.length})}
}
export const indexSlots = indexBudget(Math.max(1, Math.floor(Number(process.env['INDEX_MAX_CONCURRENCY']) || 1)))
