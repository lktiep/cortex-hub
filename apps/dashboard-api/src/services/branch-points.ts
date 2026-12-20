import type { VectorStore } from '@cortex/shared-mem9'

type Point = { id: string; payload: Record<string, unknown> }

// Qdrant keyword filters match a scalar or any entry in an array. Keep a scalar
// for single owners so existing collections can migrate during ordinary writes.
function owners(raw: unknown): string[] {
  if (typeof raw === 'string' && raw) return [raw]
  if (Array.isArray(raw) && raw.length && raw.every((s) => typeof s === 'string' && s))
    return [...new Set<string>(raw)]
  throw new Error('Refusing to overwrite a point without valid branch ownership')
}

export function matchedBranch(value: unknown, preferred?: string | null): string | undefined {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return undefined
  if (preferred && value.includes(preferred)) return preferred
  return value.find((v) => typeof v === 'string')
}

// Serialized by the project queue (including retention). Group identical
// membership changes. Retire exclusive points only after every patch worked.
export async function changeMembership(
  store: VectorStore,
  points: Point[],
  branch: string,
  attach: boolean,
) {
  const groups = new Map<string, { branches: string[]; ids: string[] }>()
  const remove: string[] = []
  for (const { id, payload } of points) {
    const list = owners(payload.branch)
    if (list.includes(branch) === attach) continue
    const next = attach ? [...list, branch].sort() : list.filter((b) => b !== branch)
    if (!next.length) {
      remove.push(id)
      continue
    }
    const key = JSON.stringify(next)
    let group = groups.get(key)
    if (!group) {
      group = { branches: next, ids: [] }
      groups.set(key, group)
    }
    group.ids.push(id)
  }
  for (const { branches, ids } of groups.values()) {
    await store.patchPayload(ids, { branch: branches.length === 1 ? branches[0] : branches })
  }
  if (remove.length) await store.deletePoints(remove)
}
