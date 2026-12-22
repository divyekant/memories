# Changelog

## [Unreleased]

## [7.1.0] - 2026-12-22

### Added (web UI)

- **Today**: what your tools learned, changed, removed and asked since yesterday. **Put it back** takes one change back. For each question, you see the memories that the tool got. For a question with no answer, **Tell them** adds the memory.
- A warning for a silent tool: a tool that saved memories on most days and then stopped. **Monitor** shows how to fix it.
- **Undo** after each change of a memory: edit, move, category, pin, archive, link, merge, conflict, duplicates and old memories. A delete has no undo, so the UI asks first.
- **Memories** has filters for the project, the category, the tool and the state, and three orders. The address keeps them.
- **Maintain** can archive duplicates and old memories, after it shows them. It can also make a backup and restore one.

### Changed (web UI)

- The web UI is new. It has 4 pages (Today, Memories, Monitor, Maintain) and Settings. All options of the previous pages stay, except **Rebuild Index**. The table in `docs/decisions/2026-12-22-web-ui-pages.md` shows where each one is now. The previous addresses continue to work.
- A memory opens at the side of each page. It shows why it matched, which questions used it, its links, its history and all fields.
- Conflicts show one at a time. The page counts only the conflicts that need a person. The server settles the other ones itself.
- Text has a contrast of 4.5 or more in both themes, and 13 px or more. The previous smallest text was 10 px.
- The UI draws only what is different, so a typed text, the focus and an open line stay when new numbers arrive.

### Removed (web UI)

- The button **Rebuild Index** in Settings. On the Rust server, `POST /index/build` does no work. On the Python server v5.19.0, it replaces all memories with the workspace files. The route does not change.

### Fixed (web UI)

- The button that saves the facts of a conversation was always disabled.
- The dialog for a conversation read an old copy of the job state, so it did not see the end of a job.
- The text of a conflict showed HTML codes such as `&amp;`.
- A slow reply to an old search no longer replaces the results of a new search.

### Added (server)

- A history of the changes with the old text, in `$DATA_DIR/changes.db`: `GET /changes`, `GET /changes/projects`, `POST /changes/{id}/undo` and `POST /changes/{id}/redo`. `HISTORY_DAYS` (default 30, `0` turns it off) is the time that a change stays (`docs/decisions/2026-12-22-history-and-undo.md`). The compose files pass it. If you have your own compose file, add it there.
- `GET /questions` (what each tool asked, and the memories that it got), `GET /metrics/clients` (silent tools), `GET /metrics/activity`, `GET /ratings`, `GET /sources` and `GET /maintenance/status`.
- `GET /memories` has the parameters `ids`, `project`, `tool`, `category`, `archived`, `pinned`, `order` and `uses`. The usage routes have `hours`. `POST /search` has `source_prefixes`. `GET /memory/conflicts` has `deferred`. `POST /memory/deduplicate` has `archive`. `POST /maintenance/prune` has `sample`.

### Changed (server)

- **A delete keeps the text for `HISTORY_DAYS`**, so that an undo can bring the memory back. To keep no text, send `purge=true` with the delete, or set `HISTORY_DAYS=0`. The web UI always sends `purge`.
- The search for duplicates is about 7 times faster with 100,000 memories (10 seconds, before 73 seconds). It uses half of the CPU cores.

## [7.0.1] - 2026-12-21

### Security (server, remote MCP image and npm lockfile)

- The `remote-mcp` image uses Node 26.15.1. The previous version was 26.13.1. The new version includes the Node 26.15.0 security fixes.
- `mcp-server/package-lock.json` pins `cross-spawn` 7.1.2. The previous version was 7.0.6. The new version fixes one critical and two high advisories.
- The Rust server uses `serde_json` 1.0.157. The previous version was 1.0.154. The new version fixes RUSTSEC-2026-0649, RUSTSEC-2026-0650 and RUSTSEC-2026-0659. RUSTSEC-2026-0650 is a stack overflow when the parser reads untrusted input.
- The Rust server uses `serde`, `serde_core` and `serde_derive` 1.0.230. The previous version, 1.0.229, was yanked.
- The source code of the Rust server does not change.

## [7.0.0] - 2026-12-04

### Upgrade from 6.0.0

This release has breaking changes. Read these items before the upgrade.

- `EMBED_MODEL` must name a BERT model with `model.safetensors` on the Hugging Face Hub. For another model, the server stops at start. The default model (`all-MiniLM-L6-v2`) is a BERT model.
- The first start downloads `model.safetensors` (91 MB) and `config.json` into the model cache. A host with no access to the Hub needs these files in the cache first (`docs/rust-rewrite/cutover-runbook.md`, section 5).
- The scheduled prune and the scheduled consolidation are off by default. To keep them, set `MAINTENANCE_PRUNE=true` or `MAINTENANCE_CONSOLIDATION=true`.
- The first start runs one background keyword pass. Adds and searches continue during the pass.
- The first bulk delete, dedupe or reembed deletes the old safety snapshots and keeps the newest 3. Manual snapshots stay.
- Stored vectors stay valid. No install embeds its records again.

### Fixed (server, finding 2)

- An extraction job archives the target of a DELETE (`archived_by_extraction_job`) and does not delete it. A DELETE, UPDATE or CONFLICT target that the AUDN prompt did not show is refused: an UPDATE or CONFLICT adds the fact as new (`refused_old_id`), and a DELETE is `skipped` (`not_shown`). A refused target never makes the job retry. `EXTRACT_TARGET_GUARD=false` gives the v5.19.0 rule. `POST /memory/extract/commit` keeps the v5.19.0 rule.
- A consolidation archives its members (`superseded_by`) and links them to the merged record (`supersedes`). It does not delete them. A reply item that is not a string stops the merge: `[null]` no longer stores the text `None`.
- Each automatic archive (extraction, consolidation, conflict job, prune) writes one `memory.auto_archived` audit row with the ID and the job when `AUDIT_LOG=true`.

### Fixed (server, finding 21)

- A consolidation cluster has one source. `CONSOLIDATION_ARCHIVE=false` gives the v5.19.0 rule (all sources, delete).
- The scheduled conflict job resolves only a conflict flagged 7 days ago or more (`MAINTENANCE_CONFLICT_MIN_AGE_DAYS`). A new conflict stays in `GET /memory/conflicts`.

### Fixed (server, finding 15 deploy step)

- The keyword pass state records the tokenizer version. A store whose last pass used the old tokens runs one background keyword pass at the next start, so production needs no manual pass. `KEYWORD_TRIM_PUNCTUATION=false` keeps the v5.19.0 tokens, for the parity runs only.

### Changed (hooks, finding 17 parts 2 and 3)

- The prompt hook does not apply the earlier-work pattern to a prompt that no person typed: a task notification, or a message from another agent session (`<agent-message>`, `<cross-session-message>`, or a `<relay>` that cites no person message). Such a prompt gets the usual search and the usual frame, but no pointer frame and no full mandate. A person prompt, a `<relay>` that cites a person message, and a `codex exec` prompt keep the pattern.
- The prompt hook and the session-start hooks no longer search all projects when the project has a name. Before this change, 16.6% of the injected memories came from another project. Set `MEMORIES_RECALL_ALL_PROJECTS=1` to search all projects again. A session with no project name still searches all projects. The session-start playbook tells the agent to call `memory_search` with the source prefix of another project.

### Fixed (hooks, finding 17 part 1)

- The prompt hook `memory-query.sh` gives each memory as text once in a session. A memory that the session got before is removed from the results. If all results are repeats, the hook gives the note for no candidates and does not run one more search. A pointer line (active search) does not count.
- The record is one file for each session in `~/.config/memories/injected/` (folder mode 0700, file mode 0600, the newest 500 ids). The hooks remove a record older than 7 days. The PostCompact hook and the SessionStart hook with source `compact` remove the record of the session, because the earlier text left the context.

### Fixed (hooks, finding 31 parts 1 and 2)

- `memory-guard.sh` blocks only the `MEMORY.md` that the Memories sync owns: `~/.claude/projects/<folder>/memory/MEMORY.md` of the current project. Before this change, it blocked each file with the name `MEMORY.md`, for example the team memory index of a claude.ai project and `docs/MEMORY.md` in a repository.
- `memory-rehydrate.sh` and `memory-recall.sh` use one function, `_memories_auto_memory_dir`, for the folder name. Claude Code changes each character that is not a letter or a digit to `-` and keeps the first `-`. Before this change, the rehydrate hook removed the first `-`, did not find the folder, and wrote nothing after a compaction. The recall hook kept `.` and `_`, which Claude Code changes.

### Fixed (hooks, finding 34)

- The Claude Code hooks send `X-Memories-Client`, `X-Memories-Session-Id` and `X-Memories-Invocation` on `/search`, `/search/batch` and `/memory/extract`, as the Codex hooks do. Before this change, `GET /usage` showed most searches with the client "(unknown)".

### Fixed (hooks, finding 44)

- The PostToolUse hook `memory-tool-observe.sh` is removed. It wrote each Bash command to `/tmp/memories-observations/`, in files that each local user could read, and no code read these files. `memories-mcp init` removes the old script and its `settings.json` entry. Old files in `/tmp/memories-observations/` stay until the system clears `/tmp`.
- Client files have a size limit: `hook.log` and `tool-usage.log` 1 MiB, `active-search.jsonl` 10 MiB. Past the limit, a hook keeps the newest half.
- A folder name with `&`, `/` or a quote keeps its recall prefix. Before this change, `sed` put `{project}` in place of `&`, and `xargs` stopped the prompt hook at a quote. Bash 5.2 `patsub_replacement` is off in the hooks, so that `${v//\{project\}/...}` keeps `&` too.
- The hooks remove each slash at the end of `MEMORIES_URL`. Before this change, `http://host/` gave `http://host//search`.

### Security (key scope, findings 9, 38, 39 and 43)

- A scoped key stays in its scope. `POST /memory/is-novel` compares the text only with the sources of the key. A search with a scoped key cuts the top k inside the key scope, so it no longer gives 0 results while a record in scope matches. `POST /memory/delete-by-prefix` and `DELETE /memories?source=` delete only the records that the key can write.
- `GET /memory/{id}` and `/memory/{id}/links` give 404 for a record that the key cannot read, as for a missing ID. The `/export` header counts only the lines that the key gets. An event with no source goes only to an admin key. `POST /import` refuses a read-only key before the backup.
- A managed key with the role admin gets search results, list pages and get-batch records. `GET /memories?pinned=` filters in Qdrant, so a page is full; `total` is the count of the matching records.
- A trailing-slash redirect sends a relative `Location`, not `http://host/...`.
- Decision: `docs/decisions/2026-12-01-key-scope.md`. The v5 server has the same faults; `parity/intended.json` has the changed replies.

### Fixed (extraction details, finding 41)

- The single-call mode sends all of the messages to the LLM. Before this change, it sent only the first `max_facts * 500` characters.
- A repeat of `POST /memory/extract` (same key, source, options and messages) gets the first job while that job is queued or running, or for 1 hour after it completed. The reply has `"repeat": true`. A hook resend after a timeout no longer runs a second job.
- A profile with `enabled: false` completes the job at once with no LLM call (`skipped_reason: "profile_disabled"`).
- Decision: `docs/decisions/2026-12-01-extract-details.md`.

### Security (server fields, finding 33)

- A key that is not admin cannot set server fields (`archived`, `pinned`, `superseded_by`, `entity_key`, `conflicts_with`, `links`, the authorship fields and others) in the metadata of an add, upsert or supersede: HTTP 422. Import and restore keep these fields. `new_text` of `POST /memory/supersede` has 1 to 50,000 characters. An upsert on an archived record unarchives it, unless a newer record superseded it. Decision: `docs/decisions/2026-12-01-server-fields.md`.

### Fixed (hooks and MCP server, finding 24)

- Each hook curl call has `--connect-timeout 2`. Before this change, a host that dropped packets made each Stop, PreCompact, SubagentStop and SessionEnd hook wait 30 s, and each prompt wait about 6 s.
- A timeout before the connect (curl exit 28 with `time_connect` 0) opens the circuit breaker: no connection was made. A timeout after the connect (a slow reply) still does not open it, as in 5.19.0.
- The stdio MCP server stops a backend request after 15 s (`AbortSignal.timeout(15000)` in `backendFetch`). Before this change, a backend that did not answer stopped the tool call with no limit.

### Security (hooks, finding 29)

- The hooks give the `X-API-Key` header to curl on stdin (`-H @-`), not as an argument. Before this change, other users of the computer could read the key with `ps`.

### Operations (finding 26)

- The compose files give the server 130 s to stop (`stop_grace_period`). The server waits up to 120 s for running jobs. Docker stopped it after 10 s.
- The compose files rotate the container logs (`json-file`, 3 files of 10 MB).
- Dependabot opens its PRs against `main`, not `rust-rewrite`.
- `publish-image.yml` refuses a version tag that is already in the registry.
- A new download of the default model (`all-MiniLM-L6-v2`) uses the Hub commit `1110a24`, not `main`, and checks the sha256 of each file. A file with a wrong hash is removed, and the start fails. A cache that exists keeps its commit. Other models still use `main` with no hash check.

### Changed

