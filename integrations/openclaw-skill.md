---
name: memories
version: 2.2.0
description: Use when recalling past decisions, project history, preferences, or learnings; storing new facts or insights; searching what was previously discussed or built. Provides persistent semantic memory across sessions via the Memories service.
metadata:
  clawdbot:
    emoji: "🧠"
    requires:
      commands:
        - curl
        - jq
---

# Memories

Local semantic memory using Memories vector search + BM25 hybrid retrieval (Docker service).

## Features

- **Fast**: <20ms semantic searches
- **Hybrid**: BM25 keyword + Memories vector search (RRF fusion)
- **Local**: 100% on-device, no external APIs
- **Secure**: Localhost-only Docker service
- **Backed up**: Automatic backups before operations
- **Independent**: Survives OpenClaw upgrades
- **CRUD**: Full create, read, update, delete support
- **QMD Bridge**: Sync Memories into OpenClaw's native `memory_search` via QMD
- **Graph search**: Related memories linked automatically, surfaced via `graph_weight` param
- **Temporal search**: `since`/`until` date-range filters, `document_at` timestamps on memories
- **Version tracking**: UPDATE archives old version with `supersedes` link, searchable with `include_archived`

## Prerequisites

- Docker service running: `docker ps | grep memories`
- If not running: `cd /path/to/memories && docker compose up -d memories`

### Making API key available to OpenClaw

OpenClaw agents run inside the gateway process and do not automatically inherit shell env vars
from `~/.config/memories/env` or your shell profile. Add Memories credentials to the gateway
config so `$MEMORIES_API_KEY` and `$MEMORIES_URL` are available in skill exec calls:

```bash
openclaw config patch '{"env": {"vars": {"MEMORIES_URL": "http://localhost:8900", "MEMORIES_API_KEY": "your-key"}}}'
```

Or edit `~/.openclaw/openclaw.json` directly under `env.vars`, then restart the gateway.

---

## OpenClaw QMD Bridge Integration

### The Problem

OpenClaw's built-in `memory_search` tool only queries its native backends (built-in SQLite or QMD). Memories runs as a separate Docker service with its own vector index. Without a bridge, Memories content is invisible to `memory_search` — the agent must explicitly call Memories API functions to access it.

### The Solution

A sync script exports all Memories content as grouped markdown files into a directory that QMD indexes as a collection. This makes Memories content discoverable through OpenClaw's native `memory_search` alongside workspace files and session transcripts.

For writes, the agent dual-writes: storing insights in both workspace markdown files (for QMD) and the Memories API (for the vector index). This keeps both systems in sync.

### Architecture

```
┌─────────────────────────────────────────────────────┐
│  OpenClaw memory_search (unified query)             │
│  ├── memory files (MEMORY.md + memory/*.md)         │  ← QMD collection: memory
│  ├── session transcripts                            │  ← QMD collection: sessions-<agentId>
│  └── Memories content (synced)                      │  ← QMD collection: memories-<agentId>
│           ↑                                         │
│     sync script (daily)                             │
│           ↑                                         │
│     Memories API (localhost:8900)                    │
└─────────────────────────────────────────────────────┘

Writes:
  Agent ──→ memory/YYYY-MM-DD.md  (QMD indexes directly)
       └──→ POST /memory/add      (Memories API, synced to QMD via script)
```

### Setup: QMD Bridge Sync Script

Create this script in your workspace (e.g. `scripts/sync-memories-to-qmd.sh`):

