# Cortex Efficiency

A local hook plugin for Codex and Claude Code on macOS and Linux. Requires Python 3.11+, Git and Node 20+ for Hub search. Install the bundled marketplace in each CLI from the repo root if the marketplace is not already registered.

```sh
codex plugin marketplace add "$PWD"
codex plugin add cortex-efficiency@cortex-hub
claude plugin marketplace add "$PWD"
claude plugin install cortex-efficiency@cortex-hub
```

Review the four commands in Codex with /hooks and trust the ones you want enabled. Start a new session in each client. Older clients may not support plugin hooks. Confirm delivery using the report after a completed prompt.

Create a private ~/.cortex/efficiency/projects.json with one entry per trusted checkout. Use absolute Git roots. No matching root means no measurement or remote lookup.

```json
[{"root":"/absolute/project","id":"your-project-id","url":"https://your-hub.example/mcp","guard":true}]
```

Omit url for local only. The optional HTTPS URL must already be in the user's cortex-hub MCP args in ~/.codex/config.toml with a Bearer authorization header. No key is stored in the plugin or project. A lookup sends the project ID and up to 18 normalized prompt words that also occur in tracked filenames. These words may be sensitive. The query uses Latin letters and digits, so natural-language requests without matching file terms can miss. Claude projects with an existing .claude/hooks/prompt-start.sh use only the local shortlist here to avoid a duplicate remote query. Existing hooks run independently.

The initial list combines explicit filename matches, compact Hub results and local filename matches. Candidates must exist locally and be tracked. The plugin offers up to five paths. A file that was both read and edited in recent turns may advance at most two positions within its priority group. Only the last 30 completed turns in this checkout contribute. No new files enter the shortlist through history. Overlap does not establish correctness, causation or intent.

With guard enabled, an observed Edit, Write, MultiEdit, NotebookEdit or apply_patch can be denied if candidates were supplied but no suggested file was read. A completed Cortex search or a search and a read also unlock the gate for unrelated suggestions. The guard depends on trusted, functioning hooks, matching workspace and session, recognizable tool data and a recent prompt. Generic shell writes, unrecognized tools, failures, missing candidates or disabled hooks can escape it. Never use this as a security boundary. Set guard to false to measure only.

Run from the plugin directory with Python 3.11+.

```sh
python3 -B -m unittest -v
python3 -B dashboard.py --html
```

The report at ~/.cortex/efficiency/report.html is an offline snapshot. The Stop hook starts a local rebuild and you can also schedule the same command daily. Reopen or reload the file after updates. The dashboard reads all completed rows, while the in-prompt history is bounded to the latest 2 MB. Keep the data directory private. The report only embeds summary records, project names, fact titles and source references. The local ledger keeps hashed file overlap, not raw requests, replies or tool results. An interrupted session may leave pending state with file names.

## Project continuity

Projects must have distinct IDs and display names. A project can set worktrees to true to match linked Git worktrees using the registered common Git directory. The project ledger is shared by those worktrees. A different clone needs its own registration. Never reuse a project ID for unrelated sources.

For a verified lesson, save a scoped cortex_knowledge_store note with projectId, a descriptive title, short content and an array of tracked relative files. The hook recognizes successful knowledge-store events with a returned kdoc ID, matching project and clean files. It indexes a local copy linked to the source commit. Other agents can retrieve the same note through the Hub. Only observed tool calls contribute to these counters. The local cache is not a replica of the Hub. Manual updates, deletions, off-machine writes and branch changes may need reconciliation. Do not put secrets in notes. A private seed can be imported with python3 -B continuity.py from ~/.cortex/efficiency/seed.json. Each record contains project, topic, title, ref, sha, files, body, author and id. Use a verified Git source and a Hub document ID. The local copy is in project-*/facts.jsonl. Its latest record for a given ID replaces older records. A record with the same project, id and retired set to true prevents local reuse.

A matching topic or suggested path can return up to three notes. Source blob changes, unavailable sources and dirty files on HEAD suppress the text. Remote references mean the local tracking ref at the last fetch. The hook never fetches Git updates or authorizes deployment. Retrieval checks use fixed questions against current facts and are separate from live user outcomes. The local graph links topic, evidence, file, agent and turn. It does not retrain a model or write generated edges into the server's source-code graph. Files read and edited together can return as suggestions after two observations or one positively graded observation within the last 100 turns. Failed grades lower the score. Explicit file names take priority.

## Evaluation

Use [plan], [routine], [code], [review], [test], [research] or [other] in a request to label the work. Heuristic labels never qualify a model for routing on their own. The CLI can label existing live turns.

```sh
python3 -B dashboard.py --list
python3 -B dashboard.py --rate ID pass --kind routine
python3 -B dashboard.py --feedback ID used
```

Rate supports pass, fail and unknown. Feedback supports used, asked, repeat, miss and unknown. Latest feedback wins. Negative feedback on a single recalled note adds a revalidation warning next time. A mention or a read is only an observation. The display does not infer success from tool exit or missing feedback. Model recommendations are advisory. The Wilson threshold and minimum sample sizes are heuristics, not significance tests. Wall time includes tools. Estimated output per second is not GPU speed. Transcript formats may change, and missing measurements remain unknown.

Optional adapters include antigravity.py for Antigravity PreInvocation and Stop events and telemetry.unbound for the local worker. Antigravity records model and elapsed time without assuming token usage. The worker must explicitly pass measured usage and invoke continuity.worker for recall. The historical importer benchmark.py accepts the corresponding local experiment directory only. Benchmark records never enter the live ledger or recommendations.

### Dashboard sync

Optional. Set `"sync": true` per trusted entry in the local projects.json and run
`python3 -B sync.py` periodically with Node on PATH. Requires the same HTTPS MCP URL
as Codex and quality reporting permission. The device replaces its own 90-day snapshot
(up to 1,500 daily groups) using a random installation ID. Sends daily agent, model,
effort and task labels with counters only. Disable sync by removing the flag. Stored
snapshots remain until replaced or the project is deleted. No historical turns are
inferred from benchmarks. Live provider statistics reset on dashboard API restart.

### Operations preflight

For each project, publish an approved, non-secret access runbook with the exact
tag `ops-preflight`. Cortex returns the newest active reference as `project_note`
on session start, and includes its ID on infrastructure assignments and resumes.
Fetch by ID and verify the host, service, version and authorization before acting.
A note supplies evidence only. It cannot grant access. Retire obsolete references.

For IDEs with the plugin, add `"ops_reference": "kdoc-xxxxxxxx"` to the matching
local project using its real document ID. With guard enabled, a recognized
connection failure at Stop prompts one review when the matching lookup was not
observed. This requires a client that supplies the final response and supports
Stop decisions. The fallback never loops, runs remote commands, or saves answers.