- The server runs the embedding model on its own encoder (crate `memories-embed`) and no longer uses ONNX Runtime. The image has no ONNX Runtime library, and the `ort` crate is removed. The search results do not change: gate G2 gives a lowest cosine of 0.9999996 against the Python reference. Decision record: `docs/decisions/2026-11-24-own-encoder.md`.
- On a 4 vCPU machine with AVX-512, one query takes the same time as before (p50 2.3 ms). A list of 1,000 texts takes 6 s (before: 22 s). The embedder memory peak is 130 MB (before: 390 MB).
- On a copy of the production data (93,017 records), the new server gives the same 10 results in the same order as 6.0.0 for 315 of 315 queries. In the load test of gate G5 with 5 workers and AVX2 kernels, the search p95 is 35 to 39 ms (6.0.0: 54 to 58 ms) and the memory peak of the server is 317 MB (6.0.0: 442 MB). A bulk add of 1,920 production records takes 12.6 s (6.0.0: 27.6 s).
- A list in which each text is at the 256-token limit is slower than in 6.0.0 on a CPU with AVX-512: 64 texts take 1.6 to 1.9 s (6.0.0: 1.2 to 1.6 s).
- On an Apple M4 Pro (ARM64, NEON kernels), one query takes 1.7 to 1.9 ms (6.0.0: 1.0 to 1.1 ms). A list of 1,000 texts takes 5.3 to 5.8 s (6.0.0: 6.6 to 6.9 s). These values are from a native macOS build, where ONNX Runtime uses the KleidiAI library. A Linux container on the same Mac does not see the SME unit, and the speed in the ARM64 image is not measured.
- The encoder selects its kernels at start (AVX-512, AVX2 with FMA, NEON, or plain Rust for each other CPU). The log line `Embedder loaded` names the kernels.
- The first start after the upgrade from 6.0.0 downloads `model.safetensors` (91 MB) and `config.json` from the Hugging Face Hub into the model cache. A host with no access to the Hub needs these two files in the cache before the upgrade (`docs/rust-rewrite/cutover-runbook.md`, section 5).
- `EMBED_MODEL` must name a BERT model that has `model.safetensors` on the Hugging Face Hub. The server stops at start with an error for another model type. `EMBED_PROVIDER=onnx` stays the name of the local embedder.
- The image does not set `ORT_DYLIB_PATH` and `ORT_DISABLE_TELEMETRY`. (6.0.0 plus PR #171 set `ORT_DISABLE_TELEMETRY=1` as a second telemetry guard. That guard has no function now.)
- Duplicate checks read only the target source (`DUPLICATE_SAME_SOURCE`, default `true`; `false` gives the v5 rules). This covers the novelty gate of extraction, the `deduplicate` flag, the extraction add, and `on_duplicate` of `POST /memory/add`. A memory of another project is never archived or used to drop a fact. Before this change, a changed fact ("retention is 1 day" after "retention is 7 days", similarity 0.959) was dropped. In a local test of 30 changed-value pairs, the 0.85 gate dropped 24. Decision: `docs/decisions/2026-11-30-duplicate-same-source.md`.
- A novelty gate hit with text that is not equal now supersedes the near record of the job source (action `update`, `reason: novelty_gate`). Only equal text (after case, space and end punctuation are normalized) is a noop. `on_duplicate=supersede` uses the same "equal text" rule for the 0.97 skip.
- `/metrics/extraction-quality` shows `gated` (gate drops, apart from LLM NOOP decisions) and `failed`.

### Fixed (writes)

- A client that closes the connection no longer stops a write or a restore between two steps. Each request that is not a `GET` runs in its own task. Before this change, a point could be in Qdrant and not in the catalog. Decision: `docs/decisions/2026-12-01-write-completion.md` (finding 12).
- Safety snapshots no longer stay for ever. A bulk delete, dedupe or reembed keeps the newest 3 safety snapshots and deletes the older ones. A manual snapshot stays. `snapshots/manifest.json` goes to a temporary file first, then a rename replaces it. The compose files mount `/qdrant/snapshots` in a volume. CAUTION: the first bulk write after the deploy deletes the old safety snapshots (finding 19).
- `POST /import?strategy=smart` checks each match before the first delete, and adds the new records before it deletes the old ones. A pinned match gives HTTP 500 with no change. Each Qdrant gRPC call has a limit of 30 s. After a failed point write, replace or delete, the server reads the points back and succeeds if the write is in effect. When the journal completes a failed supersede, merge or delete, the route returns the result, not the first error (finding 27).

### Fixed (extraction)

- An extraction UPDATE supersedes the old memory: it adds the new record first, then archives the old record, with a journal entry. Before this change, a failed add left the old record archived with no replacement. `"new_text": null` or a blank `new_text` now uses the fact text, not the text `None`. An UPDATE on a pinned, archived or missing target, or with an ID that is not a number, adds the fact as a new memory (`EXTRACT_REFUSED_TARGET_ADD`, default `true`). At a stop, the server waits up to 30 s for the running extraction job. Decision: `docs/decisions/2026-12-01-extract-update-supersede.md`.
- A failed extraction no longer ends as `completed`. A provider failure, a reply cut at the token limit (`max_tokens`, `length`), or a job where every action fails makes the queue retry. After 3 tries the job is `failed` with the error. The usage row has an `error` column. Decision: `docs/decisions/2026-11-30-extract-failure-retry.md`.

### Fixed (Stop hook)

- The Stop hook sends each user and assistant text after the last Stop of the session, whole. Before this change, it sent only the last 4 texts, each cut at 2,000 characters, so a turn with many tool calls lost the user message. A long turn goes in 2 or more requests of at most 8,000 characters. `MEMORIES_EXTRACT_TAIL_LINES` and `MEMORIES_EXTRACT_MSG_PAIRS` are removed; `MEMORIES_EXTRACT_MAX_PARTS` (default 8) is new.
- A request that no backend takes (no reply, HTTP 5xx, or 429/503 after the retries) goes to `~/.config/memories/spool/`. The next Stop hook sends it again. A resend after a timeout can run a second job for the same text.
- The Codex Stop hook reads the Codex transcript (`response_item` messages). Before this change, it sent only `last_assistant_message`.

### Security

- The hooks and the stdio MCP server read a project `.memories/backends.yaml` only when `~/.config/memories/trusted-projects` lists the project folder. Before this change, a cloned repository could send the API key and the transcripts to another host. A project file can use only `${MEMORIES_*}` variables. If you use a project file, add its folder to `trusted-projects`.

### Fixed

- The hooks no longer use a generic folder name (`user`, `projects`, `home`, `src`, the login name) as the project name. A cloud session in `/home/user` wrote all memories to `claude-code/user`. The hooks now use `MEMORIES_PROJECT`, the git root, the only repository below the folder, or the repository that the session touches most. Otherwise they write to `{client}/_unscoped` and log a warning. `memory-commit.sh` now uses the same rule as the other hooks. Recall in a folder with 2 or more repositories searches each repository.
- The keyword (BM25) side of the search removes punctuation at the two ends of each token, in stored texts and in queries. Before this change, the query `61734` did not match the stored text "port 61734.". This differs from v5.19.0. Production needs one keyword pass after the deploy, so that the stored keyword vectors use the new tokens. Decision: `docs/decisions/2026-12-01-keyword-token-punctuation.md`.
- `POST /memory/deduplicate` leaves archived records out of its scan. Before this change, the archived old record of a supersede and its active replacement made a pair, and the dedup removed the active record. Under the write lock, the dedup checks the text and `updated_at` of each record against the scan, and keeps a record that changed. Decision: `docs/decisions/2026-12-01-dedup-skips-archived.md`.
- A removed worktree below `<repo>/.claude/worktrees/` gives the project name `<repo>`, not the worktree name.
- `POST /memory/delete-by-prefix` and `DELETE /memories?source=` stop at a `/` boundary. Before this change, a delete of `claude-code/memories` also deleted `claude-code/memories-site`. The MCP tool `memory_delete_by_source` refuses a prefix with no `/`, shows the dry-run count first, and deletes only with `confirm: true`. Decision: `docs/decisions/2026-11-30-prefix-delete-boundary.md`.
- The server does not start when the Qdrant collection is empty and `state.db` counts records. The migration stops when `state.db` has no migration hash and `memories_v2` holds points. `GET /health/ready` compares the Qdrant count with the catalog count and answers 503 on a mismatch that stays for 3 reads. The container health check reads `/health`, so this route does not make the container unhealthy. Decision: `docs/decisions/2026-11-30-empty-store-checks.md`.

### Changed

- **A prune archives and does not delete.** `POST /maintenance/prune` and the scheduled prune set `archived: true` and `_prune_archived_at` on each candidate. `PATCH /memory/{id}` with `archived: false` brings a memory back. A decision or a learning is never a candidate. One run archives at most 500 memories. Before this change, each weekly run permanently deleted the candidates.
- **The scheduled prune and the scheduled consolidation are off by default.** Set `MAINTENANCE_PRUNE=true` or `MAINTENANCE_CONSOLIDATION=true` to start them. With `MAINTENANCE_ENABLED=true` and no other setting, only the conflict queue runs. If your install used the scheduled consolidation or prune, add the new settings to keep them. Decision record: `docs/decisions/2026-11-29-prune-archives.md`.

### Fixed (CLI)

- The CLI reads the v6 reply fields. `delete-by`, `batch delete` and `batch upsert` show the real counts. `backup create` shows the backup path and sends `--prefix` as the query parameter. `backup list` shows the backup time, and `backup restore` shows the total of memories. `upsert` shows "Updated" for an update. `admin deduplicate` shows the pairs found and the removed count.
- `admin prune` and `admin consolidate` have `--dry-run/--execute` (default `--dry-run`). Before this change, they always ran a dry run and showed "Pruned 0 entries" or "Consolidation complete".
- The SDK calls `supersede` and `rename_folder` send `new_text`, `old_name` and `new_name`. Before this change, the server answered 422.
- The v6 server has no Cloud Sync. The `sync` commands now say so, and send `--confirm` as the query parameter.
- HTTP 401 gives a clear message: the server refused the API key, and where to put a rotated key. Other 4xx replies show the server `detail`.
- The CLI tests use the reply shapes of the v6 server.

### Security (client files)

- The installers (`memories-mcp init` and `integrations/claude-code/install.sh`) write `~/.config/memories/env`, `~/.claude/settings.json`, the Cursor `mcp.json` and the other JSON files with mode 0600. They also set 0600 on a file that exists. `memories config set` writes `config.json` with mode 0600.
- The env file uses single quotes, so a key with `$`, `"`, `\` or a backtick stays literal for bash and for `docker compose --env-file`. The installers refuse a value with a single quote or a line break. An env file from an earlier version keeps its double quotes until you edit it.
- `memories config show` and `memories config set api_key` show only the first 8 characters of the key, also in JSON output and in a pipe.

### Documentation

- `README.md` and `GETTING_STARTED.md` no longer tell you to set `PROJECT_PROMOTION_MODE=shadow`. The v6 server stops at start with `shadow` or `auto`.
- The Cloud Sync pages say that the v6 server has no Cloud Sync (`README.md`, `docs/cloud-sync.md`, `docs/api.md`, `docs/api-coverage.md`, `docs/architecture.md`).
- `docs/api.md` has an index of all 97 served routes. The OpenAPI file is at `/openapi.json` (there is no `/docs` page), and the audit route is `GET /audit` (not `/audit/log`).
- `docs/rust-rewrite/search-routes.md` says that search uses the feedback scores, writes the usage rows and keeps the link graph.
- `docs/rust-rewrite/configuration.md` and `config.rs` list `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, `METRICS_HISTORY_INTERVAL_SEC`, `METRICS_HISTORY_DAYS`, `MEMORIES_KEYWORD_REFRESH_CHECK_SEC` and `MEMORIES_KEYWORD_REFRESH_MIN_GAP_SEC`.
- The release-process decision of 2026-06-10 is marked superseded: a PR goes into `main`, not into `develop`.
- The release steps (`docs/rust-rewrite/cutover-runbook.md`) have a new step: each `memories-mcp` release changes the pin `MEMORIES_MCP_V` in `claude-cloud-setup/build.sh`. The cloud setup no longer runs an unpinned `npx memories-mcp`.

## [6.0.0] - 2026-11-24

Memories 6.0.0 replaces the Python server with a Rust server that has the
same HTTP API. Clients (MCP server, hooks, CLI, web UI) do not change. The
Python server v5.19.0 stays in the repository as the rollback reference until
task P7-3. Upgrade and rollback steps: `docs/rust-rewrite/cutover-runbook.md`.

### Highlights

Measured on the production data (about 93,000 memories, 4 vCPU droplet),
Python v5.19.0 against Rust 6.0.0:

| Measure | Python v5.19.0 | Rust 6.0.0 |
|---|---|---|
| Hybrid search, 1 client, p50 / p95 (copy of production data, gate G5) | 118 / 411 ms | 110 / 143 ms |
| Search p95, 5 workers (gate G5) | 1,263 ms | 396 ms |
| Mixed load 5 min, search p95 (gate G5) | 13,949 ms | 284 ms |
| Mixed load 5 min, add p95 (gate G5) | 19,045 ms | 335 ms |
| Requests done in the mixed 5 min (gate G5) | 244 | 7,508 |
| Server memory (RSS) | 1,271 MB (peak 1,434 MB) | 305 to 318 MB on production |
| Production search, light traffic | 372 to 3,232 ms | 136 to 207 ms |
| Production, mixed 5 workers, search p50 / add p95 (image `b4d549a`) | not measured | 51 / 197 ms |
| Production search capacity, 10 search workers | not measured | 66 searches each second |
| Recall hook probe (6 searches), 5 workers, p50 | not measured | 0.35 s |

- Writes do not block reads. The 2026-11-15 Python fault (false "not
  reachable" in the hooks during writes) does not occur on Rust.
- No request failed and no 5xx occurred in the production load test of
  2026-11-17 (1 to 20 nonstop workers).
- Sources: `docs/rust-rewrite/gates/G5.md` and the production load test
  report of 2026-11-17.

### Fixed during the production week

- Backups no longer fail when the Qdrant snapshot takes more than 5 seconds. The server makes the snapshot over REST (300 s read limit), not over gRPC (5 s default deadline), and tries a failed snapshot one more time after 2 s. Before this fix, about one backup each day failed with `Timeout expired` and left a snapshot file of about 350 MB in Qdrant.

### Open source

- Added `LICENSE` (MIT) in the repository and in the npm package. The license was declared in `package.json` and `Cargo.toml`, but the file was missing.
- `THIRD_PARTY_NOTICES.md` now lists every Rust crate and npm package with its license, and the image components. `scripts/third_party_notices.py` makes the file. CI checks that the file is current and that each license is on the allow list.
- Added `SECURITY.md` and `CONTRIBUTING.md`.
- The server turns off ONNX Runtime telemetry explicitly. The `ort` crate turns it on by default, and the Linux build of ONNX Runtime 1.31.0 contains a Microsoft telemetry client.
- `url` is 2.5.9 (RUSTSEC-2026-0592).
- The image and CI get ONNX Runtime 1.31.0 from the NuGet package `Microsoft.ML.OnnxRuntime`, pinned by sha256. The GitHub release downloads return 404 since 2026-11-17. The linux-x64 library is byte-identical to the library of the GitHub archive. Decision record: `docs/decisions/2026-11-24-onnxruntime-from-nuget.md`.

### Upgrade notes

- The first start on v5 data migrates `metadata.json` into the new Qdrant
  collection `<QDRANT_COLLECTION>_v2` (55 s for 93,000 records). Only
  `GET /health` answers during the migration. The server never changes the v5
  data, so the rollback image can return to v5 for 7 days.
- `EMBED_PROVIDER=openai`, `EXTRACT_PROVIDER=chatgpt-subscription` and
  `PROJECT_PROMOTION_MODE=shadow` or `auto` stop the start.
- Not used on Rust: `EXTRACT_TRAINING_DATA_DIR` (no training pairs),
  `CLOUD_SYNC_*`, `EMBED_BASE_URL`, `EMBEDDER_AUTO_RELOAD_*`,
  `MEMORY_TRIM_*`, `MEMORIES_PERSIST_DELAY_SEC`, `SHADOW_*`. Full list:
  `docs/rust-rewrite/configuration.md`.
- Remove `MALLOC_MMAP_THRESHOLD_` and `MALLOC_TRIM_THRESHOLD_`. They make the
  Rust search slower.
- `/docs` (Swagger UI) is gone. `/openapi.json` stays.
- Known gaps: a restore does not put back the SQLite files (`state.db` and the
  others); a Rust restore cannot read a v5
  backup folder; `POST /memory/conflicts/resolve` has no write journal entry;
  `%2F` in a path parameter routes differently. Details: the runbook, part 4.

### Release packaging

- `BACKEND_VERSION`, `mcp-server/package.json` and the plugin manifests are
  6.0.0. The hooks and `memories doctor` show no "update available" for a
  6.0.0 server. The Python server still reports 5.19.0.
- New command `memories-server healthcheck [URL]`. The image `HEALTHCHECK`
  and the repository compose files use it. The `python -c` probe of v5 compose
  files keeps working through the shim in the image.
- `docker-compose.yml` and `docker-compose.snippet.yml` build the Rust server
  (`server/` with the build context `webui`). The Python-only variables and the
  two allocator variables are removed.
- New workflow `publish-image.yml`: builds amd64 and arm64 on native runners,
  checks each image, pushes `ghcr.io/divyekant/memories:<version>`, and in a
  second run points `latest` at it.
- The Rust server no longer logs "not used" for `MAINTENANCE_ENABLED`,
  `MAINTENANCE_CONFLICT_DRAIN`, `MAINTENANCE_CONFLICT_MAX`,
  `DOCTRINE_IDENTICAL_THRESHOLD`, `PROJECT_PROMOTION_MODE` and
  `PROJECT_PROMOTION_REJECTED_RETENTION_DAYS`. It reads all six.

### Rewrite task log

#### Added
- **Performance page and metrics history (Rust server).** The web UI has a
  new page, Performance. It shows latency (p50, p95, max) for each route,
  requests per minute, error rate, process memory (RSS), uptime, server
  starts, in-flight requests and the extract queue, for 1 hour to 14 days.
  The Rust server writes a sample each minute to `metrics.db`, so the
  history continues after a restart. New admin route:
  `GET /metrics/history?hours=N`. New settings:
  `METRICS_HISTORY_INTERVAL_SEC` (default 60, 0 is off) and
  `METRICS_HISTORY_DAYS` (default 14). `GET /metrics` does not change.
  Details: `docs/rust-rewrite/usage-metrics.md`.
- **Rust extract jobs keep facts that Python loses.** If the model decides to
  update a memory of another source, or to mark a conflict with one, the
  Python server refuses the write and drops the fact. The Rust server adds the
  fact as a new memory of the job source (`fallback_add`, with
  `foreign_old_id`). It uses the fact text, never `new_text`, because
  `new_text` can hold words of the other source. The other memory does not
  change. `EXTRACT_FOREIGN_TARGET_ADD=false` gives the Python behavior. The
  commit route keeps the Python behavior. Details:
  `docs/decisions/2026-11-17-rust-extract-foreign-target.md`.
- **Rust server fixes 10 Python defects that earlier tasks kept for parity.**
  For example, a scoped key that writes out of its scope gets 403, not 500.
  `POST /memory/deduplicate` returns its result and writes the audit row.
  `POST /memory/merge` with a repeated ID writes nothing. The parity diff reads
  the fixes from `parity/intended.json`. No change to the Python server or to
  a client. Details: `docs/decisions/2026-11-16-rust-fixed-python-defects.md`.
- **Keyword vector pass of the Rust server (rewrite task P3-4).** A background
  job writes all the keyword vectors again with the current average document
  length, when the average moves more than 25% from the last pass (at most
  once an hour), or more than 2 times or less than half (at once). The job
  holds the write lock for one batch of 100 records only, changes only the
  keyword vectors, and continues after a forced stop. No change to the Python
  server or to a client. Details: `docs/rust-rewrite/keyword-refresh.md`.
- **Rust events, webhooks and web UI routes (rewrite task P5-5).** The Rust
  server answers `GET /events/recent`, `GET /events/stream`, the three
  `/webhooks` routes, `GET /ui` and `GET /ui/static/*` with the replies of the
  Python server. The webhooks stay in `state.db` after a restart, and the
  server tries each webhook call up to 3 times. The image build needs
  `--build-context webui=webui`. No change to the Python server or to a
  client. Details: `docs/decisions/2026-11-16-rust-events-webhooks-ui.md`.
- **Gate G4 part b live run (rewrite task P4-4).** `parity/extract_live.py`
  and `server/scripts/gate_g4_live.sh` send 24 dry-run probes to a Python
  server and a Rust server with the same live model. With `gpt-4o-mini`,
  Python agrees with Rust on 0.648 of the probes and with itself on 0.639.
  The 90% condition of the plan is below the model noise; a new condition
  waits for dk. No change to the Python server or to a client. Details:
  `docs/rust-rewrite/gates/G4.md`.
- **Gate G4 part a in CI (rewrite task P4-4).** `parity/extract_corpus.py`
  sends the 105 transcripts of the extraction evals (the 20 texts of
  `eval/run_extraction_eval.py` and the scenario memories) through the
  extraction pipeline of the two servers. A fake LLM gives replies that are a
  function of the prompt and of the highest record ID so far. The Rust server gives the same prompts, actions,
  links and stored records as Python v5.19.0 (0 differences). 206 of 207
  similar lists from hybrid search are equal. The other list differs by the
  known keyword index design. The live part (24 probes with a real model) waits for
  approval. No change to the Python server or to a client. Details:
  `docs/rust-rewrite/gates/G4.md`.
- **Gate G3 run for the Rust rewrite (task P2-4).** `server/scripts/gate_g3.sh`
  writes the same records into the Python server and the Rust server, and
  compares vector search, hybrid search, the graph eval and LongMemEval
  recall at 5. G3 passes with the Qdrant sparse vector, so the tantivy
  fallback is not necessary. CI job `rust-parity` runs the corpus and graph
  parts. `parity/keyword_index/run.py --dataset grow` checks the avgdl rule on
  a store that grows. No change to the Python server or to a client.
  Details: `docs/rust-rewrite/gates/G3.md`.
- **Rust project promotion routes, off mode (rewrite task P5-6).** The Rust
  server answers `GET /promotions`, `GET /promotions/{candidate_id}` and the
  approve and reject routes with the replies of the Python server in the
  `off` mode, the mode of production. `GET /metrics` has the `promotion`
  part. `PROJECT_PROMOTION_MODE=shadow` or `auto` stops the start with a
  clear message. `server/scripts/parity_promotions.sh` replays the four golden
  cases (0 differ) and sends 36 requests to a Python and a Rust server (0
  differ). No change to the Python server or to a client. Details:
  `docs/decisions/2026-11-16-rust-promotions-off.md`.
- **Rollback tool, merge and rollback drill of the Rust server (rewrite task
  P7-1).** `memories-server export-legacy` writes the records of
  `memories_v2` back to `metadata.json` and to the old collection, and moves
  the waiting extract jobs to a file. It skips the export if a Python server
  changed `metadata.json`, and it refuses an export that deletes most of the
  old data unless `--force` is given. `memories-server migrate --merge` brings
  the writes of a Python server into `memories_v2` with a three-way merge,
  field by field. The
  rollback image (`server/rollback/`) runs the export, then the Python
  server. `server/scripts/rollback_drill.sh` runs the two return cases in CI.
  No change to the Python server or to a client. Details:
  `docs/decisions/2026-11-16-rust-rollback.md`.
- **Rust extraction pipeline (rewrite task P4-3).** The Rust server runs the
  extraction pipeline for each queued job: hygiene, secret redaction, fact
  extraction, the AUDN decision, the writes, the auto links, the dry run, the
  debug trace, the single-call profile mode and the regex fallback. It adds
  `POST /memory/extract/commit` and the four `/extraction/profiles` routes.
  `server/scripts/parity_pipeline.sh` runs 16 cases with recorded LLM replies
  against the Python capture: each prompt is equal byte for byte, and each
  result and stored record is equal (0 differences). No change to the Python
  server or to a client. Details:
  `docs/decisions/2026-11-16-rust-extract-pipeline.md`.
- **Bulk writes and relation writes of the Rust server (rewrite task P3-2).**
  The Rust server answers the 13 routes for bulk deletes, supersede, merge,
  archive batch, links, folder rename, conflict resolution, deduplicate and
  missed captures, with the replies of the Python server. The delete routes
  keep the Python match rules: `delete-by-source` matches a substring and
  `delete-by-prefix` a plain prefix. `server/scripts/parity_bulk.sh` replays
  95 golden cases (0 differ) and runs 122 cases on a Python and a Rust server
  (0 differ, the same deleted IDs). No change to the Python server or to a
  client. Details: `docs/decisions/2026-11-16-rust-bulk-writes.md`.
- **Rust usage, metrics and feedback routes (rewrite task P5-1).** The Rust
  server keeps `usage.db` with the seven tables of the Python tracker and
  writes the rows through one writer thread, in batches. It answers
  `GET /usage`, `GET /metrics`, the eight `/metrics/*` routes and the three
  feedback routes with the replies of the Python server. The new route
  `GET /metrics/prometheus` (admin only) gives the Prometheus text format.
  Hybrid search reads the feedback scores. `server/scripts/parity_usage.sh`
  runs the two servers on one `usage.db` (0 cases differ). No change to the
  Python server or to a client. Details: `docs/rust-rewrite/usage-metrics.md`.
- **Rust search routes (rewrite task P2-2).** The Rust server answers
  `POST /search`, `/search/batch`, `/search/explain`, `/search/evidence` and
  `/memory/is-novel` with the replies of the Python server (hybrid false). The
  engine has a catalog of sources and links, a BM25 keyword query and a
  reinforcement buffer that it writes to Qdrant each 2 s.
  `server/scripts/parity_search.sh` replays 25 golden cases (0 differ) and
  gives the search p95. No change to the Python server or to a client.
  Details: `docs/rust-rewrite/search-routes.md`.
- **Parity kit for the Rust rewrite (`parity/`).** The kit sends a fixed set
  of requests to a server, records the replies, and compares the replies of
  two servers. It has 225 cases: a seed corpus, each of the 93 routes, and
  each wire rule of the clients. The golden captures come from the Python
  server. A new CI job replays them against a second Python server and
  fails on a difference.
- **Capture middleware.** If `PARITY_CAPTURE_DIR` is set, the server writes
  each request and its reply to an NDJSON file in that directory. The default
  is off. The file holds memory text. Key headers are redacted.
- **Rust server workspace (rewrite task P0-4).** `server/` holds the cargo
  workspace of the Rust server, with six crates, a pinned toolchain, a
  committed `Cargo.lock` and `server/Dockerfile` for amd64 and arm64. The
  server answers `GET /health` only. CI adds format, lint, test, `cargo deny`
  and crate age checks, and starts the bundled compose file with the Rust
  image on each architecture. No change to the Python server or to a client.
- **Keyword index test for the Rust rewrite (task P0-2).**
  `parity/keyword_index/` compares the BM25 ranks of the Python server
  (rank_bm25) with a Qdrant sparse vector on Qdrant 1.15.4 and 1.20.1. The
  decision record `docs/decisions/2026-11-16-rust-keyword-index.md` gives the
  numbers and selects the Qdrant sparse vector. No change to the Python server
  or to a client.
- **Rust embedder (rewrite task P1-2, gate G2).** The crate `memories-embed`
  runs `all-MiniLM-L6-v2` with ONNX Runtime 1.31.0 and gives the vectors of
  the Python embedder (lowest cosine 0.9999997 on 1,000 fixed texts). It reads
  and fills the same Hugging Face model cache. The ONNX Runtime CPU arena is
  off, so memory after bulk embedding is 225 MB, not 1.27 GB. CI runs the
  parity test. Details: `docs/decisions/2026-11-16-rust-embedder.md`.
- **Rust LLM providers (rewrite task P4-2).** Crate `memories-extract` has
  the providers `anthropic` (API key and OAuth token modes), `openai`, `omlx`
  and `ollama`, with a time limit of 120 s for each attempt and at most 2
  retries. Replay tests check that each Rust request is equal to the Python
  request. `chatgpt-subscription` is not ported. Details:
  `docs/decisions/2026-11-16-rust-llm-providers.md`.
- **Rust record store (rewrite task P1-3).** Crate `memories-types` has the
  record model: typed known fields and a map for the other fields, so that a
  write and a read keep each field. Crate `memories-store` writes the
  collection `memories_v2` (dense vector, keyword sparse vector, full record
  as payload, 8 payload indexes) and keeps the ID counter in `state.db`. The
  counter does not give an ID again, also after the delete of the highest ID.
  CI runs the tests against Qdrant 1.15.4. No change to the Python server or
  to a client. Details: `docs/decisions/2026-11-16-rust-record-store.md`.
- **Rust `migrate` and `verify` commands (rewrite task P1-4).**
  `memories-server migrate` copies the records of `metadata.json` into
  `memories_v2`. It copies each vector from the old collection and embeds the
  text again only when the vector is not there. It then runs `verify`, which
  compares the count, each field of each record and a sample of the vectors.
  The commands do not change `metadata.json`, `config.json` or the old
  collection. At the first start, `serve` runs the migration and answers only
  `GET /health` until it is done. If `metadata.json` changes after the
  migration, the server does not start and names `migrate --merge`. No change
  to the Python server or to a client. Details:
  `docs/decisions/2026-11-16-rust-migrate-verify.md`.
- **Rank core of the Rust server (rewrite task P2-1).** The crate
  `memories-engine` has the rank rules of the search as pure functions: the
  fusion of the vector and keyword ranks, the weights, the threshold, the
  temporal filter, the graph step and the query intent rules. Golden cases
  from the Python functions are in `parity/golden/rank/`. CI checks that the
  golden cases are current. No change to the Python server or to a client.
- **Read routes of the Rust server (rewrite task P2-3).** The Rust server
  answers `GET /memory/{memory_id}`, `POST /memory/get-batch`, `GET /memories`,
  `GET /memories/count`, `GET /folders`, `GET /stats`,
  `GET /memory/{memory_id}/links`, `GET /memory/conflicts`, and the full body
  of `GET /health` for a request with the `API_KEY` value. Each route reads
  Qdrant with a get, a page, a count or a scroll, and the counts come from the
  source map of the engine. No route reads all records into memory. The parity
  kit replays the 20 golden cases of these routes and sends 371 more read
  requests to the Python server and the Rust server on the same data: all
  replies are equal. With 300,000 records, the memory of the process does not
  increase after 1,000 list requests. `python -m parity replay` gets
  `--save-vars` and `--vars-file`. No change to the Python server or to a
  client. Details: `docs/decisions/2026-11-16-rust-read-routes.md`.
- **Core writes of the Rust server (rewrite task P3-1).** The Rust server
  has `POST /memory/add` (with `deduplicate` and `on_duplicate`),
  `/memory/add-batch`, `/memory/upsert`, `/memory/upsert-batch`, PATCH and
  DELETE `/memory/{memory_id}` and `/memory/delete-batch`, with the project
  namespace policy, the events and the audit actions of the Python server.
  A write changes only the Qdrant points of its records. A PATCH embeds again
  only when the text changes. CI replays the 49 golden cases of these routes
  and counts the Qdrant calls at two corpus sizes. No change to the Python
  server or to a client. Details:
  `docs/decisions/2026-11-16-rust-core-writes.md`.

#### Changed
- **Client and tool libraries are updated (Rust rewrite task P0-5).** The
  check and each decision are in `docs/rust-rewrite/library-review.md`.
  - MCP server: `@modelcontextprotocol/sdk` 1.32.2, `express` 5.3.0 and
    `js-yaml` 4.3.2, with exact versions. `zod` 4.6.7 is now a direct
    dependency. `npm audit` finds 0 issues (11
    before, 1 of them critical in `proxy-addr`).
  - Remote MCP server image: `node:26.13.1-alpine`.
  - CLI and tests: `click` 8.5.1 and `pytest` 9.2.0.
  - GitHub Actions: `actions/checkout` v7.0.1, `actions/setup-node` v7.1.0
    and `astral-sh/setup-uv` v10.3.3, pinned to a commit SHA. CI now runs
    the MCP server tests on Node 26.
  - The Python server libraries do not change.
  - The text of an MCP tool input error (-32602) is now a short sentence.
- **The remote MCP server exits with code 1 when its port is in use.** Express
  5 gives the listen error to a callback. Without the fix, the server logged
  "listening" and exited with code 0.

## [5.19.0] - 2026-11-16

### Fixed
- **No more false "not reachable" alerts.** On 2026-11-15, 13 sessions said
  that Memories was not reachable, but the server was up. The causes and the
  fixes:
  - **Server: saves and BM25 rebuilds are grouped.** Each write rewrote the
    full `metadata.json` (88 MB at 117k memories) and rebuilt the full BM25
    index, which took several seconds. A background thread now does one save
    and one rebuild at most every `MEMORIES_PERSIST_DELAY_SEC` seconds
    (default 2). The save uses compact JSON, which the C encoder writes about
    4 times faster. Shutdown and each backup write all pending work first.
    A new memory is in vector search at once and in BM25 search after the
    delay. Set `MEMORIES_PERSIST_DELAY_SEC=0` to keep the old behavior.
  - **Hooks: a timeout means slow, not down.** Only a failed connection, a TLS
    failure, or an HTTP 5xx opens the breaker. A timeout or a 4xx gives empty
    recall for that prompt, and the prompt hook says that the backend is slow.
    The prompt hook also skips its fallback search after a slow or failed
    search.
  - **Hooks: each session start does its own health check**, also when
    another session opened the breaker. A health probe that times out counts
    as slow, not as "not reachable".
  - **Hooks: one batch search per prompt.** The prompt hook used the batch
    endpoint only for 10 minutes after the session start, then sent one
    request for each search. It now uses the cached backend version at any
    age. An old backend still answers 404, and the hook then sends single
    searches.
  - **Hooks: extract retries on 429 and 503.** When the extract queue was
    full, the hook dropped the job. It now retries in the background after 5,
    15, 45 and 120 seconds (`MEMORIES_EXTRACT_RETRY_DELAYS`).
  These hook changes apply to the Claude Code and the Codex hooks.

### Added
- **Release workflow.** `.github/workflows/release.yml` tags a commit on
  `main`, creates the GitHub release from its CHANGELOG section, and starts
  the npm publish. Run it from the Actions tab or the API when a tag cannot be
  pushed, for example from a cloud session. It stops if the tag exists, if
  the commit is not on `main`, or if `mcp-server/package.json` has a different
  version.

## [5.18.0] - 2026-10-29

### Fixed
- **Claude Projects threads: extraction reads Claude's replies.** Projects
  threads send each reply through `mcp__hearthbot__post_message`. The
  transcript parser in `_lib.sh` matched only `mcp__*__reply`, so the Stop,
  PreCompact, and SessionEnd hooks did not see the replies. The parser now
  matches both tool names.
- **Secret redaction catches prefixed env names.** The key-value pattern did
  not match `MEMORIES_API_KEY=...`, `STRIPE_SECRET_KEY=...`, or
  `CLOUDFLARE_API_TOKEN=...`, because `_` is a word character and `\b` did not
  match before the key word. The pattern now allows a name prefix, and it also
  matches `token` and `secret`.
- **Hybrid search ignores stopwords in the BM25 query.** RRF fuses results by
  rank, not by score. Thus a memory that shared only words such as "what" or
  "the" with the query got a BM25 rank and moved above the correct memory. The
  BM25 query now drops common question words and function words, and a
  trailing `?`. A query that has only stopwords keeps its words. The document
  index does not change.

### Changed
- **The PreCompact flush sends clipped tool calls and tool output.** The Stop
  hook does not see tool results. Thus a one-time result, such as an exact
  error, a total, or a pinned version, was lost at compaction. The flush now
  adds the calls and the output of the built-in tools `Bash`, `Read`, `Grep`,
  `Glob`, `Edit`, `MultiEdit`, `Write`, and `WebFetch`. It adds only the tool
  items in the window of the last 20 text messages. Each output keeps its
  first 125 and last 375 characters, because errors and totals are usually at
  the end. The flush does not send memory tools, messaging tools, the
  `memories` CLI, or reads of memory files (`MEMORY.md`, `/memory/`), so it
  does not extract recalled memories again. It also replaces the values of
  `*KEY*`, `*TOKEN*`, `*SECRET*`, and `*PASSWORD*` assignments in tool output
  with `[REDACTED]`. Text keeps its own `MEMORIES_FLUSH_MSG_CAP` budget, so the
  newest tool output is not cut off. `MEMORIES_FLUSH_TOOL_ITEMS`
  (default `30`) sets the maximum number of tool items. Set it to `0` to turn
  off this behavior. `MEMORIES_FLUSH_TOOL_CHARS` (default `500`) sets the
  characters for each item. The server redacts credential-shaped values
  before extraction, as for all extraction input.
- **The pre-compact extraction prompt keeps one-time tool results.** The
  prompt for `context=pre_compact` now keeps exact error messages, totals and
  timings from one-time runs, pinned versions, and names of created objects.
  It skips routine output. The prompt for `context=stop` does not change.
- **AUDN updates a memory when a new fact adds a specific detail.** Before,
  the UPDATE rule covered only changed information. Thus a richer fact, such
  as "the Stripe API version is pinned in `.stripe-version` (currently
  `2026-03-31.basil`)", got NOOP against "the Stripe API version is pinned in
  `.stripe-version`", and the version was lost. UPDATE now also covers a new
  value, version, name, or exact error that the existing memory lacks. NOOP
  is for a fact that adds nothing. This rule applies to all extraction
  contexts.

## [5.17.0] - 2026-10-07

### Changed
- **The default Anthropic extraction model is `claude-haiku-5-5`.** It was
  `claude-haiku-4-5-20251001`. Haiku 5.5 returns a 400 for `temperature`, so
  the provider sends `temperature` only to pre-4.7 models (`claude-3*`,
  `claude-haiku-4*`, `claude-sonnet-4*`, and Opus 4.0 to 4.6). Other models get
  `output_config.effort: "low"` (`AnthropicProvider.effort`). The provider now reads the answer from the
  `text` blocks, because a Haiku 5.5 response can start with a `thinking`
  block. `max_tokens` goes from 1024 to 4096 to leave room for thinking. To
  keep Haiku 4.5 with an API key, set `EXTRACT_MODEL=claude-haiku-4-5-20251001`.
- **Anthropic API key and OAuth token side by side.** Set the standard key in
  `ANTHROPIC_API_KEY` and the subscription token in `ANTHROPIC_OAUTH_TOKEN`.
  `ANTHROPIC_AUTH=api_key|oauth` selects one. If `ANTHROPIC_AUTH` is not set,
  the API key is used when it is set. The default model follows the
  credential: Haiku 5.5 for an API key, Haiku 4.5 for an OAuth token. The
  subscription token gets HTTP 429 on every other model. An OAuth token in
  `ANTHROPIC_API_KEY` still works and keeps Haiku 4.5. `memories auth status`
  shows the selected credential as `auth`.
- **`ANTHROPIC_WORKSPACE_ID`** sends the `anthropic-workspace-id` header. An
  API key that is not scoped to a workspace (for example `sk-ant-usr-`) gets
  HTTP 400 without this header.
- **Extraction eval** (`eval/run_extraction_eval.py`) adds `haiku-5.5`
  (default effort `low`), `haiku-5.5-medium` and `haiku-5.5-high`. On the
  20-text corpus with the Haiku 4.5 judge, quality was: Haiku 4.5 0.969,
  Haiku 5.5 `low` 0.964, `medium` 0.920, `high` 0.914. At `medium` and `high`,
  one Docker debugging text returned `[]` after thinking. The other 19 texts
  scored the same at every effort level. Per text, latency was 2.3 s for
  Haiku 4.5, 1.5 s at `low` and 2.6 s at `high`. One run cost about $0.029 on
  Haiku 4.5, $0.004 at `low` and $0.006 at `high`. The default is `low`
  because it is the only effort level that matched Haiku 4.5.
- **Eval judges stay on Haiku 4.5.** If no judge model is set, the
  LongMemEval judge and the scenario eval judge use
  `claude-haiku-4-5-20251001` with the anthropic provider, so their scores
  stay comparable with earlier baselines.
- **Eval preflight** accepts `ANTHROPIC_OAUTH_TOKEN` for the anthropic judge.
  The eval removes `ANTHROPIC_OAUTH_TOKEN` from the environment of the
  Claude Code process under test, as it does for `ANTHROPIC_API_KEY`.
- **Usage pricing** adds `claude-haiku-5-5` at $0.10 / $0.50 per 1M tokens
  for prompts of 100K tokens or fewer. Haiku 4.5 changes to its list price,
  $1.00 / $5.00.

## [5.16.2] - 2026-09-24

### Fixed
- **The BM25 score cache no longer keeps old indexes in memory.** Every write
  rebuilds the BM25 index. Since 5.16.1, each cache entry also held a
  reference to the index it came from, so up to 32 old indexes stayed alive.
  On the production droplet the backend grew from 0.7 GB to 2.5 GB within
  minutes of a restart, and to 3 GB over a day. Cache keys now hold the build
  generation, and a rebuild clears the cache. With a 32,973-memory copy of
  real data, 15 rebuilds grew peak RSS by 982 MB before this fix and by
  103 MB after it.
- **The prompt hooks search on the words a person wrote.** In Claude Projects
  sessions, each prompt is a `<wake>` or `<relay>` envelope. The keyword bag
  used to take its terms from the envelope attributes and ids, for example
  `cmsg`, `chan`, `author`, and fragments of user and message ids. The new
  `_memories_query_text` helper in `_lib.sh` keeps only the message, note, and
  cited bodies. It also removes `<system-reminder>` blocks, tags, prefixed ids,
  UUIDs, and long opaque tokens. The Claude Code and Codex prompt hooks apply
  it to the prompt and to each recent transcript turn. On 70 local Projects
  prompts, the share of query terms that no person wrote went from 76% to 2%.
- **Keyword-bag terms are ranked by count.** The bag used to keep the first
  15 words in alphabetical order, so a long prompt gave terms such as
  `absolute accepted accepts`. Terms are now ranked by count, then by first
  position. Identifiers must be whole tokens, and file names such as
  `memory-query.sh` are kept.

## [5.16.1] - 2026-09-24

### Changed
- **The prompt and session-start hooks send one batch request.** Each hook
  used to send one `/search` request for each source prefix, which is six or
  seven requests per prompt. With a single backend, a hook now sends one
  `POST /search/batch`, so it opens one connection, does one auth lookup, and
  gets one circuit-breaker verdict. Routed multi-backend setups, and backends
  that return 404, 405, or 422 for `/search/batch`, still get one request for
  each prefix. The hooks batch only against a 5.16.1 or later backend. The
  session-start hook reads the version from `/health` and caches it for 10
  minutes in `~/.config/memories/backend-version.json`. The prompt hook reads
  only that cache. The Codex hooks are not changed.
- **`/search/batch` items behave like `/search`.** Each item runs through the
  `/search` code, with query-intent detection, the feedback signal, and
  `include_archived`. Up to 8 items run at the same time, and results keep the
  request order.

### Fixed
- **Session-start recall no longer skips the deferred-work search.** On the
  production backend, the recall hook now returns 8 memories inside its 5s
  budget. Before, it returned 2 and logged "Hook budget exhausted".
- **Parallel searches no longer queue.** `/search`, `/search/evidence`, and
  `/search/batch` now run the engine search in the thread pool. Before this
  fix, each search blocked the server event loop, so the prompt hook's
  parallel searches ran one after another. Against a remote backend, most of
  them passed the hook's 4s limit and tripped the circuit breaker.
- **Search no longer scans the whole corpus for each request.** With 64,716
  memories, one hybrid search took 1.5 to 2s on the production droplet.
  - The feedback signal reads the feedback table. Before, it sent every memory
    ID to SQLite on each search.
  - BM25 scores are computed once for each query and index build. The hooks
    send one query to several source prefixes, so a prompt now pays for one
    BM25 pass, not six or seven.
  - The BM25 source filter looks only at documents that share a query term.
  - Graph expansion keeps the `related_to` graph until a link or the memory
    set changes. The scope filter checks only memories that have links.
  - On a 32,973-memory copy of real data, the engine time for one prompt's
    searches went from 0.43s to 0.11s.
- **The prompt hook sends each source prefix once.** A `fix` or `how` prompt
  searched `learning/{project}` twice.
- **Extraction reads answers sent through a reply tool.** The Stop,
  PreCompact, SessionEnd, and prompt hooks now read the text of
  `mcp__*__reply` tool calls. Thread and chat sessions send the answer
  through that tool. The hooks also drop coordinator and cross-session
  messages, so extraction does not store Claude text as user text.

## [5.16.0] - 2026-08-14

### Added
- **Private-first project-memory promotion (Phase 2).** Automatic extraction
  still commits facts to `person/<principal>/<project>/knowledge` first. A
  typed, server-owned proposal and a separate reviewer can then promote only
  confirmed, shareable facts into the exact `project/<project>/<kind>`
  namespace under managed-principal authorization and per-candidate locks.
- **Safe rollout and operator controls.** Promotion is inert by default, with
  host and repository `off`/`shadow`/`auto` caps, an immediate host kill
  switch, owner/admin review APIs, text-free metrics and audit events,
  idempotent reconciliation, and a provider-backed activation evaluator.

### Changed
- **Shadow remains mutation-free.** Shadow records sanitized would-promote
  outcomes only on the private candidate. Switching to `auto` never bulk
  publishes the shadow backlog; every existing shadow approval needs an
  explicit owner or administrator release.
- **Promotion lifecycle state is maintenance-protected.** Project memories and
  active, deferred, failed, unreviewable, or retained promotion candidates are
  excluded from automatic pruning, consolidation, and lifecycle enforcement.
  Exact canonical digest equality is the only automatic shared-record reuse;
  semantic near-duplicates coexist for later review.

### Security
- Promotion revalidates current project mode, declaration identity, managed
  principal access, source ownership, reviewer policy identity, and content
  safety at the final locked mutation boundary. Raw transcripts and evidence
  excerpts are not persisted, and another principal's shared text cannot steer
  a candidate's reviewer context.

## [5.15.1] - 2026-08-14

### Fixed
- **Shared project memories are never selected for automatic pruning.** Both
  scheduled and manual pruning now exclude every `project/` namespace,
  including malformed historical project paths, while personal and legacy
  retention behavior remains unchanged.

## [5.15.0] - 2026-08-13

### Added
- **Shared project memory (Phase 1).** A strict repository declaration,
  managed principal identities, and server-authoritative authorship now let
  collaborators share `project/<project>/<kind>` memories while automatic
  extraction stays private under `person/<principal>/<project>/knowledge`.
  Claude Code and Codex recall project, current-person, then explicitly
  authorized legacy prefixes from one authenticated backend.

### Changed
- **Project boundaries fail closed.** Add-like MCP tools share one project
  identity gate; malformed declarations, ambiguous backends, invalid reserved
  sources, cross-owner/project replacements, extraction updates, dedup,
  supersede, import, conflict resolution, and consolidation cannot cross a
  person or project policy domain. Legacy client sources retain historical
  cross-client duplicate detection and consolidation.

### Documentation
- Added the shared-memory administration playbook and architecture decision,
  including key creation/revocation, isolation probes, explicit sharing,
  malformed historical-source migration, and Phase 1 non-goals.

## [5.14.0] - 2026-08-13

### Changed
- **Codex distribution parity.** The repo-local plugin is now a thin setup
  guide whose published `npx -y memories-mcp@latest init --codex` installer
  owns hooks and MCP wiring. Local stdio (`--url`/`MEMORIES_URL`) and direct
  remote OAuth (`--mcp-url https://... --yes`, followed by `codex mcp login
  memories`) are documented separately; the remote path never carries a
  backend API key.
- **Codex lifecycle documentation.** Codex `>= 0.146.0` receives ten events;
  older or unparseable clients receive five. `PostCompact` is silent and
  `SessionStart(source=compact)` is the recall surface. `SessionEnd` makes one
  first-routed extract POST with a 2-second max-time, no polling, and a
  manifest timeout exactly 3 seconds. The installer auto-approves six
  read-only tools while `memory_is_useful` remains prompt-gated.
- **Native-memory coexistence.** External Memories remains the durable,
  searchable cross-client authority; native Codex Memories is an optional local
  derived cache. The installer never sets either. `memories.disable_on_external_context = true`
  is an optional recommendation only.
- **Reliability parity.** Codex now documents the v5.10-v5.12 hook guarantees:
  payload-`cwd` activation/config gates, resolved routed reachability with
  per-backend breaker isolation, end-to-end deadlines with partial results,
  401 credential guidance, and conservative handling of materially short
  timeout budgets.

## [5.13.0] - 2026-08-12

### Fixed
- **Cloud sessions ran no hooks at all.** A committed `.claude/settings.json` declaring `extraKnownMarketplaces` and `enabledPlugins` is not sufficient: the cloud container performs no marketplace fetch and no plugin install, so none of the plugin's 11 hook events register. Confirmed in a real container — `installed_plugins.json` was `{"plugins":{}}`, `~/.claude/plugins/marketplaces/` did not exist, and `hook.log` was never created. Not a network problem, and the hook scripts themselves work there. The repo now wires the same hooks directly at `${CLAUDE_PROJECT_DIR}/mcp-server/assets/claude-code/hooks/`, which needs no fetch and no bootstrap cooperation. The wiring is a strict fallback: every command routes through `repo-hook.sh`, which stands down when the plugin is installed, because Claude Code runs *all* matching hooks and an ungated wiring would double-fire locally — recall injected twice, telemetry double-counted, and two concurrent `Stop`/`SubagentStop` extractions racing to write the same memories. Commands are quoted so a checkout under a path containing whitespace does not word-split, and `ConfigChange` is deliberately not wired (its legacy guard checks only `~/.claude/settings.json` and would emit a false "hooks may be missing" warning). Note this also inverts an earlier assumption: in cloud the MCP path works and the hook path did not, rather than the reverse.

### Changed
- **SessionStart recall fans its prefix searches out in parallel.** They ran sequentially, so on any non-local backend they summed past the hook's own budget: measured 0.80-1.19s per call against a remote backend through a proxy, against 4.5s usable. The deadline then shed the tail searches every session — including the deferred-work (WIP) prefix, so blocked and deferred work was never surfaced at session start, which is one of the things recall exists for. Wall-clock is now one call rather than their sum. Benchmarked against a 1.0s/call backend: 4.48s with one budget-exhausted warning and the WIP search shed, versus 2.44s with neither.

### Fixed
- **`~/.config/memories/env` no longer clobbers environment-supplied config.** Hooks sourced that file unconditionally, so an explicitly-set `MEMORIES_URL`/`MEMORIES_API_KEY` was overwritten by whatever the file held. This broke the documented cloud setup: the environment supplies the real URL, but the setup script runs `memories-mcp init` *before* those variables exist, so the installer falls back to `http://localhost:8900` and writes it to the file — and every session then probed a dead localhost and reported the backend unreachable. Observed in a real cloud container. Variables already present in the environment now win; the file still fills in whatever the environment did not set.

### Added
- **`init --no-persist-api-key`** omits `MEMORIES_API_KEY` from the MCP entry it writes into `settings.json`. The server reads `process.env.MEMORIES_API_KEY`, so where the credential already exists as a real environment variable — a cloud environment's variable box — the second copy buys nothing and leaves a live credential in any config dump. The hooks still read it from `~/.config/memories/env`, so authentication is unaffected. Opt-in rather than default: a local install has no such variable and must persist it.
- **`scripts/render_project_hooks.py`** generates the repo's hook wiring from the plugin's `hooks.json`, with `--check` for CI. Hand-copying 11 events would fork them from the plugin and drift silently the next time a hook is added or a timeout changes — disabling a hook in cloud while local sessions, which run the installed plugin, stay green. Two guards enforce it: the rendered block must match `hooks.json`, and every wired command must resolve inside the checkout and be executable.

## [5.12.0] - 2026-08-11

### Added
- **Version-consistency guard.** `test_backend_version_sources_agree` asserts that all four backend-facing version sources match: `mcp-server/assets/backend/BACKEND_VERSION`, the version `/health` reports, `FastAPI(version=)`, and the OpenAPI `info.version` it serves. `memories doctor` compares the first two and recommends `memories update` on any difference — a command that only rewires clients and cannot update a running backend — so a checkout where they disagree produces a permanent, unactionable warning; the FastAPI metadata is public API surface that nothing else asserted. Each source is verified to fail the guard on its own, so a bump applied to any subset fails CI instead of shipping.

### Fixed
- **A healthy backend was reported unreachable at session start.** `_search_memories_multi` and the single-backend search treated *any* failed call as backend downtime, including a curl timeout on a budget the hook itself had shrunk. A SessionStart recall makes ~5-6 sequential searches against a 5s deadline while a real `/search` takes 1.2-2.1s, so the tail calls were issued with budgets that could not succeed (the minimum-call floor is 0.3s) and each one tripped the circuit breaker. `_health_check` then skips probing any backend whose breaker is already open, so the *next* session reported "Memories service is not reachable" without issuing a single probe — against a backend answering `/health` in ~100ms. A timeout now leaves breaker state untouched only when the budget was *materially* short — below `MEMORIES_BREAKER_FAIR_BUDGET_RATIO` (default 0.75) of the requested cap — matching the invariant `_health_check` already applied to its own probe. Health and version probes run before search, so ordinary overhead trims a 4s cap to ~3.9s; treating every sub-cap budget as inconclusive would leave a genuinely hanging backend un-tripped and re-paying its full timeout every session. Connection failures, TLS errors, and HTTP errors still trip regardless of budget.


## [5.11.0] - 2026-08-11

### Fixed
- **Post-compaction rehydration aborted whenever it merged a second batch.** `memory-rehydrate.sh` ranked merged results with `sort_by(-.similarity // -.rrf_score)`, but jq negates `.similarity` before considering the alternative, so a hybrid-search result — which carries `rrf_score` and no `similarity` — raised `null (null) cannot be negated` and the hook exited non-zero with no context injected. It only triggered from the second source prefix onward, which is why it looked intermittent; the existing test supplied a single batch with `similarity` present and never exercised the merge.

### Added
- **`init --mcp-name <name>`** — writes the read-only permission allowlist for a differently-named MCP server in addition to `memories`. Claude Code's `permissions.allow` only accepts a tool glob after a literal, glob-free server segment (`mcp__*__memory_search` is skipped with a warning and auto-approves nothing), so an installer cannot pre-approve tools on a server whose name it does not know. The allowlist stays enumerated per tool rather than collapsing to `mcp__<server>__*`, which would also pre-approve `memory_delete`.

### Fixed
- **Hooks no longer assume the MCP server is called `memories`.** The `PostToolUse` matchers keyed off a hardcoded `mcp__memories__` prefix, so a claude.ai connector — which registers under a UUID (`mcp__843a7d55-…__memory_search`) — produced no telemetry and no post-call behavior. Matchers now key off the tool name (`mcp__.*__memory_`), which is stable across server names.
- **Nested `exec` calls to a UUID-named connector are now observed.** The Codex `exec`-envelope parser only recognized dotted property access (`tools.mcp__…__memory_search`). A UUID server name contains hyphens, which JS parses as subtraction inside a dotted identifier, so real calls to those servers can only appear as `tools["mcp__…__memory_search"]` — the exact form the parser missed. It now reads both quote styles and padded brackets.
- **`uninstall` now removes the read-only permission allowlist — and only the rules it owns.** Both the Claude Code and Codex adapters wrote allow-rules on install and never removed them, so every uninstall left them behind; `--mcp-name` widened the leak. Install now records the rules it actually introduced in `~/.config/memories/install-state.json`, and uninstall removes exactly that set. Provenance is required rather than inferred from the rule's shape: `mcp__<server>__memory_search` is indistinguishable from an unrelated memory product's rule, and `--mcp-name` values cannot be re-derived later. So a rule the user already had, a third party's identically-shaped rule, and every rule on a machine where this installer never ran are all left untouched. Installs predating the manifest fall back to the default-`memories` rule set, and only when there is on-disk evidence of an install. Reading the record is non-destructive and the entry is cleared only once cleanup has succeeded, so an uninstall that throws partway through can be retried — consuming it up front stranded the very rules it identified, because the artifacts the fallback infers ownership from were already gone. An emptied `allow`/`permissions` container is pruned rather than left behind as `[]`/`{}`.

## [5.10.0] - 2026-08-11

### Added
- **Cloud-session support** — `.claude/settings.json` is now committed (with a `.gitignore` negation) so Claude Code cloud sessions, which start from a fresh clone and cannot see gitignored files, get the hook layer rather than connector tools only. README gains a "Cloud coding sessions" section covering the tools-vs-hooks split, the required environment variables, and the network allowlist step that otherwise fails silently.
- **`MEMORIES_ENABLED`** — explicit opt-in/opt-out for the hooks, alongside the existing `MEMORIES_DISABLED` kill switch.
- **`MEMORIES_HOOK_BUDGET_MS`** (default 5000, matching the `hooks.json` SessionStart timeout) — the budget for the new end-to-end deadline.

### Changed
- **Hooks are silent by default when unconfigured.** With no `MEMORIES_URL` (and no `backends.yaml`), hooks now exit before any network call, file write, or warning — a repo can ship the plugin setting without imposing warnings, latency, or a log file on contributors who never opted in. Precedence: `MEMORIES_DISABLED` > `MEMORIES_ENABLED` > auto-detect on configuration presence.
- **One resolver for backend configuration.** The activation gate, backend loader, health check, and every warning now resolve through the same `_resolve_backends_file` (precedence: `MEMORIES_BACKENDS_FILE` > `$CLAUDE_PROJECT_DIR/.memories/backends.yaml` > `$CWD/.memories/backends.yaml` > `~/.config/memories/backends.yaml`), so they can no longer disagree about which backend is in play.
- **Per-backend circuit breaker.** Breaker state is tracked per backend instead of globally, and health is derived from the routed search set rather than declaration order, so one unhealthy backend no longer suppresses searches against healthy ones.
- **End-to-end hook deadline.** SessionStart/SubagentStart recall now derives every request timeout from the remaining budget and stops issuing searches when it is exhausted, emitting whatever context it gathered. Partial context delivered on time replaces complete context discarded at the timeout.

### Fixed
- **Silent credential failure.** `/health` is unauthenticated, so a correct `MEMORIES_URL` with a missing or wrong `MEMORIES_API_KEY` previously passed the health check and then returned nothing forever. A 401 on the authenticated search is now reported as a credential problem, and the unreachable case names the cloud allowlist as a likely cause.
- **Crash after a backend went down.** `_health_check`'s breaker-open early return left a variable unset that callers interpolate under `set -u`, so every subsequent hook invocation exited 1 with "unbound variable" and produced no output.
- Claude Code plugin manifest (`.claude-plugin/plugin.json`) added — the plugin previously could not describe itself to a marketplace or to `claude --plugin-dir`.

## [5.9.0] - 2026-08-10

### Added
- **Remote MCP server for the claude.ai connector** — `mcp-server/remote/` adds an OAuth 2.1 (authorization-code + mandatory PKCE, dynamic client registration) + Streamable HTTP front door in front of the existing Memories backend, so Claude web/mobile can connect to Memories as a custom connector without a local MCP client. New `mcp-server/Dockerfile.remote` and a profile-gated `remote-mcp` service in `docker-compose.yml` (`docker compose --profile remote-mcp up -d`; disabled on a plain `docker compose up`), plus a commented-out reference block in the standalone compose file for non-repo deployments. README and GETTING_STARTED document setup (password-hash/token-secret generation, tunnel exposure, adding the connector in claude.ai).

## [5.8.1] - 2026-08-10

### Changed
- npm listing: `mcp-server/README.md` added (rendered on npmjs.com), plus `keywords`, `homepage`, `bugs`, and `author` fields in the package manifest.

## [5.8.0] - 2026-08-10

### Added
- **`memories-mcp` npm package: installer/manager CLI** — `npx memories-mcp init` (bin: `memories`) replaces the shell-based `install.sh` flow with a single cross-platform command. Subcommands: `init` (detect + wire), `doctor` (status per target + backend health + deployed-vs-package version check), `update` (re-run wiring after an upgrade), `uninstall`. Flags: `--claude` / `--codex` / `--cursor` / `--generic` (restrict targets; default auto-detect), `--url` / `--api-key` (backend config), `--dry-run` (print the plan, write nothing), `--yes` (non-interactive). Adapters cover Claude Code (hooks + `memories`/`memories-setup` skills + MCP entry + marked `CLAUDE.md` block), Codex (hooks + MCP/developer-instructions marked blocks in `config.toml`), Cursor (`~/.cursor/mcp.json` + shared Claude-side hooks via "Third-party skills", with an on-screen reminder to enable that setting and restart), and a generic target that prints an MCP client snippet (`npx -y memories-mcp` + `MEMORIES_URL`/`MEMORIES_API_KEY`) for any other MCP-capable client. Windows has no bash, so hooks are unsupported there — `init`/`doctor`/`uninstall` restrict to the generic target automatically.
- **Backend bootstrap** — when the configured backend fails its health check, interactive `init` (no `--yes`) offers to provision it with Docker: writes `~/.config/memories/docker-compose.yml` from the bundled standalone compose file and runs `docker compose up -d`, polling until healthy. Declining prints the exact manual steps. `--yes` skips the offer entirely (logs the unreachable backend and continues without it). A Docker failure is caught and logged rather than aborting the rest of the wiring.
- 65 Node tests (`cd mcp-server && npm test`) cover argument parsing, all four adapters, backend health/bootstrap, and the doctor/uninstall/update flows.

### Changed
- **Client assets consolidated into `mcp-server/assets/`** — hooks, skills, `CLAUDE.md` rules, and the backend's standalone compose file moved from `plugin/`, `integrations/{claude-code,codex}/`, and `plugins/memories/skills/` into `mcp-server/assets/{claude-code,codex,backend}/`, so the npm package can ship them via its `files` field. `mcp-server/package.json` gained `bin.memories-mcp` (MCP server) and `bin.memories` (this CLI).

### Deprecated
- **`integrations/claude-code/install.sh`** — now prints a one-time `[DEPRECATED]` banner pointing at `npx memories-mcp init`. It still works this release (unchanged behavior otherwise) and remains the only path for OpenCode and OpenClaw, which the npm CLI does not yet wire. It will be removed in the next release.
- **Compat symlinks for the old asset paths** (`plugin -> mcp-server/assets/claude-code`, `integrations/claude-code/hooks`, `integrations/codex/hooks`, `integrations/codex/memory-codex-notify.sh`, `plugins/memories/skills/memories`) — kept this release so existing checkouts and `install.sh` keep working unmodified. Removed alongside `install.sh` next release.

No breaking changes in this release: all old paths resolve via the symlinks above, `install.sh` behaves identically apart from the new banner, and the backend/API are untouched.

**Publication note:** `memories-mcp` is now published; current setup uses the
portable `npx -y memories-mcp@latest` installer. The historical shell installer
remains only as a deprecated compatibility path for targets it still covers.

## [5.7.2] - 2026-07-14

### Fixed
- **MCP server self-reported version was stuck at 5.4.0** — the `McpServer` constructor's version string was missed by three releases of version bumps (the bump grep searched for the previous version only). Now 5.7.2.
- **Codex automatic recall is now fully observable** — short prompts use current Codex rollout transcript payloads instead of silently skipping retrieval, every prompt and SessionStart recall records its automatic search count, and the PostToolUse observer recognizes memory calls nested inside Codex `exec` envelopes.
- **Usage analytics count and attribute automatic retrievals** — hook and MCP requests carry client/session/invocation attribution, `/usage` can filter by session, `memory_get` operations are counted, and the dashboard keeps unknown-source rows visible instead of filtering them out.

### Changed
- **Docs refreshed to v5.7.1 reality** — README capabilities/tool table/API reference catch up with 5.6–5.7 features (write doctrine + `on_duplicate`, `memory_update` / `POST /memory/{id}/supersede`, secret redaction, circuit breaker, paginated conflicts); README quick start uses the HTTPS clone URL and standalone `docker-compose.yml` (same fix GETTING_STARTED got in 5.7.0); `docs/api.md` documents the previously-missing endpoints (`/memory/conflicts/resolve`, `/memory/archive-batch`, `/memory/merge`, `/memory/missed`, `/maintenance/enforce-policies`, both supersede variants) with verified request shapes; `docs/api-coverage.md` parity table updated; cloud-sync quick-start curl includes the required API key. Point-in-time artifacts moved to `docs/archive/` (Qdrant cutover plan, Feb benchmark); stale March-era `docs/generated/` hermes output deleted (regenerable).

### Removed
- **Transcript watcher (hookless capture)** — removed two days after shipping in 5.7.0. Its premise ("Claude Desktop does not fire per-turn or Stop hooks") no longer holds: a hook-probe experiment on Claude Code runtime 2.1.170 verified that Desktop-app local sessions fire SessionStart, UserPromptSubmit (with context injection reaching the model), Stop, PostToolUse, and SessionEnd, and that the plugin's own Stop hook submits extraction from Desktop sessions (backend logged `Extract queued … context=stop` at the probe session's Stop). The earlier gap was real but was closed upstream (PATH/env fixes landed April 2026; parity observed after an app restart picked up the current runtime). Hook-based capture is the single path again; the watcher's daemon, launchd agent, tests, and docs are gone. If a genuinely hookless client ever matters, resurrect from the 5.7.0 tag — and note PR #79 (closed unmerged) fixed a watermark-on-failure data-loss bug the 5.7.0 watcher shipped with.

