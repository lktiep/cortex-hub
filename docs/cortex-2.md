# Cortex 2.0 operations

## Indexing

Use one API writer per project. Git pushes to the same branch join pending work for 500 ms by default (INDEX_PUSH_WINDOW_MS). Clean Git blob manifests live in memory. A restart or checkout with attributes can require another scan. The graph extractor still scans the checkout.

Qdrant points can now belong to several branches. Existing scalar branch fields are valid. Ordinary reindexing migrates them incrementally. Snapshot collections before upgrading. For rollback, pause indexing and retention, restore pre-upgrade snapshots or rebuild collections in isolation before enabling a 1.x writer. Older writers can remove points shared by other branches.

## Optional file search

Run docker compose --profile semantic up -d file-encoder from infra and docker exec cortex-file-encoder ollama pull embeddinggemma. No host port is required. Use the same model digest across refreshes. If changing the digest, remove the affected recall cache while the API is stopped and regenerate it.

Place file-recall.json beside the database, then restart the API. Use one entry per project, up to 2500 supported files per prefix.

    [{"project":"proj-example","branch":"main","prefix":"src/domain/"}]

Only opt in for a representative scope. Non-ASCII searches on this branch can mix scoped results into wider queries. Check out-of-scope relevance as well. Remove the entry to disable the extra lookup. A snapshot keeps paths, hashes and embeddings. Identical lookups share a promise and expire in 60 seconds. The primary index continues working during a refresh or timeout.

## Conductor

Set context on a work item, or metadata for the single-task API.

    {"harness":"v2","workload":"code","testCommand":"pnpm test","independentReviewers":["lead-a","lead-b"]}

Use a worker with evidence support. The reviewer pair enables risk-based review. The dashboard remains a manual reviewer after the worker provides scope and test evidence. Worker test assertions are not independent CI attestations. Keep protected branch checks.

V2 reorders only declared routes on unpinned tasks. Use an explicit executor and model. Insights records first-attempt failures and independently reviewed outcomes, limited to 30 per route and workload in the latest 500 project grades over 30 days. Approval latency includes review wait. Eight samples per route, at least 80% approval and either a ten-point gain or equal or better quality with over 20% lower median time are required. Two consecutive misses withdraw promotion. To freeze order, use contextPolicy required and adaptiveContext true without harness v2 on new tasks. Keep test fixtures and task difficulty comparable before interpreting the results.
