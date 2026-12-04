#!/bin/bash
# memory-query.sh — UserPromptSubmit hook
# Searches Memories for memories relevant to the current prompt.
# Prefers project-scoped sources first and uses recent transcript context
# so short follow-up prompts still retrieve the right memories.
# Sync hook: blocks until done, injects additionalContext.

MEMORIES_HOOK_NAME="memory-query"

set -euo pipefail

# Load from dedicated env file — avoids requiring shell profile changes
# Load ~/.config/memories/env WITHOUT clobbering variables the environment
# already set. A cloud environment supplies MEMORIES_URL/MEMORIES_API_KEY as
# real env vars, while a setup script running `memories-mcp init` before those
# vars exist writes the localhost DEFAULT into this file — sourcing it plainly
# then overwrote the correct URL with a dead one, and the session reported the
# backend unreachable. An explicitly-set environment variable wins.
_memories_env_file="${MEMORIES_ENV_FILE:-$HOME/.config/memories/env}"
if [ -f "$_memories_env_file" ]; then
  _memories_env_snapshot=$(export -p | grep 'MEMORIES_' || true)
  . "$_memories_env_file"
  eval "$_memories_env_snapshot"
  unset _memories_env_snapshot
fi
unset _memories_env_file
_LIB="$(dirname "${BASH_SOURCE[0]}")/_lib.sh"
if [ -f "$_LIB" ]; then
  source "$_LIB"
else
  _log_info() { :; }; _log_error() { :; }; _log_warn() { :; }
  _rotate_log() { :; }; _health_check() { return 0; }
  _default_source_prefixes() { echo 'claude-code/{project},codex/{project},learning/{project},wip/{project}'; }
  # Degraded fallbacks when _lib.sh is missing: keep the active-search
  # classifier identical and gate the playbook on candidate count only.
  _active_search_pattern() { printf '%s' '(^|[^a-z])(did we already|do you remember|remember (how|what|where|when|why|the)|recall|already decide|where did we|how did we|what did we|what was the last|where we left|left off|resume|continue where|previous|prior|earlier|last (fix|time|decision|session|run)|deferred|blocked|follow.?up|next steps|what.?s the plan|what is the plan|current plan|existing plan|release gate|gated)([^a-z]|$)'; }
  _playbook_injection_mode() { if [ "${2:-0}" -ge 1 ] 2>/dev/null; then printf 'full'; else printf 'minimal'; fi; }
  _memories_query_text() { cat; }
fi

_exit_if_disabled 2>/dev/null || true

MEMORIES_URL="${MEMORIES_URL:-http://localhost:8900}"
MEMORIES_API_KEY="${MEMORIES_API_KEY:-}"
MEMORIES_SOURCE_PREFIXES="${MEMORIES_SOURCE_PREFIXES:-}"
if [ -z "$MEMORIES_SOURCE_PREFIXES" ]; then
  MEMORIES_SOURCE_PREFIXES="$(_default_source_prefixes)"
fi
MEMORIES_QUERY_SCOPED_K="${MEMORIES_QUERY_SCOPED_K:-3}"
MEMORIES_QUERY_FALLBACK_K="${MEMORIES_QUERY_FALLBACK_K:-5}"
MEMORIES_QUERY_SCOPED_THRESHOLD="${MEMORIES_QUERY_SCOPED_THRESHOLD:-0.35}"
MEMORIES_QUERY_FALLBACK_THRESHOLD="${MEMORIES_QUERY_FALLBACK_THRESHOLD:-0.55}"

INPUT=$(cat)
PROMPT=$(echo "$INPUT" | jq -r '.prompt // empty')
CWD=$(echo "$INPUT" | jq -r '.cwd // .workspace_roots[0] // .workspaceRoots[0] // empty')
PROJECT=$(_memories_resolve_project "${CWD:-}" "$(printf '%s' "${INPUT:-}" | jq -r '.transcript_path // .transcriptPath // empty' 2>/dev/null)" 2>/dev/null || true)
[ "$PROJECT" = "_unscoped" ] && MEMORIES_SOURCE_PREFIXES=$(_memories_expand_prefixes "$MEMORIES_SOURCE_PREFIXES" "$(_memories_resolve_projects "${CWD:-}")") || true
if [ -z "$PROJECT" ] || [ "$PROJECT" = "/" ] || [ "$PROJECT" = "." ]; then
  PROJECT=""
