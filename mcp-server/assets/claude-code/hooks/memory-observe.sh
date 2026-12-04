#!/usr/bin/env bash
# memory-observe.sh — PostToolUse observer
# Fire-and-forget logger that tracks when memory MCP tools are called.
# No additionalContext output.

set -euo pipefail

MEMORIES_HOOK_NAME="memory-observe"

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
fi

_exit_if_disabled 2>/dev/null || true

INPUT=$(cat)
TOOL=$(echo "$INPUT" | jq -r '.tool_name // "unknown"')
USAGE_LOG="${MEMORIES_TOOL_LOG:-$HOME/.config/memories/tool-usage.log}"
_cap_file "$USAGE_LOG" 2>/dev/null || true
CWD=$(echo "$INPUT" | jq -r '.cwd // .workspace_roots[0] // .workspaceRoots[0] // empty')
PROJECT=$(_memories_resolve_project "${CWD:-}" "$(printf '%s' "${INPUT:-}" | jq -r '.transcript_path // .transcriptPath // empty' 2>/dev/null)" 2>/dev/null || true)
if [ -z "$PROJECT" ] || [ "$PROJECT" = "/" ] || [ "$PROJECT" = "." ]; then
  PROJECT="unknown"
fi
SESSION_ID=$(echo "$INPUT" | jq -r '.session_id // .sessionId // "unknown"')
CLIENT=$(_memory_client_prefix 2>/dev/null || echo "claude-code")
SOURCE_PREFIX=$(echo "$INPUT" | jq -r '.tool_input.source_prefix // .tool_input.arguments.source_prefix // .input.source_prefix // .arguments.source_prefix // empty')
SOURCE_PREFIX_QUALITY=$(_source_prefix_quality "$SOURCE_PREFIX" "$PROJECT")
MEMORY_IDS_JSON=$(_memory_ids_for_metrics "$INPUT" 2>/dev/null || echo '[]')
[ -z "$MEMORY_IDS_JSON" ] && MEMORY_IDS_JSON='[]'

# Append tool usage
echo "$(date -u +%FT%TZ) $TOOL" >> "$USAGE_LOG" 2>/dev/null || true

METRICS_EVENT=$(jq -nc \
  --arg ts "$(date -u +%FT%TZ)" \
  --arg client "$CLIENT" \
  --arg session_id "$SESSION_ID" \
  --arg project "$PROJECT" \
  --arg tool_name "$TOOL" \
  --arg source_prefix "$SOURCE_PREFIX" \
  --arg source_prefix_quality "$SOURCE_PREFIX_QUALITY" \
  --argjson memory_ids "$MEMORY_IDS_JSON" \
  '{ts: $ts, event: "tool_call", client: $client, session_id: $session_id, project: $project, tool_name: $tool_name, source_prefix: $source_prefix, source_prefix_quality: $source_prefix_quality, memory_ids: $memory_ids}')
_active_search_metrics_log "$METRICS_EVENT"

_log_info "Tool used: $TOOL"
exit 0
