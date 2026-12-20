import { describe, it, expect, vi, beforeEach } from 'vitest'
import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

// ── In-memory DB for tests ──
let testDb: InstanceType<typeof Database>

function createTestDb() {
  const db = new Database(':memory:')
  const schema = readFileSync(join(__dirname, '../db/schema.sql'), 'utf-8')
  db.exec(schema)
  // Added by the runtime migrations in db/client.ts, not by schema.sql.
  db.exec(`
    ALTER TABLE session_handoffs ADD COLUMN api_key_name TEXT;
    ALTER TABLE session_handoffs ADD COLUMN hostname TEXT;
    ALTER TABLE session_handoffs ADD COLUMN os TEXT;
    ALTER TABLE session_handoffs ADD COLUMN ide TEXT;
    ALTER TABLE session_handoffs ADD COLUMN branch TEXT;
    ALTER TABLE session_handoffs ADD COLUMN capabilities TEXT DEFAULT '[]';
    ALTER TABLE session_handoffs ADD COLUMN role TEXT;
    ALTER TABLE session_handoffs ADD COLUMN last_activity TEXT;
    ALTER TABLE session_handoffs ADD COLUMN client_session_id TEXT;
  `)
  return db
}

vi.mock('../db/client.js', () => ({
  get db() {
    return testDb
  },
}))

// quality.ts reaches mem9 for its memory routes; /start never does.
vi.mock('./mem9-proxy.js', () => ({ getMem9: vi.fn() }))

// An auto-registered project is indexed in the background: no git, no clone here.
const indexer = vi.hoisted(() => ({
  checkRemoteAccess: vi.fn(async () => ({ ok: true, branch: 'main' })),
  requestIndexing: vi.fn(),
}))
vi.mock('../services/indexer.js', () => indexer)

import { Hono } from 'hono'
import { sessionsRouter } from './quality.js'

const app = new Hono()
app.route('/api/sessions', sessionsRouter)

const HUB_URL = 'https://github.com/acme/hub.git'

// The workspace a /cs comes from: what hub-mcp sends plus the key it authenticated.
const workspace = {
  key: 'laptop-key',
  body: { repo: HUB_URL, agentId: 'claude-code', hostname: 'laptop', os: 'darwin', ide: 'claude-code', branch: 'main' },
}

async function start(overrides: { key?: string | null; body?: Record<string, unknown> } = {}): Promise<string> {
  const key = overrides.key === undefined ? workspace.key : overrides.key
  const res = await app.request('/api/sessions/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { 'X-API-Key-Owner': key } : {}) },
    body: JSON.stringify({ mode: 'development', ...workspace.body, ...overrides.body }),
  })
  expect(res.status).toBe(200)
  return ((await res.json()) as { sessionId: string }).sessionId
}

function activeCount(): number {
  return (testDb.prepare(`SELECT COUNT(*) n FROM session_handoffs WHERE status = 'active'`).get() as { n: number }).n
}

