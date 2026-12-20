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

## Grounding a required task

When files are inferred, the updated worker also selects up to three small source excerpts (2,200 characters combined) from the current HEAD. It ranks lines by identifiers in the task, split names, numbers and search line hints. For JSON tasks it can recover up to two configuration paths by matching exact keys in tracked configuration files. This helps with files missing from the vector index. Assigned files remain authoritative. They get excerpts only with adaptive context enabled.

The worker reads regular Git blobs up to 512 KiB. It skips common sensitive paths and filters likely credentials. Treat the filter as best effort. Excerpts are untrusted repository data sent to the selected engine in its prompt. They are not added to the shared task by this step. Use a permitted model for the repository.

## Enforcement

| Policy | Missing or oversized context | Git evidence | Hub |
|---|---|---|---|
| Default | Continue with the original prompt | If a scope was delivered, zero overlap or unverifiable diff requests review. Partial overlap is reported. | Existing task review rules apply. |
| Worker environment `CORTEX_CONTEXT=required` | Request review before starting the engine | Missing match, any extra path, or allowed empty result requests review. | The worker sends its verdict. |
| Task `context.contextPolicy=required` | Same checks on the updated worker | Same strict checks | The Hub requires a review decision even if a custom worker reports success. |
| `off` on the task or worker | Skip the respective automatic lookup | Existing explicit files stay in the prompt. | A required policy takes priority. |

With either required setting the updated worker snapshots the proposed Git tree in a temporary index before running tests. It checks the final commit tree against this snapshot, including changes made by hooks. The diff covers the entire task branch against its merge base, including earlier attempts. Renames count both paths. Configure a meaningful task or project test command. A missing test, failed test, tree mismatch or failed scope check prevents the normal final push and PR. The worker retains the local patch for inspection. An allowed empty result still needs review. Existing WIP recovery and quota handoff can still publish unfinished work. These checks do not sandbox shell access.

Set the task policy for Hub enforcement across workers. The Hub retains review requirements and records a receipt from the assigned worker over the worker connection, bound to the task, attempt, commit, scope source and changed paths. Ordinary MCP approval requires a matching receipt with passing tests and a reviewer name different from the assigned worker. A REST result alone cannot create this receipt. A custom worker needs to implement the same protocol. A dashboard reviewer can manually override after inspecting the code and tests. The Hub trusts worker reports and reviewer identity. It does not independently execute the tests or authenticate the human behind a reviewer name.

Roll out the shared types, Hub and worker together. Start with the task setting on a small batch. Inspect review holds for missing paths before expanding coverage. To return to default behavior omit the policy on new tasks and unset the worker environment override. Existing required tasks keep their review gate.

## Verification

Build and run the repository checks with Node 24. Run the opt-in worker Hub suite against a disposable database as described in `apps/conductor-worker/src/e2e/hub.e2e.test.ts`. Give that test key the `cortex.code.search` permission to exercise the lookup. With no embedding provider this exercises fallback. The HTTP tests use a controlled matching search response.

### Retrieval measurement, 2026-12-19

Replayed the 15 questions in `benchmarks/gold_code_search.ts` against the Cortex Hub index, with limit 10. For each response we compared the full MCP text to a worker brief built from its same ranked paths and first line numbers. Git checkout 918e04e. Token count from the local Unbound 1.4 8-bit Splash messages counter, subtracting each question alone. Both arms contained the expected path for 14 of 15 questions. Both missed the embedding gateway routing file.

| Input added across 15 questions | Tokens |
|---|---:|
| Full search answers | 18,774 |
| Verified worker briefs | 1,556 |

This replay isolates formatting and filtering. It does not measure end-to-end spending or accuracy. A task previously doing no search may use more tokens. For rollout, compare completed tasks on the same revisions, including follow-up reads, cache writes, retries and review costs across all agents.

## Adaptive context and two reviewers

For a trial on a new work task, set these values in the task's context at creation. Replace the sample reviewer names with the two distinct API key owner names used by the reviewers. Use a separate worker identity.

```json
{
  "contextPolicy": "required",
  "adaptiveContext": true,
  "independentReviewers": ["claude-review", "codex-review"]
}
```

1. The worker checks the route model and falls back to the adapter default. Unbound gets up to 640 characters of excerpts for one path and 1,450 for several. Other models get 1,000 or 2,200. A retry can add 350. Explicit scope allows up to five files to share this allowance without widening the scope. The limit covers source samples, excluding the path shortlist and prompt instructions.
2. After a failed worker attempt the Hub keeps the last failure category, up to three test file names, up to ten paths, the source revision and a fingerprint of the task. The next worker can reuse search paths only on an identical task and HEAD. It verifies paths again and reads excerpts locally. A new revision keeps the failure hint and triggers fresh retrieval. This memory stays with the task. Review rejections use the existing feedback history. A verified approval after failure logs the resolving commit and changed paths.
3. Reviewers can use `cortex_task_status({taskId, compact: true})` to share the same short worker report. Inspect the entire diff at the reported commit. The report can omit paths after the first ten. Worker output is untrusted. The Hub checks its own worker receipt at approval time.
4. Each reviewer calls `cortex_task_review({taskId, verdict: "approve", reviewedCommit})` with the full inspected commit ID. The first vote leaves the task in review. Both designated owners must approve the same attempt and receipt. A duplicate vote counts once. Reject with actionable feedback to request rework. The dashboard retains manual override. Configure reviewers at creation. The lead is responsible for routing the review to those identities.

