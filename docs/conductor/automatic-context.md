# Automatic task context and patch review

Conductor supplies a shortlist before starting the engine. A worker can compare a Git patch with that shortlist even if the engine never calls MCP. This measures path overlap. It cannot prove the model read a file or fixed the issue.

## Choose the scope

For a change that needs an explicit check, pass this payload to `cortex_task_create` with your project's ID. A tree work item also accepts `context` and `files`.

```json
{
  "projectId": "<project id>",
  "title": "Correct the login expiry calculation",
  "files": ["src/login.ts", "test/login.test.ts"],
  "context": { "contextPolicy": "required" }
}
```

- Supply exact repo-relative files when known. They take priority, include planned new files, and avoid a search. They retain Conductor's existing lock semantics. Search predictions never acquire file locks.
- Without files, a caller with code search permission and a project ID gets up to ten distinct paths with optional starting lines. MCP task creation saves only these locations under `context.cortexLocations`. They travel with the task to custom workers too. MCP pickup can read or fetch the shortlist. A task-only key cannot trigger a new code search. Only put context on tasks whose recipients may see it.
- The TypeScript worker uses the registered project to reuse locations or perform a compact search on the base branch. It checks predicted paths against Git HEAD and removes stale paths. A line number can still be stale. Verify the relevant lines before editing. Recreate a task if its goal or source revision changes substantially.
- The compact lookup sends at most 480 characters of title and description to the project's configured search service. Keep credentials out of tasks. It skips snippets and graph expansion. Other MCP clients can request the same format with `cortex_code_search({projectId, query, compact: true})`. It applies to a single repository. A worker waits at most 2.5 seconds for its search. Task creation has a separate 2.5 second budget.
- The common runner handles Claude Code, Codex, Gemini and agy. A custom worker must consume task context itself. An unrelated standalone CLI session receives nothing.

## Enforcement

| Policy | Missing or oversized context | Git evidence | Hub |
|---|---|---|---|
| Default | Continue with the original prompt | If a scope was delivered, zero overlap or unverifiable diff requests review. Partial overlap is reported. | Existing task review rules apply. |
| Worker environment `CORTEX_CONTEXT=required` | Request review before starting the engine | Missing match, any extra path, or allowed empty result requests review. | The worker sends its verdict. |
| Task `context.contextPolicy=required` | Same checks on the updated worker | Same strict checks | The Hub requires a review decision even if a custom worker reports success. |
| `off` on the task or worker | Skip the respective automatic lookup | Existing explicit files stay in the prompt. | A required policy takes priority. |

The Hub persists the review flag at creation for required work. Normal failed tests remain failures. The review gate controls task completion and dependent work. It does not sandbox shell access or block the existing task branch push and PR workflow. Reviewers should inspect the attached commit and tests before approval. The diff covers the entire task branch against its merge base, including earlier attempts. Renames count both paths.

## Verification

Build and run the repository checks with Node 24. Run the opt-in worker Hub suite against a disposable database as described in `apps/conductor-worker/src/e2e/hub.e2e.test.ts`. Give that test key the `cortex.code.search` permission to exercise the lookup. With no embedding provider this exercises fallback. The HTTP tests use a controlled matching search response.

### Retrieval measurement, 2026-12-19

Replayed the 15 questions in `benchmarks/gold_code_search.ts` against the Cortex Hub index, with limit 10. For each response we compared the full MCP text to a worker brief built from its same ranked paths and first line numbers. Git checkout 918e04e. Token count from the local Unbound 1.4 8-bit Splash messages counter, subtracting each question alone. Both arms contained the expected path for 14 of 15 questions. Both missed the embedding gateway routing file.

| Input added across 15 questions | Tokens |
|---|---:|
| Full search answers | 18,774 |
| Verified worker briefs | 1,556 |

This replay isolates formatting and filtering. It does not measure end-to-end spending or accuracy. A task previously doing no search may use more tokens. For rollout, compare completed tasks on the same revisions, including follow-up reads, cache writes, retries and review costs across all agents.