```bash
#!/bin/bash
# Sync Memories → QMD collection for unified memory_search
# Run daily via heartbeat or cron to keep QMD in sync with Memories.
set -euo pipefail

MEMORIES_API="${MEMORIES_API:-http://localhost:8900}"
MEMORIES_API_KEY="${MEMORIES_API_KEY:-}"
MEMORIES_ENV_FILE="${MEMORIES_ENV_FILE:-$HOME/.config/memories/env}"
AGENT_ID="${OPENCLAW_AGENT_ID:-jack}"
STATE_DIR="${OPENCLAW_STATE_DIR:-$HOME/.openclaw}"
EXPORT_DIR="$STATE_DIR/agents/$AGENT_ID/qmd/memories-export"
COLLECTION="memories-$AGENT_ID"

if [[ -f "$MEMORIES_ENV_FILE" ]]; then
  set -a
  source "$MEMORIES_ENV_FILE"
  set +a
fi

export XDG_CONFIG_HOME="$STATE_DIR/agents/$AGENT_ID/qmd/xdg-config"
export XDG_CACHE_HOME="$STATE_DIR/agents/$AGENT_ID/qmd/xdg-cache"

# Auth header (optional — only needed if MEMORIES_API_KEY is set)
CURL_HEADERS=()
if [[ -n "$MEMORIES_API_KEY" ]]; then
  CURL_HEADERS+=(-H "X-API-Key: $MEMORIES_API_KEY")
fi

# Check API is up
if ! curl -sf "${CURL_HEADERS[@]}" "$MEMORIES_API/health" >/dev/null 2>&1; then
  echo "❌ Memories API not responding at $MEMORIES_API"
  exit 1
fi

mkdir -p "$EXPORT_DIR"

TOTAL=$(curl -sf "${CURL_HEADERS[@]}" "$MEMORIES_API/health" | python3 -c "import sys,json; print(json.load(sys.stdin).get('total_memories',0))")
echo "📦 Exporting $TOTAL memories from Memories..."

# Export all memories and write as grouped markdown files
python3 - "$MEMORIES_API" "$EXPORT_DIR" "$MEMORIES_API_KEY" << 'PYEOF'
import json, os, re, sys, urllib.request

api = sys.argv[1]
export_dir = sys.argv[2]
api_key = sys.argv[3] if len(sys.argv) > 3 else ""

# Clean old exports
for f in os.listdir(export_dir):
    if f.endswith('.md'):
        os.remove(os.path.join(export_dir, f))

# Fetch all memories (paginated)
memories = []
offset = 0
while True:
    url = f"{api}/memories?offset={offset}&limit=100"
    req = urllib.request.Request(url)
    if api_key:
        req.add_header("X-API-Key", api_key)
    resp = urllib.request.urlopen(req)
    data = json.loads(resp.read())
    batch = data.get("memories", [])
    memories.extend(batch)
    if len(batch) < 100:
        break
    offset += 100

# Group by top-level source folder
folders = {}
for m in memories:
    source = m.get('source', 'uncategorized') or 'uncategorized'
    folder = source.split('/')[0] if '/' in source else source
    folder = re.sub(r'[^\w\-]', '_', folder)
    folders.setdefault(folder, []).append(m)

# Write one markdown file per folder
count = 0
for folder, mems in folders.items():
    filepath = os.path.join(export_dir, f"{folder}.md")
    with open(filepath, 'w') as f:
        f.write(f"# Memories: {folder}\n\n")
        f.write(f"> Auto-synced from Memories project\n")
        f.write(f"> {len(mems)} entries\n\n")
        for m in mems:
            text = m.get('text', '').strip()
            source = m.get('source', '')
            ts = (m.get('timestamp') or '')[:10]
            f.write(f"## [{source}] ({ts})\n\n{text}\n\n---\n\n")
            count += 1

print(f"✅ Exported {count} memories to {len(folders)} files")
PYEOF

# Create or update QMD collection
if qmd collection list 2>/dev/null | grep -q "$COLLECTION"; then
  echo "🔄 Updating QMD collection '$COLLECTION'..."
  qmd update -c "$COLLECTION" 2>&1 | tail -3
else
  echo "📁 Creating QMD collection '$COLLECTION'..."
  qmd collection add --name "$COLLECTION" "$EXPORT_DIR" '**/*.md' 2>&1
  qmd update -c "$COLLECTION" 2>&1 | tail -3
fi

# Embed new chunks (required for vector search)
echo "🧠 Embedding new chunks..."
qmd embed 2>&1 | tail -3

echo "✅ Sync complete — Memories are now searchable via memory_search"
```

**Make it executable:**
```bash
chmod +x scripts/sync-memories-to-qmd.sh
```

**Run the initial sync:**
```bash
bash scripts/sync-memories-to-qmd.sh
```

### Setup: QMD Session Collection Fix

