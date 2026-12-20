import { describe, it, expect, vi, afterEach } from 'vitest'
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Env } from '../types.js'
import { registerTaskTools } from './tasks.js'

type Result = { content: Array<{ text: string }>; isError?: boolean }
type Handler = (args: Record<string, unknown>) => Promise<Result>

const realFetch = globalThis.fetch
const shapes: Record<string, Record<string, z.ZodTypeAny>> = {}
let calls: Array<{ url: string; method?: string; body: unknown }>

function tool(name: string, payload: unknown, canSearch = false): Handler {
  calls = []
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : null })
    return new Response(JSON.stringify(payload), { status: 200 })
  }) as unknown as typeof fetch
  const tools: Record<string, Handler> = {}
  const server = { tool: (n: string, _d: string, s: Record<string, z.ZodTypeAny>, h: Handler) => { tools[n] = h; shapes[n] = s } }
  registerTaskTools(server as unknown as McpServer, { DASHBOARD_API_URL: 'http://api', API_KEY_OWNER: 'lead-key' } as Env, canSearch)
  const handler = tools[name]
  if (!handler) throw new Error(`${name} was not registered`)
  return handler
}

/** Run input through the registered zod shape, as the MCP server does before calling the handler. */
const parsed = (name: string, input: Record<string, unknown>): Record<string, unknown> =>
  z.object(shapes[name]!).parse(input) as Record<string, unknown>

afterEach(() => { globalThis.fetch = realFetch })

describe('cortex_task_create', () => {
  it('maps "high" to 3 and sends routing fields', async () => {
    const h = tool('cortex_task_create', { task: { id: 't1', title: 'x', status: 'pending' } })
    await h(parsed('cortex_task_create', {
      title: 'x', assignTo: 'agent-a', priority: 'high', executor: 'codex', model: 'm', effort: 'high',
      fallback: [{ executor: 'claude', model: 'opus' }], files: ['a.ts'], branch: 'cx/x', reviewRequired: false, projectId: 'proj-1',
    }))
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('http://api/api/conductor')
    expect(calls[0]!.body).toEqual({
      title: 'x', assignedTo: 'agent-a', priority: 3, executor: 'codex', model: 'm', effort: 'high',
      fallback: [{ executor: 'claude', model: 'opus' }], files: ['a.ts'], branch: 'cx/x', reviewRequired: false, projectId: 'proj-1',
    })
  })

  it('passes a numeric priority through and omits unset routing fields', async () => {
    const h = tool('cortex_task_create', { task: { id: 't1', title: 'x', status: 'pending' } })
    await h(parsed('cortex_task_create', { title: 'x', priority: 7 }))
    const body = calls[0]!.body as Record<string, unknown>
    expect(body.priority).toBe(7)
    for (const k of ['executor', 'model', 'effort', 'fallback', 'files', 'branch', 'reviewRequired', 'projectId']) expect(body).not.toHaveProperty(k)
  })
})

describe('cortex_task_pickup', () => {
  it('sends projectId when given and omits it otherwise', async () => {
    await tool('cortex_task_pickup', { task: null })(parsed('cortex_task_pickup', { projectId: 'proj-1' }))
    expect(calls[0]!.body).toEqual({ agentId: 'lead-key', apiKeyOwner: 'lead-key', projectId: 'proj-1' })
    await tool('cortex_task_pickup', { task: null })(parsed('cortex_task_pickup', {}))
    expect(calls[0]!.body).toEqual({ agentId: 'lead-key', apiKeyOwner: 'lead-key' })
    expect(calls[0]!.body).not.toHaveProperty('projectId')
  })
})