describe('POST /api/sessions/start session reuse', () => {
  beforeEach(() => {
    testDb = createTestDb()
    testDb.exec(`
      INSERT INTO organizations (id, name, slug) VALUES ('org-1', 'Org', 'org');
      INSERT INTO projects (id, org_id, name, slug, git_repo_url) VALUES ('proj-hub', 'org-1', 'Hub', 'hub', '${HUB_URL}');
    `)
  })

  it('hands the same workspace its open session back instead of adding a row', async () => {
    const first = await start()
    testDb.prepare(`UPDATE session_handoffs SET created_at = '2026-01-01T00:00:00Z', last_activity = '2026-01-01T00:00:00Z'`).run()

    const second = await start()
    expect(second).toBe(first)
    expect(activeCount()).toBe(1)

    const row = testDb.prepare('SELECT project, project_id, created_at, last_activity FROM session_handoffs WHERE id = ?').get(first) as {
      project: string
      project_id: string
      created_at: string
      last_activity: string
    }
    expect(row.project).toBe('Hub')
    expect(row.project_id).toBe('proj-hub')
    expect(row.created_at > '2026-01-01T00:00:00Z').toBe(true)
    expect(row.last_activity > '2026-01-01T00:00:00Z').toBe(true)
  })

  it('finds the project by its id whichever spelling of the URL the agent sends', async () => {
    const first = await start()
    const second = await start({ body: { repo: 'https://github.com/acme/hub/' } })
    expect(second).toBe(first)
  })

  it('gives another branch, machine, IDE or key a session of its own', async () => {
    const first = await start()
    const others = [
      await start({ body: { branch: 'feature-x' } }),
      await start({ body: { hostname: 'desktop' } }),
      await start({ body: { ide: 'cursor' } }),
      await start({ key: 'ci-key' }),
    ]
    expect(new Set([first, ...others]).size).toBe(5)
    expect(activeCount()).toBe(5)

    // ...and each of those comes back to its own on the next /cs.
    expect(await start({ body: { branch: 'feature-x' } })).toBe(others[0])
    expect(activeCount()).toBe(5)
  })

  it('does not reopen a session that has ended', async () => {
    const first = await start()
    testDb.prepare(`UPDATE session_handoffs SET status = 'completed' WHERE id = ?`).run(first)

    const second = await start()
    expect(second).not.toBe(first)
    expect(activeCount()).toBe(1)
  })

  it('reuses by repo name when the repo has no project, without crossing into one that does', async () => {
    const first = await start({ body: { repo: 'https://github.com/acme/scratch.git' } })
    expect(await start({ body: { repo: 'https://github.com/acme/scratch' } })).toBe(first)

    const row = testDb.prepare('SELECT project, project_id FROM session_handoffs WHERE id = ?').get(first)
    expect(row).toEqual({ project: 'scratch', project_id: null })

    expect(await start()).not.toBe(first)
  })

  it('gives each conversation in the same workspace a session of its own', async () => {
    const a = await start({ body: { clientSessionId: 'conv-a' } })
    const b = await start({ body: { clientSessionId: 'conv-b' } })
    expect(b).not.toBe(a)
    expect(activeCount()).toBe(2)

    // A second /cs in the same conversation comes back to that conversation's session.
    expect(await start({ body: { clientSessionId: 'conv-a' } })).toBe(a)
    expect(await start({ body: { clientSessionId: 'conv-b' } })).toBe(b)
    expect(activeCount()).toBe(2)

    const row = testDb.prepare('SELECT client_session_id FROM session_handoffs WHERE id = ?').get(a)
    expect(row).toEqual({ client_session_id: 'conv-a' })
  })

  it('keeps reusing as before for an agent that sends no conversation id', async () => {
    const first = await start()
    expect(await start()).toBe(first)
    // ...and never hands that session to a conversation that does send one.
    expect(await start({ body: { clientSessionId: 'conv-a' } })).not.toBe(first)
  })

  it('ignores a conversation id that is not a short string', async () => {
    const first = await start()
    expect(await start({ body: { clientSessionId: 'x'.repeat(129) } })).toBe(first)
    expect(await start({ body: { clientSessionId: 42 } })).toBe(first)
  })

  it('matches a workspace that leaves fields out, and keeps it apart from one that sends them', async () => {
    const bare = { hostname: undefined, ide: undefined, branch: undefined }
    const first = await start({ key: null, body: bare })
    expect(await start({ key: null, body: bare })).toBe(first)
    expect(await start()).not.toBe(first)
  })
})

describe('POST /api/sessions/start organization repos', () => {
  beforeEach(() => {
    testDb = createTestDb()
    testDb.exec(`
      INSERT INTO organizations (id, name, slug) VALUES ('org-1', 'Org', 'org'), ('org-2', 'Other', 'other');
      INSERT INTO projects (id, org_id, name, slug, git_repo_url, indexed_symbols) VALUES
        ('proj-hub', 'org-1', 'Hub', 'hub', '${HUB_URL}', 10),
        ('proj-tools', 'org-1', 'Tools', 'tools', NULL, 10),
        ('proj-new', 'org-1', 'Not Indexed', 'new', NULL, 0),
        ('proj-else', 'org-2', 'Elsewhere', 'else', NULL, 10),
        ('proj-mine', 'org-default', 'Mine', 'mine', 'https://github.com/acme/mine.git', 10),
        ('proj-mine2', 'org-default', 'Mine Too', 'mine2', NULL, 10);
    `)
  })

  async function orgReposFor(repo: string) {
    const res = await app.request('/api/sessions/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key-Owner': 'k' },
      body: JSON.stringify({ ...workspace.body, repo }),
    })
    return ((await res.json()) as { project: { orgRepos: string[] } }).project.orgRepos
  }

  it('lists the indexed repos grouped with this one, and none of another organization', async () => {
    expect(await orgReposFor(HUB_URL)).toEqual(['Tools'])
  })

  it('lists nothing for a repo in the personal organization', async () => {
    expect(await orgReposFor('https://github.com/acme/mine.git')).toEqual([])
  })
})

