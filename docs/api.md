# Memories API Reference

Full REST API reference for the Memories service. The v6 server has no Swagger page at `/docs`. The OpenAPI file is at `http://localhost:8900/openapi.json`. Open it in an OpenAPI viewer.

All endpoints accept/return JSON. Optional auth via `X-API-Key` header (enabled when `API_KEY` env var is set).

---

## Route index

The server serves 107 routes: the 95 routes of the Python server v5.19.0, and 12 new routes ("new" in the table). The sections after this index describe the most used routes in detail. Each route in this table needs `X-API-Key` when `API_KEY` is set, except the routes in the "Public" group.

| Group | Method and path | Purpose |
|---|---|---|
| Public | `GET /health` | Status and version. With the env key, also the counts and the extract queue. |
| Public | `GET /health/ready` | Compares the Qdrant count with the catalog count. 503 on a mismatch. |
| Public | `GET /openapi.json` | The OpenAPI file. |
| Public | `GET /ui` | The web UI page. |
| Public | `GET /ui/static/{*path}` | The web UI files. |
| Keys | `GET /api/keys/me` | The role, the prefixes and the type of the calling key. |
| Keys | `POST /api/keys` | Make a managed key (admin). |
| Keys | `GET /api/keys` | List the managed keys (admin). |
| Keys | `PATCH /api/keys/{key_id}` | Change the name, the role or the prefixes of a key (admin). |
| Keys | `DELETE /api/keys/{key_id}` | Revoke a key (admin). |
| Audit | `GET /audit` | Read the audit log. Query: `limit`, `offset`, `action`, `key_id`, `resource_id` (admin). |
| Audit | `POST /audit/purge` | Delete old audit rows (admin). |
| Promotions | `GET /promotions` | List the project promotion candidates. |
| Promotions | `GET /promotions/{candidate_id}` | Get one candidate. |
| Promotions | `POST /promotions/{candidate_id}/approve` | Approve a candidate. |
| Promotions | `POST /promotions/{candidate_id}/reject` | Reject a candidate. |
| Read | `GET /memory/{memory_id}` | Get one memory. |
| Read | `POST /memory/get-batch` | Get memories by ID. |
| Read | `GET /memories` | List memories (pages). |
| Read | `GET /memories/count` | Count memories. |
| Read | `GET /folders` | List the source folders with counts. |
| Read | `GET /stats` | Index statistics. |
| Read | `GET /memory/{memory_id}/links` | List the links of a memory. |
| Read | `GET /memory/conflicts` | List the memories that conflict. |
| Read | `GET /sources` | Each source with its count of active and archived memories (new). |
| History | `GET /changes` | The changes of the memories, with the old text (new). |
| History | `GET /changes/projects` | The changes in groups of one project (new). |
| History | `POST /changes/{change_id}/undo` | Take one change back (new). |
| History | `POST /changes/{change_id}/redo` | Do a change again after an undo (new). |
| Write | `POST /memory/add` | Add a memory. |
| Write | `POST /memory/add-batch` | Add memories. |
| Write | `POST /memory/upsert` | Add or update a memory by key. |
| Write | `POST /memory/upsert-batch` | Upsert memories. |
| Write | `PATCH /memory/{memory_id}` | Change the text, the source or the metadata of a memory. |
| Write | `DELETE /memory/{memory_id}` | Delete a memory. |
| Write | `POST /memory/delete-batch` | Delete memories by ID. |
| Write | `POST /memory/delete-by-source` | Delete the memories whose source contains a pattern. |
| Write | `POST /memory/delete-by-prefix` | Delete the memories below a source prefix. |
| Write | `DELETE /memories` | Delete the memories below `?source=`. |
| Write | `POST /memory/supersede` | Replace a memory with a new text. |
| Write | `POST /memory/{memory_id}/supersede` | Replace a memory with a new text (ID in the path). |
| Write | `POST /memory/merge` | Merge memories into one. |
| Write | `POST /memory/archive-batch` | Archive memories by ID. |
| Write | `POST /memory/{memory_id}/link` | Add a link. |
| Write | `DELETE /memory/{memory_id}/link/{target_id}` | Remove a link. |
| Write | `POST /folders/rename` | Move a source folder to a new name (admin). |
| Write | `POST /memory/conflicts/resolve` | Resolve conflicts. |
| Write | `POST /memory/deduplicate` | Find or remove duplicates (admin). |
| Write | `POST /memory/missed` | Record a memory that recall missed. |
| Search | `POST /search` | Hybrid search. |
| Search | `POST /search/batch` | Run more than one search. |
| Search | `POST /search/explain` | Search with the score parts of each result. |
| Search | `POST /search/evidence` | Search, with an evidence packet. |
| Search | `POST /memory/is-novel` | Check if a text is new. |
| Search | `POST /search/feedback` | Record feedback on a search result. |
| Search | `GET /search/feedback/history` | List the feedback. |
| Search | `DELETE /search/feedback/{feedback_id}` | Retract feedback. |
| Extraction | `POST /memory/extract` | Queue an extraction job. |
| Extraction | `GET /memory/extract/{job_id}` | Get a job. |
| Extraction | `POST /memory/extract/commit` | Store the facts of a client-side extraction. |
| Extraction | `GET /extract/status` | The extract provider and the queue. |
| Extraction | `GET /extraction/profiles` | List the extraction profiles. |
| Extraction | `GET /extraction/profiles/{*prefix}` | Get the profile of a prefix. |
| Extraction | `PUT /extraction/profiles/{*prefix}` | Set the profile of a prefix. |
| Extraction | `DELETE /extraction/profiles/{*prefix}` | Remove the profile of a prefix. |
| Maintenance | `GET /maintenance/status` | The jobs that run each day, and the days of history (new). |
| Maintenance | `POST /maintenance/consolidate` | Merge clusters with the LLM. `?dry_run=` (default `true`). Needs an extract provider (admin). |
| Maintenance | `POST /maintenance/prune` | Prune stale memories. `?dry_run=` (default `true`) (admin). |
| Maintenance | `POST /maintenance/enforce-policies` | Apply the retention policies (admin). |
| Maintenance | `POST /maintenance/compact` | Find clusters of similar memories (admin). |
| Maintenance | `POST /maintenance/reembed` | Re-embed every memory (admin). |
| Maintenance | `POST /maintenance/embedder/reload` | Reload the embedder (admin). |
| Maintenance | `POST /index/build` | Build the index from files (admin). |
| Backups | `GET /backups` | List the backups (admin). |
| Backups | `POST /backup` | Make a backup. `?prefix=` (default `manual`) (admin). |
| Backups | `POST /restore` | Restore a backup (admin). |
| Backups | `GET /snapshots` | List the snapshots (admin). |
| Backups | `POST /snapshots` | Make a snapshot (admin). |
| Backups | `POST /snapshots/{name}/restore` | Restore a snapshot (admin). |
| Backups | `GET /export` | Export memories as NDJSON. |
| Backups | `POST /import` | Import NDJSON. |
| Cloud Sync | `GET /sync/status` | Always `enabled: false`. The v6 server has no Cloud Sync. |
| Cloud Sync | `POST /sync/upload` | Always 400 "Cloud sync not configured". |
| Cloud Sync | `POST /sync/download` | Always 400 "Cloud sync not configured". |
| Cloud Sync | `GET /sync/snapshots` | Always 400 "Cloud sync not configured". |
| Cloud Sync | `POST /sync/restore/{backup_name}` | Always 400 "Cloud sync not configured". |
| Events | `GET /events/stream` | Server-sent events. |
| Events | `GET /events/recent` | The recent events. |
| Events | `POST /webhooks` | Add a webhook. |
| Events | `GET /webhooks` | List the webhooks. |
| Events | `DELETE /webhooks/{webhook_id}` | Remove a webhook. |
| Usage and metrics | `GET /usage` | Usage counts. `?period=` (default `7d`). |
| Usage and metrics | `GET /metrics` | Request metrics as JSON. |
| Usage and metrics | `GET /metrics/prometheus` | The same metrics in the Prometheus text format (new in v6). |
| Usage and metrics | `GET /metrics/history?hours=24` | Stored metric samples (new in v6, admin). |
| Usage and metrics | `GET /metrics/activity` | Searches, new memories and cost in equal steps of time (new, admin). |
| Usage and metrics | `GET /metrics/clients` | Each tool with its last save, and if it is silent (new, admin). |
| Usage and metrics | `GET /questions` | What the tools asked, and the memories that they got (new, admin). |
| Usage and metrics | `GET /ratings` | The newest ratings of the search results (new, admin). |
| Usage and metrics | `GET /metrics/search-quality` | Search quality. |
| Usage and metrics | `GET /metrics/extraction-quality` | Extraction quality. |
| Usage and metrics | `GET /metrics/quality-summary` | Quality summary. |
| Usage and metrics | `GET /metrics/failures` | Failed requests. |
| Usage and metrics | `GET /metrics/problem-queries` | Queries with poor results. |
| Usage and metrics | `GET /metrics/stale-memories` | Memories that search does not use. |
| Usage and metrics | `GET /metrics/graph-search` | Graph search counts. |
| Usage and metrics | `GET /metrics/temporal-search` | Temporal search counts. |

