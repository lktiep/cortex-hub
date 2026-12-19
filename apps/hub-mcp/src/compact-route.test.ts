import { afterEach, expect, it, vi } from 'vitest'
import app from './index.js'

afterEach(() => vi.unstubAllGlobals())

async function search(permissions: string[]) {
  const urls: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    urls.push(String(url))
    if (String(url).includes('/keys/verify')) return Response.json({ valid: true, agentId: 'worker', permissions })
    if (String(url).endsWith('/intel/code-search')) {
      return Response.json({ data: { results: [{ filePath: 'main.ts', startLine: 8, content: 'private text' }] } })
    }
    return Response.json({})
  })
  const res = await app.fetch(new Request('http://localhost/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      Authorization: `Bearer test-${permissions.join('-')}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'cortex_code_search', arguments: { projectId: 'p1', query: 'login', compact: true } } }),
  }), {} as never)
  expect(res.status).toBe(200)
  return { urls, body: await res.json() }
}

it('returns structured locations without consuming notifications on the worker key', async () => {
  const { urls, body } = await search(['cortex.code.search'])
  expect(body).toMatchObject({ result: { structuredContent: { candidates: [{ path: 'main.ts', line: 8 }] } } })
  expect(JSON.stringify(body)).not.toContain('private text')
  expect(urls.some(u => u.includes('/hints/'))).toBe(false)
})

it('denies search without breaking registration of permitted tools', async () => {
  const { urls, body } = await search(['cortex.task.create'])
  expect(urls.some(u => u.includes('/intel/'))).toBe(false)
  expect(JSON.stringify(body)).toMatch(/not found|not available|unknown tool/i)
})