## [5.7.1] - 2026-06-12

### Fixed
- **Concurrent `save()` calls no longer crash or cross-contaminate** — the atomic metadata/config save (added in 5.6.0) wrote every call to the same fixed temp file (`metadata.json.tmp`), so concurrent savers (extraction worker, API threadpool, maintenance jobs) renamed each other's temp away mid-cycle: the loser crashed with `[Errno 2] No such file or directory` (seen in production as `llm_extract: Failed to execute UPDATE for fact`, silently dropping the extracted update) and the winner could install a half-written file. `save()` now writes to a unique `mkstemp` temp per call (cleaned up on failure); a regression test hammers `save()` from 8 threads (84/120 calls crashed before the fix).
- **Deflaked `test_extraction_dry_run` worker race** — `POST /memory/extract` returns 202 before the async extract worker dequeues the job, but the dry-run tests asserted on the captured profile immediately after the POST and let the `run_extraction` patch expire — on slow CI runners the worker lost the race (3 red runs across develop/main/PR #77 on 2026-06-10 alone, each passing on rerun). The tests now condition-wait for the capture inside the patch context instead of racing the queue.
- **MCP server refuses redirecting backend URLs instead of silently corrupting requests** — `fetch` follows a 301/302 by re-issuing POST as GET (per spec), so an `http://` MEMORIES_URL behind an https-upgrading edge (Cloudflare) produced opaque `405 Method Not Allowed` on `/search` and `/memory/{id}/supersede` while GET tools (`memory_stats`, `memory_count`) kept working — a half-broken state that pointed everywhere but the URL scheme. `memoriesRequest` now sends `redirect: "manual"` and fails loudly with the redirect target ("Point this backend's URL at the redirect target") on real redirect statuses (301/302/303/307/308 — a 304 still surfaces as a plain API error), and the multi-backend fan-out aggregates per-backend failure reasons instead of a bare "All backends failed" (which would otherwise have swallowed the redirect diagnosis). Covered by `smoke-redirect.mjs` (`npm run smoke:redirect`: single-backend refusal with zero downgraded requests, multi-backend reason surfacing, 304 passthrough), wired into the pytest stdio suite.

## [5.7.0] - 2026-06-10

### Added
- **Transcript watcher (hookless capture)** — `scripts/transcript_watcher.py` tails the JSONL transcript directory and, when a session goes idle, submits new messages to extraction. Closes the capture gap for **Claude Desktop** and any local client that writes transcripts but never fires Stop hooks (desktop recalls at SessionStart but otherwise captured nothing). Per-session UUID watermark (in `~/.config/memories/watcher-state.json`) makes it idempotent across idle bursts and restarts; source is `claude-code/<project>` via worktree-aware git-common-dir resolution, so watcher- and hook-captured memories share recall; skips when the backend is unhealthy. launchd agent + `integrations/launchd/install-watcher.sh` (install/uninstall/status); docs in `docs/transcript-watcher.md`.
- **Secret redaction** — `transcript_hygiene.redact_secrets` replaces credential-shaped content (AWS/GitHub/OpenAI-style keys, JWTs, bearer tokens, URL credentials, Slack/Telegram tokens, `api_key=...` assignments) with `[REDACTED:<type>]` before any extraction LLM call or stored fallback (`EXTRACT_REDACT_SECRETS`, default on). Stored memories are re-injected into agent contexts, so one pasted token used to become a permanent leak. A context guard suppresses non-secrets — placeholder values (`<DBPASS>`, `[PASSWORD]`, `${VAR}`), env-var NAME references, localhost/loopback DSNs, `supabase-demo`/local-dev/format-example content — so legitimate memories (DSN templates, config docs, public demo keys) are left intact while real credentials still redact. `scripts/redact_corpus.py` sweeps the existing corpus (dry-run default, masked previews only); `--execute` supersedes each hit with redacted text and destroys the archived original — the one supersede case where history is deliberately not kept.
- **Hook circuit breaker** — after any backend call fails, a breaker file (`~/.config/memories/backend-down`, cooldown `MEMORIES_BREAKER_COOLDOWN`, default 60s) makes every subsequent hook invocation skip backend calls instantly instead of paying full curl timeouts (~8s measured per prompt with a sick backend). One half-open retry after the cooldown; success resets. While open, the UserPromptSubmit hook says "memory backend is unreachable" instead of the misleading "no stored memories matched".
- **`memory_update` MCP tool + `POST /memory/{id}/supersede`** — agents finally have an update verb: the new text replaces the memory, the old version is archived with a supersedes link (pinned memories refuse with 409 until unpinned). Previously the MCP surface was add/delete-only, so even a willing agent could not correct a stale fact deliberately.
- **Dates on search results** — MCP `memory_search` hits now render `[YYYY-MM-DD]` from `document_at`/`created_at`, so agents can discount stale facts at a glance.
- **Conflict-queue drain** — `resolve_conflicts` resolves `conflicts_with` markers under newest-wins: the newer of the pair stays live, the older is **archived** with a `supersedes` link (recoverable, never deleted). Pinned losers and undated pairs stay queued marked `needs_review`; orphaned markers (other side gone or already archived) are cleared. Exposed as `POST /memory/conflicts/resolve` (dry-run by default; unscoped key required) and as a daily scheduled maintenance job (3:30 UTC, `MAINTENANCE_CONFLICT_DRAIN`, capped by `MAINTENANCE_CONFLICT_MAX`, default 200/run). `GET /memory/conflicts` now annotates entries held for review.

### Changed
- **Write doctrine: corrections supersede instead of being eaten** — `supersede()` now ARCHIVES the original (with `superseded_by` pointer and a `supersedes` link from the new memory) instead of hard-deleting it, and adds the new memory first so a crash can never lose data. New `add_with_doctrine` write path: a colliding write (similarity ≥ dedup threshold) supersedes the blocker when the texts differ materially, skips with the blocking id surfaced when near-identical (≥ `DOCTRINE_IDENTICAL_THRESHOLD`, default 0.97), and never touches pinned blockers. `POST /memory/add` gains `on_duplicate: add|skip|supersede` (legacy behavior unchanged when omitted, but dedup skips now report `blocked_by` + a hint). MCP `memory_add` defaults to `on_duplicate=supersede` — "weight is now 79kg" finally updates "weight is 78kg" instead of being dropped as a duplicate.

### Fixed
- **webui "Export All Memories" works** — the button called `/memories?limit=10000`, which the endpoint rejects (limit caps at 5000), so the only export affordance in the UI failed with a 422 every time. It now streams `GET /export` (NDJSON, no cap) and downloads `.ndjson`.
- **Quickstart first command works** — `git clone` uses HTTPS instead of SSH (which fails for anyone without GitHub keys), and the start command uses the standalone `docker-compose.yml` instead of `docker-compose.snippet.yml` (a merge-into-your-own-compose snippet with no standalone services, broken as a first command for ~4 months).
- **`memory_conflicts` is paginated** — `GET /memory/conflicts` takes `limit` (default 50, max 500) and `offset` and reports `total`/`has_more`; the MCP tool defaults to 20 per page. A single unpaginated call used to dump the entire queue (70KB observed) into the agent's context.

## [5.6.0] - 2026-06-10

### Fixed
- **Pruner can no longer destroy pinned or archived memories** — `find_prune_candidates` excludes pinned (operator-protected) and archived (supersede-chain version history) memories; `delete_memory` refuses pinned ids without `force=true` (HTTP 409 from the API); bulk `delete_memories` silently skips pinned ids and reports them as `skipped_pinned`. This is the guard the June 7 prune incident lacked (271 memories hard-deleted, including version history).
- **Backup rotation sorts by mtime with per-prefix retention** — rotation previously sorted by NAME descending, so a `pre_delete` backup could be evicted by the very call that created it while alphabetically-later stale backups survived. Rotation now keeps the N most recent by mtime plus the 2 most recent of every prefix class.
- **Atomic metadata/config save with `.bak` fallback** — `save()` writes tmp + fsync + `os.replace` and refreshes a `.bak` of the previous good file; `load()` falls back to `.bak` on a corrupt `metadata.json` (preserving the corrupt file for inspection) instead of crash-looping.
- **Nightly consolidation actually works now — and safely** — `find_clusters` compared RRF rank-fusion scores (structurally ≤ ~0.017) against a 0.75 cosine threshold, so no cluster ever formed; it now uses vector-only cosine search. `consolidate_cluster` adds the merged memories before deleting originals (originals survive any add failure), rejects unparseable LLM responses instead of storing raw text over deleted memories, and skips clusters containing pinned/archived members.

### Added
- **CI workflow** — pytest, MCP server install + syntax, hook-script `bash -n`, and a Docker image build with an in-image `import app` check (the exact gap that caused the v5.5.1 crash-loop patch).

## [5.5.1] - 2026-06-10

### Fixed
- **Docker image missing new modules** — `embedding_space.py` and `transcript_hygiene.py` were not in the Dockerfile COPY list, so the 5.5.0 image crash-looped at boot (`ModuleNotFoundError`). Both are now shipped; an import-graph check against the COPY list caught no other gaps.

## [5.5.0] - 2026-06-10

### Added
- **`relative_score` on search results** — `/search`, `/search/batch`, `/search/evidence`, and `/search/explain` results now carry `relative_score` (`score / max(score)` of the returned set, `(0, 1]`, `1.0` = top of set). Hybrid `rrf_score` values are Reciprocal Rank Fusion sums (`weight * 1/(rank + 60)` per signal) structurally bounded near `1/60 ≈ 0.017`, so consumers rendering them as percentages showed a useless 0-2%. Ratio-to-top was chosen over min-max so near-tied results don't render as 0%. Normalization is per result set and strictly monotone — ranking order and ties are provably unchanged. Raw `rrf_score`/`similarity` fields and `threshold` semantics (raw vector similarity) are untouched.
- **Modern-embedder upgrade path** — the embedder is now fully env-selectable: `EMBED_BASE_URL`/`EMBED_API_KEY` point the `openai` provider at any OpenAI-compatible endpoint (e.g. oMLX), `EMBED_DIMENSION` declares and validates the vector size, and `EMBED_QUERY_PREFIX`/`EMBED_DOC_PREFIX` support asymmetric prefix models (nomic-embed, arctic-embed). Candidate evaluation is documented in `docs/designs/embedder-upgrade.md` — including the sampled tier-1 A/B (n=120) in which nomic-embed-text-v1.5 scored recall@5 0.942 vs MiniLM's 0.958, failing the +3pt promotion gate. **The default embedder remains all-MiniLM-L6-v2**; this release ships the migration rails, not a cutover.
- **Explicit embedding spaces** — non-default embedders resolve to collections named with model+dimension (`memories__<model>_<dim>d`), and a sidecar registry (`data/embedding_spaces.json`) records each collection's embedding signature; the engine refuses to write vectors into a collection created with a different signature (catching same-dimension model swaps that dimension checks miss). `EMBED_COLLECTION` pins an exact name; `EMBED_ALLOW_SPACE_REBIND=1` opts into in-place rebinds.
- **`scripts/reembed.py`** — blue/green re-embedding migration: builds a new Qdrant collection from existing payload text (resumable cursor state, progress/ETA logging, `--max-rps` rate limiting), `verify` samples old-vs-new top-k neighbor overlap, and `cutover` re-points `EMBED_*` config in an env file only behind `--execute` (dry-run by default, automatic backup, printed rollback values; the source collection is never modified).
- **Recall feedback loop** — surfaced-vs-used telemetry now closes the loop on hook-recalled memories:
  - `memory-query.sh` logs `candidate_ids` on `prompt_evaluated` events for every prompt with injected candidates (local telemetry only; ids still never enter model context for active-search prompts).
  - The PostToolUse observers (Claude Code, Codex) log `memory_ids` touched by each memory tool call, from tool input ids plus unambiguous `id=N` / `(id: N)` response markers; the OpenCode plugin logs argument-derived `memory_ids`.
  - `scripts/apply_memory_feedback.py` — batch applier that tallies per-memory used/ignored over closed follow-up windows and posts `useful`/`not_useful` through the existing `/search/feedback` mechanism (consumed by `feedback_weight` ranking). Dry-run by default, idempotent via an event cursor file, bounded by `--max-actions`.
  - `scripts/active_search_metrics.py --prune-report` — lists chronically-surfaced-never-used memories as REVIEW candidates (report only, never auto-deletes); the summary now includes `candidate_surfacings`, `candidates_used`, and `candidates_ignored`.
  - `memory_search` MCP results now include `id=N` per hit (previously compact/timeline modes only), so follow-up usage is id-derivable and agents can call `memory_get` / `memory_is_useful` directly.
  - Documented the loop in `docs/active-search-monitoring.md`.

- **Transcript hygiene before extraction** — new `transcript_hygiene.clean_transcript()` strips hook-injected context (`<system-reminder>` blocks, `## Retrieved Memories` / `## Relevant Memories` sections, the recall preamble, and `<HookEvent> hook additional context:` blocks) before any extraction LLM call. Applied in `run_extraction()` (two-call, single-call, and training-data capture) and the provider-less fallback path. Fixes the re-ingestion bug where recalled memories injected by hooks were re-extracted as new memories every session (redundant clusters). Transcripts that are pure injection skip the LLM call entirely (`skipped_reason: empty_after_hygiene`). The Claude Code Stop hook additionally drops `<system-reminder>` content items in jq before the per-message clip (defense in depth).
- **Extraction novelty gate** — extraction ADD/FALLBACK_ADD actions now pass an explicit `engine.is_novel()` check before storing; near-duplicates are recorded as `noop` actions with `reason: novelty_gate` and counted in `gated_count`. Controlled by `EXTRACT_NOVELTY_GATE` (default on) and `EXTRACT_NOVELTY_THRESHOLD` (default 0.85, stricter than the 0.90 engine dedup backstop). Fails open on engine errors. Human-approved dry-run commits (`/memory/extract/commit`) bypass the gate.

### Changed
- **Gated per-prompt playbook injection** — the UserPromptSubmit hooks (Claude Code and Codex) now key the full directive memory playbook on prompt SHAPE: prior-work-shaped prompts ("did we", "weren't we", "how does X work", "what version", "is X still", "last time", "resume", "continue", and similar) get the full mandate — including, new, when retrieval returned zero candidates (previously the hook stayed silent exactly when active search mattered most). Prompts that merely matched candidate memories get the Retrieved Memories block with a 2-line preamble instead of the mandate (on real telemetry ~99% of prompts have ≥1 keyword candidate, so candidate-triggered mandates would fire on effectively every prompt). Self-contained prompts with no matches get a 1-line reminder. Mandate wording when injected is unchanged; the gate is exposed as `_playbook_injection_mode` ("full" / "memories" / "minimal") in the hook `_lib.sh` for standalone testing.
- **Stronger default extraction profile** — the DEFAULT profile now ships hygiene rules (`extraction_profiles.DEFAULT_RULES`): always remember decisions + rationale (with until/unless/because boundary conditions), learnings, durable preferences, and deferred work; never remember session narration/running commentary, restated repo code, ephemeral task chatter, or recalled memory text repeated back. Rules now also reach the fact-extraction system prompt (previously AUDN/single-call only). A profile that explicitly sets `rules` (even `{}`) fully replaces the defaults.

### Fixed
- **Worktree sessions now share the repo's memories** — all hooks resolve the project name via the git common dir (`_memories_resolve_project`), so git-worktree checkouts (e.g. Claude Code's `.claude/worktrees/<name>`) recall and capture under the main repo's name instead of a throwaway worktree dir name that made them memory-blind. Non-git directories keep basename behavior.
- **Relevance display no longer shows 0-2% noise for hybrid search** — the MCP server (`memory_search` full + compact, `memory_timeline`), the CLI `search` command, and the web UI now render the set-relative score (`rel NN%`) for hybrid results instead of the raw RRF value, keep absolute percentages for vector `similarity`, and omit the tag entirely against legacy backends without `relative_score`. MCP output includes a legend clarifying that `rel %` is relative to the top result of the search, not an absolute match score.