---

## Health & Status

### GET /health

Basic health check. Returns service status and summary stats.

**Response:**
```json
{"status": "ok", "version": "...", "total_memories": 150, "model": "all-MiniLM-L6-v2"}
```

### GET /health/ready

Readiness probe. Returns 200 when the service is fully loaded and ready to serve requests.

### GET /stats

Detailed index statistics: total memories, dimension, model name, index size, backup count, last updated.

### GET /metrics

Operational metrics: per-route latency percentiles, error counts, queue depth, memory trend, embedder reload state.

**Query params:**
- None

### GET /usage

Usage analytics over a time period.

**Query params:**
- `period` (string, default `"7d"`): One of `today`, `7d`, `30d`, `all`
- `hours` (int, 1 to 8760, optional): The last `hours`, in place of `period`. The routes `/metrics/search-quality`, `/metrics/extraction-quality`, `/metrics/graph-search` and `/metrics/temporal-search` have it too
- `session_id` (string, optional): Restrict API operation totals to one attributed session

Operation rows include totals grouped by source, client, session, and
invocation. Callers can attach attribution with `X-Memories-Client`,
`X-Memories-Session-Id`, and `X-Memories-Invocation`.

---

### GET /questions

What the tools asked, the newest question first (admin). A hook asks the same question in many scopes at one time. These searches are one question. The server keeps the questions for `HISTORY_DAYS`, and only with `USAGE_TRACKING=true`.

