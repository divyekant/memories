# Memories API Reference

Full REST API reference for the Memories service. Interactive Swagger UI is available at `http://localhost:8900/docs` when the service is running.

All endpoints accept/return JSON. Optional auth via `X-API-Key` header (enabled when `API_KEY` env var is set).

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
- `session_id` (string, optional): Restrict API operation totals to one attributed session

Operation rows include totals grouped by source, client, session, and
invocation. Callers can attach attribution with `X-Memories-Client`,
`X-Memories-Session-Id`, and `X-Memories-Invocation`.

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
{"ids": [1, 2, 3]}
```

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

### GET /memory/conflicts

List memories flagged as conflicting with existing memories. Conflicts are detected during extraction when the AUDN pipeline identifies contradictory facts that may both be valid. Entries held for review (pinned losers, undated pairs) are annotated.

**Query params:**

| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `limit` | int | 50 | Page size (max 500) |
| `offset` | int | 0 | Pagination offset |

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

Consolidate memory index (compact IDs, rebuild vectors).

### POST /maintenance/prune

Archive stale detail memories. A candidate is a memory that no search returned, that is older than 60 days, and that is not pinned, not archived, not a decision or a learning, and not in a `project/` source. A prune does not delete: `PATCH /memory/{id}` with `archived: false` brings a memory back.

**Query params:**
- `dry_run` (boolean, default `true`): count the candidates and change nothing

One run archives at most 500 memories. The reply has `candidates`, `pruned` (the count of archived memories) and `dry_run`.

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

## Cloud Sync (Optional)

### GET /sync/status

Cloud sync connection status.

### POST /sync/upload

Upload current state to cloud storage.

### POST /sync/download

Download state from cloud storage.

### GET /sync/snapshots

List available cloud snapshots.

### POST /sync/restore/{backup_name}

Restore from a specific cloud backup.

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