### Internal / Experimental
- **Shadow extraction fan-out** — opt-in A/B harness that mirrors extraction calls to candidate local models (oMLX/Ollama) and logs JSONL comparisons, without touching the primary path. Inert unless `SHADOW_PROVIDERS` is set; not part of the supported user-facing feature set. Includes `scripts/shadow_compare.py` for offline agreement analysis.

## [5.4.0] - 2026-05-04

### Added
- **First-class OpenCode integration** — installer target, OpenCode MCP config merge, marker-safe Memories skill install, repo-local OpenCode plugin registration, prompt-time recall context, and active-search telemetry with `client=opencode`.
- **Enterprise eval isolation** — eval runners now validate setup before execution, require eval-scoped API keys, reject unsafe production targets by default, and record ready-before/after evidence so eval runs can prove they did not contaminate production data.
- **Active-search behavior evals** — added realistic Codex and Claude Code eval coverage that checks required `memory_search` use, exact project source prefixes, passive-hook-only failures, unnecessary control-case searches, and whether retrieved memory affected the answer.
- **Active-search monitoring** — hooks now emit privacy-safe local JSONL telemetry for required prompts and memory tool calls, with `scripts/active_search_metrics.py` summarizing follow-up rate, passive-risk prompts, exact project searches, and broad/unscoped searches.
- **Temporal evidence surfaces** — added `memory_evidence` and `memory_timeline` support for evidence packets, source/date trails, reference dates, chronological user-fact evidence, and compact MCP retrieval flows.
- **Generic MCP smoke coverage** — added read and write smoke tests for generic MCP clients, including `memory_search`, `memory_get`, `memory_evidence`, `memory_timeline`, `memory_add`, and `memory_extract`.
- **Enterprise audit artifacts** — added the 30-day session audit, active-search monitoring guide, and PR review closure matrix under `docs/`.