**Query params:** `since` (default 24 hours ago), `memory_id` (each question whose answer had this memory), `project`, `unanswered` (bool), `limit` (default 20, max 200), `offset`.

**Response:**
```json
{
  "enabled": true,
  "questions": [
    {"id": 7, "ts": "2026-12-21T18:04:05Z", "query": "Which port does the API use?", "project": "myapp",
     "client": "codex", "session_id": "", "times": 3, "count": 1, "results": [{"memory_id": 42, "match_type": "hybrid"}]}
  ],
  "total": 12,
  "unanswered": 1
}
```

### GET /metrics/clients

Each tool of the last 90 days (admin): `searches`, `conversations` and `by_hand` in the last `hours` (default 24), `last_seen`, `last_saved` and `silent`. A tool is silent when all these conditions are true:

- It saved on 3 or more of the last 14 days.
- It saved nothing for 48 hours.
- The server had requests on 2 or more days after its last save.

`GET /metrics/activity?hours=24&points=48` gives the searches, the new memories, the failed conversations and the cost in equal steps of time. `GET /ratings?hours=168&limit=20` gives the newest ratings of the search results.

---

## Events

### GET /events/stream

Server-Sent Events stream for real-time memory lifecycle events. Emits events for `memory.added`, `memory.updated`, `memory.deleted`, `memory.linked`, and `extraction.completed`.

**Query params:**
- `event_type` (string, optional): Filter to a single event type

**Response:** SSE stream with `id`, `event`, and `data` fields.

### GET /events/recent

Return recent event history (last 100 events).

**Query params:**
- `limit` (int, default 50): Max events to return

**Response:**
```json
{"events": [{"type": "memory.added", "data": {"id": 42}, "timestamp": "..."}], "count": 1}
```

### POST /webhooks

Register a webhook callback URL for memory events (admin only).

**Request body:**
| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `url` | string | *required* | Callback URL |
| `events` | string[] | all types | Event types to subscribe to |

### GET /webhooks

List registered webhooks (admin only).

### DELETE /webhooks/{id}

Delete a registered webhook (admin only).

---

## Search

### POST /search

Semantic or hybrid search over memories.

