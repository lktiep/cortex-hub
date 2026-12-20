import { config } from './config'

interface ApiOptions {
  method?: string
  body?: unknown
  headers?: Record<string, string>
  signal?: AbortSignal
}

class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public data?: unknown
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

async function apiFetch<T = unknown>(path: string, options: ApiOptions = {}): Promise<T> {
  const { method = 'GET', body, headers = {}, signal } = options

  const res = await fetch(`${config.api.base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal,
  })

  if (!res.ok) {
    const data = await res.json().catch(() => null)
    throw new ApiError(
      data?.error ?? `API error: ${res.status}`,
      res.status,
      data
    )
  }

  return res.json() as Promise<T>
}

// ── Health ──
export async function checkHealth() {
  return apiFetch<{ status: string; services?: Record<string, unknown>; uptime?: number; commit?: string; version?: string; buildDate?: string; image?: string; ollamaError?: string; chatModelError?: string }>('/health')
}

// ── API Keys ──
export interface ApiKey {
  id: string
  name: string
  prefix: string
  scope: string
  permissions: string[]
  createdAt: string
  expiresAt: string | null
  lastUsed: string | null
  /** The organizations the key is bound to; empty when it is unbound and reaches all of them. */
  orgs: string[]
}

/** What the hub lets an unbound key do (API_KEY_BINDING). */
export type KeyBindingMode = 'off' | 'warn' | 'required'

export async function listApiKeys() {
  return apiFetch<{ keys: ApiKey[]; binding?: KeyBindingMode }>('/api/keys')
}

export async function createApiKey(data: {
  name: string
  scope: string
  permissions: string[]
  expiresInDays?: number
  orgs?: string[]
}) {
  return apiFetch<{ key: string; prefix: string; id: string }>('/api/keys', {
    method: 'POST',
    body: data,
  })
}

export async function revokeApiKey(id: string) {
  return apiFetch<{ success: boolean }>(`/api/keys/${id}`, { method: 'DELETE' })
}

export async function updateApiKey(id: string, data: {
  name: string
  scope: string
  permissions: string[]
  orgs?: string[]
}) {
  return apiFetch<{ success: boolean; id: string; name: string; scope: string; permissions: string[]; orgs: string[] }>(`/api/keys/${id}`, {
    method: 'PUT',
    body: data,
  })
}

// ── MCP Health ──
export async function checkMcpHealth() {
  const res = await fetch(config.mcp.health, { signal: AbortSignal.timeout(5000) })
  return res.json()
}

// ── Setup ──
export async function getSetupStatus() {
  return apiFetch<{ completed: boolean; step?: string }>('/api/setup/status')
}

export async function completeSetup(data: {
  provider: string
  models: string[]
  /** 'off' when onboarding chose to run without a chat model. */
  llmMode?: 'on' | 'off'
}) {
  return apiFetch('/api/setup/complete', { method: 'POST', body: data })
}

export type LlmFeature = 'memory' | 'recipes' | 'evolution'

export interface LlmStatus {
  enabled: boolean
  reason: 'env' | 'setting' | 'no-chat-model' | 'configured'
  setting: 'on' | 'off' | null
  env: 'on' | 'off' | null
  chatModel: string | null
  features: Record<LlmFeature, boolean>
}

export async function getLlmStatus() {
  return apiFetch<LlmStatus>('/api/setup/llm')
}

export async function setLlmMode(mode: 'on' | 'off') {
  return apiFetch<LlmStatus>('/api/setup/llm', { method: 'PUT', body: { mode } })
}

export interface ModelResponse {
  data: { id: string }[]
}

export async function getModels() {
  const res = await fetch(`${config.api.setup}/models`, { signal: AbortSignal.timeout(10000) })
  if (!res.ok) throw new Error('Failed to fetch models: Connection to CLIProxy failed')
  return res.json() as Promise<ModelResponse>
}

export async function testConnection() {
  const res = await fetch(`${config.api.setup}/test`, { signal: AbortSignal.timeout(10000) })
  return res.json() as Promise<{ cliproxy: boolean; qdrant: boolean; dashboardApi: boolean; allPassed: boolean }>
}

// ── OAuth Flow ──
export async function startOAuth(provider: string) {
  return apiFetch<{
    success: boolean
    provider: string
    oauthUrl: string
    state: string
    originalOauthUrl?: string
  }>(`/api/setup/oauth/start/${provider}`)
}

export async function pollOAuthStatus(state: string) {
  return apiFetch<{
    status: 'wait' | 'ok' | 'error'
    error?: string
  }>(`/api/setup/oauth/status?state=${encodeURIComponent(state)}`)
}

// ── API Key Configuration ──
export async function configureProvider(data: { provider: string; apiKey: string }) {
  return apiFetch<{
    success: boolean
    provider: string
    authFile: string
    modelsDetected: number
  }>('/api/setup/configure-provider', { method: 'POST', body: data })
}

// ── Quality Logs (legacy) ──
export interface QueryLog {
  id: number
  agent_id: string
  tool: string
  params: string | null
  latency_ms: number | null
  status: string
  error: string | null
  created_at: string
}

export async function getQualityLogs(opts?: { limit?: number; page?: number }) {
  const params = new URLSearchParams()
  if (opts?.limit) params.set('limit', String(opts.limit))
  if (opts?.page) params.set('page', String(opts.page))
  return apiFetch<{ logs: QueryLog[]; total: number; page: number; limit: number; totalPages: number }>(`/api/quality/logs?${params}`)
}

// ── Quality Reports (4-dimension scoring) ──
export interface QualityReportRow {
  id: string
  project_id: string | null
  agent_id: string
  session_id: string | null
  gate_name: string
  score_build: number
  score_regression: number
  score_standards: number
  score_traceability: number
  score_total: number
  grade: string
  passed: number
  details: string | null
  api_key_name: string | null
  created_at: string
}

export interface QualityTrendData {
  date: string
  avg_score: number
  avg_build: number
  avg_regression: number
  avg_standards: number
  avg_traceability: number
  report_count: number
  worst_grade: string
  best_grade: string
}

export interface QualitySummary {
  total_reports: number
  avg_score: number | null
  avg_build: number | null
  avg_regression: number | null
  avg_standards: number | null
  avg_traceability: number | null
  passed_count: number
  failed_count: number
  grade_a: number
  grade_b: number
  grade_c: number
  grade_d: number
  grade_f: number
}

export async function getQualityReports(opts?: { limit?: number; page?: number; projectId?: string; agentId?: string; grade?: string }) {
  const params = new URLSearchParams()
  if (opts?.limit) params.set('limit', String(opts.limit))
  if (opts?.page) params.set('page', String(opts.page))
  if (opts?.projectId) params.set('project_id', opts.projectId)
  if (opts?.agentId) params.set('agent_id', opts.agentId)
  if (opts?.grade) params.set('grade', opts.grade)
  return apiFetch<{ reports: QualityReportRow[]; total: number; page: number; limit: number; totalPages: number }>(`/api/quality/reports?${params}`)
}

export async function getLatestQualityReport(projectId?: string) {
  const params = projectId ? `?project_id=${projectId}` : ''
  return apiFetch<{ report: QualityReportRow | null }>(`/api/quality/reports/latest${params}`)
}

export async function getQualityTrends(days = 30, projectId?: string) {
  const params = new URLSearchParams({ days: String(days) })
  if (projectId) params.set('project_id', projectId)
  return apiFetch<{ trends: QualityTrendData[]; days: number }>(`/api/quality/trends?${params}`)
}

export async function getQualitySummary() {
  return apiFetch<{ summary: QualitySummary; latest: QualityReportRow | null }>('/api/quality/summary')
}

// ── Sessions ──
export interface SessionHandoff {
  id: string
  from_agent: string
  to_agent: string | null
  project: string
  task_summary: string
  context: string
  priority: number
  status: string
  claimed_by: string | null
  created_at: string
  expires_at: string | null
  api_key_name: string | null
  savings?: {
    toolCalls: number
    tokensSaved: number
    dataBytes: number
  }
}

export async function getSessions(limit = 50) {
  return apiFetch<{ sessions: SessionHandoff[] }>(`/api/sessions/all?limit=${limit}`)
}

// ── Settings ──
export interface SettingsData {
  environment: string
  services: Record<string, string>
  database: string
  version: string
  externalUrls?: {
    dashboard: string | null
    api: string | null
    mcp: string | null
    // the https address an agent reached MCP through; null when EXTERNAL_MCP_URL is set
    mcpDetected?: { url: string; agentId: string | null; at: string | null } | null
    llmProxy: string | null
  }
}

export async function getSettings() {
  return apiFetch<SettingsData>('/api/setup/settings')
}

export { ApiError }

// ── Organizations ──
export type Organization = {
  id: string
  name: string
  slug: string
  description: string | null
  project_count: number
  created_at: string
  updated_at: string
}

export type Project = {
  id: string
  org_id: string
  name: string
  slug: string
  description: string | null
  git_repo_url: string | null
  git_provider: string | null
  git_username?: string | null
  /** The token itself is never returned by the API; this only says whether one is stored. */
  has_git_token?: boolean
  indexed_at: string | null
  indexed_symbols: number
  org_name?: string
  org_slug?: string
  created_at: string
  updated_at: string
  enabled?: number
  stats?: { apiKeys: number; queryLogs: number; sessions: number }
}

/** A git username the hub holds a token for, and the projects that use it. Never carries the token. */
export type GitAccount = {
  host: string
  username: string
  projects: { id: string; name: string }[]
  updatedAt: string
}

export async function getGitAccounts(host?: string) {
  return apiFetch<{ accounts: GitAccount[] }>(`/api/projects/git-accounts${host ? `?host=${encodeURIComponent(host)}` : ''}`)
}

export async function getOrganizations() {
  return apiFetch<{ organizations: Organization[] }>('/api/orgs')
}

export async function createOrganization(data: { name: string; description?: string }) {
  return apiFetch<Organization>('/api/orgs', { method: 'POST', body: data })
}

export async function deleteOrganization(id: string) {
  return apiFetch<{ success: boolean }>(`/api/orgs/${id}`, { method: 'DELETE' })
}

export async function getProjectsForOrg(orgId: string) {
  return apiFetch<{ projects: Project[] }>(`/api/orgs/${orgId}/projects`)
}

export async function getAllProjects() {
  return apiFetch<{ projects: Project[] }>('/api/projects')
}

export async function createProject(orgId: string, data: {
  name: string
  description?: string
  gitRepoUrl?: string
  gitProvider?: string
  gitUsername?: string
  gitToken?: string
  /** Copy the token already saved for gitUsername on the URL's host, server-side. */
  reuseGitToken?: boolean
}) {
  return apiFetch<Project>(`/api/orgs/${orgId}/projects`, { method: 'POST', body: data })
}

export async function getProject(id: string) {
  return apiFetch<Project & { stats: { apiKeys: number; queryLogs: number; sessions: number }; activity: Record<string, unknown>[] }>(
    `/api/projects/${id}`
  )
}

export interface ProjectStateResponse {
  memories: { content: string; score: number }[]
  tokensUsed: number
}

export async function getProjectState(id: string) {
  return apiFetch<ProjectStateResponse>(`/api/projects/${id}/state`)
}

export async function updateProject(id: string, data: {
  name?: string
  description?: string
  gitRepoUrl?: string
  gitProvider?: string
  gitUsername?: string
  gitToken?: string
  /** Copy the token already saved for gitUsername on the URL's host, server-side. */
  reuseGitToken?: boolean
  enabled?: number
}) {
  return apiFetch<{ success: boolean }>(`/api/projects/${id}`, { method: 'PUT', body: data })
}

export async function deleteProject(id: string) {
  return apiFetch<{ success: boolean }>(`/api/projects/${id}`, { method: 'DELETE' })
}

/** Moves a project to another organization — and with it, the scope of cross-repo search. */
export async function moveProject(id: string, orgId: string) {
  return apiFetch<{ success: boolean; moved: boolean; fromOrgId: string; toOrgId: string }>(
    `/api/projects/${id}/move`,
    { method: 'POST', body: { orgId } }
  )
}

// ── Dashboard Stats ──
export interface DashboardStats {
  activeKeys: number
  totalAgents: number
  memoryNodes: number
  uptime: number
  totalQueries: number
  totalSessions: number
  organizations: number
  projects: number
  today: { queries: number; tokens: number }
}

export async function getDashboardStats() {
  return apiFetch<DashboardStats>('/api/metrics/overview')
}

// ── Dashboard Overview (enriched v2) ──
export interface ProjectSummary {
  id: string
  name: string
  slug: string
  gitProvider: string | null
  gitRepoUrl: string | null
  gitnexus: {
    status: string
    symbols: number
    files: number
    branch: string | null
    completedAt: string | null
  }
  mem9: {
    status: string
    chunks: number
  }
  knowledge: {
    docs: number
    chunks: number
  }
  weeklyQueries: number
  activeSessions: number
  createdAt: string
}

export interface DashboardOverview {
  activeKeys: number
  totalAgents: number
  memoryNodes: number
  uptime: number
  totalQueries: number
  totalSessions: number
  organizations: number
  today: { queries: number; tokens: number }
  projects: ProjectSummary[]
  quality: {
    lastGrade: string
    lastScore: number
    reportsToday: number
    averageScore: number
  }
  knowledge: {
    totalDocs: number
    totalChunks: number
    totalHits: number
  }
  tokenSavings: {
    totalTokensSaved: number
    totalToolCalls: number
    avgTokensPerCall: number
    totalDataBytes: number
    topTools: { tool: string; tokensSaved: number; calls: number }[]
  }
}

export async function getDashboardOverview() {
  return apiFetch<DashboardOverview>('/api/metrics/overview-v2')
}

// ── Activity Feed ──
export interface ActivityEvent {
  type: 'query' | 'session'
  agent_id: string
  detail: string
  status: string
  latency_ms: number | null
  created_at: string
}

export async function getActivityFeed(limit = 30) {
  return apiFetch<{ activity: ActivityEvent[] }>(`/api/metrics/activity?limit=${limit}`)
}

// ── Budget ──
export interface BudgetData {
  daily_limit: number
  monthly_limit: number
  alert_threshold: number
  dailyUsed: number
  monthlyUsed: number
  dailyAlert: boolean
  monthlyAlert: boolean
}

export async function getBudget() {
  return apiFetch<BudgetData>('/api/metrics/budget')
}

export async function setBudget(data: { dailyLimit: number; monthlyLimit: number; alertThreshold?: number }) {
  return apiFetch<{ success: boolean }>('/api/metrics/budget', { method: 'POST', body: data })
}

// ── Usage (LLM Gateway) ──
export interface UsageSummary {
  totalRequests: number
  totalTokens: number
  promptTokens: number
  completionTokens: number
  todayRequests: number
  todayTokens: number
  estimatedCost: number
}

export interface UsageByModel {
  models: Array<{ model: string; requests: number; total_tokens: number; prompt_tokens: number; completion_tokens: number }>
}

export interface UsageByAgent {
  agents: Array<{ agent_id: string; requests: number; total_tokens: number; last_active: string }>
}

export interface UsageHistory {
  history: Array<{ day: string; requests: number; tokens: number }>
}

export async function getUsageSummary() {
  return apiFetch<UsageSummary>('/api/usage/summary')
}

export async function getUsageByModel() {
  return apiFetch<UsageByModel>('/api/usage/by-model')
}

export async function getUsageByAgent() {
  return apiFetch<UsageByAgent>('/api/usage/by-agent')
}

// ── Tool Stats (Cortex Savings) ──
export interface ToolStatsData {
  period: { days: number; since: string }
  summary: {
    totalCalls: number
    overallSuccessRate: number
    estimatedTokensSaved: number
    totalComputeTokens?: number
    totalDataBytes: number
    activeAgents: number
  }
  tools: Array<{
    tool: string
    totalCalls: number
    successRate: number
    errorCount: number
    avgLatencyMs: number
    estimatedTokensSaved: number
    computeTokens?: number
  }>
  agents: Array<{ agentId: string; totalCalls: number; successRate: number }>
  trend: Array<{ day: string; calls: number; errors: number }>
}

export async function getToolStats(days = 7) {
  return apiFetch<ToolStatsData>(`/api/metrics/tool-analytics?days=${days}`)
}

export async function getUsageHistory(days = 7) {
  return apiFetch<UsageHistory>(`/api/usage/history?days=${days}`)
}

// ── Admin ──
export async function restartService(service: string) {
  return apiFetch<{ success: boolean; message: string }>(`/api/metrics/admin/restart/${service}`, { method: 'POST' })
}

// ── Per-Project Analytics ──
export interface ProjectAnalytics {
  projectId: string
  queries: number
  sessions: number
  apiKeys: number
  totalTokens: number
  avgLatency: number
  errorRate: number
  trend: { day: string; count: number }[]
}

export async function getProjectAnalytics(projectId: string) {
  return apiFetch<ProjectAnalytics>(`/api/metrics/projects/${projectId}/analytics`)
}

// ── Indexing ──
export interface IndexStatus {
  jobId?: string
  branch?: string
  status: string
  progress?: number
  totalFiles?: number
  symbolsFound?: number
  error?: string | null
  log?: string | null
  startedAt?: string | null
  completedAt?: string | null
  createdAt?: string
  message?: string
}

export interface IndexJobSummary {
  id: string
  branch: string
  status: string
  progress: number
  total_files: number
  symbols_found: number
  error: string | null
  commit_hash: string | null
  commit_message: string | null
  triggered_by: string | null
  started_at: string | null
  completed_at: string | null
  created_at: string
}

export async function startIndexing(projectId: string, branch?: string) {
  return apiFetch<{ jobId: string; status: string; branch: string }>(
    `/api/projects/${projectId}/index`,
    { method: 'POST', body: { branch } }
  )
}

export async function getIndexStatus(projectId: string) {
  return apiFetch<IndexStatus>(`/api/projects/${projectId}/index/status`)
}

export async function getIndexHistory(projectId: string, page = 1, limit = 10) {
  return apiFetch<{ jobs: IndexJobSummary[]; total: number; page: number; totalPages: number }>(
    `/api/projects/${projectId}/index/history?page=${page}&limit=${limit}`
  )
}

export async function cancelIndexing(projectId: string) {
  return apiFetch<{ success: boolean; jobId: string }>(
    `/api/projects/${projectId}/index/cancel`,
    { method: 'POST' }
  )
}

// ── Branches ──
export async function listBranches(projectId: string) {
  return apiFetch<{ branches: string[]; error?: string }>(`/api/projects/${projectId}/branches`)
}

export async function testGitConnection(projectId: string) {
  return apiFetch<{ success: boolean; message?: string; error?: string; branchCount?: number; defaultBranch?: string }>(
    `/api/projects/${projectId}/git/test`,
    { method: 'POST' }
  )
}

export async function buildDocsKnowledge(projectId: string) {
  return apiFetch<{ success: boolean; docsFound?: number; docsProcessed?: number; chunksCreated?: number; error?: string; errors?: string[] }>(
    `/api/projects/${projectId}/knowledge/build-from-docs`,
    { method: 'POST', signal: AbortSignal.timeout(120000) }
  )
}

export interface BranchDiff {
  branch: string
  base: string
  diff: { status: string; file: string }[]
  summary: { added: number; modified: number; deleted: number; total: number }
  message?: string
  error?: string
}

export async function getBranchDiff(projectId: string, branch: string, base?: string) {
  // Leave base out unless the caller picked one: the API then diffs against
  // the repository's own default branch, which is not always 'main'.
  const params = new URLSearchParams({ branch })
  if (base) params.set('base', base)
  return apiFetch<BranchDiff>(`/api/projects/${projectId}/branches/diff?${params.toString()}`)
}

export interface BranchIndexStatus {
  branch: string
  status: string
  progress: number
  total_files: number
  symbols_found: number
  mem9_status: string | null
  mem9_chunks: number
  mem9_progress: number
  mem9_total_chunks: number
  docs_knowledge_status: string | null
  docs_knowledge_count: number
  completed_at: string | null
  created_at: string
}

export async function getBranchIndexSummary(projectId: string) {
  return apiFetch<{ branches: BranchIndexStatus[] }>(`/api/projects/${projectId}/index/branches`)
}

// ── Mem9 Pipeline ──
export interface Mem9PipelineStatus {
  jobId?: string
  branch?: string
  gitnexus: { status: string; symbols?: number; files?: number; completedAt?: string }
  mem9: { status: string; chunks?: number; progress?: number; totalChunks?: number }
}

export async function getMemNineStatus(projectId: string) {
  return apiFetch<Mem9PipelineStatus>(`/api/projects/${projectId}/index/mem9/status`)
}

export async function startMemNineEmbedding(projectId: string, branch?: string) {
  const url = branch
    ? `/api/projects/${projectId}/index/mem9?branch=${encodeURIComponent(branch)}`
    : `/api/projects/${projectId}/index/mem9`
  return apiFetch<{ success: boolean; jobId: string; branch: string; status: string }>(
    url,
    { method: 'POST' }
  )
}

// ── System Metrics ──
export interface SystemMetrics {
  timestamp: string
  hostname: string
  platform: string
  arch: string
  uptime: number
  ip: string
  cpu: {
    percent: number
    cores: number
    model: string
    loadAvg: number[]
  }
  memory: {
    total: number
    used: number
    free: number
    percent: number
    totalHuman: string
    usedHuman: string
    freeHuman: string
  }
  disk: Array<{
    filesystem: string
    size: string
    used: string
    available: string
    usedPercent: number
    mountpoint: string
  }>
  containers: Array<{
    name: string
    status: string
    cpu: string
    memory: string
    memoryRaw: number
    memoryLimit: number
    memoryPercent: number
    uptime: string
    image: string
  }>
}

export async function getSystemMetrics() {
  return apiFetch<SystemMetrics>('/api/system/metrics')
}

// ── Knowledge Base ──
export interface KnowledgeDocument {
  id: string
  title: string
  source: string
  source_agent_id: string | null
  project_id: string | null
  tags: string
  status: string
  hit_count: number
  chunk_count: number
  content_preview: string | null
  created_at: string
  updated_at: string
  // Evolution fields (OpenSpace-inspired)
  origin?: string
  category?: string
  generation?: number
  selection_count?: number
  applied_count?: number
  completion_count?: number
  fallback_count?: number
  created_by_agent?: string
  // MemPalace-inspired memory hierarchy + temporal validity
  hall_type?: 'fact' | 'event' | 'discovery' | 'preference' | 'advice' | 'general'
  valid_from?: string | null
  invalidated_at?: string | null
  superseded_by?: string | null
  /** Repo files the document is linked to: agents are shown it when they open them. */
  files?: string[]
}

export interface KnowledgeStats {
  totalDocs: number
  totalChunks: number
  totalHits: number
}

export async function getKnowledgeDocuments(params?: { tag?: string; projectId?: string; category?: string }) {
  const qs = new URLSearchParams()
  if (params?.tag) qs.set('tag', params.tag)
  if (params?.projectId) qs.set('projectId', params.projectId)
  if (params?.category) qs.set('category', params.category)
  const query = qs.toString()
  return apiFetch<{ documents: KnowledgeDocument[]; total: number; stats: KnowledgeStats }>(
    `/api/knowledge${query ? '?' + query : ''}`
  )
}

export async function createKnowledgeDocument(data: {
  title: string
  content: string
  tags?: string[]
  projectId?: string
}) {
  return apiFetch<KnowledgeDocument>('/api/knowledge', { method: 'POST', body: data })
}

/** Where the export of documents (full text and linked files, as JSON) downloads from. */
export function knowledgeExportUrl(params?: { projectId?: string; category?: string }) {
  const qs = new URLSearchParams()
  if (params?.projectId) qs.set('projectId', params.projectId)
  if (params?.category) qs.set('category', params.category)
  const query = qs.toString()
  return `${config.api.base}/api/knowledge/export${query ? '?' + query : ''}`
}

export async function getKnowledgeDocument(id: string) {
  return apiFetch<KnowledgeDocument & { chunks: Array<{ id: string; content: string; chunk_index: number; char_count: number }> }>(
    `/api/knowledge/${id}`
  )
}

export async function deleteKnowledgeDocument(id: string) {
  return apiFetch<{ success: boolean }>(`/api/knowledge/${id}`, { method: 'DELETE' })
}

export async function searchKnowledge(query: string, opts?: { tags?: string[]; projectId?: string; limit?: number }) {
  return apiFetch<{ query: string; results: Array<{ score: number; content: unknown; title: unknown; documentId: string; document?: KnowledgeDocument }> }>(
    '/api/knowledge/search',
    { method: 'POST', body: { query, ...opts } }
  )
}

export async function getKnowledgeTags() {
  return apiFetch<{ tags: string[] }>('/api/knowledge/tags')
}

// ── Recipe Stats ──
export interface RecipeStats {
  capture: {
    stats: Record<string, number>  // { attempt: N, captured: N, derived: N, skipped: N, error: N }
    recent: Array<{
      id: number
      source: string
      source_id: string | null
      agent_id: string | null
      project_id: string | null
      status: string
      title: string | null
      doc_id: string | null
      error_message: string | null
      created_at: string
    }>
  }
  quality: {
    total: number | null
    selected: number | null
    completed: number | null
    fallbacked: number | null
    totalSelections: number | null
    totalCompletions: number | null
    totalFallbacks: number | null
    avgEffectiveRate: number | null
  }
  origins: Record<string, number>  // { manual: N, agent: N, captured: N, derived: N, fixed: N }
  lineage: number
  usage: Record<string, number>  // { suggested: N, applied: N, completed: N, fallback: N }
}

export async function getRecipeStats() {
  return apiFetch<RecipeStats>('/api/knowledge/recipe-stats')
}

// ── Conductor Tasks ──
export interface ConductorTask {
  id: string
  title: string
  description: string
  project_id: string | null
  parent_task_id: string | null
  created_by_agent: string | null
  assigned_to_agent: string | null
  assigned_session_id: string | null
  status: string
  priority: number
  required_capabilities: string
  depends_on: string
  notify_on_complete: string
  notified_agents: string
  context: string
  result: string | null
  completed_by: string | null
  created_at: string
  assigned_at: string | null
  accepted_at: string | null
  completed_at: string | null
  // Plan-tree columns (hub plan A1); absent on rows from an older hub
  task_key?: string | null
  kind?: string | null
  approver?: string | null
  executor?: string | null
  model?: string | null
  effort?: string | null
  fallback?: string | null // JSON
  files?: string | null // JSON
  branch?: string | null
  pinned_agent?: string | null
  review_required?: number | null
  attempt?: number | null
  fail_count?: number | null
  reject_count?: number | null
  current_route?: string | null // JSON
  lease_expires_at?: string | null
  wait_reason?: string | null
  wait_until?: string | null
  escalated_at?: string | null
  last_agent?: string | null
  api_key_owner?: string | null
}

export type Executor = 'claude' | 'codex' | 'agy' | 'gemini'
export const EXECUTORS: readonly Executor[] = ['claude', 'codex', 'agy', 'gemini']
export interface RouteSpec { executor: Executor | null; model: string | null; effort: string | null }
export interface EngineInfo { executor: Executor; models: string[]; defaultModel: string | null } // models may contain '*'
export interface TaskReview { at: string; by: string; verdict: 'approve' | 'reject'; feedback: string }

export interface ConductorTaskLog {
  id: number
  task_id: string
  agent_id: string | null
  action: string
  message: string | null
  created_at: string
}

export interface TaskBoardData {
  columns: Record<string, ConductorTask[]>
  counts: Record<string, number>
}

export async function getTasks(opts?: { status?: string; assignedTo?: string }) {
  const params = new URLSearchParams()
  if (opts?.status) params.set('status', opts.status)
  if (opts?.assignedTo) params.set('assignedTo', opts.assignedTo)
  const query = params.toString()
  return apiFetch<{ tasks: ConductorTask[] }>(`/api/tasks${query ? '?' + query : ''}`)
}

export async function getTaskBoard() {
  return apiFetch<TaskBoardData>('/api/tasks/board')
}

export async function getAgentTasks(agentId: string) {
  return apiFetch<{ tasks: ConductorTask[] }>(`/api/tasks/agent/${encodeURIComponent(agentId)}`)
}

export async function createTask(data: {
  title: string
  description: string
  assignTo?: string
  priority?: number
  requiredCapabilities?: string[]
  context?: Record<string, unknown>
}) {
  return apiFetch<ConductorTask>('/api/tasks', { method: 'POST', body: data })
}

export async function updateTask(id: string, data: { status?: string; result?: string; message?: string }) {
  return apiFetch<ConductorTask>(`/api/tasks/${id}`, { method: 'PATCH', body: data })
}

export async function assignTask(id: string, data: { agentId: string; sessionId?: string }) {
  return apiFetch<ConductorTask>(`/api/tasks/${id}/assign`, { method: 'POST', body: data })
}

export async function getTaskLogs(id: string) {
  return apiFetch<{ logs: ConductorTaskLog[] }>(`/api/tasks/${id}/logs`)
}


// ── Conductor Types ──
export interface ConductorAgent {
  agentId: string
  apiKeyOwner: string
  hostname?: string
  ide?: string
  platform?: string
  capabilities?: string[]
  connectedAt: string
  lastPing: string
  // Legacy fields (from stats endpoint, may be undefined)
  queryCount?: number
  lastActivity?: string
  status?: 'online' | 'idle' | 'busy' | 'offline'
  project?: string | null
  sessionId?: string | null
}

// Mirrors WorkerView in packages/shared-types/src/conductor.ts
export interface ConductorWorker {
  agentId: string
  apiKeyOwner: string
  hostname?: string
  ide?: string
  platform?: string
  capabilities: string[]
  status: 'idle' | 'busy'
  connectedAt: string
  lastPing: string
  connectionId: string
  os: string | null
  version: string | null
  projectId: string | null
  engines: EngineInfo[]
  defaultExecutor: Executor | null
  currentTaskId: string | null
  quota: Array<{ executor: Executor; model: string; exhaustedUntil: string; reason: string | null }>
}

// Mirrors SessionView in packages/shared-types/src/conductor.ts
export interface ConductorSession {
  sessionId: string
  agentId: string
  hostname: string | null
  ide: string | null
  branch: string | null
  projectId: string | null
  apiKeyName: string | null
  lastActivity: string
}

// Mirrors ClosedSessionView: completed by cortex_session_end, abandoned by the IDE's exit hook, expired when idle
export interface ConductorClosedSession extends ConductorSession {
  status: 'completed' | 'abandoned' | 'expired'
}

export interface ConductorTree {
  root: ConductorTask
  tasks: ConductorTask[]
  workers: ConductorWorker[]
}

export interface ReviewBody { verdict: 'approve' | 'reject'; feedback?: string; by?: string }

export interface RouteBody {
  executor?: Executor | null
  model?: string | null
  effort?: string | null
  fallback?: RouteSpec[] | null
  pinnedAgent?: string | null
  priority?: number
  files?: string[]
  dependsOn?: string[]
  clearEscalation?: boolean
}

export async function getConductorAgents() {
  // closedSessions is absent from a hub older than the dashboard
  return apiFetch<{
    agents: ConductorWorker[]
    online: number
    sessions: ConductorSession[]
    closedSessions?: ConductorClosedSession[]
  }>('/api/conductor/agents')
}

export async function getConductorTree(id: string) {
  return apiFetch<ConductorTree>(`/api/conductor/${encodeURIComponent(id)}/tree`)
}

export async function reviewConductorTask(id: string, body: ReviewBody) {
  return apiFetch<{ task: ConductorTask }>(`/api/conductor/${encodeURIComponent(id)}/review`, { method: 'POST', body })
}

export async function routeConductorTask(id: string, body: RouteBody) {
  return apiFetch<{ task: ConductorTask }>(`/api/conductor/${encodeURIComponent(id)}/route`, { method: 'POST', body })
}

export async function getConductorTasks(options?: { limit?: number; trees?: number; status?: string; assignedTo?: string }) {
  const params = new URLSearchParams()
  if (options?.limit) params.set('limit', String(options.limit))
  // whole task trees, the most recently active first
  if (options?.trees) params.set('trees', String(options.trees))
  if (options?.status) params.set('status', options.status)
  if (options?.assignedTo) params.set('assigned_to', options.assignedTo)
  const qs = params.toString()
  return apiFetch<{ tasks: ConductorTask[] }>(`/api/conductor${qs ? `?${qs}` : ''}`)
}

// ── Conductor Task Stats ──
export interface ConductorTaskStats {
  [key: string]: number
  pending: number
  active: number
  completed: number
  total: number
}

export async function getConductorTaskStats() {
  return apiFetch<{ stats: ConductorTaskStats; tasks: ConductorTask[] }>('/api/metrics/conductor/tasks')
}

export async function createConductorTask(data: {
  title: string
  description?: string
  assignedTo?: string
  priority?: number
  projectId?: string
  agentId?: string
  apiKeyOwner?: string
  parentTaskId?: string
  dependsOn?: string[]
  metadata?: Record<string, unknown>
}) {
  return apiFetch<{ task: ConductorTask }>('/api/conductor', { method: 'POST', body: data })
}

export async function updateConductorTask(id: string, data: {
  status?: string
  result?: unknown
  context?: Record<string, unknown>
  completedBy?: string
}) {
  return apiFetch<{ task: ConductorTask }>(`/api/conductor/${id}`, { method: 'PUT', body: data })
}

export async function cancelConductorTask(id: string) {
  return apiFetch<{ success: boolean; id: string }>(`/api/conductor/${id}/cancel`, { method: 'POST' })
}

export async function deleteConductorTask(id: string) {
  return apiFetch<{ success: boolean; id: string }>(`/api/conductor/${id}`, { method: 'DELETE' })
}

/** Delete an entire pipeline: cancel pending/active tasks, then delete all (children first, then root) */
export async function deletePipeline(rootTaskId: string, allTasks: ConductorTask[]) {
  // Collect all tasks in this pipeline tree
  const pipelineTaskIds: string[] = []
  function collectChildren(parentId: string) {
    pipelineTaskIds.push(parentId)
    for (const t of allTasks) {
      if (t.parent_task_id === parentId) {
        collectChildren(t.id)
      }
    }
  }
  collectChildren(rootTaskId)

  // Cancel any pending/in_progress tasks first
  const cancellable = allTasks.filter(
    (t) => pipelineTaskIds.includes(t.id) && ['pending', 'assigned', 'accepted', 'in_progress', 'analyzing'].includes(t.status)
  )
  await Promise.allSettled(cancellable.map((t) => cancelConductorTask(t.id)))

  // Delete in reverse order (children first)
  const deleteOrder = pipelineTaskIds.reverse()
  for (const id of deleteOrder) {
    try { await deleteConductorTask(id) } catch { /* ignore already-deleted */ }
  }
}

export async function getConductorTaskById(id: string) {
  const res = await apiFetch<{ task: ConductorTask; subtasks?: ConductorTask[]; logs?: ConductorTaskLog[] }>(`/api/conductor/${id}`)
  return res.task
}

export async function approveConductorStrategy(id: string) {
  return apiFetch<{ task: ConductorTask }>(`/api/conductor/${id}/strategy/approve`, { method: 'POST' })
}

export async function autoAssignTask(taskId: string, requiredCapabilities: string[], preferredPlatform?: string) {
  return apiFetch<{ assigned: boolean; agentId?: string; task?: ConductorTask }>('/api/conductor/auto-assign', {
    method: 'POST',
    body: { taskId, requiredCapabilities, preferredPlatform },
  })
}

export interface ConductorActivity {
  type: string
  agent: string
  message: string
  timestamp: string
  taskId?: string
}

export async function getConductorActivity(limit = 30) {
  return apiFetch<{ activity: ConductorActivity[] }>(`/api/conductor/activity?limit=${limit}`)
}

// ── Conductor Comments ──
export interface ConductorComment {
  id: number
  task_id: string
  finding_id: string | null
  agent_id: string | null
  comment: string
  comment_type: 'comment' | 'agree' | 'disagree' | 'amendment'
  created_at: string
}

export async function getConductorComments(taskId: string) {
  return apiFetch<{ comments: ConductorComment[] }>(`/api/conductor/${taskId}/comments`)
}

export async function submitConductorComment(
  taskId: string,
  comment: string,
  findingId?: string,
  commentType: 'comment' | 'agree' | 'disagree' | 'amendment' = 'comment'
) {
  return apiFetch<{ comment: ConductorComment }>(`/api/conductor/${taskId}/comments`, {
    method: 'POST',
    body: { comment, findingId, commentType },
  })
}

// ── Decision Matrix ──
export interface FindingDecision {
  status: 'approved' | 'rejected'
  reason?: string
  decidedAt: string
}

export async function updateFindingDecision(
  taskId: string,
  findingId: string,
  status: 'approved' | 'rejected',
  reason?: string
) {
  return apiFetch<{ success: boolean; findingId: string; status: string; decisions: Record<string, FindingDecision> }>(
    `/api/conductor/${taskId}/matrix/${findingId}`,
    { method: 'PUT', body: { status, reason } }
  )
}

export async function finalizeConductorTask(taskId: string) {
  return apiFetch<{ task: ConductorTask }>(`/api/conductor/${taskId}/finalize`, { method: 'POST' })
}

// ── Hub Configuration ──
export async function getHubConfig() {
  return apiFetch<Record<string, string>>('/api/settings/hub-config')
}

export async function updateHubConfig(data: { hub_name?: string; hub_description?: string }) {
  return apiFetch<{ success: boolean; updated: Record<string, string> }>('/api/settings/hub-config', {
    method: 'PUT',
    body: data,
  })
}

// ── Notification Preferences ──
export async function getNotificationPreferences() {
  return apiFetch<Record<string, boolean>>('/api/settings/notifications')
}

export async function updateNotificationPreferences(data: Record<string, boolean>) {
  return apiFetch<{ success: boolean; updated: Record<string, boolean> }>('/api/settings/notifications', {
    method: 'PUT',
    body: data,
  })
}

// ── System Info ──
export interface SystemInfo {
  hostname: string
  platform: string
  arch: string
  nodeVersion: string
  uptime: number
  processUptime: number
  memory: {
    total: number
    free: number
    used: number
    percent: number
  }
  cpuCores: number
  loadAvg: number[]
}

export async function getSystemInfo() {
  return apiFetch<SystemInfo>('/api/settings/system-info')
}


export type EfficiencyRow = {
  day:string; ide:string; model:string; kind:string; effort:string
  turns:number; measured:number; tokens:number; cached:number; timed:number; ms:number
  graded:number; passed:number; checks:number; hits:number; stale:number; graph:number; memory:number
}
export function getInsights(projectId:string) {
  return apiFetch<{
    routes?:{workload:string;executor:string;model:string;effort:string|null;samples:number;passed:number;blocked:boolean;medianMs:number|null}[]
    fileRecall?:{files:number;model:string;building:boolean;failed?:boolean;done?:number;total?:number;calls:number;hits:number;fallbacks:number;p95:number|null}
    indexSlots:{active:number;limit:number;waiting:number}; synced:number|null; rows:EfficiencyRow[]; configured:string[]
    live:{inFlight:number; limit:number; waitingQueries:number; waitingBackground:number
      joined:number; batch:number; models:string[]
      lanes:{lane:string;count:number;errors:number;wait:number|null;service:number|null}[]}
    jobs:{branch:string;status:string;progress:number;mem9_status:string|null;mem9_progress:number|null
      created_at:string;started_at:string|null;completed_at:string|null;skipped:boolean
      filesRead:number|null;cachedFiles:number|null;shared:number|null;embedded:number|null;reused:number|null;unchanged:number|null;embedMs:number|null}[]
  }>(`/api/insights?projectId=${encodeURIComponent(projectId)}`)
}
