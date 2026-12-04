#!/usr/bin/env bash
# memory-guard.sh — PreToolUse hook for Write|Edit
# Blocks writes to the MEMORY.md that the Memories MCP sync owns.

set -euo pipefail

MEMORIES_HOOK_NAME="memory-guard"

_LIB="$(dirname "${BASH_SOURCE[0]}")/_lib.sh"
if [ -f "$_LIB" ]; then
  source "$_LIB"
else
  _log_info() { :; }; _log_error() { :; }; _log_warn() { :; }
  _rotate_log() { :; }; _health_check() { return 0; }
fi

_exit_if_disabled 2>/dev/null || true

INPUT=$(cat)
FILE=$(echo "$INPUT" | jq -r '.tool_input.file_path // empty')

CWD=$(echo "$INPUT" | jq -r '.cwd // .workspace_roots[0] // .workspaceRoots[0] // empty')
[ -n "$FILE" ] && [ -n "$CWD" ] && declare -F _memories_auto_memory_dir >/dev/null || exit 0
[[ "$FILE" == /* ]] || FILE="$CWD/$FILE"

# Block writes only to the MEMORY.md that the Memories sync owns: the one in
# the auto-memory folder of the current project (finding 31). Other MEMORY.md files pass.
if [ "$FILE" = "$(_memories_auto_memory_dir "$CWD")/MEMORY.md" ]; then
  _log_warn "Blocked write to MEMORY.md: $FILE"
  echo "MEMORY.md is managed by Memories MCP sync. Use memory_add or memory_extract instead of writing directly." >&2
  exit 2
fi

exit 0