**Request body:**
| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `query` | string | *required* | Natural language search query |
| `k` | int | 5 | Number of results to return |
| `threshold` | float | 0.0 | Minimum similarity score (0-1) |
| `hybrid` | bool | true | Use hybrid BM25+vector search (recommended) |
| `vector_weight` | float | 0.7 | Weight for vector vs BM25 in hybrid mode |
| `source_prefix` | string | null | Filter results to memories whose source starts with this prefix |
| `source_prefixes` | string[] | null | The same with more than one prefix. Not with `source_prefix` |
| `recency_weight` | float | 0.0 | Recency boost weight (0.0=off, 1.0=heavily favor recent). Hybrid mode only |
| `recency_half_life_days` | float | 30.0 | Half-life in days for recency decay |
| `feedback_weight` | float | 0.0 | Weight for feedback-based ranking (0=disabled) |
| `confidence_weight` | float | 0.0 | Weight for confidence-based ranking (0=disabled) |
| `graph_weight` | float | 0.0 | Weight for graph-based link expansion (0=disabled). Linked memories get a bonus score via PPR traversal |
| `since` | string | null | Filter to memories at or after this ISO 8601 date |
| `until` | string | null | Filter to memories at or before this ISO 8601 date |
| `include_archived` | bool | false | Include archived/superseded memories (needed for version history queries) |

**Response:**
```json
{
  "results": [
    {"id": 42, "text": "...", "source": "...", "rrf_score": 0.0167, "relative_score": 1.0, ...}
  ],
  "query": "...",
  "count": 1
}
```

**Result scoring fields:**
| Field | Mode | Description |
|-------|------|-------------|
| `similarity` | `hybrid: false` | Absolute cosine similarity (0-1). Safe to render as a percentage |
| `rrf_score` | `hybrid: true` | Raw Reciprocal Rank Fusion value (`weight * 1/(rank + 60)` summed per signal, plus graph bonuses). Structurally bounded near `1/60 ≈ 0.017` — only meaningful relative to other results of the same response. Never render as an absolute percentage |
| `relative_score` | both | Strength relative to the top result of this result set, in `(0, 1]` (`score / max(score)`; `1.0` = best of set). Ranking order is identical to the raw score (ties stay ties). Not comparable across different searches. Use this for display |

`relative_score` is also present on `/search/batch` (normalized per query result set), `/search/evidence`, and `/search/explain` results. The `threshold` request param is unchanged: it still filters on raw vector `similarity` (0-1) in both modes.

### POST /search/evidence

Search memories and return the same result list plus an agent-facing evidence packet. Use this for current/latest/temporal questions where the caller needs the newest candidate, older evidence, source/date trail, confidence, and follow-up queries instead of a flat hit list.

The request body is the same as `POST /search`.

**Response:**
```json
{
  "query": "latest deploy target",
  "count": 2,
  "results": [{"id": 2, "text": "..."}],
  "evidence_packet": {
    "current_answer": {"id": 2, "source": "codex/project", "date": "2026-04-01T00:00:00Z", "text": "..."},
    "supporting_memories": [],
    "older_conflicting_memories": [{"id": 1, "source": "codex/project", "date": "2026-02-01T00:00:00Z", "text": "..."}],
    "source_date_trail": [{"id": 2, "relation": "current"}, {"id": 1, "relation": "older"}],
    "confidence": {"level": "medium", "reasons": ["Packet includes older evidence that may conflict or be superseded."]},
    "follow_up_queries": ["latest deploy target"]
  }
}
```

### POST /search/batch

Execute multiple search queries in one request.

**Request body:**
```json
{
  "queries": [
    {"query": "first query", "k": 5},
    {"query": "second query", "hybrid": true}
  ]
}
```

**Response:** Array of search result sets, one per query.

---

## Add Memories

### POST /memory/add

Add a single memory.

**Request body:**
| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `text` | string | *required* | Memory content (1-50000 chars) |
| `source` | string | *required* | Source identifier (1-500 chars) |
| `deduplicate` | bool | true | Skip if a very similar memory exists |
| `metadata` | object | null | Optional key-value metadata |

**Response:**
```json
{"id": 42, "message": "Memory added", "deduplicated": false}
```

### POST /memory/add-batch

Add multiple memories at once. Batches are processed in internal chunks of 100 to avoid timeouts. Max 500 items per request.