### Changed
- Hook recall/search behavior now prefers exact project-scoped prefixes across Claude Code, Codex, learning, and WIP sources before broad family prefixes or unscoped fallback.
- UserPromptSubmit search fan-out now runs unscoped, scoped, and intent-biased searches concurrently, with active-search hook timeout raised to 10 seconds.
- SessionStart guidance now requires active memory search only for prior-work/project-context prompts and explicitly skips self-contained prompts such as arithmetic, translation, formatting, or generic facts.
- Evidence packets now expose honest `older_evidence`, separate dated evidence when the current candidate is undated, prefer dated recency for latest/current queries, and de-duplicate follow-up queries.
- `memory_timeline` query expansion now preserves the original query, includes generic user-confirmed dated-event evidence, accepts cleaned extracted memories for `user_facts_only`, and sorts undated evidence as an explicit unknown-date group.

### Fixed
- Closed the active-search `memory_get` bypass by removing candidate memory IDs from active-search-required hook context and keeping `memory_get` non-compliant in the eval scorer.
- Fixed active-search scorer brittleness around passive-hook-only detection, empty expected answer terms, Codex tool-name parsing, and unnecessary memory searches in control cases.
- Fixed active-search metrics over-crediting by matching each memory search to at most one prompt, and made telemetry write failures visible in the hook log.
- Fixed eval contamination risks by stripping model-provider credentials from Codex and Claude Code eval subprocess environments and failing loudly when required MCP config is missing.
- Fixed LongMemEval retry accounting and single-mode isolation by recording retry metadata, resetting owned temp projects before retry, and cleaning them after completion.
- Fixed setup validation gaps around unknown judge providers and configurable local production ports.
- Replaced bash 4 indirect expansion in hook YAML parsing with `printenv` for macOS bash compatibility.

