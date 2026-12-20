import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const run = promisify(execFile)
export type Part = { hash: string; length: number }
const manifests = new Map<string, Part[]>()
let entries = 0

// Paths are part of the enriched text. Identical Git blobs at different paths
// therefore have separate manifests. Nothing here retains raw file contents.
export function remember(key: string, parts: Part[]) {
  if (manifests.has(key)) return
  manifests.set(key, parts)
  entries += parts.length
  if (entries > 100000)
    for (const [old, value] of manifests) {
      manifests.delete(old)
      entries -= value.length
      if (entries <= 90000) break
    }
}

export async function cleanBlobs(dir: string, project: string) {
  const keys = new Map<string, string>()
  if (!existsSync(join(dir, '.git'))) return keys
  const git = async (...args: string[]) =>
    (
      await run('git', args, {
        cwd: dir,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        timeout: 15000,
      })
    ).stdout.split('\0')
  try {
    const list = await git('ls-files', '--stage', '-z')
    // Checkout filters can change a blob's materialized contents.
    if (list.some((line) => line.endsWith('.gitattributes'))) return keys
    const dirty = new Set(await git('diff-files', '--no-ext-diff', '--name-only', '-z'))
    for (const line of list) {
      const match = /^100(?:644|755) ([0-9a-f]{40,64}) 0\t(.+)$/s.exec(line)
      if (match?.[2] && !dirty.has(match[2]))
        keys.set(match[2], JSON.stringify([project, match[2], match[1]]))
    }
  } catch {
    keys.clear()
  }
  return keys
}

export function manifest(key: string) {
  return manifests.get(key)
}