**Request body:**
```json
{
  "memories": [
    {"text": "...", "source": "..."},
    {"text": "...", "source": "...", "metadata": {"tag": "v1"}}
  ],
  "deduplicate": true
}
```

**Response:**
```json
{"success": true, "ids": [10, 11], "count": 2, "message": "Added 2 memories"}
```

---

## Get Memories

### GET /memory/{id}

Fetch a single memory by ID. Includes computed `confidence` score (0.0-1.0) based on exponential decay from last reinforcement timestamp (90-day half-life). Memories are reinforced when accessed in search results.

**Response:**
```json
{"id": 42, "text": "...", "source": "...", "created_at": "...", "updated_at": "...", "confidence": 0.87}
```

### POST /memory/get-batch

Fetch multiple memories by IDs.

**Request body:**
```json
{"ids": [1, 2, 3]}
```

**Response:**
```json
{"memories": [...], "count": 3}
```

---

## Delete Memories

### DELETE /memory/{id}

Delete a single memory by ID.

**Query params:**
- `force` (bool, default `false`): Delete a pinned memory too
- `purge` (bool, default `false`): Keep no text of the memory in the history. Without it, the text stays in `changes.db` for `HISTORY_DAYS`, so that an undo can bring the memory back

### DELETE /memories?source=\<prefix\>

Bulk delete all memories whose source starts with the given prefix. Single HTTP call replaces N individual deletes.

**Query params:**
- `source` (string, required): Source prefix to match

**Response:**
```json
{"count": 47}
```

**Example:**
```bash
curl -X DELETE "http://localhost:8900/memories?source=team/old-project/" \
  -H "X-API-Key: $API_KEY"
```

### POST /memory/delete-batch

Delete multiple memories by IDs.

**Request body:**
```json
{"ids": [1, 2, 3], "purge": false}
```

`purge` works as in `DELETE /memory/{id}`.

### POST /memory/delete-by-source

Delete all memories matching a source substring pattern.

**Request body:**
```json
{"source_pattern": "credentials"}
```

### POST /memory/delete-by-prefix

Delete all memories whose source starts with a prefix.

**Request body:**
```json
{"source_prefix": "team/project/"}
```

---

## Update Memories

### PATCH /memory/{id}

Partial update of a memory.

**Request body:**
| Field | Type | Description |
|-------|------|-------------|
| `text` | string | New text (optional) |
| `source` | string | New source (optional) |
| `metadata_patch` | object | Key-value pairs to merge into metadata |

### POST /memory/upsert

Create or update a memory by source+key. If a memory with the same source and key exists, it is updated; otherwise a new one is created.

**Request body:**
```json
{
  "text": "...",
  "source": "team/project/file",
  "key": "entity-1",
  "metadata": {"owner": "team"}
}
```

### POST /memory/upsert-batch

Batch upsert.

**Request body:**
```json
{"memories": [{"text": "...", "source": "...", "key": "..."}]}
```

### POST /memory/supersede

Replace one memory with another by request body.

**Request body:**
```json
{"old_id": 42, "new_text": "corrected fact", "source": "optional — defaults to the original's"}
```

### POST /memory/{id}/supersede

Replace memory `{id}` with new text. The old version is **archived** (recoverable, visible in timelines) with a supersedes link from the new memory; pinned memories refuse with 409 until unpinned. This is the endpoint the `memory_update` MCP tool calls.

**Request body:**
```json
{"text": "corrected fact", "source": "optional", "metadata": {}}
```

### GET /changes

What changed in the memories, the newest change first. The server keeps each change with the old text and the new text for `HISTORY_DAYS` (default 30) in `changes.db`. A scoped key gets only the changes of its sources.

**Query params:**
| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `since` | string | 24 hours ago | ISO 8601 time |
| `kind` | list | all | `added`, `replaced`, `edited`, `moved`, `category`, `archived`, `restored`, `redone`, `deleted` |
| `memory_id` | int | null | All changes of one memory |
| `project` | string | null | The source after its first `/` |
| `limit` | int | 50 | Page size (max 500) |
| `offset` | int | 0 | Pagination offset |

Each row has `id`, `ts` (milliseconds since 1970), `kind`, `memory_ids`, `old_ids`, `source`, `old_text`, `new_text`, `old_value` and `new_value` (the source or the category), `client`, `reason`, `count`, `can_undo` and `undone_at`. `counts` has the number of memories of each kind in this time. A write of more than 1,000 memories leaves one row with their number and no texts.

