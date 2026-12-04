#!/bin/bash
# memory-extract.sh — Stop hook (Codex)
# Extracts facts from the conversation transcript.
# Codex only gets ONE extraction opportunity (no PreCompact, no SessionEnd),
# so it sends each user and assistant text after its last Stop.
# Codex Stop hook provides: stop_hook_active, transcript (JSONL array)

MEMORIES_HOOK_NAME="memory-extract"

set -euo pipefail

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
_LIB="$(dirname "$0")/_lib.sh"
if [ -f "$_LIB" ]; then
  source "$_LIB"
else
  _log_info() { :; }; _log_error() { :; }; _log_warn() { :; }
  _rotate_log() { :; }; _health_check() { return 0; }
  _default_extract_source() { echo 'codex/{project}'; }
fi

_exit_if_disabled 2>/dev/null || true

MEMORIES_URL="${MEMORIES_URL:-http://localhost:8900}"
MEMORIES_API_KEY="${MEMORIES_API_KEY:-}"

# Size of one request, and the most requests for one Stop
MAX_PARTS="${MEMORIES_EXTRACT_MAX_PARTS:-8}"
MSG_CAP="${MEMORIES_EXTRACT_MSG_CAP:-8000}"

INPUT=$(cat)

CWD=$(echo "$INPUT" | jq -r '.cwd // "unknown"')
PROJECT=$(_memories_resolve_project "$CWD" "$(printf '%s' "${INPUT:-}" | jq -r '.transcript_path // .transcriptPath // empty' 2>/dev/null)" 2>/dev/null || true)
PROJECT_CONTEXT_FILE=$(mktemp "${TMPDIR:-/tmp}/memories-project-context.XXXXXX") || PROJECT_CONTEXT_FILE=""
if [ -n "$PROJECT_CONTEXT_FILE" ]; then
  if ! _memories_project_context "${CWD:-}" >"$PROJECT_CONTEXT_FILE" 2>/dev/null; then
    printf '%s' '{"active":false}' >"$PROJECT_CONTEXT_FILE"
    _MEMORIES_PROJECT_BACKEND_SNAPSHOT=""
  fi
  PROJECT_CONTEXT_JSON=$(cat "$PROJECT_CONTEXT_FILE" 2>/dev/null || printf '{"active":false}')
  rm -f "$PROJECT_CONTEXT_FILE"
else
  _memories_project_context "${CWD:-}" >/dev/null 2>/dev/null || true
  _MEMORIES_PROJECT_BACKEND_SNAPSHOT=""
  PROJECT_CONTEXT_JSON='{"active":false}'
fi
PROJECT_CONTEXT_ACTIVE=$(printf '%s' "$PROJECT_CONTEXT_JSON" | jq -r '.active // false' 2>/dev/null || printf 'false')
if [ "$PROJECT_CONTEXT_ACTIVE" != "true" ] && declare -F _memories_project_context_declared >/dev/null && _memories_project_context_declared "$PROJECT_CONTEXT_JSON"; then
  _log_warn "Collaborative project identity unavailable; skipping automatic extraction"
  exit 0
fi
PROJECT_CONTEXT_ID=$(printf '%s' "$PROJECT_CONTEXT_JSON" | jq -r '.project_id // empty' 2>/dev/null || true)
PROJECT_CONTEXT_PRINCIPAL=$(printf '%s' "$PROJECT_CONTEXT_JSON" | jq -r '.principal_id // empty' 2>/dev/null || true)
TRANSCRIPT_PATH=$(echo "$INPUT" | jq -r '.transcript_path // empty')
SESSION_ID=$(echo "$INPUT" | jq -r '.session_id // empty')
STOP_HOOK_ACTIVE=$(echo "$INPUT" | jq -r '.stop_hook_active // false')

# Expand tilde if present
TRANSCRIPT_PATH="${TRANSCRIPT_PATH/#\~/$HOME}"

# Build extraction source — supports {project} placeholder
_DEFAULT_SRC="$(_default_extract_source)"
_EXTRACT_SRC="${MEMORIES_EXTRACT_SOURCE:-$_DEFAULT_SRC}"
SOURCE="${_EXTRACT_SRC//\{project\}/$PROJECT}"
if PROJECT_SOURCE=$(_memories_project_extract_source "$PROJECT_CONTEXT_ACTIVE" "$PROJECT_CONTEXT_ID" "$PROJECT_CONTEXT_PRINCIPAL"); then
  SOURCE="$PROJECT_SOURCE"
fi
PROMOTION_CONTEXT_JSON=$(_memories_project_promotion_context "$PROJECT_CONTEXT_JSON" "$SOURCE" 2>/dev/null || true)

# Send the spool of earlier failed requests in the background.
_extract_spool_flush "$(_extract_spool_list)" </dev/null >/dev/null 2>&1 &
disown 2>/dev/null || true

# Each user and assistant text after the last Stop of this session, whole, in
# parts of at most MSG_CAP characters (finding 5). Hook-injected context items
# are dropped, so recalled memories are never extracted again. The backend
# applies the same hygiene defensively.
PARTS='[]'
if [ -n "$TRANSCRIPT_PATH" ] && [ -f "$TRANSCRIPT_PATH" ]; then
  PARTS=$(_memories_new_turn_parts "$TRANSCRIPT_PATH" "$SESSION_ID" "$MSG_CAP") \
    || { _log_warn "Transcript parse failed for $TRANSCRIPT_PATH"; PARTS='[]'; }
fi

# Fallback to last_assistant_message if the transcript gave no text
if [ "$(printf '%s' "$PARTS" | jq 'length' 2>/dev/null || echo 0)" -eq 0 ]; then
  PARTS=$(echo "$INPUT" | jq -c --argjson cap "$MSG_CAP" \
    '(.last_assistant_message // "") as $m | [range(0; $m | length; $cap) | $m[.:. + $cap]]')
fi

N_PARTS=$(printf '%s' "$PARTS" | jq 'length')
if [ "$N_PARTS" -eq 0 ]; then
  exit 0
fi
if [ "$N_PARTS" -gt "$MAX_PARTS" ]; then
  _log_warn "Turn has $N_PARTS parts; sending the newest $MAX_PARTS"
  PARTS=$(printf '%s' "$PARTS" | jq -c --argjson n "$MAX_PARTS" '.[-$n:]')
fi

# No pre-filter — extraction runs unconditionally on every Stop event.
# The extraction LLM (AUDN) decides what's worth keeping.

_log_info "Extracting from $PROJECT ($N_PARTS part(s), source=$SOURCE, stop_hook_active=$STOP_HOOK_ACTIVE)"

for i in $(seq 0 $((N_PARTS - 1))); do
  _extract_multi "$(printf '%s' "$PARTS" | jq -r --argjson i "$i" '.[$i]')" "$SOURCE" "stop" "$PROMOTION_CONTEXT_JSON"
done