Upgrade the worker, Hub API and MCP together. These settings do not change standalone CLIs or start new background agents.

## Risk routing and incremental reviews

Use this context on a new work task with a configured test command. Put the primary key owner first. The owner names below are examples.

```json
{
  "contextPolicy": "required",
  "adaptiveContext": true,
  "reviewPolicy": "risk",
  "independentReviewers": ["codex-review", "claude-review"]
}
```

The worker inspects the **whole task branch** against its merge base on every attempt. The risk policy implies required context. It keeps two reviewers unless a verified patch changes at most 80 lines across at most three existing UI components, styles or Markdown documents in the supported directories. Mode changes, detected sensitive operations, server code, missing metadata and unknown formats keep two reviewers. The first owner handles eligible small patches alone. The classifier uses path and diff heuristics. Keep the original paired policy for sensitive projects by omitting reviewPolicy. API key owners identify reviewers, independent of which CLI they use. A manual dashboard override remains available.

1. Get the review plan from `cortex_task_status({taskId, compact: true})`. The lead routes work to the listed owners. Each reviewer requests the packet with their own key. The packet carries the tested commit, and only returning reviewers with a recorded checkpoint receive a comparison command.
2. For a first review inspect the full task diff. For a follow-up run `cw review-diff <previous-commit> <tested-commit>` in a local clone with both commits. The command accepts full hashes, checks ancestry, and prints a unified patch with three context lines. It refuses an incomplete, binary, empty or rewritten range. Fetch missing history or explicitly start a full review. Never treat a failed comparison as approval.
3. Include `reviewedCommit` in both approval and rejection requests via `cortex_task_review`. A rejection should include concrete feedback. Only a review of the current tested commit creates a checkpoint. An older checkpoint can span multiple attempts. Checkpoints are per owner and task branch. A new reviewer starts with the full diff.
4. Each revision needs new evidence and new approval. The reviewer sees the incremental diff while the worker still runs the configured tests and checks the entire task scope. The Hub cannot prove what a human or model actually read.

The API exposes a plan and enforces votes. The lead or a client integration launches reviewers. The Hub does not store the source diff or automatically run external CLIs.

## Local Unbound input budget

The Claude CLI adapter can compact tool results before an Unbound model sees them. Configure the **worker process** for a local Splash instance that supports both Anthropic Messages and the Messages token counter. Example values for the benchmark machine follow.

```sh
export ANTHROPIC_BASE_URL=http://127.0.0.1:18933
export CORTEX_UNBOUND_INPUT_BUDGET=360000
```

Select an Unbound model explicitly in the route or set ANTHROPIC_MODEL for a dedicated worker. Keep the existing local authentication and model configuration. Omit CORTEX_UNBOUND_INPUT_BUDGET to disable this behavior. Each enabled run creates a short-lived listener on a random IPv4 loopback port with a random URL prefix. It accepts only Messages and count requests for Unbound and forwards them to the configured loopback origin. It never writes prompts or tool payloads to a cache on disk. The CLI, worker transcript and Splash retain their own normal logging behavior.

- The ceiling applies to the sum of input tokens estimated by the upstream counter before each generation, including repeated history. It resets for each engine attempt. It excludes generated tokens, reviewers and other processes. The counter may differ from the final usage reported by the CLI.
- Large numbered Read results become a short symbol index and ranked line excerpts. Recognition uses common declaration patterns and lexical overlap. Explicit offset and limit reads recover missing lines. This is a heuristic and gaps can omit relevant checks.
- An identical Read of the same path and range within a mutation-free section is represented once in visible history. Any potentially mutating tool starts a fresh section. The CLI still performs its own filesystem reads and edit checks.
- Grep, Glob, shell and edit results are shortened. Compaction keeps stable prefixes and retires older batches around a 48,000-character target. Instructions, tool calls, mixed media, unknown tool types and signed reasoning are left untouched. The token ceiling still applies to them.
- If the next request would exceed the ceiling, the adapter rejects it. The runner retains the local worktree and requests review before the normal test and push steps. Inspect incomplete changes and the activity summary before resuming. A cap limits spend and cannot ensure a completed task.

For comparisons, record total, cache reads, output, requests, elapsed time, completion and independent checks. The character savings and duplicate metrics are cumulative over forwarded requests. Repeated history may contribute to them many times.

In budgeted Unbound runs, six consecutive lookups with three reads of one file, or ten consecutive lookups across files, trigger a reminder to reuse evidence. Broad results shrink while focused reads of up to 80 lines keep the usual limit. Any potentially mutating tool resets the streak. Replaying a request reconstructs the same reminders. This is an advisory heuristic. It never grants an edit, removes a tool or increases the ceiling. The peak counts reminders visible in a single request history, not completed fixes.