With `HISTORY_DAYS=0`, the reply is `{"enabled": false, ...}` with no rows.

`GET /changes/projects?since=&kind=&each=3` gives the same rows in groups of one project, the largest group first.

### POST /changes/{id}/undo

Take one change back. The body is `{}`, or `{"keep": "both"}` to keep the old memory and the new memory after a `replaced` change. The key must be able to write each source of the change. The reply is 409 if the memory changed again after this change.

An undo of a delete makes the memory again with the same ID. Links from other memories do not come back.

`POST /changes/{id}/redo` does the change again after an undo. After an undo of a delete, it replies 409.

### GET /memory/conflicts

List memories flagged as conflicting with existing memories. Conflicts are detected during extraction when the AUDN pipeline identifies contradictory facts that may both be valid. Entries held for review (pinned losers, undated pairs) are annotated.

**Query params:**

| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `limit` | int | 50 | Page size (max 500) |
| `offset` | int | 0 | Pagination offset |
| `deferred` | bool | false | List the conflicts that a person put aside |

**Response:**
```json
{
  "conflicts": [
    {
      "id": 42,
      "text": "We chose SQLite for caching",
      "source": "claude-code/myapp",
      "conflicts_with": 10,
      "conflicting_memory": {
        "id": 10,
        "text": "We chose Redis for caching",
        "source": "claude-code/myapp"
      }
    }
  ],
  "count": 1,
  "total": 7,
  "offset": 0,
  "has_more": true
}
```

### POST /memory/conflicts/resolve

Drain the conflict queue under newest-wins: the newer memory of each pair stays live, the older is archived with a supersedes link (never deleted). Pinned losers and undated pairs stay queued as `needs_review`; orphaned markers are cleared. Dry-run by default; requires an unscoped key.

**Request body:**
```json
{"dry_run": true, "max": 200}
```

`max` caps resolutions per run (0 = unlimited).

### POST /memory/archive-batch

Archive multiple memories by ID in one call (archived memories leave search but remain recoverable).

**Request body:**
```json
{"ids": [1, 2, 3]}
```

### POST /memory/merge

Merge several memories into one: the merged result is added and the sources are archived with supersedes links.

**Request body:**
```json
{"ids": [1, 2, 3]}
```

At least 2 ids required.

### POST /memory/missed

Report a memory that should have been recalled for a query but wasn't (feeds recall-quality telemetry). Exposed as the `memory_missed` MCP tool.

### POST /maintenance/enforce-policies

Run lifecycle policies (per-prefix TTL, confidence-based auto-archive) on demand instead of waiting for the daily maintenance job. `dry_run` is a query parameter (default `true`): `POST /maintenance/enforce-policies?dry_run=false`.

---

## Novelty Check

### POST /memory/is-novel

Check if text is already known before adding it.

**Request body:**
| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `text` | string | *required* | Text to check |
| `threshold` | float | 0.88 | Similarity threshold (higher = stricter) |

**Response:**
```json
{"is_novel": true, "threshold": 0.88, "most_similar": {"text": "...", "similarity": 0.72}}
```

---

## Browse & Count

### GET /memories

List memories with offset-based pagination and optional source prefix filter.

**Query params:**
| Param | Type | Default | Max | Description |
|-------|------|---------|-----|-------------|
| `offset` | int | 0 | - | Starting position |
| `limit` | int | 20 | 5000 | Number of memories to return |
| `source` | string | null | - | Source prefix filter (returns memories whose source starts with this value) |
| `ids` | list | null | - | Only these IDs, for example `1,2,3` |
| `project` | string | null | - | The source after its first `/` |
| `tool` | string | null | - | The source before its first `/` |
| `category` | string | null | - | `decision`, `learning` or `detail` |
| `archived` | bool | null | - | Only archived memories, or only active memories |
| `pinned` | bool | null | - | Only pinned memories, or only the other ones |
| `order` | string | null | - | `new`, `old` or `used` (the most used first). Without it, the order is by ID |
| `uses` | bool | false | - | Add `uses`, the count of the answers that had the memory in the last 30 days |

**Response:**
```json
{
  "memories": [...],
  "total": 2172,
  "offset": 0,
  "limit": 20
}
```