describe('cortex_task_list', () => {
  it('sends assigned_to and projectId', async () => {
    await tool('cortex_task_list', { tasks: [] })({ assignedTo: 'agent-a', projectId: 'p1', status: 'pending' })
    const url = new URL(calls[0]!.url)
    expect(url.searchParams.get('assigned_to')).toBe('agent-a')
    expect(url.searchParams.get('projectId')).toBe('p1')
    expect(url.searchParams.has('assignedTo')).toBe(false)
  })

  it('shows key, wait reason and escalation', async () => {
    const res = await tool('cortex_task_list', {
      tasks: [
        { id: 't1', title: 'one', status: 'pending', assigned_to_agent: 'a', priority: 3, task_key: 'CX-1', kind: 'gate', wait_reason: 'lock', escalated_at: '2026-10-16T00:00:00Z' },
        { id: 't2', title: 'two', status: 'pending', task_key: null, kind: 'work', wait_reason: null, escalated_at: null },
      ],
    })({})
    const lines = res.content[0]!.text.split('\n')
    expect(lines[2]).toBe('| t1 | one | pending | a | 3 | key: CX-1 | gate | wait: lock | escalated')
    expect(lines[3]).toBe('| t2 | two | pending')
  })
})

describe('cortex_task_status', () => {
  it('returns a reusable compact review packet without raw worker output', async () => {
    const commit = 'a'.repeat(40)
    const result = JSON.stringify({ commit, summary: 'secret', testOutput: 'secret',
      contextEvidence: { taskId: 't', commit, attempt: 2, paths: ['main.ts'], testsPassed: true } })
    const res = await tool('cortex_task_status', {
      task: { id: 't', title: 'fix', status: 'review', result }, logs: [{ message: 'secret' }],
    })(parsed('cortex_task_status', { taskId: 't', compact: true }))
    const packet = res.content[0]!.text
    expect(packet).not.toContain('secret')
    expect(JSON.parse(packet).workerReport).toMatchObject({ commit, paths: ['main.ts'], attempt: 2 })
  })

  it('puts each log row on one line, a progress row as its last three lines', async () => {
    const res = await tool('cortex_task_status', {
      task: { id: 't1', title: 'one', status: 'in_progress' },
      logs: [
        { action: 'picked_up', agent_id: 'w1', message: null, created_at: '2026-10-18T09:00:00Z' },
        { action: 'progress', agent_id: 'w1', message: '• engine: claude (opus)\n→ Read: a.ts\n→ Edit: a.ts\n→ Bash: pnpm test\n✗ exit 1', created_at: '2026-10-18T09:01:00Z' },
        { action: 'progress', agent_id: 'w1', message: 'x'.repeat(500), created_at: '2026-10-18T09:02:00Z' },
      ],
    })({ taskId: 't1' })
    const log = res.content[0]!.text.split('### Activity Log\n')[1]!.split('\n')
    expect(log[0]).toBe('- **2026-10-18T09:00:00Z** [picked_up] ')
    expect(log[1]).toBe('- **2026-10-18T09:01:00Z** [progress] (+2 lines) → Edit: a.ts | → Bash: pnpm test | ✗ exit 1')
    expect(log[2]).toBe(`- **2026-10-18T09:02:00Z** [progress] ${'x'.repeat(399)}…`)
    expect(log).toHaveLength(3)
  })
})

describe('shared task context', () => {
  it('does not search with a task-only key', async () => {
    await tool('cortex_task_create', { task: { id: 't' } })({ title: 'login', projectId: 'p' })
    expect(calls.map(c => c.url)).toEqual(['http://api/api/conductor'])
  })

  it('passes ranked locations through creation and pickup, without source, secrets or a second lookup', async () => {
    const hit = { filePath: 'src/a.ts', startLine: 6, content: 'secret code' }
    const create = tool('cortex_task_create', { task: { id: 't' }, data: { results: [hit, hit, { filePath: '../unsafe' }] } }, true)
    await create({ title: 'login', projectId: 'p', context: { mode: 'custom' } })
    expect(calls[0]?.body).toMatchObject({ projectId: 'p', query: 'login' })
    const { metadata } = calls[1]?.body as { metadata: unknown }
    expect(metadata).toEqual({ mode: 'custom', cortexLocations: { projectId: 'p', candidates: [{ path: 'src/a.ts', line: 6 }] } })
    const pickup = tool('cortex_task_pickup', { task: { id: 't', title: 'login', project_id: 'p', context: JSON.stringify(metadata) } }, true)
    const result = await pickup({})
    expect(calls).toHaveLength(1)
    expect(result.content[0]?.text).toContain('src/a.ts:6')
    expect(result.content[0]?.text).not.toMatch(/secret|custom/)
  })
})