### Validated

LongMemEval system eval (agent + MCP tools, 20 questions per category, 2 workers, default Sonnet model):

| Category (n=20) | v4.0.0 baseline (full 500q) | v5.4.0 sample | Δ |
|---|---:|---:|---:|
| single-session-user | 87.6% | 91.5% | +3.9pp |
| single-session-assistant | 91.7% | 90.4% | −1.3pp |
| single-session-preference | 74.0% | 84.2% | +10.2pp |
| multi-session | 70.3% | 68.0% | −2.3pp |
| knowledge-update | 80.6% | 82.0% | +1.4pp |
| **temporal-reasoning** | **42.2%** | **85.5%** | **+43.3pp** |
| **Overall (weighted)** | **69.5%** | **83.6%** | **+14.1pp** |

R@5 across all 120 questions: **98.3%**. Retrieval is no longer the bottleneck — gains are from `memory_timeline` + `memory_evidence` + reference-date threading + the active-search hook gate. Multi-session aggregation remains the open gap.

## [5.3.0] - 2026-04-11

### Added
- **Enriched keyword-bag queries** — UserPromptSubmit hook now extracts a keyword-bag (project name, identifiers, version refs, domain nouns) from conversational prompts before searching, stripping filler words that dilute semantic similarity. Tested improvement: 6/10 to 9/10 relevance on real missed-recall prompts.
- **Dual search strategy** — hook searches use two strategies per turn: enriched unscoped (k=6, cross-project) + enriched prefix-scoped (k=3, project-specific), replacing the previous 3x prefix-scoped approach. Catches cross-project context while maintaining project precision.
- **Query intent classifier** — `/search` endpoint detects temporal, comparison, and aggregation intent in queries for smarter routing
- **Temporal intent detection** — search queries with temporal signals (dates, "recent", "last week") are automatically enriched with date-range filters