**Pagination example:**
```bash
# Page 1
curl "http://localhost:8900/memories?limit=100&source=team/"

# Page 2
curl "http://localhost:8900/memories?offset=100&limit=100&source=team/"
```

### GET /memories/count

Count memories, optionally filtered by source prefix. Lightweight alternative to listing when you only need the count.

**Query params:**
- `source` (string, optional): Source prefix filter

**Response:**
```json
{"count": 2172}
```

**Example:**
```bash
curl "http://localhost:8900/memories/count?source=team/project/"
```

### GET /folders

List unique source-based folders with memory counts.

**Response:**
```json
{"folders": [{"name": "team", "count": 50}], "total": 150}
```

### POST /folders/rename

Batch-rename a folder by updating the source prefix on all matching memories.

---

## Deduplication

### POST /memory/deduplicate

Find and optionally remove duplicate memories.

**Request body:**
| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `threshold` | float | 0.90 | Similarity threshold for duplicate detection |
| `dry_run` | bool | true | Preview only; set false to actually remove |
| `archive` | bool | false | Archive the duplicates and do not delete them. The undo of the history brings them back |

---

## Index Operations

### POST /index/build

Rebuild the index from source files.

**Request body:**
```json
{"sources": ["file1.md", "file2.md"]}
```

### POST /maintenance/embedder/reload

Manually reload the embedder runtime (reclaims memory).

### POST /maintenance/reembed

Re-embed all memories with the current or a new embedding model. Creates a backup before re-embedding. Admin only.

**Request body:**
| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `model` | string | null | New model name (omit to re-embed with current model) |

**Response:**
```json
{"status": "completed", "old_model": "all-MiniLM-L6-v2", "new_model": "all-MiniLM-L12-v2", "memories_processed": 150, "dimension": 384}
```

### POST /maintenance/consolidate

Merge clusters of similar memories with the LLM. The query parameter `dry_run` defaults to `true`: the server only reports the clusters. Set `dry_run=false` to merge. The route needs an extract provider. Admin only.

**Response:** `{"clusters_found": 2, "dry_run": true, "results": [...]}`

### POST /maintenance/prune

Archive stale detail memories. A candidate is a memory that no search returned, that is older than 60 days, and that is not pinned, not archived, not a decision or a learning, and not in a `project/` source. A prune does not delete: `PATCH /memory/{id}` with `archived: false` brings a memory back.

**Query params:**
- `dry_run` (boolean, default `true`): count the candidates and change nothing
- `sample` (int, 0 to 100, optional): Add the first `sample` candidates with their text

One run archives at most 500 memories. The reply has `candidates`, `pruned` (the count of archived memories) and `dry_run`. Admin only.

---

## Backups

### GET /backups

List available backups.

### POST /backup

Create a manual backup.

**Query params:**
- `prefix` (string, default `"manual"`): Backup name prefix

### POST /restore

Restore from a named backup.

**Request body:**
```json
{"backup_name": "manual_20260213_120000"}
```

---

## Cloud Sync (not in v6)

The v6 server has no Cloud Sync. The five `/sync` routes stay for client compatibility:

- `GET /sync/status` answers `{"enabled": false, "message": "Cloud sync not configured"}`.
- `POST /sync/upload`, `POST /sync/download`, `GET /sync/snapshots` and `POST /sync/restore/{backup_name}` answer HTTP 400 `{"detail": "Cloud sync not configured"}`.

All five routes are admin only.

---

## Extraction (Optional)

Requires `EXTRACT_PROVIDER` to be configured. Async-first: returns 202 with a job ID.

### POST /memory/extract

Submit a conversation transcript for fact extraction.

**Request body:**
| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `messages` | string | *required* | Conversation transcript |
| `source` | string | *required* | Source identifier (used for project context) |
| `context` | string | `"stop"` | Hook context: `stop`, `pre_compact`, `session_end`, `after_agent` |

**Response (202):**
```json
{"job_id": "abc-123", "status": "queued"}
```

### GET /memory/extract/{job_id}

Poll extraction job status.

**Response:**
```json
{"job_id": "abc-123", "status": "completed", "result": {"actions": [...], "extracted_count": 3, "stored_count": 2}}
```

### GET /extract/status

Extraction subsystem status: enabled/disabled, provider, model, queue depth.