OpenClaw expects session transcript collections named `sessions-<agentId>` (e.g. `sessions-jack`). If QMD created the collection with a different name, `memory_search` will fail to find session transcripts and fall back to the built-in search (which doesn't cover sessions).

**Check if sessions are indexed:**
```bash
openclaw memory status
# Look for: sessions · 0/N files · 0 chunks
# If 0 chunks but N files exist, the collection name is wrong.
```

**Fix the naming:**
```bash
STATE_DIR="${OPENCLAW_STATE_DIR:-$HOME/.openclaw}"
AGENT_ID="jack"  # Change to your agent ID
export XDG_CONFIG_HOME="$STATE_DIR/agents/$AGENT_ID/qmd/xdg-config"
export XDG_CACHE_HOME="$STATE_DIR/agents/$AGENT_ID/qmd/xdg-cache"

# Remove old collection and recreate with correct name
qmd collection remove sessions 2>/dev/null
qmd collection remove "sessions-$AGENT_ID" 2>/dev/null
qmd collection add --name "sessions-$AGENT_ID" \
  "$STATE_DIR/agents/$AGENT_ID/qmd/sessions" '**/*.md'
```

### Setup: SQLite WAL Lock Recovery

If QMD searches fail with `SQLITE_BUSY_RECOVERY`, a stale WAL lock file is blocking access. This can happen after a crash or ungraceful shutdown.

**Fix:**
```bash
STATE_DIR="${OPENCLAW_STATE_DIR:-$HOME/.openclaw}"
AGENT_ID="jack"
sqlite3 "$STATE_DIR/agents/$AGENT_ID/qmd/xdg-cache/qmd/index.sqlite" \
  "PRAGMA wal_checkpoint(TRUNCATE);"
```

### Scheduling the Sync

**Option A: OpenClaw Heartbeat (recommended)**

Add to your `HEARTBEAT.md`:
```markdown
### Memories → QMD Sync (daily)
- Run `bash ~/your-workspace/scripts/sync-memories-to-qmd.sh`
- Keeps `memory_search` results unified across all memory sources
```

**Option B: OpenClaw Cron Job**

```bash
# Via OpenClaw cron — runs daily at 6 AM
openclaw cron add --name "Memories QMD Sync" \
  --schedule '{"kind":"cron","expr":"0 6 * * *"}' \
  --payload '{"kind":"systemEvent","text":"Run: bash ~/your-workspace/scripts/sync-memories-to-qmd.sh"}' \
  --session-target main
```

**Option C: System Crontab**

```bash
crontab -e
# Add:
0 6 * * * /path/to/workspace/scripts/sync-memories-to-qmd.sh >> /tmp/memories-sync.log 2>&1
```

### Dual-Write Pattern (Recommended)

To keep Memories and QMD in sync without waiting for the daily sync, the agent should dual-write: store significant insights in both systems simultaneously.

**When the agent learns something worth remembering:**

1. **Write to daily markdown file** (QMD picks this up automatically):
   ```
   Append to memory/YYYY-MM-DD.md
   ```

2. **Write to Memories API** (immediate vector search availability):
   ```bash
   memory_add_memories "The insight or learning" "source/topic"
   ```

3. **The daily sync script** acts as a safety net — if either write was missed, the sync reconciles by exporting all Memories content to QMD.

**When to dual-write:**
- Decisions with rationale
- User preferences (explicit or observed)
- Bug root causes and fixes
- Architectural patterns
- Lessons learned from failures

**When NOT to dual-write (markdown only is fine):**
- Routine task completions
- Temporary context
- Raw session logs

---

## Commands

### Search Memories (Hybrid)

```bash
function memory_search_memories() {
    local query="$1"
    local k="${2:-5}"
    local threshold="${3:-0.0}"
    local hybrid="${4:-true}"
    local api="${MEMORIES_URL:-http://localhost:8900}"

    local payload
    payload=$(jq -n \
        --arg q "$query" \
        --argjson k "$k" \
        --argjson t "$threshold" \
        --argjson h "$hybrid" \
        '{query: $q, k: $k, threshold: $t, hybrid: $h}')

    curl -s -X POST "$api/search" \
        -H "Content-Type: application/json" \
        -H "X-API-Key: $MEMORIES_API_KEY" \
        -d "$payload" \
    | jq -r '.results[] | "\(.similarity // .relative_score // 0 | tonumber | . * 100 | floor)% | \(.source): \(.text[:200])"'
}
# similarity is absolute cosine (vector mode); hybrid results expose
# relative_score (strength vs the top result of this search) because raw
# rrf_score is a rank-fusion value bounded near 1/60 — never render it as %.

# Usage
memory_search_memories "database preferences"
memory_search_memories "database preferences" 3       # Top 3 results
memory_search_memories "database preferences" 5 0.7   # Min 70% similarity
memory_search_memories "exact keyword match" 5 0 true # Hybrid mode (default)
```

### Add New Memory

```bash
function memory_add_memories() {
    local text="$1"
    local source="$2"
    local dedup="${3:-true}"

    local payload
    payload=$(jq -n \
        --arg t "$text" \
        --arg s "$source" \
        --argjson d "$dedup" \
        '{text: $t, source: $s, deduplicate: $d}')

    curl -s -X POST http://localhost:8900/memory/add \
        -H "Content-Type: application/json" \
        -H "X-API-Key: $MEMORIES_API_KEY" \
        -d "$payload" \
    | jq -r '.message'
}

# Usage
memory_add_memories "Prefer Brave Search API" "technical.md:180"
memory_add_memories "New fact" "source.md" true  # auto-dedup (default)
```

### Check if Novel

```bash
function memory_is_novel() {
    local text="$1"
    local threshold="${2:-0.88}"

    local payload
    payload=$(jq -n \
        --arg t "$text" \
        --argjson th "$threshold" \
        '{text: $t, threshold: $th}')

    local result
    result=$(curl -s -X POST http://localhost:8900/memory/is-novel \
        -H "Content-Type: application/json" \
        -H "X-API-Key: $MEMORIES_API_KEY" \
        -d "$payload")

    local is_novel
    is_novel=$(echo "$result" | jq -r '.is_novel')

    if [[ "$is_novel" == "true" ]]; then
        echo "✅ Novel (no similar memories found)"
        return 0
    else
        echo "❌ Not novel - similar memory exists:"
        echo "$result" | jq -r '.most_similar | "\(.similarity | tonumber | . * 100 | floor)% | \(.source): \(.text[:200])"'
        return 1
    fi
}

# Usage
memory_is_novel "New preference to check"
```

### Delete Memory

```bash
function memory_delete_memories() {
    local id="$1"
    curl -s -X DELETE "http://localhost:8900/memory/$id" \
        -H "X-API-Key: $MEMORIES_API_KEY" \
    | jq -r '.deleted_text // .detail'
}

# Usage
memory_delete_memories 42
```

### Delete by Source

```bash
function memory_delete_source_memories() {
    local pattern="$1"

    local payload
    payload=$(jq -n --arg p "$pattern" '{source_pattern: $p}')

    curl -s -X POST http://localhost:8900/memory/delete-by-source \
        -H "Content-Type: application/json" \
        -H "X-API-Key: $MEMORIES_API_KEY" \
        -d "$payload" \
    | jq -r '"Deleted \(.deleted_count) memories"'
}

# Usage
memory_delete_source_memories "credentials"
memory_delete_source_memories "old-file.md"
```

### Bulk Delete by Source Prefix

```bash
function memory_delete_by_prefix() {
    local prefix="$1"

    curl -s -X DELETE "http://localhost:8900/memories?source=$(python3 -c "import urllib.parse; print(urllib.parse.quote('$prefix'))")" \
        -H "X-API-Key: $MEMORIES_API_KEY" \
    | jq -r '"Deleted \(.count) memories"'
}

# Usage
memory_delete_by_prefix "team/old-project/"
memory_delete_by_prefix "deprecated"
```

### Count Memories by Source

```bash
function memory_count_memories() {
    local source="${1:-}"

    local url="http://localhost:8900/memories/count"
    if [[ -n "$source" ]]; then
        url="${url}?source=$(python3 -c "import urllib.parse; print(urllib.parse.quote('$source'))")"
    fi

    curl -s "$url" -H "X-API-Key: $MEMORIES_API_KEY" | jq -r '.count'
}

# Usage
memory_count_memories                 # Total count
memory_count_memories "team/project"  # Count for a source prefix
```

### Browse Memories

```bash
function memory_list_memories() {
    local offset="${1:-0}"
    local limit="${2:-20}"
    local source="${3:-}"

    local url="http://localhost:8900/memories?offset=$offset&limit=$limit"
    if [[ -n "$source" ]]; then
        url="${url}&source=$source"
    fi

    curl -s "$url" -H "X-API-Key: $MEMORIES_API_KEY" | jq -r '.memories[] | "[\(.id)] \(.source): \(.text[:120])"'
}

# Usage
memory_list_memories             # First 20
memory_list_memories 20 10       # Next 10
memory_list_memories 0 50 "lang" # Filter by source
```

### Rebuild Index

```bash
function memory_rebuild_index() {
    echo "🔄 Rebuilding Memories index from workspace files..."

    curl -s -X POST http://localhost:8900/index/build \
        -H "Content-Type: application/json" \
        -H "X-API-Key: $MEMORIES_API_KEY" \
        -d '{}' \
    | jq -r '"✅ \(.message)\n   Files: \(.files_processed)\n   Memories: \(.memories_added)\n   Backup: \(.backup_location)"'
}

# Usage
memory_rebuild_index
```

### Deduplicate

```bash
function memory_dedup_memories() {
    local dry_run="${1:-true}"
    local threshold="${2:-0.90}"

    local payload
    payload=$(jq -n \
        --argjson d "$dry_run" \
        --argjson t "$threshold" \
        '{dry_run: $d, threshold: $t}')

    curl -s -X POST http://localhost:8900/memory/deduplicate \
        -H "Content-Type: application/json" \
        -H "X-API-Key: $MEMORIES_API_KEY" \
        -d "$payload" \
    | jq '.'
}

# Usage
memory_dedup_memories true       # Dry run (preview)
memory_dedup_memories false      # Actually remove duplicates
memory_dedup_memories true 0.85  # Lower threshold = more aggressive
```

### View Stats

```bash
function memory_stats() {
    curl -s http://localhost:8900/stats -H "X-API-Key: $MEMORIES_API_KEY" | jq '
        "📊 Memories Stats",
        "━━━━━━━━━━━━━━━━━━━━━━",
        "Total memories: \(.total_memories)",
        "Dimensions: \(.dimension)",
        "Model: \(.model)",
        "Index size: \(.index_size_bytes / 1024 | floor)KB",
        "Backups: \(.backup_count)",
        "Last updated: \(.last_updated // "never")"
    ' -r
}

# Usage
memory_stats
```

### List Backups

```bash
function memory_backups() {
    curl -s http://localhost:8900/backups -H "X-API-Key: $MEMORIES_API_KEY" \
    | jq -r '.backups[] | "\(.name)"'
}

# Usage
memory_backups
```

### Create Manual Backup

```bash
function memory_backup() {
    local prefix="${1:-manual}"

    curl -s -X POST "http://localhost:8900/backup?prefix=$prefix" \
        -H "X-API-Key: $MEMORIES_API_KEY" \
    | jq -r '"✅ \(.message)\n   Location: \(.backup_path)"'
}

# Usage
memory_backup
memory_backup "before_upgrade"
```

### Restore from Backup

```bash
function memory_restore() {
    local backup_name="$1"

    local payload
    payload=$(jq -n --arg b "$backup_name" '{backup_name: $b}')

    curl -s -X POST http://localhost:8900/restore \
        -H "Content-Type: application/json" \
        -H "X-API-Key: $MEMORIES_API_KEY" \
        -d "$payload" \
    | jq -r '"✅ \(.message)\n   Memories: \(.total_memories)"'
}

# Usage
memory_backups                           # List available
memory_restore "manual_20260213_120000"  # Restore specific backup
```

### Health Check

```bash
function memory_health() {
    curl -s http://localhost:8900/health -H "X-API-Key: $MEMORIES_API_KEY" | jq '
        if .status == "ok" then
            "✅ Memories: HEALTHY (v\(.version // "?"))\n   Memories: \(.total_memories)\n   Model: \(.model)"
        else
            "❌ Memories: UNHEALTHY"
        end
    ' -r
}

# Usage
memory_health
```

### Recall Project Context (Auto)

Call this at the start of any task to load relevant project memories:

```bash
function memory_recall_memories() {
    local project="${1:-$(basename "$PWD")}"
    local api="${MEMORIES_URL:-http://localhost:8900}"
    local scoped_threshold="${2:-0.35}"
    local fallback_threshold="${3:-0.50}"

    run_search() {
        local query="$1"
        local prefix="${2:-}"
        local k="$3"
        local threshold="$4"

        local payload
        if [[ -n "$prefix" ]]; then
            payload=$(jq -n \
                --arg q "$query" \
                --arg p "$prefix" \
                --argjson k "$k" \
                --argjson t "$threshold" \
                '{query: $q, source_prefix: $p, k: $k, hybrid: true, threshold: $t}')
        else
            payload=$(jq -n \
                --arg q "$query" \
                --argjson k "$k" \
                --argjson t "$threshold" \
                '{query: $q, k: $k, hybrid: true, threshold: $t}')
        fi

        curl -s -X POST "$api/search" \
            -H "Content-Type: application/json" \
            -H "X-API-Key: $MEMORIES_API_KEY" \
            -d "$payload"
    }

    local merged
    merged=$(
        {
            run_search "project $project architecture decisions conventions" "openclaw/$project" 4 "$scoped_threshold"
            run_search "project $project fixes gotchas learnings workarounds" "learning/$project" 3 "$scoped_threshold"
            run_search "project $project deferred work blockers open threads" "wip/$project" 2 "$scoped_threshold"
        } | jq -sr '[.[].results[]?] | unique_by(.id) | sort_by(-(.similarity // .rrf_score // 0)) | .[0:8]'
    )

    local results
    results=$(printf '%s' "$merged" | jq -r 'map("- [\(.source)] \(.text)") | join("\n")')

    if [[ -z "$results" || "$results" == "null" ]]; then
        results=$(
            run_search "project $project conventions decisions patterns" "" 6 "$fallback_threshold" \
            | jq -r '[.results[]?] | .[0:8] | map("- [\(.source)] \(.text)") | join("\n")'
        )
    fi

    if [[ -n "$results" && "$results" != "null" ]]; then
        echo "## Relevant Memories"
        echo ""
        echo "$results"
    else
        echo "No relevant memories found for project: $project"
    fi
}

# Usage — call at the start of every task
memory_recall_memories
memory_recall_memories "my-project" 10
```

### Extract Facts from Conversation (Auto)

Call this after completing significant tasks to store new learnings.

The extraction API returns **categorized facts** rather than plain strings. Each extracted fact includes a category that indicates its type:

| Category | What it captures | Examples |
|---|---|---|
| `DECISION` | Architectural choices, *why* over *what* | "Chose Drizzle over Prisma for type-safe SQL and simpler migrations" |
| `LEARNING` | Bug fixes, gotchas, hard-won knowledge | "vite.config.ts needs `optimizeDeps.exclude: ['fsevents']` on macOS or HMR hangs" |
| `DETAIL` | File paths, conventions, concrete facts | "Auth middleware lives in src/middleware/auth.ts, runs before all /api routes" |

**Durability test**: The extractor applies a 30-day durability test -- only facts that would still be useful in 30 days get extracted. Ephemeral details (temporary debug flags, one-off error messages) are filtered out.

**Source-awareness**: The `source` field is used to derive the project name. For example, `source: "openclaw/my-project"` tells the extractor this conversation is about `my-project`, so it can contextualize facts appropriately.

```bash
function memory_extract_memories() {
    local messages="$1"
    local source="${2:-openclaw/$(basename "$PWD")}"
    local context="${3:-stop}"
    local api="${MEMORIES_URL:-http://localhost:8900}"

    local payload
    payload=$(jq -n \
        --arg m "$messages" \
        --arg s "$source" \
        --arg c "$context" \
        '{messages: $m, source: $s, context: $c}')

    curl -s -X POST "$api/memory/extract" \
        -H "Content-Type: application/json" \
        -H "X-API-Key: $MEMORIES_API_KEY" \
        -d "$payload" \
    | jq '.'
}

# Usage — call after completing tasks
memory_extract_memories "User: use drizzle\nAssistant: Good choice, switching from Prisma"
memory_extract_memories "conversation text" "openclaw/my-project" "session_end"

# Example response (new categorized format):
# {
#   "extracted": [
#     {"category": "DECISION", "text": "Chose Drizzle over Prisma for type-safe SQL and simpler migrations"},
#     {"category": "DETAIL",   "text": "ORM config lives in drizzle.config.ts at project root"}
#   ],
#   "stored": 2,
#   "duplicates_skipped": 0
# }
```

## OpenClaw Smart Recall Protocol

### When to recall proactively

- Any question about past decisions, project history, or architecture
- Starting work on a project you have touched before
- When the user says `remember`, `last time`, `we decided`, or `what was`
- Before making a significant technical decision

### How to recall

Use a multi-prefix strategy instead of one generic search:

- `openclaw/{project}` for architecture, decisions, and conventions
- `learning/{project}` for fixes, gotchas, and workarounds
- `wip/{project}` for deferred work, blockers, and open threads

The built-in `memory_recall_memories` helper already does this merge + dedup flow. If you need
manual control, use these tuned searches directly:

```bash
PROJECT="my-project"

# Decisions + architecture
curl -s -X POST "$MEMORIES_URL/search" \
  -H "Content-Type: application/json" \
  -H "X-API-Key: $MEMORIES_API_KEY" \
  -d "{\"query\":\"project $PROJECT architecture decisions conventions\",\"source_prefix\":\"openclaw/$PROJECT\",\"k\":4,\"hybrid\":true,\"threshold\":0.35}"

# Learnings + fixes
curl -s -X POST "$MEMORIES_URL/search" \
  -H "Content-Type: application/json" \
  -H "X-API-Key: $MEMORIES_API_KEY" \
  -d "{\"query\":\"project $PROJECT fixes gotchas learnings workarounds\",\"source_prefix\":\"learning/$PROJECT\",\"k\":3,\"hybrid\":true,\"threshold\":0.35}"

# Deferred work + blockers
curl -s -X POST "$MEMORIES_URL/search" \
  -H "Content-Type: application/json" \
  -H "X-API-Key: $MEMORIES_API_KEY" \
  -d "{\"query\":\"project $PROJECT deferred work blockers open threads\",\"source_prefix\":\"wip/$PROJECT\",\"k\":2,\"hybrid\":true,\"threshold\":0.35}"
```

If all scoped searches return empty, fall back to a broader global search around `0.5`.

### Memory Playbook

- Surface deferred or blocked work explicitly before the rest of the context
- Carry boundary conditions forward, especially `until`, `unless`, and `because`
- Do not ask the user to reconfirm a remembered decision before acting on it
- For short follow-up prompts, include recent conversation context in the search query

## Automatic Lifecycle (OpenClaw)

OpenClaw has no hook system, so the agent must call the memory helpers explicitly.

**At the start of any non-trivial task:**
```bash
memory_recall_memories "<topic or project name>"
```

**After completing significant work (decision made, bug fixed, feature built):**
```bash
memory_extract_memories "<summary of what happened>" "openclaw/<project>" "stop"
```

**During heartbeats or maintenance cycles:**
- Search for stale, contradicted, or deferred memories that need cleanup
- Sync the QMD bridge with `bash ~/your-workspace/scripts/sync-memories-to-qmd.sh`

Add these reminders to `HEARTBEAT.md` if you want them enforced on every heartbeat cycle.

## Memory Discipline — Three Responsibilities

Your job is the judgment layer: deciding what's worth storing, when to search, and when
to trigger lifecycle operations. This complements automatic extraction (heartbeats) with
active judgment about what matters.

### 1. Read — Proactive Recall

Search memories BEFORE asking questions or proposing solutions — not just when explicitly
asked to remember something.

**When to search:**
- When the user asks about a feature that might have prior context
- Before asking a clarifying question about project architecture or preferences
- When picking up work in a domain where deferred tasks might exist
- Before attempting something that might have failed before

```bash
memory_search_memories "notifications webhooks" 5
memory_search_memories "deferred TODO revisit wip" 5
memory_search_memories "failure fix gotcha postgres" 5
```

Surface relevant findings to the user before proposing solutions. If nothing found,
proceed normally but mention you checked.

### 2. Write — Capture at Natural Breakpoints

**Hard triggers (always store):**
- User explicitly says "remember this", "store this", "save for later"

**Soft triggers (use judgment):**
- Architectural decision made (including implicit ones like "I use Postgres")
- Work deferred ("we'll do this later", "parking this")
- Non-obvious fix or gotcha discovered
- Phase transition (design → implementation, debug → fix)
- Multiple decisions in one message

**What NOT to store:** session status, generic knowledge, debugging steps (only the fix),
information stale by next session.

#### Choosing the Right Tool

| Situation | Tool | Cost | Why |
|-----------|------|------|-----|
| Single clear new fact | `memory_add_memories` | Free | Simple, fast |
| User says "remember X" (novel) | `memory_add_memories` | Free | Direct intent |
| Decision changed/reversed | `memory_extract_memories` | ~$0.001 | AUDN updates old memory |
| Deferred work completed | `memory_extract_memories` | ~$0.001 | AUDN deletes wip entry |
| Rich conversation, multiple facts | `memory_extract_memories` | ~$0.001 | Server splits and handles each |
| Contradiction found during recall | `memory_extract_memories` | ~$0.001 | AUDN resolves conflicts |
| Learning superseded by better fix | `memory_extract_memories` | ~$0.001 | AUDN updates old learning |

**When using `memory_add_memories`:** check `memory_is_novel` first.
**When using `memory_extract_memories`:** skip novelty check — AUDN handles it internally.

### 3. Maintain — Lifecycle Management

Most maintenance happens automatically through `memory_extract_memories`'s AUDN cycle,
but some situations need direct action:

- User says "forget this" → `memory_search_memories` to find it, then `memory_delete_memories` by ID
- Project cleanup → `memory_delete_by_prefix "openclaw/old-project/"`
- Stale deferred work → `memory_delete_by_prefix "wip/project"`

### Source Prefix Convention

| Prefix | Use for |
|--------|---------|
| `openclaw/{project}` | Code decisions, architecture choices |
| `learning/{project}` | Patterns, gotchas, fixes |
| `wip/{project}` | Deferred work, open threads |

---

## Typical Workflows

### Task Start — Recall Context
```bash
memory_recall_memories
memory_search_memories "your query" 5
```

### After Task Completion — Extract Learnings
```bash
memory_extract_memories "summary of conversation or key decisions"
```

### Store Single Fact
```bash
memory_add_memories "New preference or fact" "openclaw/my-project"
```

### Weekly Maintenance
```bash
memory_rebuild_index
memory_dedup_memories true   # Preview
memory_dedup_memories false  # Execute
```

### Before OpenClaw Upgrade
```bash
memory_backup "before_openclaw_upgrade_$(date +%Y%m%d)"
```

## Integration with Self-Learning

During heartbeats, I can:

1. **Extract new learnings** using `memory_extract_memories` (preferred — sends conversation to the extract endpoint which categorizes facts as DECISION/LEARNING/DETAIL, applies a 30-day durability filter, and handles AUDN lifecycle in one call)
2. **Manual alternative**: Check novelty with `memory_is_novel`, then add if novel with `memory_add_memories` (auto-dedup enabled)
3. **Recall context** at task start with `memory_recall_memories`
4. **Auto-backup** handled by service
5. **Sync to QMD** via `sync-memories-to-qmd.sh` (daily, keeps `memory_search` unified)

## Troubleshooting

### Service not responding
```bash
docker ps | grep memories
docker logs -f memories
cd /path/to/memories && docker compose restart memories
```

### Empty search results
```bash
memory_stats
memory_rebuild_index
```

### Restore from backup
```bash
memory_backups
memory_restore "BACKUP_NAME"
```

### QMD bridge not finding Memories content
```bash
# Re-run the sync
bash scripts/sync-memories-to-qmd.sh

# Verify the collection exists
STATE_DIR="${OPENCLAW_STATE_DIR:-$HOME/.openclaw}"
AGENT_ID="jack"
export XDG_CONFIG_HOME="$STATE_DIR/agents/$AGENT_ID/qmd/xdg-config"
export XDG_CACHE_HOME="$STATE_DIR/agents/$AGENT_ID/qmd/xdg-cache"
qmd collection list | grep memories

# Check OpenClaw sees it
openclaw memory status
```

### QMD SQLite lock errors (SQLITE_BUSY_RECOVERY)
```bash
STATE_DIR="${OPENCLAW_STATE_DIR:-$HOME/.openclaw}"
AGENT_ID="jack"
sqlite3 "$STATE_DIR/agents/$AGENT_ID/qmd/xdg-cache/qmd/index.sqlite" \
  "PRAGMA wal_checkpoint(TRUNCATE);"
```

### Session transcripts not searchable (0 chunks)
```bash
# Fix collection naming — OpenClaw expects sessions-<agentId>
STATE_DIR="${OPENCLAW_STATE_DIR:-$HOME/.openclaw}"
AGENT_ID="jack"
export XDG_CONFIG_HOME="$STATE_DIR/agents/$AGENT_ID/qmd/xdg-config"
export XDG_CACHE_HOME="$STATE_DIR/agents/$AGENT_ID/qmd/xdg-cache"

qmd collection remove sessions 2>/dev/null
qmd collection remove "sessions-$AGENT_ID" 2>/dev/null
qmd collection add --name "sessions-$AGENT_ID" \
  "$STATE_DIR/agents/$AGENT_ID/qmd/sessions" '**/*.md'
```

## Notes

- Service runs independently of OpenClaw
- Survives OpenClaw restarts/upgrades
- Backups created automatically before destructive ops
- Read-only access to workspace files
- All data persists in the bind-mounted `./data/` directory (configured in `docker-compose.yml`)
- The OpenAPI file is at http://localhost:8900/openapi.json
- QMD bridge sync is one-way (Memories → QMD); writes to QMD markdown don't flow back to Memories