### Changed
- **Stronger Memory Playbook** — SessionStart hook now injects mandatory recall directives with anti-rationalization table, replacing soft "run memory_search first" language. Pattern matches Anthropic's own memory tool directive style (`IMPORTANT: ALWAYS ... BEFORE`).
- **Stronger CLAUDE.md recall directives** — plugin and global CLAUDE.md "Before responding" sections upgraded with `MUST NOT skip` language and explicit rationalization blockers
- Hook search flow simplified: dropped separate `wip/` and `learning/` prefix-scoped searches (0 results in 95% of cases) in favor of unscoped semantic search that catches all prefix results naturally

## [5.2.0] - 2026-04-07

### Added
- **Auto-feature metrics** — graph search, temporal queries, and auto-linking now tracked in usage analytics
  - `graph_search_events` table tracks activations, graph-influenced result counts, and average graph yield per search
  - `temporal_search_events` table tracks since-only, until-only, and range query usage
  - `links_created` column on `extraction_outcomes` with automatic DB migration
  - `GET /metrics/graph-search` and `GET /metrics/temporal-search` admin endpoints
  - `graph_search` and `temporal_search` sections added to `GET /metrics/quality-summary`
- **Health page UI** — new stat cards (Graph Searches, Temporal Queries, Links Created) and Auto-Features quality panel with detailed breakdowns
- **Extraction eval framework** — `eval/run_extraction_eval.py` and scenario runner for measuring extraction quality

### Fixed
- **Recall hook regression (v5.1.0)** — backend version check killed script with exit code 2 when service unreachable due to unguarded `curl` inside `set -euo pipefail`; now skips version check when health warning already present and guards pipeline with `|| fallback`
- Test fake curl handles GET requests (no POST body) correctly

### Changed
- Extraction training pair collection refactored with richer context (system prompts, AUDN decisions, similar memory payloads)
- Graph search metric counts both pure `graph` and `direct+graph` match types for complete picture of graph influence

## [5.1.0] - 2026-04-04