fi
PROJECT_CONTEXT_JSON=$(_memories_project_context "${CWD:-}" 2>/dev/null || printf '{"active":false}')
PROJECT_CONTEXT_ACTIVE=$(printf '%s' "$PROJECT_CONTEXT_JSON" | jq -r '.active // false' 2>/dev/null || printf 'false')
if [ "$PROJECT_CONTEXT_ACTIVE" != "true" ] && declare -F _memories_project_context_declared >/dev/null && _memories_project_context_declared "$PROJECT_CONTEXT_JSON"; then
  PROJECT_UNAVAILABLE_MESSAGE=$(_memories_project_unavailable_message "$PROJECT_CONTEXT_JSON")
  _log_warn "$PROJECT_UNAVAILABLE_MESSAGE"
  jq -n --arg message "$PROJECT_UNAVAILABLE_MESSAGE" '{hookSpecificOutput:{hookEventName:"UserPromptSubmit",additionalContext:$message}}'
  exit 0
fi
PROJECT_CONTEXT_ID=$(printf '%s' "$PROJECT_CONTEXT_JSON" | jq -r '.project_id // empty' 2>/dev/null || true)
PROJECT_CONTEXT_PRINCIPAL=$(printf '%s' "$PROJECT_CONTEXT_JSON" | jq -r '.principal_id // empty' 2>/dev/null || true)
PROJECT_CONTEXT_LEGACY_PREFIXES=$(printf '%s' "$PROJECT_CONTEXT_JSON" | jq -r '(.legacy_source_prefixes // []) | join(",")' 2>/dev/null || true)
PROJECT_CONTEXT_PREFIXES=$(printf '%s' "$PROJECT_CONTEXT_JSON" | jq -c '.prefixes // []' 2>/dev/null || printf '[]')
PROJECT_CONTEXT_PREFIXES_UNRESTRICTED=$(printf '%s' "$PROJECT_CONTEXT_JSON" | jq -r '.prefixes_unrestricted // false' 2>/dev/null || printf 'false')
if [ "$PROJECT_CONTEXT_ACTIVE" = "true" ]; then
  PROJECT="$PROJECT_CONTEXT_ID"
  MEMORIES_SOURCE_PREFIXES=$(_memories_project_recall_prefixes "$PROJECT_CONTEXT_ID" "$PROJECT_CONTEXT_PRINCIPAL" "$PROJECT_CONTEXT_LEGACY_PREFIXES" "$PROJECT_CONTEXT_PREFIXES" "$PROJECT_CONTEXT_PREFIXES_UNRESTRICTED" | tr '\n' ',' | sed 's/,$//')
  [ -n "$MEMORIES_SOURCE_PREFIXES" ] || exit 0
fi
PROJECT_SHARING_GUIDANCE=""
if [ "$PROJECT_CONTEXT_ACTIVE" = "true" ]; then
  PROJECT_SHARING_GUIDANCE="Collaborative project memory: apply the durable-sharing test (another contributor will need this fact without the current session). Use memory_add exactly once with project/$PROJECT_CONTEXT_ID/<decisions|knowledge|state|operations> for deliberate shared facts. Automatic extraction remains private in person/$PROJECT_CONTEXT_PRINCIPAL/$PROJECT_CONTEXT_ID/knowledge; never infer project/... ."
fi
TRANSCRIPT_PATH=$(echo "$INPUT" | jq -r '.transcript_path // .transcriptPath // empty')
TRANSCRIPT_PATH="${TRANSCRIPT_PATH/#\~/$HOME}"

build_response_hint() {
  local prompt_lower="$1"
  local hints_file="$(dirname "${BASH_SOURCE[0]}")/response-hints.json"

  [ -f "$hints_file" ] || return

  # Check each pattern
  local match template
  while IFS= read -r line; do
    match=$(echo "$line" | jq -r '.match')
    template=$(echo "$line" | jq -r '.template')
    if echo "$prompt_lower" | grep -qiE "$match"; then
      echo "$template"
      return
    fi
  done < <(jq -c '.patterns[]' "$hints_file")
}