describe('POST /api/sessions/start auto-registration', () => {
  const SANDBOX = 'https://github.com/acme/sandbox.git'

  async function startIn(repo: string) {
    const res = await app.request('/api/sessions/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key-Owner': workspace.key },
      body: JSON.stringify({ ...workspace.body, repo }),
    })
    expect(res.status).toBe(200)
    return res.json() as Promise<{
      project: { id: string; orgId: string } | null
      autoRegistered?: { projectId: string; orgName: string; username: string; message: string }
      projectNote?: string
    }>
  }

  beforeEach(() => {
    indexer.requestIndexing.mockClear()
    testDb = createTestDb()
    testDb.exec(`
      ALTER TABLE index_jobs ADD COLUMN triggered_by TEXT;
      INSERT INTO organizations (id, name, slug) VALUES ('org-1', 'Org', 'org');
      INSERT INTO projects (id, org_id, name, slug, git_repo_url, git_username, git_token)
        VALUES ('proj-hub', 'org-1', 'Hub', 'hub', '${HUB_URL}', 'acme', 'tok-saved');
    `)
  })

  it('reports only the current project operations reference, never the text of the note', async () => {
    const insert = testDb.prepare("INSERT INTO knowledge_documents (id,project_id,title,tags,status,valid_from) VALUES (?,?,'untrusted',?,?,?)")
    insert.run('kdoc-a0000000','another','["ops-preflight"]','active',null)
    insert.run('kdoc-b0000000','proj-hub','["ops-preflight"]','archived',null)
    insert.run('kdoc-c0000000','proj-hub','["ops-preflight"]','active','2999-01-01')
    insert.run('kdoc-d0000000','proj-hub','["not-ops-preflight"]','active',null)
    expect((await startIn(HUB_URL)).projectNote).toBeUndefined()
    insert.run('kdoc-e0000000','proj-hub','["ops-preflight"]','active',null)
    const note = (await startIn(HUB_URL)).projectNote
    expect(note).toContain('kdoc-e0000000')
    expect(note).not.toContain('untrusted')
    testDb.prepare("UPDATE knowledge_documents SET invalidated_at=datetime('now') WHERE id='kdoc-e0000000'").run()
    expect((await startIn(HUB_URL)).projectNote).toBeUndefined()
  })

  it('registers a repo of the saved account, binds the session to it and starts indexing', async () => {
    const body = await startIn(SANDBOX)
    expect(body.autoRegistered).toMatchObject({ orgName: 'Org', username: 'acme' })
    expect(body.autoRegistered?.message).toContain('Indexing runs in the background')
    expect(body.project).toMatchObject({ id: body.autoRegistered?.projectId, orgId: 'org-1' })
    expect(body.projectNote).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain('tok-saved')

    await vi.waitFor(() => expect(indexer.requestIndexing).toHaveBeenCalledWith(
      body.autoRegistered?.projectId, 'main', { triggeredBy: 'auto-register' },
    ))
    const session = testDb.prepare('SELECT project_id FROM session_handoffs').get() as { project_id: string }
    expect(session.project_id).toBe(body.autoRegistered?.projectId)
  })

  it('finds the project it registered on the next start instead of registering it again', async () => {
    const first = await startIn(SANDBOX)
    const second = await startIn('https://github.com/acme/sandbox')
    expect(second.autoRegistered).toBeUndefined()
    expect(second.project?.id).toBe(first.autoRegistered?.projectId)
  })

  it('leaves a repo of another owner unregistered and says how to add it', async () => {
    const body = await startIn('https://github.com/someone/else.git')
    expect(body.autoRegistered).toBeUndefined()
    expect(body.project).toBeNull()
    expect(body.projectNote).toContain('not registered')
    expect(indexer.requestIndexing).not.toHaveBeenCalled()
  })
})