### Added
- **Claude Code Plugin** — hooks, skills, and CLAUDE.md packaged as a CC plugin in `plugin/` directory with native auto-update via dk-marketplace (#66)
  - SubagentStart recall hook (`memory-subagent-recall.sh`) — injects project memories into Plan, Explore, code-reviewer, and general-purpose subagents at spawn
  - PostToolUse tool observation hook (`memory-tool-observe.sh`) — logs Write/Edit/Bash tool usage to session file for richer extraction context
  - Setup skill (`/memories:setup`) — interactive backend provisioning with Docker, MCP config, and auto-update enforcement
  - Backend version checking in recall hook — warns when running Docker version is behind expected
  - Standalone `docker-compose.standalone.yml` for zero-clone backend deployment
  - Plugin CLAUDE.md with behavioral overrides making memory non-optional
- **Repo-local Codex Plugin** — lightweight Codex plugin at `plugins/memories` with repo marketplace entry in `.agents/plugins/marketplace.json`
  - Reuses the `memories` skill for Codex without creating a second behavior fork
  - Adds a Codex setup skill (`$memories:setup`) that guides the published npm installer without bundling a server or requiring a checkout at runtime
  - Keeps Codex hook, MCP, and `developer_instructions` wiring in the existing installer instead of duplicating machine-specific paths in the cached plugin copy
- Assertive injection framing — recalled memories now include "IMPORTANT: MUST be considered" prefix matching CC's native memory priority language

### Changed
- Extraction fires unconditionally — removed signal keyword filter; the extraction LLM (AUDN) decides what's worth keeping
- Extraction window widened from 2 message pairs / 4K to 4 pairs / 8K chars
- SubagentStop capture widened from Plan/Explore only to all subagent types
- Subagent capture window widened from 6 messages / 4K to 12 messages / 8K chars
- Config guard skips `settings.json` check when running as a plugin (`CLAUDE_PLUGIN_ROOT` set)
- All hook paths updated from `dirname "$0"` to `dirname "${BASH_SOURCE[0]}"` for reliable plugin resolution

### Fixed
- Compaction cluster semantics — `find_similar_clusters()` now tightens union-find clusters by removing members not similar to at least half the group, preventing chain-connected outliers (#38)
- Codex uninstall `local` keyword used outside function scope in `install.sh`
- Codex installer hook merge overwrote existing hooks instead of concatenating arrays
- Hardcoded Plan/Explore filter in `memory-subagent-capture.sh` silently dropped other subagent types despite hooks.json matching all

## [5.0.2] - 2026-03-28

### Added
- **Codex Native Hooks Integration** — full parallel to Claude Code hooks using Codex CLI's 5 hook events
  - `SessionStart`: memory recall with project-scoped search and deferred-work surfacing (no MEMORY.md hydration)
  - `UserPromptSubmit`: prompt-enriched memory search with flexible Codex transcript parsing
  - `Stop`: beefier extraction (500 lines, 10 msg pairs, 8000 chars, no signal filter) compensating for no PreCompact/SessionEnd
  - `PreToolUse`: MEMORY.md write guard
  - `PostToolUse`: memory tool usage logging
- Standalone `hooks.json` config for Codex (writes to `~/.codex/hooks.json`, not `settings.json`)
- Installer updated: copies from `integrations/codex/hooks/`, writes standalone hooks config, safe uninstall by command path

### Changed
- Installer extracts `READONLY_MCP_TOOLS` to top-level constant (DRY)

## [5.0.1] - 2026-03-27

### Fixed
- AUDN DELETE action never fired — rewrote prompt definition to "no longer true and no replacement exists" with concrete example, clearly separated from UPDATE and CONFLICT
- Silent all-ADD fallback on AUDN exception now tagged as `FALLBACK_ADD` and tracked separately through metrics pipeline (DB column, extraction-quality endpoint, quality-summary endpoint)
- `fallback_add` propagated to all downstream consumers: MCP formatter, debug trace builder, execution summary, auto-linking maintenance
- DB migration adds `fallback` column to existing `extraction_outcomes` tables

## [5.0.0] - 2026-03-26

### Added
- **Graph-Aware Search** — memories build a relationship graph automatically (#59, #61, #63)
  - Auto-linking: extraction creates `related_to` graph edges between new memories and similar existing ones
  - PPR scoring: Personalized PageRank replaces flat decay for principled multi-hop graph traversal
  - Link-expanded retrieval: search results enriched with graph-connected neighbors via `graph_weight` param
  - Reserved slot injection: graph-only results guaranteed in top-k (HopRAG-style)
  - Result annotations: `match_type`, `base_rrf_score`, `graph_support`, `graph_via` on every result
  - `graph_weight` param on MCP `memory_search` (default 0.1) and HTTP `/search` (default 0.0)
  - Bidirectional adjacency index + scope-safe subgraph filtering (no cross-prefix leakage)
  - Config: `EXTRACT_MAX_LINKS`, `EXTRACT_MIN_LINK_SCORE`, `SEARCH_PPR_ALPHA`, `SEARCH_PPR_MAX_ITERS`

- **Temporal Reasoning Engine** — stable temporal metadata + date-range search (#64)
  - `document_at` field: optional ISO 8601 date for when source content was created
  - Version preservation: UPDATE archives old memory + creates `supersedes` link (no more hard-delete)
  - `is_latest` flag: distinguishes current versions from superseded ones
  - `since`/`until` filters: date-range search across all methods (hybrid, vector, explain, batch)
  - `last_reinforced_at`: reinforcement separated from content `updated_at`
  - Qdrant payload indexes on `document_at` and `is_latest`
  - MCP `memory_search` gains `since`, `until`, `include_archived` params

- **AUDN Improvements** (#60)
  - Relevance scores in AUDN prompt (was sending 0.0 for all similar memories)
  - Compaction candidate detection flagged in extraction results

- **Eval Framework** (#55-58, #62)
  - Three-tier eval: Tool (raw API), System (agent + MCP), Scenario (conversational)
  - Scalable windowed eval runner with adapter pattern (no Qdrant crashes)
  - MuSiQue 2-hop/3-hop/4-hop benchmark (1,165 questions)
  - Voltis synthetic benchmark (2,000-5,000 memories)
  - `--agent-model` flag for model comparison, `--category` filter
  - Parallel eval workers with thread-safe project isolation

### Changed
- `reinforce()` now updates `last_reinforced_at` instead of `updated_at` (breaking)
- UPDATE action archives old memory instead of deleting (breaking)
- Confidence scoring reads `last_reinforced_at` → `updated_at` → `created_at`
- Recency scoring reads `document_at` → `created_at` → `timestamp`

### Benchmark Results
- Graph search: +20% answer hit rate on 2-hop MuSiQue (100 questions, 0 regressions)
- Support chain recall: +15.3% on 3-hop questions
- LongMemEval system eval baseline: 69.5% (vs supermemory 81.6%)

## [4.0.0] - 2026-03-23

### Added
- **R4: Multi-Backend Routing** — one agent session talks to multiple Memories instances (#53)
  - Config at `~/.config/memories/backends.yaml` with 3 tiers: scenario-based, scenario + overrides, DIY
  - Scenario routing: dev+prod (search both, extract to dev), personal+shared, single instance
  - Env var interpolation for API keys in config (`${VAR_NAME}`)
  - Parallel search fan-out with exact-text dedup and `_backend` provenance tags
  - Refactored duplicated `search_memories()` into shared `_search_memories_multi()` in `_lib.sh`
  - Multi-backend extract routing via `_extract_multi()` — all 7 hooks updated
  - MCP server proxy routing with `Promise.allSettled()` fan-out, all 14 tools updated
  - Node.js + js-yaml for YAML config parsing (no Python/PyYAML dependency)
  - Full backward compatibility — no config file = env var mode = unchanged behavior

## [3.4.0] - 2026-03-23

### Added
- **R3 Wave 4: Lifecycle Policies** — TTL retention, auto-archive with proof, confidence ranking (#52)
  - Per-prefix retention policies: `ttl_days` on extraction profiles (e.g., `wip/` expires after 30 days)
  - Confidence-based auto-archive: `confidence_threshold` + `min_age_days` (archive when confidence decays below threshold)
  - `POST /maintenance/enforce-policies` endpoint (admin only, dry_run=true default)
  - Policy evidence stored in protected `_policy_*` metadata namespace with full audit trail
  - Per-prefix `confidence_half_life_days` separate from extraction half-life (90 vs 30 default)
  - Confidence as 5th RRF signal in hybrid search (`confidence_weight` param)
  - 5-signal weight scaling with combined auxiliary weight guard
  - MCP `memory_search` gets `confidence_weight` param

## [3.3.0] - 2026-03-23

### Added
- **R3 Wave 3: Quality Proof** — LongMemEval benchmark, signal filter, recovery validation (#51)
  - LongMemEval adapter: 500-question benchmark with configurable LLM judge (Anthropic/OpenAI/Ollama)
  - CLI: `memories eval longmemeval` with regression delta tracking per release
  - Signal keyword pre-filter on extraction hooks — skips LLM calls when conversation has no decision/bug/architecture keywords
  - Snapshot round-trip validation test (create → mutate → restore → verify)
  - Import/export round-trip validation test (export → clear → import → verify, plus smart dedup)
  - 21 signal filter pattern tests, 7 import/export tests, 4 snapshot tests
  - Extended `MemoriesClient` with `search()` and `extract()` for eval framework

## [3.2.1] - 2026-03-23

### Fixed
- **R3 Wave 1: Trust Hardening** — 23 trust gaps closed (#50)
  - Auth check added to `/memory/is-novel`, fail-fast for read-only keys on delete
  - Audit trails added for consolidate, prune, index build, deduplicate operations
  - Audit action `delete` renamed to `memory.deleted` (namespace consistency)
  - 9 missing audit actions added to UI lifecycle timeline color map
  - Stale memories label now shows both useful and not_useful counts
  - "Replay" renamed to "Re-search" for honest navigation semantics
  - Version strings synchronized to 3.2.x across all surfaces

## [3.2.0] - 2026-03-22

### Added
- **R2: Retrieval Confidence** — feedback-weighted search ranking, smart queries, operator views (#49)
  - Feedback as 4th RRF signal in hybrid search (`feedback_weight` param)
  - Feedback history endpoint with retraction (`GET /search/feedback/history`, `DELETE /search/feedback/{id}`)
  - Feedback section in lifecycle tab with retract buttons
  - Smarter query construction: file context, key term extraction, intent-based prefix biasing
  - Proactive deferred-work surfacing at session start (`wip/{project}` prefix)
  - `memory_deferred` MCP tool for querying WIP items
  - Problem queries view on Health page (admin only)
  - Stale memories view on Health page (admin only)
  - Search URL parameter support (`#/memories?q=...`) for replay navigation
  - SQLite index on `search_feedback(memory_id)` for efficient feedback lookups

## [3.1.0] - 2026-03-22

### Added
- **R1 B1: Safety Foundations** — pre-delete Qdrant snapshots, pin/protect memories, soft archive (reversible), memory merge with supersedes links, CLI links command (#43)
- **R1 B2: Extraction Engine** — extraction profiles per source prefix, user-definable extraction rules (always/never remember), single-call extraction mode, dry-run with selective commit, missed memory capture flow (#44)
- **R1 B3: UI Write-Path** — 8 features adding write capabilities to operator workbench (#48):
  - Create memory from UI (+ Create button, source/category modal, empty state CTA)
  - Inline edit (click-to-edit text/source/category, pin toggle, archive with undo toast)
  - Enhanced link modal (source + text + confidence display, bidirectional links)
  - Merge memories (side-by-side comparison, editable merged result, archive originals)
  - Bulk actions (multi-select mode with archive/delete/retag/re-source/merge toolbar)
  - Extraction trigger (paste text, dry-run preview, per-fact approve/reject, commit approved)
  - Lifecycle panel (tabbed detail: Overview|Lifecycle|Links, origin block, audit timeline)
  - Conflict resolution modal (Keep A/B/Merge/Defer with soft archive — no permanent deletion)
- 7 reusable UI components in `webui/components.js` (editableField, actionBadge, approvalToggle, bulkSelectMode, memoryCard, timelineEvent, comparisonPanel)
- Shared utilities extracted to `webui/utils.js` (breaks circular ES module imports)
- `resource_id` filter on `GET /audit` endpoint with SQLite index
- Dockerfile: added missing `extraction_profiles.py` COPY

### Fixed
- Extraction mode mapping in UI (aggressive correctly maps to pre_compact prompt)
- Active memory card no longer shows gold left border in browse mode
- Button sizing in memories page toolbar (btn-sm)
- Editable fields use text cursor instead of dashed underline
- Textarea auto-sizes to content height on inline edit

## [3.0.0] - 2026-03-18

### Added
- Qdrant payload filtering with source prefix and metadata filters (#22)
- Recency-weighted search with configurable half-life decay (#22)
- Memory relationships — lightweight graph edges between memories (#23)
  - `POST /memory/{id}/link`, `GET /memory/{id}/links`, `DELETE /memory/{id}/link/{link_id}`
- Conflict detection in AUDN extraction pipeline (#24)
  - New CONFLICT action when memories directly contradict
  - `GET /memory/conflicts` endpoint and `memory_conflicts` MCP tool
- Confidence decay and reinforcement for memories (#25)
  - Automatic exponential decay with configurable half-life
  - Reinforcement on access (search hits boost confidence)
- Event-driven architecture with SSE and webhooks (#26)
  - `GET /events/stream` for real-time memory events
  - Webhook registration and delivery with retry
- Embedding model migration via `POST /maintenance/reembed` (#27)
  - Staged rollback — embeds before destroying collection
- Extended Python client SDK with links, events, and reembed (#28)
- Memory compaction — find and merge similar memory clusters (#29)
  - `POST /maintenance/compact` (dry-run discovery)
  - `POST /maintenance/consolidate` (LLM-powered merge)
- Search quality feedback loop (#30)
  - `POST /search/feedback` for explicit relevance signals
  - `GET /metrics/search-quality` for rank and feedback metrics
- Extraction quality dashboard (#31)
  - Per-source extraction metrics and outcome tracking
- Audit log for multi-user operations (#32)
  - Append-only trail with query and retention
  - `GET /audit/log` endpoint
- Load testing harness with benchmarks (#33)
- Search explainability — `POST /search/explain` with full scoring breakdown (#41)
- Extraction debug trace via `debug=true` on extract requests (#41)
- Quality efficacy endpoints — `GET /metrics/quality-summary`, `GET /metrics/failures` (#41)
- 6 benchmark scenarios for agentic memory evaluation (#41)
- 5 new Claude Code hooks: PostCompact rehydration, PostToolUse observability, PreToolUse MEMORY.md guard, SubagentStop capture, ConfigChange watchdog (#41)
- Shared hook library `_lib.sh` with logging, health check, log rotation (#41)
- Permission auto-approve for read-only memory MCP tools (#41)
- Configurable hook thresholds via 10 new env vars (#41)
- `MEMORIES_EXTRACT_SOURCE` override for scoped API keys (#41)
- Response hints refactored from case/esac to JSON lookup table (#41)
- Deployment guide (`docs/deployment.md`) (#41)
- API coverage matrix (`docs/api-coverage.md`) (#41)

### Fixed
- Include source on update/link events for scoped filtering (#34)
- Lock down search-quality feedback/metrics endpoints to caller scope (#35)
- Add real rollback to reembed after destructive migration starts (#36)
- Preserve webhook delivery for events emitted from worker threads (#37)
- Clarify compaction cluster semantics with clear docstrings (#38)
- Record real source when admin/env deletes are audited (#39)
- Fix search-quality metrics to count batch searches and honor period (#40)

### Changed
- SKILL.md updated with hook lifecycle, auto-memory hydration, and manual vs automatic extraction documentation
- Hook scripts use guarded `_lib.sh` sourcing with no-op fallbacks for backward compatibility

## [2.1.0] - 2026-03-15

### Fixed
- Scoped extraction hardening:
  - `/memory/extract` now requires explicit `source` for scoped non-admin keys
  - extraction AUDN flow now scopes similar-memory context and update/delete execution to allowed prefixes
  - `/memory/extract/{job_id}` now enforces job visibility by admin/owner/source scope
- Scoped read/write hardening:
  - `/memory/delete-by-source` now enforces per-memory source authorization for scoped keys
  - `/memories` now returns scope-correct `total` for scoped keys
  - `/memories/count` now counts only accessible memories and rejects disallowed source filters
- Admin-only endpoint hardening:
  - `/usage` now requires admin privileges
  - `/backups` now requires admin privileges
- Codex notify parity hardening:
  - `memory-codex-notify.sh` now supports transcript fallback, broader payload variants, and scoped-source overrides via `MEMORIES_SOURCE_PREFIX` / `MEMORIES_SOURCE`

### Changed
- Improved Claude memory follow-up responses to avoid meta-phrasing and sound more natural
- Deduplicated prefix matching and jq textify logic in hook scripts

### Docs
- Added quick operating rules to memories skill for faster agent onboarding
- Added memory routing directive to integration setup guides
- Cleaned up roadmap, removed completed items
- Clarified Codex setup prerequisites (`npm install` in `mcp-server`, `jq`/`curl`, running service)
- Added explicit guidance for merging Codex `notify` config when an existing `notify` entry is already present
- Added scoped-key guidance for Codex notify source overrides and client-aware source-prefix conventions in skill/setup docs

## [2.0.0] - 2026-03-05

### Added
- Full CLI with 30+ commands covering all API endpoints (`memories` command)
- Agent-first output: auto-detect TTY for human-friendly display, JSON when piped
- Command groups: core, batch, delete-by, admin, backup, sync, extract, auth, config
- Layered configuration: CLI flags > config file > env vars > defaults
- Stdin support for piped input on add, upsert, batch, and extract commands
- Shell completion support via Click
- Streaming NDJSON export with source prefix, date range filters
- Multi-strategy import: `add` (raw), `smart` (novelty + timestamp), `smart+extract` (LLM for borderline)
- Auto-backup before import with `--no-backup` override
- Source prefix remapping during import

## [1.5.0] - 2026-03-05

### Added
- **Multi-auth**: prefix-scoped API keys with three role tiers (`read-only`, `read-write`, `admin`)
  - `POST /api/keys` — create keys (admin-only, shown once)
  - `GET /api/keys` — list keys with usage stats
  - `PATCH /api/keys/{id}` — update name, role, prefixes
  - `DELETE /api/keys/{id}` — revoke keys (soft-delete)
  - `GET /api/keys/me` — caller identity and role
- Prefix enforcement on all read/write endpoints — scoped keys only see/modify their allowed prefixes
- Web UI: API Keys management page (admin-gated)
- `key_store.py` — SQLite-backed key store with SHA-256 hashing
- `auth_context.py` — request-scoped role and prefix enforcement

### Changed
- `verify_api_key` now checks both env `API_KEY` (implicit admin) and DB-managed keys
- All API endpoints now receive `AuthContext` via `request.state.auth`
- Existing `API_KEY` env var continues to work unchanged (backward compatible)

## [1.4.0] - 2026-03-04

### Changed
- **Web UI v2**: Complete redesign with sidebar navigation, 5 pages (Dashboard, Memories, Extractions, API Keys, Settings), Arkos-inspired dark/light theme with CSS custom properties, list+detail memory view with grid toggle, global semantic search, responsive mobile layout with collapsible sidebar, and toast notifications
- Usage analytics dashboard with period selector, operations breakdown, and extraction token costs
- Jump-to-page pagination with page size selector and source prefix dropdown filter
- Security hardened: XSS prevention via escHtml(), no global function pollution, encoded query params, Content-Type only on POST/PUT

## [1.3.0] - 2026-03-04

### Added
- `memory_extract` MCP tool — synchronous wrapper around async extraction API with internal polling and AUDN (Add/Update/Delete/Noop) lifecycle management

### Changed
- Memories skill v2: restructured from 2 to 3 responsibilities (Read, Write, Maintain)
  - Write now uses hybrid approach: `memory_add` for simple facts, `memory_extract` for lifecycle operations
  - New Maintain responsibility covers updates, deletes, and cleanup
  - Decision table guides tool selection based on situation and cost

## [1.2.0] - 2026-03-04

### Added
- Memories skill (`skills/memories/SKILL.md`) — Claude Code skill for disciplined memory capture and proactive recall
  - Hard triggers: explicit "remember this" requests bypass judgment gates
  - Soft triggers: architectural decisions (including implicit), deferred work, non-obvious fixes, phase transitions
  - Proactive recall: searches memories before clarifying questions and when entering domains with prior context
  - Source prefix convention: `claude-code/{project}`, `learning/{project}`, `wip/{project}`
  - Eval results: +43.5% pass rate vs baseline across 8 scenarios, ~11% token overhead

## [1.1.0] - 2026-03-03

### Added
- Efficacy eval harness (`eval/`) — A/B benchmarking framework that measures how much Memories improves AI assistant performance
- 11 YAML-defined test scenarios across coding (4), recall (4), and compounding (3) categories
- Deterministic rubric scoring (`contains` with weighted rubrics) and optional LLM-as-judge
- Claude Code executor with `--strict-mcp-config` for full MCP isolation
- Auto-memory cleanup: purges stale `~/.claude/projects/cc_eval*` dirs at startup and per-run
- Configurable category-weighted aggregation (coding 40%, recall 35%, compounding 25%)
- JSON report output and human-readable summary formatter
- CLI entrypoint: `python -m eval [--category] [--scenario] [-v]`
- Shell wrapper: `./eval/run.sh` with health checks and environment setup
- 82 tests covering all eval components
- Baseline results: overall delta **+0.86** (with=1.00, without=0.14)

## [1.0.0] - 2026-02-28

First stable release of Memories — a local-first memory layer for AI assistants.

### Added
- Hybrid search (BM25 + vector) with FAISS/Qdrant backends
- Full CRUD API with auth, chunking, and batch operations
- MCP server for Claude Code, Desktop, and Codex integration
- Automatic extraction pipeline with AUDN (Add/Update/Delete/Noop)
- LLM provider abstraction (Anthropic, OpenAI, Ollama, ChatGPT OAuth)
- Folder/namespace organization for memories
- Sparse IDs to eliminate full reindex on deletes
- BYOK embeddings via OpenAI-compatible providers
- Opt-in usage analytics with SQLite persistence
- WebUI Memory Observatory with folder sidebar, usage dashboard
- WebUI pagination: page sizes up to 500, editable offset for direct jumping
- Interactive installer for Claude Code, Codex, and Cursor
- Claude Code auto-memory MEMORY.md hydration from Memories MCP
- OpenClaw QMD bridge for unified memory_search
- Codex-native memory integration
- S3-compatible cloud sync for automatic backups
- Google Drive off-site backup scripts
- Embedder hot-reload controls and observability
- Bulk delete by source prefix and memory count endpoints
- Extraction quality overhaul with maintenance system
- Periodic memory trim loop and process RSS metrics
- Docker multi-target builds (core/extract images)

### Fixed
- macOS compatibility guard for MEMORY.md hydration
- Folder sidebar hover jitter with overlay approach
- Qdrant storage space handling
- Cursor integration (cwd fallback for missing transcript fields)
- OAuth token exchange and HTTP transport
- Embedder migration stability
- API key auth exemption for Docker healthchecks
- Bounded extraction queue with backpressure (429 retry hints)

### Performance
- Replaced PyTorch with ONNX Runtime — image size from 2GB to 649MB

### Security
- Comprehensive hardening across API, Docker, hooks, and auth
- Secrets pattern scanning before commits
