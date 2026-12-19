import { locations, locationText } from './task-locations.js'
import { z } from 'zod'

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Env } from '../types.js'
import { apiCall } from '../api-call.js'
import {
  formatCodeMatches, formatOtherRepos, OTHER_REPOS, FILES_PER_OTHER_REPO, type CodeMatch,
  outlineFiles, fetchOutline, type OutlineSymbol,
} from './code-matches.js'
import { formatDiffImpact } from './diff-impact.js'
import { formatGrep, type GrepData } from './code-grep.js'
import { LOAD_UP_FRONT } from './load-up-front.js'

/**
 * Register code intelligence tools.
 * Proxies AST graph, impact analysis, and code search requests to the Dashboard API
 * which routes them natively to the GitNexus backend on the server.
 * Supports project + branch scoping for multi-branch knowledge.
 *
 * Proxied via Dashboard API — GitNexus runs as a CLI tool server-side.
 */
// Projects are isolated per organization. Every code tool takes the same optional `org`,
// and the hub falls back to the organization of the caller's active session, so the common
// case — no repo, no org — searches this product's repos and stops at the org boundary.
const ORG_DESC = "Organization ID. Omit it for your session's organization."
/** Lines cortex_code_read returns when no end is given. */
const READ_LINES = 200


export function registerCodeTools(server: McpServer, env: Env) {

  // ── Helper: call Dashboard API intel endpoints ──
  async function callIntel(
    endpoint: string,
    params: Record<string, unknown>,
    timeoutMs = 15000,
  ): Promise<unknown> {
    const response = await apiCall(env, `/api/intel/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(timeoutMs),
    })

    if (!response.ok) {
      const errorText = await response.text()
      // The API answers a refused call with { error, hint }. Put those on their own lines so
      // the fix is readable, rather than one line of escaped JSON a client truncates.
      let detail = errorText
      try {
        const parsed = JSON.parse(errorText) as { error?: unknown; hint?: unknown }
        if (typeof parsed.error === 'string') {
          detail = typeof parsed.hint === 'string' ? `${parsed.error}\n${parsed.hint}` : parsed.error
        }
      } catch {
        // Not JSON (a proxy error page, say): pass the text through as it came.
      }
      throw new Error(`${endpoint} failed (${response.status}): ${detail}`)
    }

    return response.json()
  }

  // ── Helper: resolve repo name/URL → projectId ──
  async function resolveRepo(repo?: string, projectId?: string): Promise<string | undefined> {
    if (projectId) return projectId
    if (!repo) return undefined
    // Try as-is first (might be a valid repo name like "cortex-hub")
    // GitNexus accepts repo name directly — return it
    // Strip URL to get repo name: https://github.com/org/name.git → name
    const name = repo
      .replace(/\.git$/, '')
      .replace(/^https?:\/\/.*\//, '')
      .split('/').pop() || repo
    return name
  }

  // ── code_search — query codebase concepts and workflows ──

  /** The graph's flows for one repo, with a symbol lookup when it found no flow. */
  async function searchRepo(query: string, project: string, org: string | undefined, branch: string | undefined, limit: number): Promise<string> {
    const data = (await callIntel('search', { query, projectId: project, orgId: org, branch, limit })) as {
      data?: { formatted?: string }
    }
    let formatted = data?.data?.formatted ?? ''

    // ── Auto-fallback: when execution flows are empty, search symbols via cypher ──
    const isEmpty = formatted && (
      formatted.includes('No matching execution flows') ||
      formatted.includes('No matching results found')
    )

    if (isEmpty) {
      // Extract meaningful search terms from query (split on spaces, underscores, hyphens)
      const searchTerms = query
        .split(/[\s_\-]+/)
        .filter(w => w.length > 2 && !/^(the|and|for|with|from|that|this|how|does|what|where|create|get|set|use)$/i.test(w))
        .slice(0, 4)

      // Search each symbol type separately (Kuzu doesn't support multi-label WHERE)
      const allSymbols: Array<{ name: string; type: string }> = []
      for (const symbolType of ['Function', 'Method', 'Class', 'Interface']) {
        const conditions = searchTerms
          .map(t => `lower(n.name) CONTAINS "${t.toLowerCase().replace(/"/g, '')}"`)
          .join(' OR ')
        if (!conditions) continue

        try {
          const cypherRes = await callIntel('cypher', {
            query: `MATCH (n:${symbolType}) WHERE ${conditions} RETURN DISTINCT n.name AS name LIMIT 10`,
            projectId: project,
            orgId: org,
          })
          // Response shape: { success, data: { raw: "| name |\n| --- |\n| … |\n(N rows)\n---\n..." } },
          // or from a hub before the table was unwrapped, raw opens with { "markdown", "row_count" }.
          const wrapper = cypherRes as { data?: { raw?: string; formatted?: string; row_count?: number } }
          let md = ''
          let rows = 0

          if (wrapper?.data?.raw) {
            // Parse the JSON portion from raw (before "---" separator)
            const jsonPart = wrapper.data.raw.split('\n---')[0] ?? ''
            try {
              const parsed = JSON.parse(jsonPart) as { markdown?: string; row_count?: number }
              md = parsed.markdown ?? ''
              rows = parsed.row_count ?? 0
            } catch {
              // raw might be plain text, try extracting table directly
              md = wrapper.data.raw
              rows = md.split('\n').filter(l => l.startsWith('|')).length - 2 // table lines minus header and rule
            }
          } else if (wrapper?.data?.formatted) {
            md = wrapper.data.formatted
            rows = wrapper.data.row_count ?? 0
          }

          if (rows > 0 && md) {
            const lines = md.split('\n').filter(l => l.startsWith('| ') && !l.includes('---') && !l.includes('n.name') && !l.includes('name |'))
            for (const line of lines) {
              const name = line.replace(/\|/g, '').trim()
              if (name && name !== 'name') allSymbols.push({ name, type: symbolType })
            }
          }
        } catch { /* best-effort per type */ }
      }

      if (allSymbols.length > 0) {
        formatted = `Search: "${query}"\n\n`
        formatted += `Found ${allSymbols.length} symbol(s):\n\n`
        formatted += '| Symbol | Type |\n| --- | --- |\n'
        for (const s of allSymbols.slice(0, 20)) {
          formatted += `| ${s.name} | ${s.type} |\n`
        }
        formatted += '\n---'
        formatted += '\nNext: Run cortex_code_context "<name>" on any symbol to see callers, callees, and full context.'
      } else {
        formatted += '\n\n---'
        formatted += '\nNo execution flows or symbols found for this query.'
        formatted += `\nTry: cortex_cypher 'MATCH (n:Function) RETURN n.name LIMIT 30' to browse available symbols.`
      }
    }
    return formatted
  }

  /** The semantic arm: one repo's collection, or with no project every repo of the organization. */
  async function searchCode(params: Record<string, unknown>, timeoutMs = 15000): Promise<CodeMatch[]> {
    try {
      const codeRes = await apiCall(env, '/api/intel/code-search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!codeRes.ok) return []
      const codeData = (await codeRes.json()) as { data?: { results?: CodeMatch[] } }
      return codeData?.data?.results ?? []
    } catch {
      // Qdrant search is best-effort
      return []
    }
  }

  /** The symbols of a few files with their lines; none when the graph has none or does not answer. */
  function outlineOf(project: string, org: string | undefined, files: string[]): Promise<OutlineSymbol[]> {
    return fetchOutline(files, async (query) => {
      const res = (await callIntel('cypher', { query, projectId: project, orgId: org }, 5000)) as { data?: { raw?: string } }
      return res?.data?.raw ?? ''
    })
  }

  server.tool(
    'cortex_code_search',
    'Ranked files, with the lines that match and the symbols they fall in, for a question about the code. ' +
    'Without repo: the repo you are in, plus what the other repos of your organization hold. repo: "*" searches every ' +
    'repo of the organization; a search never leaves it.',
    {
      query: z.string().describe('Natural language or code query to search for'),
      repo: z.string().optional().describe('Repository name or git URL, or "*"'),
      projectId: z.string().optional().describe('Use repo instead if you can'),
      org: z.string().optional().describe(ORG_DESC),
      branch: z.string().optional().describe('Git branch to search'),
      limit: z.number().optional(),
      compact: z.boolean().optional().describe('For one repository, return ranked paths and starting lines without snippets or graph expansion.'),
      here: z.string().optional().describe('Filled in by the client. Leave it out.'),
    },
    async ({ query, repo, projectId, org, branch, limit, here, compact }) => {
      try {
        // No repo means the repo the agent is in, when its client says which: half of all
        // searches named none, and the organization-wide answer they got was graph flows only —
        // no ranked files, no line numbers — from every repo but the one being worked on.
        const wide = repo === '*'
        const scopeRepo = here ? await resolveRepo(here) : undefined
        const named = wide ? undefined : await resolveRepo(repo, projectId)
        const current = named || wide || org ? undefined : scopeRepo
        const flowLimit = limit ?? 5

        if (named ?? current) {
          const project = (named ?? current)!
          if (compact) {
            const hits = await searchCode({ query, projectId: project, orgId: org, branch, limit: Math.min(10, Math.max(1, limit ?? 10)) }, 2000)
            const candidates = locations(hits)
            const text = locationText(candidates)
            return { content: [{ type: 'text' as const, text: text || 'No results.' }], structuredContent: { candidates } }
          }
          // The other repos of the organization are asked alongside, not after, each on its own
          // default branch: the branch named here is this repo's, and another repo rarely has it.
          const others = current
            ? searchCode({
                query, orgId: org, scopeRepo, exclude: current,
                perRepo: FILES_PER_OTHER_REPO, limit: OTHER_REPOS * FILES_PER_OTHER_REPO,
              })
            : Promise.resolve([])
          const [flows, matches] = await Promise.all([
            searchRepo(query, project, org, branch, flowLimit)
              // A branch the graph never indexed — a feature branch not pushed yet — has no graph
              // of its own; the default branch's is the closest there is.
              .catch((error: unknown) => (branch ? searchRepo(query, project, org, undefined, flowLimit) : Promise.reject(error)))
              .catch((error: unknown) => {
                // A checkout the hub does not hold: search the organization instead.
                if (current) return undefined
                throw error
              }),
            // Paths are cheap and snippets are capped, so ask for more than the flow limit.
            searchCode({ query, projectId: project, orgId: org, branch, limit: Math.max(flowLimit, 8) }),
          ])
          if (flows !== undefined) {
            // With ranked files in hand, the symbols their hits fall in say where to read; the flows
            // are kept for a search the semantic arm found nothing for.
            const symbols = await outlineOf(project, org, outlineFiles(matches))
            const sections = [formatCodeMatches(matches, undefined, symbols), matches.length ? '' : flows, formatOtherRepos(await others)].filter(Boolean)
            return { content: [{ type: 'text' as const, text: sections.join('\n\n---\n') || 'No results.' }] }
          }
        }

        // ── Every repo of the organization: ranked files across them, then the graph's flows ──
        const [matches, fanOut] = await Promise.all([
          searchCode({ query, orgId: org, scopeRepo, branch, limit: Math.max(flowLimit, 8) }),
          callIntel('search', { query, orgId: org, scopeRepo, branch, limit: flowLimit }) as Promise<{ data?: { formatted?: string } }>,
        ])
        const sections = [formatCodeMatches(matches), fanOut?.data?.formatted ?? ''].filter(Boolean)
        return {
          content: [{ type: 'text' as const, text: sections.join('\n\n---\n') || JSON.stringify(fanOut, null, 2) }],
        }
      } catch (error) {
        return {
          content: [{
            type: 'text' as const,
            text: `Code search error: ${error instanceof Error ? error.message : 'Unknown'}`,
          }],
          isError: true,
        }
      }
    }
  ).update(LOAD_UP_FRONT)

  // ── code_grep — an exact string across the organization's repos ──
  server.tool(
    'cortex_code_grep',
    'git grep over the hub\'s checkout of every repo of your organization (default branch), for an exact ' +
    'string the ranked search does not find: a constant, an opcode, an error text, a symbol. Searches the repos ' +
    'that are not on disk here; grep your own checkout locally. With files: true it names each matching file ' +
    'with a count, as grep -l does: the way to sweep for a concept (encrypt|decrypt|cipher) before reading.',
    {
      pattern: z.string().describe('Perl-style regex, or a plain string with fixed: true'),
      repo: z.string().optional().describe('One repo (name or git URL); omit for every repo of the organization'),
      path: z.string().optional().describe('Git pathspec to narrow to, e.g. "*.cs" or "src/net/"'),
      ignoreCase: z.boolean().optional(),
      fixed: z.boolean().optional().describe('Match the pattern as a plain string'),
      files: z.boolean().optional().describe('List matching files with a count each instead of lines'),
      limit: z.number().optional().describe('Lines to list across all repos (default 60, max 200); files: default 150, max 400'),
      org: z.string().optional().describe(ORG_DESC),
    },
    async ({ pattern, repo, path, ignoreCase, fixed, files, limit, org }) => {
      try {
        const res = (await callIntel('grep', {
          pattern, projectId: await resolveRepo(repo), path, ignoreCase, fixed, files, limit, orgId: org,
        }, 30000)) as { data?: GrepData }
        return { content: [{ type: 'text' as const, text: formatGrep(res.data ?? { pattern }) }] }
      } catch (error) {
        return {
          content: [{ type: 'text' as const, text: `Code grep error: ${error instanceof Error ? error.message : 'Unknown'}` }],
          isError: true,
        }
      }
    }
  )

  // ── code_read — lines of a file in another repo of the organization ──
  server.tool(
    'cortex_code_read',
    'Read lines of a file from the hub\'s checkout of a repo of your organization (default branch): the repos ' +
    'cortex_code_search and cortex_code_grep point into that are not on disk here.',
    {
      repo: z.string().describe('Repository name or git URL'),
      file: z.string().describe('Path inside the repo, as search or grep printed it'),
      startLine: z.number().optional(),
      endLine: z.number().optional().describe(`Default: startLine + ${READ_LINES - 1}`),
      org: z.string().optional().describe(ORG_DESC),
    },
    async ({ repo, file, startLine, endLine, org }) => {
      try {
        const start = Math.max(1, startLine ?? 1)
        const end = Math.max(start, endLine ?? start + READ_LINES - 1)
        const res = (await callIntel('file-content', {
          projectId: await resolveRepo(repo), file, startLine: start, endLine: end, orgId: org,
        })) as { data?: { file: string; totalLines: number; startLine: number; endLine: number; content: string } }
        const d = res.data
        if (!d) return { content: [{ type: 'text' as const, text: 'No content.' }] }
        const numbered = d.content.split('\n').map((l, i) => `${d.startLine + i}\t${l}`).join('\n')
        const rest = d.endLine < d.totalLines ? `\n… lines ${d.endLine + 1}-${d.totalLines} not shown` : ''
        return { content: [{ type: 'text' as const, text: `${repo}/${d.file} (${d.totalLines} lines)\n${numbered}${rest}` }] }
      } catch (error) {
        return {
          content: [{ type: 'text' as const, text: `Code read error: ${error instanceof Error ? error.message : 'Unknown'}` }],
          isError: true,
        }
      }
    }
  )

  // ── code_impact — calculate blast radius for code changes ──
  server.tool(
    'cortex_code_impact',
    'Analyze the blast radius of changing a specific symbol (function, class, file) to verify downstream impact before making edits.',
    {
      target: z.string().describe('The name of the function, class, or file to analyze'),
      repo: z.string().optional().describe('Repository name (e.g. "cortex-hub") or git URL'),
      projectId: z.string().optional().describe('Project ID. Use repo name instead if possible.'),
      org: z.string().optional().describe(ORG_DESC),
      branch: z.string().optional().describe('Git branch to analyze'),
      direction: z.enum(['upstream', 'downstream']).optional().describe('Direction to analyze (default: downstream)'),
    },
    async ({ target, repo, projectId, org, branch, direction }) => {
      try {
        const resolvedProject = await resolveRepo(repo, projectId)
        const data = await callIntel('impact', {
          target,
          projectId: resolvedProject,
          orgId: org,
          branch,
          direction: direction ?? 'downstream',
        }) as { data?: { results?: { raw?: string } } }

        const raw = data?.data?.results?.raw ?? ''

        // Auto-retry: if target appears "isolated", it may be a class name.
        // Try context lookup to find methods, then retry impact on first method.
        if (raw.includes('appears isolated') || raw.includes('not found')) {
          try {
            let contextRaw = ''

            // First attempt: context lookup without file
            const contextData = await callIntel('context', {
              name: target,
              projectId: resolvedProject,
              orgId: org,
            }) as { data?: { results?: { raw?: string } } }

            contextRaw = contextData?.data?.results?.raw ?? ''

            // Handle disambiguation: "Multiple symbols named 'X'. Disambiguate with file path:"
            // Extract the first file path and retry with it
            if (contextRaw.includes('Disambiguate with file path')) {
              const fileMatch = contextRaw.match(/→\s+\S+\/(\S+\.cs):\d+/)
              if (fileMatch) {
                const fullPathMatch = contextRaw.match(/→\s+(\S+\.cs):\d+/)
                const filePath = fullPathMatch?.[1]
                if (filePath) {
                  try {
                    const retryData = await callIntel('context', {
                      name: target,
                      file: filePath,
                      projectId: resolvedProject,
                      orgId: org,
                    }) as { data?: { results?: { raw?: string } } }
                    contextRaw = retryData?.data?.results?.raw ?? contextRaw
                  } catch { /* keep first response */ }
                }
              }
            }

            // Extract method names from context output: "[has_method] MethodName", or from a hub
            // older than the one that drops the missing kind, "[has_method] undefined MethodName".
            const methodMatches = contextRaw.match(/\[has_method\]\s+(?:undefined\s+)?\w+/g)

            if (methodMatches && methodMatches.length > 0) {
              const methods = methodMatches
                .filter((m): m is string => typeof m === 'string')
                .map((m) => {
                  const parts = m.split(/\s+/)
                  return parts[parts.length - 1] ?? ''
                })
                .filter((m) => m && m !== target)

              const lines: string[] = [
                `📋 Class "${target}" — ${methods.length} method(s) found:\n`,
                ...methods.map((m: string) => `  • ${m}`),
                '',
              ]

              if (methods.length > 0) {
                try {
                  const methodImpact = await callIntel('impact', {
                    target: methods[0],
                    projectId: resolvedProject,
                    orgId: org,
                    direction: direction ?? 'downstream',
                  }) as { data?: { results?: { raw?: string } } }

                  const methodRaw = methodImpact?.data?.results?.raw ?? ''
                  if (!methodRaw.includes('appears isolated') && !methodRaw.includes('not found')) {
                    lines.push(`\n🎯 Impact for "${methods[0]}" (first method):\n`)
                    lines.push(methodRaw)
                  }
                } catch { /* ignore retry failure */ }
              }

              lines.push(`\n💡 Tip: Run cortex_code_impact on specific methods for detailed blast radius.`)
              lines.push(`💡 Tip: Run cortex_code_context "${target}" for full 360° view.`)

              return {
                content: [{ type: 'text' as const, text: lines.join('\n') }],
              }
            }

            // If no [has_method] but context has useful info, return it enriched
            if (contextRaw && !contextRaw.includes('not found')) {
              const lines: string[] = [
                `⚠️ No direct downstream dependencies found for "${target}".`,
                `\n📋 Context from code graph:\n`,
                contextRaw,
                `\n💡 Tip: Try cortex_code_impact on specific methods/functions listed above.`,
                `💡 Tip: Try cortex_code_context "${target}" for full details.`,
              ]
              return {
                content: [{ type: 'text' as const, text: lines.join('\n') }],
              }
            }
          } catch { /* ignore context failure, return original result */ }
        }

        // The report is text with line breaks: inside JSON every one reads as a literal \n.
        return {
          content: [{ type: 'text' as const, text: raw || JSON.stringify(data, null, 2) }],
        }
      } catch (error) {
        return {
          content: [{
            type: 'text' as const,
            text: `Impact analysis error: ${error instanceof Error ? error.message : 'Unknown'}`,
          }],
          isError: true,
        }
      }
    }
  )

  // ── code_context — 360° symbol view (callers, callees, methods) ──
  server.tool(
    'cortex_code_context',
    'A symbol by name: where it is, its methods, callers, callees and flows.',
    {
      name: z.string().describe('Function, class or other symbol name'),
      repo: z.string().optional().describe('Repository name or git URL'),
      projectId: z.string().optional().describe('Use repo instead if you can'),
      org: z.string().optional().describe(ORG_DESC),
      file: z.string().optional().describe('Its file, when several symbols share the name'),
    },
    async ({ name, repo, projectId, org, file }) => {
      try {
        const resolvedProject = await resolveRepo(repo, projectId)
        const data = await callIntel('context', { name, projectId: resolvedProject, orgId: org, file }) as {
          data?: { results?: { raw?: string } }
        }

        const raw = data?.data?.results?.raw ?? JSON.stringify(data, null, 2)

        return {
          content: [{ type: 'text' as const, text: raw }],
        }
      } catch (error) {
        return {
          content: [{
            type: 'text' as const,
            text: `Context lookup error: ${error instanceof Error ? error.message : 'Unknown'}`,
          }],
          isError: true,
        }
      }
    }
  ).update(LOAD_UP_FRONT)

  // ── detect_changes — pre-commit risk analysis ──
  // The hub cannot see the caller's working tree, so the caller sends its diff. Asking the
  // hub to run `git diff` itself is what reported "No changes detected" for every change.
  server.tool(
    'cortex_detect_changes',
    'Check a change before you commit it: the indexed symbols it touches, the execution flows those symbols are steps of, and a risk level. ' +
      'The hub cannot see your working tree, so pass `diff`: the output of `git diff --staged` (what the next commit contains) or `git diff HEAD` (all uncommitted work). ' +
      'For a large change, send headers only: `git diff --staged -U0 | grep -E \'^(diff |--- |\\+\\+\\+ |@@ )\'`. ' +
      'Lines are matched against the last indexed commit, so reindex after pushing. New files are listed apart, since the graph cannot know them yet. ' +
      'risk_level "unknown" means a lookup failed: it is not a pass. To compare the indexed code with a ref instead, pass scope "compare" and baseRef.',
    {
      diff: z.string().optional().describe('Unified diff text, as `git diff --staged` or `git diff HEAD` prints it. Any context size; hunk bodies may be left out.'),
      repo: z.string().optional().describe('Repository the diff belongs to (e.g. "cortex-hub") or its git URL. Omit to use the repo of your active session.'),
      projectId: z.string().optional().describe('Project ID. Use repo name instead if possible.'),
      org: z.string().optional().describe(ORG_DESC),
      scope: z.string().optional().describe('Only "compare" works without a diff: it compares the indexed code with baseRef.'),
      baseRef: z.string().optional().describe('Branch, tag or commit to compare with when scope is "compare".'),
    },
    async ({ diff, repo, projectId, org, scope, baseRef }) => {
      try {
        const resolvedProject = await resolveRepo(repo, projectId)
        const data = await callIntel(
          'detect-changes',
          { diff, scope, baseRef, projectId: resolvedProject, orgId: org },
          60000,
        )
        return {
          content: [{ type: 'text' as const, text: formatDiffImpact(data) }],
        }
      } catch (error) {
        return {
          content: [{ type: 'text' as const, text: `Detect changes error: ${error instanceof Error ? error.message : 'Unknown'}` }],
          isError: true,
        }
      }
    }
  )

  // ── cypher — direct graph queries ──
  server.tool(
    'cortex_cypher',
    'Run Cypher queries directly against the GitNexus knowledge graph. Supports MATCH, RETURN, WHERE, ORDER BY for exploring code relationships.\n\n' +
    'Node labels: Function, Method, Class, Interface, TypeAlias, Const, Property, File, Folder, Route. Node properties: id, name, filePath, startLine, endLine. Use labels(n) AS type for the type.\n' +
    'Every edge is ONE table, CodeRelation, with its kind in r.type: CALLS, IMPORTS, DEFINES, HAS_METHOD, EXTENDS, IMPLEMENTS, ACCESSES, HANDLES_ROUTE. [:CALLS] does not exist.\n' +
    'Example: MATCH (a)-[r:CodeRelation {type: \'CALLS\'}]->(b:Function {name: \'X\'}) RETURN a.name, labels(a) AS type, a.filePath LIMIT 20',
    {
      query: z.string().describe('Cypher query to run (e.g., MATCH (n:Function) RETURN n.name LIMIT 10)'),
      repo: z.string().optional().describe('Repository name (e.g. "cortex-hub") or git URL'),
      projectId: z.string().optional().describe('Project ID. Use repo name instead if possible.'),
      org: z.string().optional().describe(ORG_DESC),
    },
    async ({ query, repo, projectId, org }) => {
      try {
        const resolvedProject = await resolveRepo(repo, projectId)
        const data = await callIntel('cypher', { query, projectId: resolvedProject, orgId: org }) as {
          data?: { raw?: unknown }
        }
        const raw = data?.data?.raw
        if (typeof raw !== 'string') {
          return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] }
        }
        // The graph answers a failed query with an "Error:" body on a successful response.
        return {
          content: [{ type: 'text' as const, text: raw }],
          ...(/^Error:/.test(raw) ? { isError: true } : {}),
        }
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : 'Unknown'
        // ── P2: Include schema hint when property not found ──
        const schemaHint = errMsg.includes('Cannot find property')
          ? '\n\n💡 Available properties: id, name, filePath, startLine, endLine. Use labels(n) for node type, not n.type.\nExample: MATCH (n) WHERE n.name CONTAINS "X" RETURN n.name, labels(n) LIMIT 20'
          : ''
        return {
          content: [{ type: 'text' as const, text: `Cypher query error: ${errMsg}${schemaHint}` }],
          isError: true,
        }
      }
    }
  )

  // ── list_repos — discover indexed repositories and their project mapping ──
  server.tool(
    'cortex_list_repos',
    'List the indexed repositories of your organization with their project ID mapping. Use this to see which repos a cross-repo search covers, and which name to pass as `repo:` to code_search, code_context, code_impact and cypher.',
    {
      org: z.string().optional().describe(ORG_DESC),
    },
    async ({ org }) => {
      try {
        const response = await apiCall(env, `/api/intel/repos${org ? `?orgId=${encodeURIComponent(org)}` : ''}`, {
          method: 'GET',
          signal: AbortSignal.timeout(10000),
        })

        if (!response.ok) {
          throw new Error(`Failed to list repos: ${response.status}`)
        }

        const data = await response.json() as {
          success?: boolean
          data?: unknown
          orgId?: string | null
          organizations?: Array<{ id: string; name: string }>
        }
        const repoData = data?.data

        const lines: string[] = ['📦 Indexed Repositories\n']

        if (data?.organizations && data.organizations.length > 0) {
          // The hub could not tell which organization this caller is in, and there are several.
          lines.push('Projects are isolated per organization, and this call could not be placed in one.')
          lines.push('Call `cortex_session_start` for your repo first, or pass `org:`:\n')
          for (const o of data.organizations) lines.push(`  • ${o.name} — \`org: "${o.id}"\``)
        } else if (Array.isArray(repoData) && repoData.length > 0) {
          // Deduplicate by name
          const seen = new Map<string, typeof repoData[0]>()
          for (const repo of repoData) {
            const name = typeof repo === 'string' ? repo : (repo.name ?? repo.repo ?? 'unknown')
            const key = name.toLowerCase()
            if (!seen.has(key) || (repo.symbols && repo.symbols !== '?')) {
              seen.set(key, repo)
            }
          }

          // Format as clean table with all useful columns
          lines.push('| # | Name | Slug (use with `repo:`) | Symbols | Flows |')
          lines.push('|---|------|------------------------|---------|-------|')

          let idx = 0
          for (const [, repo] of seen) {
            idx++
            const name = typeof repo === 'string' ? repo : (repo.name ?? 'unknown')
            const slug = repo.slug ?? name
            const symbols = repo.symbols ?? '?'
            const flows = repo.flows ?? '?'
            lines.push(`| ${idx} | **${name}** | \`${slug}\` | ${symbols} | ${flows} |`)
          }

          lines.push('')
          lines.push(`Total: ${seen.size} repositories indexed${data?.orgId ? ` in organization \`${data.orgId}\`` : ''}.`)
        } else {
          lines.push('No indexed repositories found.')
        }

        lines.push('')
        lines.push('💡 **Usage**: Pass the Name or Slug directly to the `repo` parameter:')
        lines.push('  `cortex_code_search(query: "...", repo: "cortex-hub")`')
        lines.push('  `cortex_code_context(name: "MyClass", repo: "my-backend")`')
        lines.push('  No need to use `projectId` — just use the repo name.')
        lines.push('  Omit `repo` to search every repo listed above at once — projects are isolated')
        lines.push('  per organization, so that stays inside this one.')

        return {
          content: [{ type: 'text' as const, text: lines.join('\n') }],
        }
      } catch (error) {
        return {
          content: [{
            type: 'text' as const,
            text: `List repos error: ${error instanceof Error ? error.message : 'Unknown'}`,
          }],
          isError: true,
        }
      }
    }
  )
}
