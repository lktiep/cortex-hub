import type { RouteSpec } from '@cortex/shared-types'
import { db } from '../db/client.js'
import { logTask, parseJson, routeKey, taskContext, type TaskRow } from './rows.js'

type Sample = RouteSpec & { workload: string; passed: boolean; ms: number }
export type Metric = RouteSpec & {
  workload: string
  samples: number
  passed: number
  medianMs: number | null
  blocked: boolean
}

function workload(row: TaskRow) {
  const kind = taskContext(row).workload
  return typeof kind === 'string' &&
    ['code', 'plan', 'review', 'test', 'docs', 'debug'].includes(kind)
    ? kind
    : 'other'
}

// Capture the first route before a retry can overwrite it. Never grade a
// worker's self-reported score or learn from a dashboard override.
export function grade(row: TaskRow, passed: boolean, now: number) {
  if (
    !row.project_id ||
    row.kind !== 'work' ||
    row.attempt !== 1 ||
    taskContext(row).contextPolicy !== 'required'
  )
    return
  const route = parseJson<RouteSpec | null>(row.current_route, null)
  const start = Date.parse(row.assigned_at ?? '')
  if (!route?.executor || !route.model || !Number.isFinite(start) || start > now) return
  const sample: Sample = {
    executor: route.executor,
    model: route.model,
    effort: route.effort ?? null,
    workload: workload(row),
    passed,
    ms: now - start,
  }
  logTask(row.id, row.assigned_to_agent, 'route_grade', JSON.stringify(sample))
}

export function aggregate(samples: Sample[]): Metric[] {
  const groups = new Map<string, Sample[]>()
  for (const sample of samples) {
    const key = sample.workload + routeKey(sample)
    const values = groups.get(key) ?? []
    if (values.length < 30) values.push(sample)
    groups.set(key, values)
  }
  return [...groups.values()].map((rows) => {
    const { executor, model, effort, workload } = rows[0]!
    const times = rows
      .filter((s) => s.passed)
      .map((s) => s.ms)
      .sort((a, b) => a - b)
    const middle = times.length >> 1
    return {
      executor,
      model,
      effort,
      workload,
      samples: rows.length,
      passed: times.length,
      medianMs: times.length ? (times[middle]! + times[(times.length - 1) >> 1]!) / 2 : null,
      blocked: rows.length >= 2 && !rows[0]!.passed && !rows[1]!.passed,
    }
  })
}
export function history(project: string): Metric[] {
  const rows = db
    .prepare(
      `SELECT l.message FROM conductor_task_logs l JOIN conductor_tasks t ON t.id=l.task_id
    WHERE l.action='route_grade' AND t.project_id=? AND l.created_at>=strftime('%Y-%m-%dT%H:%M:%SZ','now','-30 days')
    ORDER BY l.id DESC LIMIT 500`,
    )
    .all(project) as { message: string }[]
  return aggregate(rows.map((r) => JSON.parse(r.message) as Sample))
}

export function prefer(routes: RouteSpec[], kind: string, stats: Metric[]) {
  const get = (r: RouteSpec) =>
    stats.find((s) => s.workload === kind && routeKey(s) === routeKey(r))
  if (!routes.length || kind === 'other') return routes
  const baseline = get(routes[0]!)
  if (!baseline || baseline.samples < 8) return routes
  let best = baseline
  for (const route of routes.slice(1)) {
    const s = get(route)
    if (!s || s.blocked || s.samples < 8 || s.passed / s.samples < 0.8) continue
    const delta = s.passed / s.samples - best.passed / best.samples
    if (
      delta >= 0.1 - 1e-9 ||
      (delta >= 0 &&
        s.medianMs !== null &&
        best.medianMs !== null &&
        s.medianMs < best.medianMs * 0.8)
    )
      best = s
  }
  if (best === baseline) return routes
  const i = routes.findIndex((r) => routeKey(r) === routeKey(best))
  return [routes[i]!, ...routes.slice(0, i), ...routes.slice(i + 1)]
}

export function adaptive(row: TaskRow, routes: RouteSpec[], cache: Map<string, Metric[]>) {
  if (row.pinned_agent || !row.project_id || routes.length < 2 || taskContext(row).harness !== 'v2')
    return routes
  const stats = cache.get(row.project_id) ?? history(row.project_id)
  cache.set(row.project_id, stats)
  return prefer(routes, workload(row), stats)
}