build_keyword_bag() {
  local prompt="$1"
  local project="$2"
  local word_limit="${3:-15}"
  local stopwords="ok okay wait wtf dammit hmm yes no sure right well so but and the this that is are was were we you i it a an of to in for on with from by at or not do does did dont doesnt didnt can cant could would should have has had been be will just also like think feel want need know see get got let lets go make made way thing stuff something there then than what when where which who how why about into more some only other its here very after before because being our them they these those out uses use used using http https www com"
  # Terms are ranked by count, then by first position. A long prompt is cut
  # to its repeated terms, not to the terms that sort first alphabetically.
  # Identifiers must be whole tokens, so a fragment of an opaque id never
  # counts as a CamelCase or CONSTANT name.
  printf '%s' "$prompt" | jq -Rsr --arg project "$project" --arg stops "$stopwords" --argjson word_limit "$word_limit" '
    def ranked: . as $all
      | reduce range(length) as $i ({}; .[$all[$i]] |= ((. // {n: 0, at: $i}) | .n += 1))
      | to_entries | sort_by(-.value.n, .value.at) | map(.key);
    def tokens($re): [match($re; "g") | .string] | ranked;
    ($stops | split(" ") | map({(.): true}) | add) as $stop
    | [$project]
      + (tokens("(?<![\\w.-])[\\w-]*\\w\\.(sh|py|js|mjs|ts|tsx|jsx|json|jsonl|md|yaml|yml|toml|go|rs|sql|css|html|db|lock)(?![\\w-])|(?<!\\w)(_?[a-z][a-z0-9]*(_[a-z0-9]+)+|[A-Z][a-z0-9]+([A-Z][a-z0-9]+)+|[A-Z][A-Z0-9]*(_[A-Z0-9]+)+|[A-Z]{3,}[0-9]*)(?!\\w)") | .[0:10])
      + (tokens("(?<!\\w)(v[0-9]+(\\.[0-9]+)+|PR[- ]?[0-9]+)(?![\\w.])|#[0-9]+") | .[0:5])
      + ([match("[A-Za-z]+"; "g") | .string | ascii_downcase | select(length >= 3 and ($stop[.] | not))] | ranked | .[0:$word_limit])
    | map(select(. != ""))
    | reduce .[] as $t ([]; if any(.[]; ascii_downcase == ($t | ascii_downcase)) then . else . + [$t] end)
    | join(" ")' 2>/dev/null || printf '%s' "$project"
}

extract_recent_context() {
  local transcript_path="$1"
  if [ -z "$transcript_path" ] || [ ! -f "$transcript_path" ]; then
    return 0
  fi

  tail -200 "$transcript_path" 2>/dev/null | jq -sr "${_MEMORIES_TURN_TEXT_JQ:-}${_MEMORIES_QUERY_TEXT_JQ:-def query_text: .;}"'
    [
      .[]
      | select(.type == "user" or .type == "assistant")
      | {
          role: .type,
          text: (turn_text | query_text)
        }
      | select(.text != "" and (.text | length) > 4)
    ]
    | .[-4:]
    | map(
        (if .role == "user" then "User: " else "Assistant: " end) +
        (
          .text
          | gsub("[\\r\\n]+"; " ")
          | gsub("\\s+"; " ")
          | .[0:500]
        )
      )
    | join("\n")
  ' 2>/dev/null || { _log_warn "Transcript context extraction failed"; true; }
}

search_memories() {
  if [ "${PROJECT_CONTEXT_ACTIVE:-false}" = "true" ] && [ -n "${2:-}" ]; then
    _search_memories_multi "$@" | _memories_filter_search_response_for_prefix "$2"
  else
    _search_memories_multi "$@"
  fi
}

CONTEXT=$(extract_recent_context "$TRANSCRIPT_PATH")
# Search on the words a person wrote, not on envelopes, reminders, and ids.
QUERY_PROMPT=$(printf '%s' "$PROMPT" | _memories_query_text)
PROMPT_LOWER=$(printf '%s' "$QUERY_PROMPT" | tr '[:upper:]' '[:lower:]')
ACTIVE_SEARCH_REQUIRED=0
ACTIVE_SEARCH_PATTERN="$(_active_search_pattern)"
# Finding 17: the earlier-work pattern does not apply to a machine prompt.
MACHINE_PROMPT=0
declare -F _memories_is_machine_prompt >/dev/null && _memories_is_machine_prompt "$PROMPT" && MACHINE_PROMPT=1
if [ "$MACHINE_PROMPT" != "1" ] && printf '%s' "$PROMPT_LOWER" | grep -qiE "$ACTIVE_SEARCH_PATTERN"; then
  ACTIVE_SEARCH_REQUIRED=1
fi

# File context extraction — grep recent transcript for Read/Edit/Write tool calls
FILE_CONTEXT=""
if [ -n "$TRANSCRIPT_PATH" ] && [ -f "$TRANSCRIPT_PATH" ]; then
  ACTIVE_FILES=$(tail -20 "$TRANSCRIPT_PATH" 2>/dev/null | { grep -oE '(Read|Edit|Write) /[^ "]+' || true; } | awk '{print $2}' | xargs -I{} basename {} 2>/dev/null | sort -u | head -5 | tr '\n' ', ' | sed 's/,$//')
  [ -n "$ACTIVE_FILES" ] && FILE_CONTEXT="Files: $ACTIVE_FILES"
fi

# Key term extraction — pull identifiers from the prompt
KEY_TERMS=$(build_keyword_bag "$QUERY_PROMPT" "" 0 | cut -d' ' -f1-10 | sed 's/ /, /g')
[ -n "$KEY_TERMS" ] && KEY_TERMS="Terms: $KEY_TERMS"

# Intent-based prefix biasing
INTENT_PREFIXES=""
case "$PROMPT_LOWER" in
  fix*|debug*|error*|bug*|broken*|crash*)
    INTENT_PREFIXES="learning/$PROJECT bug-fix/$PROJECT" ;;
  how*|setup*|configure*|install*)
    INTENT_PREFIXES="decision/$PROJECT learning/$PROJECT" ;;
esac

# Build enriched keyword-bag query
KEYWORD_BAG=""
if [ -n "$PROJECT" ]; then
  KEYWORD_BAG=$(build_keyword_bag "$QUERY_PROMPT" "$PROJECT")
fi

# Include conversation context identifiers in the enriched query
if [ -n "$CONTEXT" ]; then
  CONTEXT_TERMS=$(build_keyword_bag "$CONTEXT" "" 0 | cut -d' ' -f1-5)
  ENRICHED_QUERY=$(printf '%s %s' "$KEYWORD_BAG" "$CONTEXT_TERMS" | awk '{for (i = 1; i <= NF; i++) if (!seen[tolower($i)]++) printf "%s%s", (n++ ? " " : ""), $i}')
else
  ENRICHED_QUERY="$KEYWORD_BAG"
fi

# For very short prompts with no enrichment, fall back to original query
if [ -z "$ENRICHED_QUERY" ] || [ ${#ENRICHED_QUERY} -lt 5 ]; then
  ENRICHED_QUERY="$QUERY_PROMPT"
  if [ -n "$CONTEXT" ]; then
    ENRICHED_QUERY=$(printf 'Project: %s\nRecent conversation:\n%s\nCurrent prompt: %s' "${PROJECT:-unknown}" "$CONTEXT" "$QUERY_PROMPT")
  fi
fi

# Preserve original verbose query for fallback
QUERY_TEXT="$QUERY_PROMPT"
if [ -n "$CONTEXT" ]; then
  FALLBACK_PREFIX=""
  [ -n "$FILE_CONTEXT" ] && FALLBACK_PREFIX="$FILE_CONTEXT\n"
  [ -n "$KEY_TERMS" ] && FALLBACK_PREFIX="${FALLBACK_PREFIX}$KEY_TERMS\n"
  QUERY_TEXT=$(printf '%s\nProject: %s\nRecent conversation:\n%s\nCurrent prompt: %s' "$FALLBACK_PREFIX" "${PROJECT:-unknown}" "$CONTEXT" "$QUERY_PROMPT")
elif [ -n "$FILE_CONTEXT" ] || [ -n "$KEY_TERMS" ]; then
  QUERY_TEXT=$(printf '%s\n%s\n%s' "$FILE_CONTEXT" "$KEY_TERMS" "$QUERY_PROMPT")
fi

# Skip if no meaningful input
if [ -z "$ENRICHED_QUERY" ] && [ -z "$QUERY_TEXT" ]; then
  exit 0
fi
if [ ${#QUERY_PROMPT} -lt 20 ] && [ -z "$CONTEXT" ]; then
  exit 0
fi

# --- Dual search strategy ---
RAW_RESPONSES=""
SEARCH_TMPDIR=$(mktemp -d 2>/dev/null || mktemp -d -t memories-query)
SEARCH_SPEC="$SEARCH_TMPDIR/spec.jsonl"
SEARCH_INDEX=0

queue_search() {
  local query="$1" prefix="$2" limit="$3" threshold="$4"
  local outfile="$SEARCH_TMPDIR/result_${SEARCH_INDEX}.json"
  SEARCH_INDEX=$((SEARCH_INDEX + 1))
  jq -nc --arg out "$outfile" --arg q "$query" --arg p "$prefix" --argjson k "$limit" --argjson t "$threshold" \
    '{out: $out, query: $q, prefix: $p, limit: $k, threshold: $t}' >> "$SEARCH_SPEC"
}

# Strategy A: enriched unscoped (cross-project, semantic)
SEARCH_ALL_PROJECTS=false
declare -F _memories_search_all_projects >/dev/null && _memories_search_all_projects && SEARCH_ALL_PROJECTS=true
if [ "$PROJECT_CONTEXT_ACTIVE" != "true" ] && [ "$SEARCH_ALL_PROJECTS" = "true" ]; then
  queue_search "$ENRICHED_QUERY" "" 6 0.30
fi

# Strategy B: enriched prefix-scoped (project-specific precision across client families)
SCOPED_PREFIX_LIST=""
if [ -n "$PROJECT" ]; then
  IFS=',' read -r -a prefix_templates <<< "$MEMORIES_SOURCE_PREFIXES"
  for raw_prefix in "${prefix_templates[@]}"; do
    # Bash expansion, not sed and xargs: a folder name with &, / or a quote stays as it is.
    prefix="${raw_prefix//\{project\}/$PROJECT}"
    prefix="${prefix#"${prefix%%[![:space:]]*}"}"
    prefix="${prefix%"${prefix##*[![:space:]]}"}"
    [ -z "$prefix" ] && continue
    queue_search "$ENRICHED_QUERY" "$prefix" "$MEMORIES_QUERY_SCOPED_K" "$MEMORIES_QUERY_SCOPED_THRESHOLD"
    [ -n "$SCOPED_PREFIX_LIST" ] && SCOPED_PREFIX_LIST="$SCOPED_PREFIX_LIST, "
    SCOPED_PREFIX_LIST="$SCOPED_PREFIX_LIST$prefix"
  done
fi

# Intent-based prefix biasing (additional search for fix/debug/setup prompts)
if [ "$PROJECT_CONTEXT_ACTIVE" != "true" ] && [ -n "$INTENT_PREFIXES" ] && [ -n "$PROJECT" ]; then
  for intent_prefix in $INTENT_PREFIXES; do
    case ", $SCOPED_PREFIX_LIST, " in *", $intent_prefix, "*) continue ;; esac
    queue_search "$ENRICHED_QUERY" "$intent_prefix" "$MEMORIES_QUERY_SCOPED_K" "$MEMORIES_QUERY_SCOPED_THRESHOLD"
  done
fi

MEMORIES_VERSION_PROBE=0 _search_fanout "$SEARCH_SPEC" search_memories

RAW_RESPONSES=$(
  result_index=0
  while [ "$result_index" -lt "$SEARCH_INDEX" ]; do
    result_file="$SEARCH_TMPDIR/result_${result_index}.json"
    [ -f "$result_file" ] && cat "$result_file"
    result_index=$((result_index + 1))
  done
)
rm -rf "$SEARCH_TMPDIR"

# Merge, deduplicate, cap at 6
if [ "$PROJECT_CONTEXT_ACTIVE" = "true" ]; then
  RESULTS_JSON=$(printf '%s\n' "$RAW_RESPONSES" | _memories_merge_search_results true 6 2>/dev/null) || RESULTS_JSON="[]"
else
  RESULTS_JSON=$(printf '%s\n' "$RAW_RESPONSES" | jq -sr '
    map(select(type == "object") | (.results // []))
    | add
    | if . == null then [] else . end
    | unique_by(.id)
    | sort_by(-(.similarity // .rrf_score // 0))
    | .[0:6]
  ' 2>/dev/null) || RESULTS_JSON="[]"
fi

# Fallback if dual strategy returns empty. Not when the backend was slow or
# down: one more search then adds load and time and finds nothing.
if [ "$PROJECT_CONTEXT_ACTIVE" != "true" ] && [ "$SEARCH_ALL_PROJECTS" = "true" ] && [ "$RESULTS_JSON" = "[]" ] \
  && [ "${MEMORIES_BACKEND_SLOW:-0}" != "1" ] && [ "${MEMORIES_BACKEND_DOWN:-0}" != "1" ]; then
  FALLBACK_RESPONSE=$(search_memories "$QUERY_TEXT" "" "$MEMORIES_QUERY_FALLBACK_K" "$MEMORIES_QUERY_FALLBACK_THRESHOLD")
  RESULTS_JSON=$(printf '%s' "$FALLBACK_RESPONSE" | jq -c '.results // []' 2>/dev/null) || RESULTS_JSON="[]"
fi
if [ "$PROJECT_CONTEXT_ACTIVE" = "true" ]; then
  RESULTS_JSON=$(printf '%s' "$RESULTS_JSON" | _memories_label_project_results "$PROJECT_CONTEXT_ID" 2>/dev/null) || RESULTS_JSON="[]"
fi

# Finding 17: give each memory as text once in a session. A pointer line
# (active search) gives no text, so it does not count.
INJECTED_SESSION_ID=$(printf '%s' "$INPUT" | jq -r '.session_id // .sessionId // empty' 2>/dev/null || true)
if [ "$ACTIVE_SEARCH_REQUIRED" != "1" ] && [ -n "$INJECTED_SESSION_ID" ] && declare -F _memories_drop_injected >/dev/null; then
  NEW_RESULTS_JSON=$(printf '%s' "$RESULTS_JSON" | _memories_drop_injected "$INJECTED_SESSION_ID" 2>/dev/null) && RESULTS_JSON="$NEW_RESULTS_JSON"
  printf '%s' "$RESULTS_JSON" | _memories_record_injected "$INJECTED_SESSION_ID" 2>/dev/null || true
fi

if [ "$ACTIVE_SEARCH_REQUIRED" = "1" ]; then
  RESULTS=$(printf '%s' "$RESULTS_JSON" | jq -r '
    if length == 0 then
      empty
    else
      map(("- candidate memory from \(.source)" + (if (.provenance_label // "") != "" then " " + .provenance_label else "" end) + ": call memory_search with source_prefix=\"\(.source)\" before answering. Do not use memory_get as a substitute.")) | join("\n")
    end
  ' 2>/dev/null) || true
else
  RESULTS=$(printf '%s' "$RESULTS_JSON" | jq -r '
    if length == 0 then
      empty
    else
      map(("- [\(.source)]" + (if (.provenance_label // "") != "" then " " + .provenance_label else "" end) + " \(.text)")) | join("\n")
    end
  ' 2>/dev/null) || true
fi

# Telemetry: log every prompt whose candidates were surfaced (plus every
# active-search-required prompt, even with zero candidates). candidate_ids
# feed the recall-feedback loop (scripts/apply_memory_feedback.py) — they go
# to the local metrics log only, never into model context.
CANDIDATE_COUNT=$(printf '%s' "$RESULTS_JSON" | jq -r 'length' 2>/dev/null || echo 0)
HOOK_RESULTS_INJECTED=0
[ -n "$RESULTS" ] && [ "$RESULTS" != "null" ] && HOOK_RESULTS_INJECTED=1
if [ "$ACTIVE_SEARCH_REQUIRED" = "1" ] || [ "$HOOK_RESULTS_INJECTED" = "1" ]; then
  SESSION_ID=$(echo "$INPUT" | jq -r '.session_id // .sessionId // "unknown"')
  CLIENT=$(_memory_client_prefix 2>/dev/null || echo "claude-code")
  PROMPT_HASH=$(_hash_for_metrics "$PROMPT" 2>/dev/null || echo "")
  SOURCE_PREFIXES_JSON=$(printf '%s' "$RESULTS_JSON" | jq -c '[.[].source // empty | select(. != "")] | unique' 2>/dev/null || echo '[]')
  CANDIDATE_IDS_JSON=$(printf '%s' "$RESULTS_JSON" | jq -c '[.[].id | select(type == "number")] | unique | .[0:20]' 2>/dev/null || echo '[]')
  ACTIVE_SEARCH_BOOL=false
  [ "$ACTIVE_SEARCH_REQUIRED" = "1" ] && ACTIVE_SEARCH_BOOL=true
  METRICS_EVENT=$(jq -nc \
    --arg ts "$(date -u +%FT%TZ)" \
    --arg client "$CLIENT" \
    --arg session_id "$SESSION_ID" \
    --arg project "${PROJECT:-unknown}" \
    --arg prompt_hash "$PROMPT_HASH" \
    --argjson active_search_required "$ACTIVE_SEARCH_BOOL" \
    --argjson candidate_count "$CANDIDATE_COUNT" \
    --argjson hook_results_injected "$HOOK_RESULTS_INJECTED" \
    --argjson source_prefixes "$SOURCE_PREFIXES_JSON" \
    --argjson candidate_ids "$CANDIDATE_IDS_JSON" \
    '{ts: $ts, event: "prompt_evaluated", client: $client, session_id: $session_id, project: $project, prompt_hash: $prompt_hash, active_search_required: $active_search_required, candidate_count: $candidate_count, hook_results_injected: ($hook_results_injected == 1), source_prefixes: $source_prefixes, candidate_ids: $candidate_ids}')
  _active_search_metrics_log "$METRICS_EVENT" 2>/dev/null || true
fi

# Playbook gate: the full directive mandate is keyed on prompt SHAPE
# (prior-work prompts); candidate matches alone get the memories block with a
# short preamble; nothing matched gets a 1-2 line reminder. Keeps per-prompt
# token cost proportional to need.
PLAYBOOK_PROMPT="$QUERY_PROMPT"
[ "$MACHINE_PROMPT" = "1" ] && PLAYBOOK_PROMPT=""
PLAYBOOK_MODE=$(_playbook_injection_mode "$PLAYBOOK_PROMPT" "$CANDIDATE_COUNT")

if [ "$PLAYBOOK_MODE" = "minimal" ]; then
  _log_info "Playbook gate: minimal reminder (candidates=$CANDIDATE_COUNT, prompt ${#PROMPT} chars)"
  jq -n --arg down "${MEMORIES_BACKEND_DOWN:-0}" --arg slow "${MEMORIES_BACKEND_SLOW:-0}" --arg sharing "$PROJECT_SHARING_GUIDANCE" '{
	hookSpecificOutput: {
	  hookEventName: "UserPromptSubmit",
	  additionalContext: ((if $down == "1" then "Memories note: the memory backend is unreachable (circuit open) — recall and capture are temporarily disabled for this prompt." elif $slow == "1" then "Memories note: the memory backend was slow to answer, so hook recall has no results for this prompt. The service is up: memory_search can still work." else "Memories MCP note: no stored memories matched this prompt via keyword retrieval. If this task turns out to depend on prior decisions or project history, call memory_search first (load it with ToolSearch(\"+memory_search\") if needed)." end) + (if ($sharing | length) > 0 then "\n\n" + $sharing else "" end))
	}
}'
  exit 0
fi

RESPONSE_HINT=$(build_response_hint "$PROMPT_LOWER")

if [ "$PLAYBOOK_MODE" = "memories" ]; then
  # Candidates matched but the prompt is not prior-work-shaped: inject the
  # memories with a short preamble instead of the full directive mandate.
  # This is where the per-prompt token cut actually comes from — on real
  # telemetry ~99% of prompts have >=1 keyword candidate.
  _log_info "Playbook gate: memories without mandate (candidates=$CANDIDATE_COUNT, prompt ${#PROMPT} chars)"
  jq -n --arg memories "$RESULTS" --arg response_hint "$RESPONSE_HINT" --arg sharing "$PROJECT_SHARING_GUIDANCE" '{
	hookSpecificOutput: {
	  hookEventName: "UserPromptSubmit",
	  additionalContext: (
	    "Memories from prior sessions matched this prompt (keyword retrieval; may be incomplete). Consider them; if this task turns out to depend on prior decisions or project history, verify with memory_search (load it with ToolSearch(\"+memory_search\") if needed) before relying on assumptions.\n\n## Retrieved Memories\n" + $memories +
	    (if ($response_hint | length) > 0 then "\n\n" + $response_hint else "" end) +
	    (if ($sharing | length) > 0 then "\n\n" + $sharing else "" end)
	  )
	}
}'
  exit 0
fi

_log_info "Playbook gate: full mandate (candidates=$CANDIDATE_COUNT, prompt ${#PROMPT} chars)"

if [ -n "$RESULTS" ] && [ "$RESULTS" != "null" ]; then
  jq -n --arg memories "$RESULTS" --arg response_hint "$RESPONSE_HINT" --arg sharing "$PROJECT_SHARING_GUIDANCE" '{
	hookSpecificOutput: {
	  hookEventName: "UserPromptSubmit",
	  additionalContext: (
	    "IMPORTANT: The following memories from prior sessions are relevant to this prompt. These represent prior decisions and context that MUST be considered before responding. Do not contradict stored decisions without explicitly acknowledging the change.\n\nActive search requirement: hook-injected memories are keyword-matched starting points, not a substitute for active search.\n\nMANDATORY FIRST ACTION: if this prompt asks about prior decisions, project history, deferred work, conventions, or continuation of prior work, load the tool if needed with ToolSearch(\"+memory_search\"), then MUST call memory_search before answering. Do not answer from injected memories alone. Do not use memory_get as a substitute for memory_search. Use exact source prefixes shown below before broad family prefixes or unscoped search.\n\n## Retrieved Memories\n" + $memories +
	    (if ($response_hint | length) > 0 then "\n\n" + $response_hint else "" end) +
	    (if ($sharing | length) > 0 then "\n\n" + $sharing else "" end)
	  )
	}
}'
else
  # Prior-work-shaped prompt with no candidate memories: keep the directive
  # mandate (directive strength is required to survive context dilution) but
  # without a Retrieved Memories block.
  jq -n --arg response_hint "$RESPONSE_HINT" --arg prefixes "$SCOPED_PREFIX_LIST" --arg sharing "$PROJECT_SHARING_GUIDANCE" '{
	hookSpecificOutput: {
	  hookEventName: "UserPromptSubmit",
	  additionalContext: (
	    "IMPORTANT: This prompt references prior work, but hook keyword retrieval returned no candidate memories. Keyword retrieval is incomplete — stored decisions may still exist.\n\nActive search requirement: hook retrieval is a keyword-matched starting point, not a substitute for active search.\n\nMANDATORY FIRST ACTION: load the tool if needed with ToolSearch(\"+memory_search\"), then MUST call memory_search before answering. Do not answer from assumptions about prior work alone. Do not use memory_get as a substitute for memory_search. Use exact project-scoped source prefixes" +
	    (if ($prefixes | length) > 0 then " (" + $prefixes + ")" else "" end) +
	    " before broad family prefixes or unscoped search." +
	    (if ($response_hint | length) > 0 then "\n\n" + $response_hint else "" end) +
	    (if ($sharing | length) > 0 then "\n\n" + $sharing else "" end)
	  )
	}
}'
fi
