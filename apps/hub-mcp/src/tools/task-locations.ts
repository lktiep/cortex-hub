import { apiCall } from '../api-call.js'
import type { Env } from '../types.js'
import type { CodeMatch } from './code-matches.js'

export interface Location { path: string; line?: number }

// Only ranked locations travel with the assignment. Never copy a matching chunk into a task.
export function locations(hits: CodeMatch[]): Location[] {
  const files = new Map<string, number | undefined>()
  for (const { filePath, startLine } of hits) {
    if (typeof filePath !== 'string' || filePath.length > 240 || files.has(filePath)) continue
    if (!/^[\p{L}\p{M}\p{N}_.@+() /-]+$/u.test(filePath) || filePath.split('/').some(p => !p || p === '.' || p === '..')) continue
    files.set(filePath, Number.isSafeInteger(startLine) ? startLine : undefined)
    if (files.size === 10) break
  }
  return Array.from(files, ([path, line]) => ({ path, line }))
}

export function locationText(rows: Location[]): string {
  return rows.map(({ path, line }) => line ? `${path}:${line}` : path).join('\n')
}

// Fail open for assignment. A worker with required context independently checks its checkout.
export async function taskLocations(env: Env, projectId: string, title: string, description?: string) {
  const query = [title, description].join(' ').replace(/\s+/g, ' ').trim().slice(0, 480)
  try {
    const res = await apiCall(env, '/api/intel/code-search', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, projectId, limit: 10 }), signal: AbortSignal.timeout(2500),
    })
    if (!res.ok) return []
    const body = await res.json() as { data?: { results?: CodeMatch[] } }
    return locations(body.data?.results ?? [])
  } catch { return [] }
}
