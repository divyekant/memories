#!/usr/bin/env bash
# Shared utilities for Memories hooks

MEMORIES_LOG="${MEMORIES_LOG:-$HOME/.config/memories/hook.log}"

# Bash 5.2 puts the match in place of each & in a ${v//p/r} replacement.
# Turn that off, so that a folder name with & stays as it is.
shopt -u patsub_replacement 2>/dev/null || true

# A slash at the end of MEMORIES_URL gives //search. Remove it here, once.
if [ -n "${MEMORIES_URL:-}" ]; then MEMORIES_URL="${MEMORIES_URL%"${MEMORIES_URL##*[!/]}"}"; fi

# Keep an append-only client file under a size limit (bytes, default 1 MiB).
# Past the limit, keep the newest half, from the first full line.
_cap_file() {
  local f="$1" max="${2:-1048576}" size
  [ -f "$f" ] || return 0
  size=$(wc -c <"$f" 2>/dev/null) || return 0
  [ "$((size))" -gt "$max" ] || return 0
  tail -c "$((max / 2))" "$f" | sed '1d' >"$f.cap.$$" 2>/dev/null && mv "$f.cap.$$" "$f" 2>/dev/null
  rm -f "$f.cap.$$" 2>/dev/null
  return 0
}

# Private in-process binding for active project extraction.  This is populated
# only when the extraction hook invokes _memories_project_context in its own
# shell; it is deliberately absent from the emitted context JSON and hook
# arguments so credentials cannot cross that boundary.
_MEMORIES_PROJECT_BACKEND_SNAPSHOT=""

_log() {
  local level="$1" msg="$2"
  local logdir
  logdir=$(dirname "$MEMORIES_LOG")
  [ -d "$logdir" ] || mkdir -p "$logdir" 2>/dev/null || return 0
  echo "$(date -u +%FT%TZ) [$level] [${MEMORIES_HOOK_NAME:-unknown}] $msg" >> "$MEMORIES_LOG" 2>/dev/null
  _cap_file "$MEMORIES_LOG"
}

_log_info() { _log "INFO" "$1"; }
_log_error() { _log "ERROR" "$1"; }
_log_warn() { _log "WARN" "$1"; }

_active_search_metrics_enabled() {
  case "${MEMORIES_ACTIVE_SEARCH_METRICS:-1}" in
    0|false|FALSE|no|NO|off|OFF) return 1 ;;
    *) return 0 ;;
  esac
}

_active_search_metrics_log() {
  _active_search_metrics_enabled || return 0
  local event_json="$1"
  local metrics_log="${MEMORIES_ACTIVE_SEARCH_LOG:-$HOME/.config/memories/active-search.jsonl}"
  local metrics_dir
  metrics_dir=$(dirname "$metrics_log")
  if ! [ -d "$metrics_dir" ] && ! mkdir -p "$metrics_dir" 2>/dev/null; then
    _log_warn "Active-search metrics log unavailable: cannot create $metrics_dir"
    return 0
  fi
  if ! printf '%s\n' "$event_json" >> "$metrics_log" 2>/dev/null; then
    _log_warn "Active-search metrics log unavailable: cannot write $metrics_log"
  fi
  # The metrics scripts read this file, so it keeps more than the hook log.
  _cap_file "$metrics_log" 10485760
}

_hash_for_metrics() {
  local value="$1"
  if command -v shasum >/dev/null 2>&1; then
    printf '%s' "$value" | shasum -a 256 | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then
    printf '%s' "$value" | sha256sum | awk '{print $1}'
  else
    printf ''
  fi
}

_source_prefix_quality() {
  local source_prefix="${1:-}"
  local project="${2:-}"
  if [ -z "$source_prefix" ]; then
    printf 'broad_or_unscoped'
    return 0
  fi
  if [ -n "$project" ]; then
    case "$source_prefix" in
      "claude-code/$project"|"claude-code/$project/"*|"codex/$project"|"codex/$project/"*|"opencode/$project"|"opencode/$project/"*|"learning/$project"|"learning/$project/"*|"wip/$project"|"wip/$project/"*)
        printf 'exact_project'
        return 0
        ;;
    esac
  fi
  case "$source_prefix" in
    claude-code/|codex/|opencode/|learning/|wip/|claude-code|codex|opencode|learning|wip)
      printf 'broad_or_unscoped'
      ;;
    *)
      printf 'other'
      ;;
  esac
}

# -- Playbook injection gate -------------------------------------------------

# Prompts that require active memory search (candidate-pointer rendering plus
# prompt_evaluated metrics in memory-query.sh). Single source of truth for the
# regex previously inlined in the query hooks.
_active_search_pattern() {
  printf '%s' '(^|[^a-z])(did we already|do you remember|remember (how|what|where|when|why|the)|recall|already decide|where did we|how did we|what did we|what was the last|where we left|left off|resume|continue where|previous|prior|earlier|last (fix|time|decision|session|run)|deferred|blocked|follow.?up|next steps|what.?s the plan|what is the plan|current plan|existing plan|release gate|gated)([^a-z]|$)'
}

# Additional prior-work shapes that gate the full playbook mandate without
# changing active-search rendering or metrics classification. Includes the
# follow-up shapes from response-hints.json so hint-worthy short follow-ups
# referencing the current topic always carry the full mandate.
_prior_work_extra_pattern() {
  printf '%s' '(^|[^a-z])(weren.?t we|didn.?t we|did we|do we (already|still)|have we|haven.?t we|were we|we were|we did|last time|what version|which version|what mode|how (does|do|did) .{1,60} work|is .{1,40} still|are .{1,40} still|does .{1,40} still|continue|continuing|resume|resuming|pick up where|what about|how about|and for|regarding|still (valid|relevant|true|appl|slow|broken|failing|open|pending)|still on|we.?re still|we are still|don.?t want to change|do not want to change|should we (switch|move|change) to|(okay|fine|good enough|works) for now)([^a-z]|$)'
}

# Finding 17, part 2: true for a prompt that no person typed, such as a task
# notification or a message from another agent session. The earlier-work
# pattern does not apply to such a prompt. A <relay> that cites a person
# message is a person prompt. A `codex exec` prompt is a person prompt.
_memories_is_machine_prompt() {
  local p="${1:-}" prev=""
  while [ "$p" != "$prev" ]; do
    prev="$p"
    p="${p#"${p%%[![:space:]]*}"}"
    case "$p" in
      "[SYSTEM NOTIFICATION"*) case "$p" in *$'\n'*) p="${p#*$'\n'}" ;; *) p="" ;; esac ;;
      "<system-reminder>"*) case "$p" in *"</system-reminder>"*) p="${p#*</system-reminder>}" ;; esac ;;
    esac
  done
  case "$p" in
    "<task-notification>"*|"<agent-message"*|"<cross-session-message"*|"<project_claude_message"*|"Another Claude session sent a message"*) return 0 ;;
    "<relay"*) case "$p" in *'<cited author="user"'*) return 1 ;; *) return 0 ;; esac ;;
  esac
  return 1
}

# Finding 17, part 3: true when the hooks search all projects. That is when
# MEMORIES_RECALL_ALL_PROJECTS is on, or when the hook has no project name
# (no scoped search). Uses PROJECT and MEMORIES_SOURCE_PREFIXES of the hook.
_memories_search_all_projects() {
  case "${MEMORIES_RECALL_ALL_PROJECTS:-0}" in 1|true|TRUE|yes|on) return 0 ;; esac
  [ -z "${PROJECT:-}" ] && return 0
  [ -z "${MEMORIES_SOURCE_PREFIXES//[[:space:],]/}" ] && return 0
  return 1
}

# Decide how much playbook the UserPromptSubmit hook injects for this prompt.
# Usage: _playbook_injection_mode "<prompt>" "<candidate_count>"
# Echoes "full" when retrieval returned >=1 candidate memory OR the prompt is
# prior-work-shaped; echoes "minimal" (1-2 line reminder) otherwise.
_playbook_injection_mode() {
  local prompt="${1:-}"
  local candidate_count="${2:-0}"
  case "$candidate_count" in
    ''|*[!0-9]*) candidate_count=0 ;;
  esac
  local prompt_lower
  prompt_lower=$(printf '%s' "$prompt" | tr '[:upper:]' '[:lower:]')
  if printf '%s' "$prompt_lower" | grep -qiE "$(_active_search_pattern)"; then
    printf 'full'
    return 0
  fi
  if printf '%s' "$prompt_lower" | grep -qiE "$(_prior_work_extra_pattern)"; then
    printf 'full'
    return 0
  fi
  if [ "$candidate_count" -ge 1 ]; then
    printf 'memories'
    return 0
  fi
  printf 'minimal'
}

# Extract memory ids touched by a memory tool call, for the recall-feedback
# loop. Reads ids from tool input (id / memory_id / ids) and parses the
# unambiguous "id=N" / "(id: N)" markers from the tool response text. Result
# index markers like "[1]" are NOT parsed. Emits a JSON array (max 50 ids).
_memory_ids_for_metrics() {
  local input_json="$1"
  local input_ids response_ids
  input_ids=$(printf '%s' "$input_json" | jq -c '
    def ids_of($o): if ($o | type) == "object"
      then [($o | .id? // empty), ($o | .memory_id? // empty)]
        + (($o | .ids? // []) | if type == "array" then . else [] end)
      else [] end;
    (ids_of(.tool_input? // {}) + ids_of(.tool_input.arguments? // {})
      + ids_of(.input? // {}) + ids_of(.arguments? // {}))
    | map(select(type == "number"))
  ' 2>/dev/null) || input_ids='[]'
  [ -z "$input_ids" ] && input_ids='[]'
  response_ids=$(printf '%s' "$input_json" \
    | jq -r '.tool_response // empty | tostring' 2>/dev/null \
    | head -c 20000 \
    | { grep -oE '(^|[^A-Za-z0-9_])id=[0-9]+|\(id: [0-9]+\)' || true; } \
    | { grep -oE '[0-9]+' || true; } \
    | sort -un | head -50 \
    | jq -Rcs '[splits("\n") | select(length > 0) | tonumber]' 2>/dev/null) || response_ids='[]'
  [ -z "$response_ids" ] && response_ids='[]'
  jq -nc --argjson a "$input_ids" --argjson b "$response_ids" '$a + $b | unique | .[0:50]' 2>/dev/null || echo '[]'
}

# Resolve the main repository boundary for a cwd. Git worktrees have their
# own checkout root but share the main repository's git-common-dir; using that
# shared directory keeps the committed project declaration authoritative for
# both the main checkout and every worktree.
_memories_resolve_repo_root() {
  local cwd="${1:-}"
  [ -n "$cwd" ] || return 1
  local resolved
  resolved=$(CDPATH= cd -P "$cwd" 2>/dev/null && pwd -P) || return 1
  if ! command -v git >/dev/null 2>&1; then
    printf '%s' "$resolved"
    return 0
  fi
  local common
  common=$(git -C "$resolved" rev-parse --git-common-dir 2>/dev/null) || {
    printf '%s' "$resolved"
    return 0
  }
  [ -z "$common" ] && { printf '%s' "$resolved"; return 0; }
  case "$common" in
    /*) ;;
    *) common="$resolved/$common" ;;
  esac
  if [ "$(basename "$common")" = ".git" ]; then
    local root
    root=$(CDPATH= cd -P "$(dirname "$common")" 2>/dev/null && pwd -P)
    if [ -n "$root" ] && [ "$root" != "/" ]; then
      printf '%s' "$root"
      return 0
    fi
  fi
  printf '%s' "$resolved"
}

# Give the git root name of a folder, or nothing. A worktree gives the name of
# its main repository.
_memories_git_root_name() {
  local cwd="$1" common root
  command -v git >/dev/null 2>&1 || return 0
  common=$(git -C "$cwd" rev-parse --git-common-dir 2>/dev/null) || return 0
  [ -n "$common" ] || return 0
  case "$common" in
    /*) ;;
    *) common="$cwd/$common" ;;
  esac
  [ "$(basename "$common")" = ".git" ] || return 0
  root=$(CDPATH= cd "$(dirname "$common")" 2>/dev/null && pwd)
  [ -n "$root" ] && [ "$root" != "/" ] && basename "$root"
  return 0
}

# Return 0 when a name cannot identify a project.
_memories_generic_project_name() {
  case "${1:-}" in
    ""|"/"|"."|".."|unknown|user|users|projects|home|root|tmp|src) return 0 ;;
  esac
  [ "$1" = "${USER:-}" ] && return 0
  [ "$1" = "$(id -un 2>/dev/null)" ] && return 0
  [ "$1" = "$(basename "${HOME:-/}")" ] && return 0
  return 1
}

# List the names of the git repositories directly below a folder.
_memories_child_repos() {
  local d
  for d in "$1"/*/; do
    [ -e "$d.git" ] && basename "$d"
  done
  return 0
}

# Give the child repository that the tool calls of the transcript touch most.
_memories_repo_from_transcript() {
  local cwd="$1" transcript="$2" repos="$3"
  [ -n "$transcript" ] && [ -f "$transcript" ] || return 0
  tail -n 400 "$transcript" 2>/dev/null \
    | jq -r '.message.content? | arrays | .[] | select(.type == "tool_use") | .input | tostring' 2>/dev/null \
    | grep -oE -- "$(printf '%s' "$cwd" | sed 's/[][\.*^$+?(){}|]/\\&/g')/[A-Za-z0-9._-]+" \
    | sed "s|.*/||" \
    | grep -xF -- "$repos" \
    | sort | uniq -c | sort -rn | awk 'NR == 1 { print $2 }'
  return 0
}

# Resolve the project name for writes. Order:
#   1. MEMORIES_PROJECT.
#   2. The git root of the folder (a worktree gives its main repository).
#   3. A removed worktree below <repo>/.claude/worktrees/ gives <repo>.
#   4. The folder name, if the folder holds no repository.
#   5. The only repository below the folder.
#   6. The repository below the folder that the transcript tool calls touch most.
#   7. "_unscoped", with a log line. A generic name (user, projects, ...) never
#      is a result.
_memories_resolve_project() {
  local cwd="${1:-}" transcript="${2:-}" name repos count
  name="${MEMORIES_PROJECT:-}"
  if [ -z "$name" ] && [ -n "$cwd" ]; then
    name=$(_memories_git_root_name "$cwd")
    if [ -z "$name" ]; then
      case "$cwd" in
        */.claude/worktrees/*) name=$(basename "${cwd%%/.claude/worktrees/*}") ;;
      esac
    fi
    if [ -z "$name" ] && [ -d "$cwd" ]; then
      repos=$(_memories_child_repos "$cwd")
      count=$(printf '%s' "$repos" | grep -c . || true)
      if [ "$count" = "0" ]; then
        name=$(basename "$cwd")
      elif [ "$count" = "1" ]; then
        name="$repos"
      else
        name=$(_memories_repo_from_transcript "$cwd" "$transcript" "$repos")
      fi
    elif [ -z "$name" ]; then
      name=$(basename "$cwd")
    fi
  fi
  if _memories_generic_project_name "$name"; then
    declare -F _log_warn >/dev/null && _log_warn "No project name for cwd=${cwd:-<empty>}; using _unscoped"
    name="_unscoped"
  fi
  printf '%s' "$name"
}

# Resolve the project names for recall, one for each line. A folder that holds
# 2 or more repositories and gives no single project gives each repository.
_memories_resolve_projects() {
  local cwd="${1:-}" name
  name=$(_memories_resolve_project "$@" 2>/dev/null)
  if [ "$name" = "_unscoped" ] && [ -z "${MEMORIES_PROJECT:-}" ] && [ -n "$cwd" ] && [ -d "$cwd" ]; then
    _memories_child_repos "$cwd"
    return 0
  fi
  printf '%s\n' "$name"
}

# Expand {project} in a comma list of source prefix templates, once for each
# project name of the second argument (one name for each line).
_memories_expand_prefixes() {
  local templates="$1" projects="$2" tpl project out=""
  IFS=',' read -r -a _tpls <<< "$templates"
  while IFS= read -r project; do
    [ -n "$project" ] || continue
    for tpl in "${_tpls[@]}"; do
      tpl=$(printf '%s' "$tpl" | xargs)
      [ -n "$tpl" ] || continue
      tpl="${tpl//\{project\}/$project}"
      case ",$out," in *",$tpl,"*) continue ;; esac
      out="${out:+$out,}$tpl"
    done
  done <<< "$projects"
  printf '%s' "$out"
}

# -- Collaborative project declaration ---------------------------------------
#
# A repository declaration is an opt-in hint only.  It never grants access;
# the authenticated backend principal below is still required.  Keep this
# parser deliberately small and dependency-free because packaged hooks may be
# copied away from the MCP npm install (and therefore cannot assume Node or
# js-yaml is present).
_memories_yaml_strip_comment() {
  local value="${1:-}" i=0 ch prev="" quote="" cut=""
  value=$(printf '%s' "$value" | sed -E 's/^[[:space:]]+//;s/[[:space:]]+$//')
  while [ "$i" -lt "${#value}" ]; do
    ch="${value:$i:1}"
    if [ -n "$quote" ]; then
      if [ "$ch" = "$quote" ] && [ "$prev" != "\\" ]; then
        quote=""
      fi
    else
      case "$ch" in
        \"|\') quote="$ch" ;;
        \#)
          case "$prev" in
            " "|$'\t') cut="${value:0:$i}"; value="$cut"; break ;;
          esac
          ;;
      esac
    fi
    prev="$ch"
    i=$((i + 1))
  done
  printf '%s' "$(printf '%s' "$value" | sed -E 's/[[:space:]]+$//')"
}

_memories_parse_project_yaml() {
  local file="$1"
  [ -f "$file" ] || {
    jq -nc '{ok:false,reason:"missing",diagnostic:"no .memories/project.yaml at the repository boundary"}'
    return 0
  }

  local project_id="" shared_memory="" promotion_mode="off"
  local seen_project=0 seen_shared=0 seen_promotion=0 seen_any=0
  local in_promotion=0 seen_mode=0
  local raw line key value nested_key nested_value inner
  while IFS= read -r raw || [ -n "$raw" ]; do
    line="${raw%$'\r'}"
    line=$(printf '%s' "$line" | sed 's/[[:space:]]*$//')
    case "$line" in
      ''|'#'*|[[:space:]]'#'*) continue ;;
    esac
    case "$line" in
      *$'\t'*)
        jq -nc '{ok:false,reason:"malformed",diagnostic:"project declaration contains malformed indentation"}'
        return 0
        ;;
    esac

    # A block promotion mapping ends when the next top-level key begins.
    if [ "$in_promotion" -eq 1 ]; then
      case "$line" in
        [[:space:]]*)
          if ! printf '%s' "$line" | grep -qE '^[[:space:]]+[A-Za-z_][A-Za-z0-9_-]*:'; then
            jq -nc '{ok:false,reason:"malformed",diagnostic:"project promotion must be a YAML mapping"}'
            return 0
          fi
          nested_key=$(printf '%s' "$line" | sed 's/^[[:space:]]*//;s/:.*//')
          nested_value=$(printf '%s' "$line" | sed -E 's/^[[:space:]]*[^:]*:[[:space:]]*//')
          nested_value=$(_memories_yaml_strip_comment "$nested_value")
          case "$nested_key" in
            mode)
              [ "$seen_mode" -eq 0 ] || {
                jq -nc '{ok:false,reason:"malformed",diagnostic:"promotion.mode is declared more than once"}'
                return 0
              }
              seen_mode=1
              promotion_mode="$nested_value"
              ;;
            *)
              jq -nc --arg key "$nested_key" '{ok:false,reason:"unknown_field",diagnostic:("unknown project promotion field: " + $key)}'
              return 0
              ;;
          esac
          continue
          ;;
        *)
          [ "$seen_mode" -eq 1 ] || {
            jq -nc '{ok:false,reason:"missing_field",diagnostic:"missing project promotion field: mode"}'
            return 0
          }
          in_promotion=0
          ;;
      esac
    fi

    case "$line" in
      [[:space:]]*)
        jq -nc '{ok:false,reason:"malformed",diagnostic:"project declaration must contain only top-level fields"}'
        return 0
        ;;
    esac
    if ! printf '%s' "$line" | grep -qE '^[A-Za-z_][A-Za-z0-9_-]*:'; then
      jq -nc '{ok:false,reason:"malformed",diagnostic:"project declaration contains malformed YAML"}'
      return 0
    fi
    key=$(printf '%s' "$line" | sed 's/:.*//')
    value=$(printf '%s' "$line" | sed -E 's/^[^:]*:[[:space:]]*//')
    value=$(_memories_yaml_strip_comment "$value")
    seen_any=1
    case "$key" in
      project_id)
        [ "$seen_project" -eq 0 ] || {
          jq -nc '{ok:false,reason:"malformed",diagnostic:"project_id is declared more than once"}'
          return 0
        }
        seen_project=1
        project_id="$value"
        ;;
      shared_memory)
        [ "$seen_shared" -eq 0 ] || {
          jq -nc '{ok:false,reason:"malformed",diagnostic:"shared_memory is declared more than once"}'
          return 0
        }
        seen_shared=1
        shared_memory="$value"
        ;;
      promotion)
        [ "$seen_promotion" -eq 0 ] || {
          jq -nc '{ok:false,reason:"malformed",diagnostic:"promotion is declared more than once"}'
          return 0
        }
        seen_promotion=1
        case "$value" in
          "") in_promotion=1 ;;
          \{*\})
            inner="${value:1:${#value}-2}"
            inner=$(printf '%s' "$inner" | sed -E 's/^[[:space:]]+//;s/[[:space:]]+$//')
            [ -n "$inner" ] || {
              jq -nc '{ok:false,reason:"missing_field",diagnostic:"missing project promotion field: mode"}'
              return 0
            }
            if ! printf '%s' "$inner" | grep -qE '^mode[[:space:]]*:[[:space:]]*[^,}]+$'; then
              jq -nc '{ok:false,reason:"unknown_field",diagnostic:"unknown project promotion field"}'
              return 0
            fi
            nested_value=$(printf '%s' "$inner" | sed -E 's/^mode[[:space:]]*:[[:space:]]*//')
            nested_value=$(_memories_yaml_strip_comment "$nested_value")
            promotion_mode="$nested_value"
            seen_mode=1
            ;;
          *)
            jq -nc '{ok:false,reason:"promotion_not_mapping",diagnostic:"promotion must be a YAML mapping"}'
            return 0
            ;;
        esac
        ;;
      *)
        jq -nc --arg key "$key" '{ok:false,reason:"unknown_field",diagnostic:("unknown project declaration field: " + $key)}'
        return 0
        ;;
    esac
  done < "$file"

  [ "$in_promotion" -eq 0 ] || [ "$seen_mode" -eq 1 ] || {
    jq -nc '{ok:false,reason:"missing_field",diagnostic:"missing project promotion field: mode"}'
    return 0
  }
  [ "$seen_any" -eq 1 ] || {
    jq -nc '{ok:false,reason:"malformed",diagnostic:"project declaration must be a YAML mapping"}'
    return 0
  }
  if [ "$seen_project" -eq 0 ] || [ "$seen_shared" -eq 0 ]; then
    jq -nc --arg missing "$( [ "$seen_project" -eq 0 ] && printf 'project_id' || true; [ "$seen_shared" -eq 0 ] && { [ "$seen_project" -eq 0 ] && printf ', '; printf 'shared_memory'; } )" \
      '{ok:false,reason:"missing_field",diagnostic:("missing project declaration field: " + $missing)}'
    return 0
  fi

  local project_quoted=0 canonical fingerprint
  case "$project_id" in
    \"*\"|\'*\') project_quoted=1; project_id="${project_id:1:${#project_id}-2}" ;;
  esac
  case "$promotion_mode" in
    \"*\"|\'*\') promotion_mode="${promotion_mode:1:${#promotion_mode}-2}" ;;
  esac
  case "$project_id" in
    \[*|\{*)
      jq -nc '{ok:false,reason:"malformed",diagnostic:"project declaration contains malformed YAML"}'
      return 0
      ;;
  esac
  if [ "$project_quoted" -eq 0 ] && {
    case "$project_id" in
      true|True|TRUE|false|False|FALSE|null|Null|NULL|~) true ;;
      *) printf '%s' "$project_id" | grep -qE '^[0-9]+$' ;;
    esac
  }; then
    jq -nc '{ok:false,reason:"invalid_project_id",diagnostic:"project_id must be a lowercase path-safe slug"}'
    return 0
  fi
  if ! printf '%s' "$project_id" | grep -qE '^[a-z0-9]([a-z0-9-]*[a-z0-9])?$'; then
    jq -nc '{ok:false,reason:"invalid_project_id",diagnostic:"project_id must be a lowercase path-safe slug"}'
    return 0
  fi
  case "$shared_memory" in
    true|True|TRUE|'!!bool true'|'!!bool True'|'!!bool TRUE') ;;
    *)
      jq -nc '{ok:false,reason:"shared_memory_not_true",diagnostic:"shared_memory must be the YAML boolean true"}'
      return 0
      ;;
  esac
  case "$promotion_mode" in
    off|shadow|auto) ;;
    *)
      jq -nc '{ok:false,reason:"unsupported_promotion_mode",diagnostic:"promotion.mode must be off, shadow, or auto"}'
      return 0
      ;;
  esac
  canonical=$(jq -nc --arg id "$project_id" --arg mode "$promotion_mode" \
    '{project_id:$id,shared_memory:true,promotion:{mode:$mode}}') || {
      jq -nc '{ok:false,reason:"malformed",diagnostic:"project declaration fingerprint could not be computed"}'
      return 0
    }
  fingerprint=$(_hash_for_metrics "$canonical")
  [ -n "$fingerprint" ] || {
    jq -nc '{ok:false,reason:"malformed",diagnostic:"project declaration fingerprint could not be computed"}'
    return 0
  }
  jq -nc --arg id "$project_id" --arg mode "$promotion_mode" --arg fp "$fingerprint" \
    '{ok:true,projectId:$id,project_id:$id,sharedMemory:true,shared_memory:true,promotionMode:$mode,promotion_mode:$mode,declarationFingerprint:$fp,declaration_fingerprint:$fp}'
}

_memories_project_file() {
  local cwd="${1:-}"
  local root
  root=$(_memories_resolve_repo_root "$cwd" 2>/dev/null) || return 1
  local file="$root/.memories/project.yaml"
  [ -f "$file" ] || return 1
  printf '%s' "$file"
}

# Determine declaration presence from the context result already computed by
# the hook.  This avoids resolving the repository root and parsing project.yaml
# a second time on every invocation while preserving fail-closed behavior for
# a valid declaration whose backend identity is unavailable.
_memories_project_context_declared() {
  local context="${1:-}" active reason declaration_present
  [ -n "$context" ] || context='{}'
  active=$(printf '%s' "$context" | jq -r '.active // false' 2>/dev/null) || return 1
  [ "$active" = "true" ] && return 0
  declaration_present=$(printf '%s' "$context" | jq -r '.declaration_present // empty' 2>/dev/null) || return 1
  case "$declaration_present" in
    true) return 0 ;;
    false) return 1 ;;
  esac
  reason=$(printf '%s' "$context" | jq -r '.reason // "missing"' 2>/dev/null) || return 1
  [ "$reason" != "missing" ]
}

_memories_project_backends_file() {
  local root="${1:-}"
  if [ -n "${MEMORIES_BACKENDS_FILE:-}" ]; then
    [ -f "$MEMORIES_BACKENDS_FILE" ] || return 1
    printf '%s' "$MEMORIES_BACKENDS_FILE"
    return 0
  fi
  if [ -n "$root" ] && [ -f "$root/.memories/backends.yaml" ]; then
    printf '%s' "$root/.memories/backends.yaml"
    return 0
  fi
  if [ -f "$HOME/.config/memories/backends.yaml" ]; then
    printf '%s' "$HOME/.config/memories/backends.yaml"
    return 0
  fi
  return 1
}

# Validate the small mapping grammar accepted by the strict project-context
# view.  The normal _parse_backends_yaml loader intentionally remains
# permissive for legacy routing; this guard prevents an ignored sequence,
# malformed indentation, or unsupported flow value from activating project
# mode merely because the permissive loader found one backend entry.
_memories_validate_project_backend_yaml() {
  awk '
    function trim(s) {
      sub(/\r$/, "", s)
      sub(/[[:space:]]+$/, "", s)
      return s
    }
    function fail() { exit 1 }
    {
      line = trim($0)
      if (line == "" || line ~ /^[[:space:]]*#/) next
      if (line ~ /\t/) fail()

      # Section headers are the only top-level mappings supported here.
      if (line ~ /^backends:[[:space:]]*(\{\}|#.*)?$/) {
        if (seen_backends++) fail()
        section = "backends"
        have_backend = 0
        next
      }
      if (line ~ /^routing:[[:space:]]*(\{\}|#.*)?$/) {
        if (!seen_backends || seen_routing++) fail()
        section = "routing"
        route = ""
        next
      }

      if (section == "backends") {
        if (line ~ /^  [A-Za-z_][A-Za-z0-9_-]*:[[:space:]]*(#.*)?$/) {
          have_backend = 1
          next
        }
        if (line ~ /^    (url|api_key|scenario):[[:space:]]*(.*)$/) {
          if (!have_backend) fail()
          value = line
          sub(/^    (url|api_key|scenario):[[:space:]]*/, "", value)
          # Values are scalar strings. Flow collections and block scalars are
          # deliberately outside the supported hook grammar.
          if (value ~ /^[\[\{>|]/) fail()
          next
        }
        fail()
      }

      if (section == "routing") {
        if (line ~ /^  [A-Za-z_][A-Za-z0-9_-]*:[[:space:]]*(.*)$/) {
          route = line
          sub(/^  [A-Za-z_][A-Za-z0-9_-]*:[[:space:]]*/, "", route)
          if (route == "" || route ~ /^#/) next
          if (route !~ /^\[[[:space:]]*([A-Za-z_][A-Za-z0-9_-]*([[:space:]]*,[[:space:]]*[A-Za-z_][A-Za-z0-9_-]*)*)?[[:space:]]*\]([[:space:]]+#.*)?$/) fail()
          next
        }
        if (line ~ /^    -[[:space:]]+[A-Za-z_][A-Za-z0-9_-]*([[:space:]]+#.*)?$/) {
          if (route == "") fail()
          next
        }
        fail()
      }

      fail()
    }
    END { if (section == "") exit 1 }
  ' "$1" >/dev/null 2>&1
}

# Strict backend view for collaborative activation.  Legacy _load_backends
# intentionally keeps its env/localhost fallback for ordinary fan-out; this
# helper never turns an absent or malformed project config into a host probe.
_memories_project_backend_config() {
  local cwd="${1:-}" file="" first="" rhs="" raw=""
  # Use the exact resolver consumed by _load_backends.  Project declaration
  # lookup may use the main repository root for worktrees, but backend
  # identity must bind to the same cwd/override precedence as real requests.
  file=$(_resolve_backends_file "$cwd" 2>/dev/null) || {
    if [ -n "${MEMORIES_URL:-}" ]; then
      jq -nc --arg url "$MEMORIES_URL" --arg key "${MEMORIES_API_KEY:-}" \
        '{backends:[{name:"default",url:$url,api_key:$key,api_key_env:"MEMORIES_API_KEY",env_backed:true,scenario:""}],config_origin:"environment"}'
    else
      jq -nc '{backends:[],error:{reason:"no_backends",diagnostic:"no backend configuration is available"}}'
    fi
    return 0
  }

  first=$(awk '
    /^[[:space:]]*($|#)/ { next }
    { print; exit }
  ' "$file" 2>/dev/null)
  case "$first" in
    true|false|null|~|\[*|\{*)
      jq -nc '{backends:[],error:{reason:"backend_config_invalid",diagnostic:"backend configuration must be a YAML mapping"}}'
      return 0
      ;;
  esac
  if ! printf '%s\n' "$first" | grep -qE '^backends:'; then
    jq -nc '{backends:[],error:{reason:"no_backends",diagnostic:"backend configuration does not define any backends"}}'
    return 0
  fi
  if ! _memories_validate_project_backend_yaml "$file"; then
    jq -nc '{backends:[],error:{reason:"backend_config_invalid",diagnostic:"backend configuration contains unsupported or malformed YAML"}}'
    return 0
  fi
  rhs=$(printf '%s' "$first" | sed -E 's/^backends:[[:space:]]*//;s/[[:space:]]*$//')
  case "$rhs" in
    ""|\{\}) ;;
    \[*|true|false|null|~|[0-9]*)
      jq -nc '{backends:[],error:{reason:"backend_config_invalid",diagnostic:"backend configuration backends must be a YAML mapping"}}'
      return 0
      ;;
  esac

  raw=$(_parse_backends_yaml "$file" 2>/dev/null) || raw=""
  if [ -z "$raw" ] || ! printf '%s' "$raw" | jq -e '(.backends | type == "array") and (.routing | type == "object")' >/dev/null 2>&1; then
    jq -nc '{backends:[],error:{reason:"backend_config_invalid",diagnostic:"backend configuration is malformed"}}'
    return 0
  fi
  printf '%s' "$raw" | jq -c --arg origin "$file" '{backends:(.backends // []),config_origin:$origin}'
}

_memories_project_context() {
  local cwd="${1:-${CWD:-$PWD}}"
  local file parsed
  _MEMORIES_PROJECT_BACKEND_SNAPSHOT=""
  file=$(_memories_project_file "$cwd" 2>/dev/null) || {
    jq -nc '{active:false,declaration_present:false,reason:"missing",diagnostic:"no .memories/project.yaml at the repository boundary"}'
    return 0
  }
  parsed=$(_memories_parse_project_yaml "$file")
  if [ "$(printf '%s' "$parsed" | jq -r '.ok // false' 2>/dev/null)" != "true" ]; then
    printf '%s' "$parsed" | jq -c '{active:false,declaration_present:true,reason:(.reason // "malformed"),diagnostic:(.diagnostic // "invalid project declaration")}'
    return 0
  fi

  # Load exactly the backend set the hooks already use for this payload cwd.
  # Query/recall invoke this in command-substitution scope, so the private
  # binding below cannot alter their legacy routing state.
  local project_config backends count backend url key response http_status body identity principal config_origin call_budget
  project_config=$(_memories_project_backend_config "$cwd" 2>/dev/null) || project_config='{"backends":[]}'
  if [ "$(printf '%s' "$project_config" | jq -r '.error.reason // empty' 2>/dev/null)" ]; then
    printf '%s' "$project_config" | jq -c '{active:false,declaration_present:true,reason:.error.reason,diagnostic:.error.diagnostic}'
    return 0
  fi
  backends=$(printf '%s' "$project_config" | jq -c '.backends // []' 2>/dev/null) || backends="[]"
  count=$(printf '%s' "$backends" | jq 'length' 2>/dev/null) || count=0
  if [ "$count" -eq 0 ]; then
    jq -nc '{active:false,declaration_present:true,reason:"no_backends",diagnostic:"no backend configuration is available"}'
    return 0
  fi
  if [ "$count" -ne 1 ]; then
    jq -nc --arg diag "collaborative project mode requires exactly one configured backend (found $count)" \
      '{active:false,declaration_present:true,reason:"multiple_backends",diagnostic:$diag}'
    return 0
  fi
  backend=$(printf '%s' "$backends" | jq -c '.[0]')
  config_origin=$(printf '%s' "$project_config" | jq -r '.config_origin // empty' 2>/dev/null || true)
  url=$(printf '%s' "$backend" | jq -r '.url // empty')
  key=$(printf '%s' "$backend" | jq -r '.api_key // .apiKey // empty')
  [ -n "$url" ] || {
    jq -nc '{active:false,declaration_present:true,reason:"principal_unreachable",diagnostic:"the configured backend cannot be reached"}'
    return 0
  }

  call_budget=2
  if declare -F _hook_call_budget >/dev/null 2>&1; then
    call_budget=$(_hook_call_budget 2) || {
      jq -nc '{active:false,declaration_present:true,reason:"budget_exhausted",diagnostic:"hook budget exhausted before authenticated principal lookup"}'
      return 0
    }
  fi
  if [ -n "$key" ]; then
    response=$(curl -sS --connect-timeout 2 --max-time "$call_budget" -H @- <<<"X-API-Key: $key" -w $'\n%{http_code}' "${url%/}/api/keys/me" 2>/dev/null) || response=""
  else
    response=$(curl -sS --connect-timeout 2 --max-time "$call_budget" -w $'\n%{http_code}' "${url%/}/api/keys/me" 2>/dev/null) || response=""
  fi
  http_status=$(printf '%s\n' "$response" | tail -n 1)
  body=$(printf '%s\n' "$response" | sed '$d')
  case "$http_status" in
    2??) ;;
    401)
      local backend_name api_key_env env_backed
      backend_name=$(printf '%s' "$backend" | jq -r '.name // "default"')
      api_key_env=$(printf '%s' "$backend" | jq -r '.api_key_env // empty')
      env_backed=$(printf '%s' "$backend" | jq -r '.env_backed // false')
      jq -nc --arg diag "authenticated principal lookup returned HTTP 401" \
        --arg name "$backend_name" --arg url "$url" --arg api_key_env "$api_key_env" \
        --argjson env_backed "$env_backed" \
        '{active:false,declaration_present:true,reason:"principal_unauthorized",diagnostic:$diag,auth_failed:true,auth_failed_backends:[{name:$name,url:$url,api_key_env:$api_key_env,env_backed:$env_backed}]}'
      return 0
      ;;
    *) jq -nc --arg diag "authenticated principal lookup returned HTTP ${http_status:-unknown}" '{active:false,declaration_present:true,reason:"principal_unreachable",diagnostic:$diag}'; return 0 ;;
  esac
  identity=$(printf '%s' "$body" | jq -c . 2>/dev/null) || {
    jq -nc '{active:false,declaration_present:true,reason:"principal_unreachable",diagnostic:"authenticated principal lookup returned invalid JSON"}'
    return 0
  }
  case "$(printf '%s' "$identity" | jq -r '.type // empty')" in
    managed) ;;
    env|none) jq -nc '{active:false,declaration_present:true,reason:"env_principal",diagnostic:"environment or unconfigured admin identity cannot activate collaborative mode"}'; return 0 ;;
    *) jq -nc '{active:false,declaration_present:true,reason:"invalid_principal_type",diagnostic:"authenticated principal lookup did not return a managed principal"}'; return 0 ;;
  esac
  principal=$(printf '%s' "$identity" | jq -r '.principal_id // empty')
  if [ -z "$principal" ]; then
    jq -nc '{active:false,declaration_present:true,reason:"missing_principal",diagnostic:"authenticated backend response did not include principal_id"}'
    return 0
  fi
  if ! printf '%s' "$principal" | grep -qE '^[a-z0-9]([a-z0-9-]*[a-z0-9])?$'; then
    jq -nc '{active:false,declaration_present:true,reason:"invalid_principal",diagnostic:"authenticated principal_id must be a lowercase path-safe slug"}'
    return 0
  fi
  local project_id promotion_mode declaration_fingerprint identity_prefixes legacy_prefixes prefixes_unrestricted
  local person_source person_source_authorized
  project_id=$(printf '%s' "$parsed" | jq -r '.project_id')
  promotion_mode=$(printf '%s' "$parsed" | jq -r '.promotion_mode // "off"')
  declaration_fingerprint=$(printf '%s' "$parsed" | jq -r '.declaration_fingerprint // empty')
  local backend_name backend_api_key_env backend_env_backed
  backend_name=$(printf '%s' "$backend" | jq -r '.name // "default"')
  backend_api_key_env=$(printf '%s' "$backend" | jq -r '.api_key_env // empty')
  backend_env_backed=$(printf '%s' "$backend" | jq -r '.env_backed // false')
  prefixes_unrestricted=$(printf '%s' "$identity" | jq -r '(.role == "admin") or (.prefixes == null)' 2>/dev/null || printf 'false')
  if [ "$prefixes_unrestricted" = "true" ]; then
    identity_prefixes='[]'
  else
    if ! printf '%s' "$identity" | jq -e '(.prefixes | type == "array") and all(.prefixes[]; type == "string")' >/dev/null 2>&1; then
      jq -nc '{active:false,declaration_present:true,reason:"invalid_prefixes",diagnostic:"authenticated principal lookup returned invalid source prefixes"}'
      return 0
    fi
    identity_prefixes=$(printf '%s' "$identity" | jq -c '.prefixes')
  fi
  person_source="person/$principal/$project_id/knowledge"
  if [ "$prefixes_unrestricted" = "true" ]; then
    person_source_authorized="true"
  else
    person_source_authorized=$(printf '%s' "$identity_prefixes" | jq -r --arg source "$person_source" '
      any(.[];
        (. | gsub("^[[:space:]]+|[[:space:]]+$"; "") | sub("/\\*$"; "") | sub("/+$"; "")) as $prefix
        | ($prefix != "" and ($prefix == $source or ($source | startswith($prefix + "/"))))
      )
    ' 2>/dev/null || printf 'false')
  fi
  legacy_prefixes=$(printf '%s' "$identity_prefixes" | jq -c --arg project "$project_id" '
    reduce .[]? as $raw ([ ];
      ($raw | if type == "string" then (gsub("^[[:space:]]+|[[:space:]]+$"; "") | gsub("\\{project\\}"; $project)) else "" end) as $prefix
      | if ($prefix == "" or ($prefix | contains("*")) or ($prefix | endswith("/"))) then .
        else ($prefix | split("/")) as $parts
        | if (($parts | length) >= 2 and $parts[1] == $project and $parts[0] != "project" and $parts[0] != "person") then
            if any(.[]; . as $existing | ($prefix == $existing or ($prefix | startswith($existing + "/")))) then .
            else ([.[] | select((. | startswith($prefix + "/")) | not)] + [$prefix])
            end
          else . end
        end
    )
  ' 2>/dev/null || printf '[]')
  # Keep the authenticated backend and credential available only in this
  # process for the extraction caller.  The public context stays
  # credential-free; callers that run this function in command substitution
  # simply lose the private binding, which is harmless for query/recall.
  _MEMORIES_PROJECT_BACKEND_SNAPSHOT=$(printf '%s' "$backend" | jq -c \
    --arg url "$url" --arg key "$key" --arg key_env "$backend_api_key_env" \
    --argjson env_backed "$backend_env_backed" \
    '. + {url:$url,api_key:$key,api_key_env:$key_env,env_backed:$env_backed,scenario:(.scenario // "")}' 2>/dev/null) || \
    _MEMORIES_PROJECT_BACKEND_SNAPSHOT=""
  jq -nc --arg project "$project_id" --arg principal "$principal" --arg backend "$backend_name" \
    --arg url "$url" \
    --arg origin "$config_origin" --arg mode "$promotion_mode" --arg fp "$declaration_fingerprint" \
    --arg person "$person_source" --argjson person_authorized "$person_source_authorized" \
    --argjson prefixes "$identity_prefixes" --argjson unrestricted "$prefixes_unrestricted" --argjson legacy "$legacy_prefixes" \
    '{active:true,declaration_present:true,reason:"active",projectId:$project,project_id:$project,principalId:$principal,principal_id:$principal,sharedMemory:true,shared_memory:true,promotionMode:$mode,promotion_mode:$mode,declarationFingerprint:$fp,declaration_fingerprint:$fp,personSource:$person,person_source:$person,personSourceAuthorized:$person_authorized,person_source_authorized:$person_authorized,backend:$backend,backend_name:$backend,backend_url:$url,config_origin:$origin,prefixes:$prefixes,prefixes_unrestricted:$unrestricted,legacy_source_prefixes:$legacy}'
}

_memories_project_unavailable_message() {
  local context="${1:-}" reason labels env_refs env_only
  [ -n "$context" ] || context='{}'
  reason=$(printf '%s' "$context" | jq -r '.reason // "unknown"' 2>/dev/null) || reason="unknown"
  case "$reason" in
    principal_unauthorized)
      labels=$(printf '%s' "$context" | jq -r '[.auth_failed_backends[]? | "\(.name) (\(.url))"] | join(", ")' 2>/dev/null)
      env_refs=$(printf '%s' "$context" | jq -r '[.auth_failed_backends[]? | select((.env_backed // false) != true and (.api_key_env // "") != "") | .api_key_env] | unique | join(", ")' 2>/dev/null)
      env_only=$(printf '%s' "$context" | jq -r '(.auth_failed_backends | length) > 0 and all(.auth_failed_backends[]; ((.name // "") == "default") and ((.env_backed // false) == true))' 2>/dev/null)
      if [ "$env_only" = "true" ]; then
        printf 'Memories project backend(s) %s rejected the API key. Set MEMORIES_API_KEY; collaborative recall/search is unavailable.' "$labels"
      elif [ -n "$env_refs" ]; then
        printf 'Memories project backend(s) %s rejected the API key. Update the configured api_key or referenced environment variable(s) %s; collaborative recall/search is unavailable.' "$labels" "$env_refs"
      else
        printf 'Memories project backend(s) %s rejected the API key. Update the configured api_key; collaborative recall/search is unavailable.' "$labels"
      fi
      ;;
    budget_exhausted)
      printf 'Memories project identity lookup was skipped because the hook budget exhausted before the request; collaborative recall/search is unavailable for this invocation.'
      ;;
    *)
      printf 'Collaborative project memory is unavailable: %s' "$(printf '%s' "$context" | jq -r '.diagnostic // .reason // "unknown error"' 2>/dev/null)"
      ;;
  esac
}

_memories_project_recall_prefixes() {
  local project="${1:-}" principal="${2:-}" configured="${3:-}" identity_prefixes="${4:-[]}" unrestricted="${5:-true}" raw prefix existing duplicate desired_json
  local -a prefixes=() configured_prefixes=()
  [ -n "$project" ] && prefixes+=("project/$project")
  [ -n "$project" ] && [ -n "$principal" ] && prefixes+=("person/$principal/$project")
  if [ -n "$configured" ]; then
    IFS=',' read -r -a configured_prefixes <<< "$configured"
    for raw in "${configured_prefixes[@]}"; do
      prefix=$(printf '%s' "$raw" | xargs)
      [ -z "$prefix" ] && continue
      prefix="${prefix//\{project\}/$project}"
      # Collaborative mode owns the exact project and person namespaces.  A
      # trailing slash is a legacy family prefix, not an exact-project prefix.
      case "$prefix" in
        project/*|person/*|*/|*\*) continue ;;
      esac
      # Retain an explicitly authorized descendant of this legacy project,
      # while rejecting family prefixes and other projects.
      case "$prefix" in
        */"$project"|*/"$project"/*) ;;
        *) continue ;;
      esac
      duplicate=0
      for existing in "${prefixes[@]}"; do
        [ "$existing" = "$prefix" ] && duplicate=1 && break
      done
      [ "$duplicate" -eq 0 ] && prefixes+=("$prefix")
    done
  fi
  if [ "$unrestricted" = "true" ]; then
    printf '%s\n' "${prefixes[@]}"
    return 0
  fi
  desired_json=$(printf '%s\n' "${prefixes[@]}" | jq -Rsc 'split("\n") | map(select(length > 0))') || return 0
  jq -nr --arg project "$project" --argjson desired "$desired_json" --argjson authorized "$identity_prefixes" '
    def normalize:
      if type != "string" then ""
      else
        gsub("^[[:space:]]+|[[:space:]]+$"; "")
        | gsub("\\{project\\}"; $project)
        | if endswith("/*") then .[0:-2] else . end
        | gsub("/+$"; "")
        | if . == "" or (split("/") | index("..") != null) then "" else . end
      end;
    reduce $desired[] as $scope ([ ];
      reduce $authorized[] as $raw (.;
        ($raw | normalize) as $prefix
        | (if $prefix == "" then ""
           elif $scope == $prefix or ($scope | startswith($prefix + "/")) then $scope
           elif ($prefix | startswith($scope + "/")) then $prefix
           else ""
           end) as $candidate
        | if $candidate == "" or any(.[];
              . as $existing
              | ($candidate == $existing or ($candidate | startswith($existing + "/"))))
          then .
          else ([.[] | select((. | startswith($candidate + "/")) | not)] + [$candidate])
          end
      )
    )
    | .[]
  ' 2>/dev/null
}

_memories_project_extract_source() {
  local active="${1:-false}" project="${2:-}" principal="${3:-}"
  [ "$active" = "true" ] || return 1
  [ -n "$project" ] && [ -n "$principal" ] || return 1
  printf 'person/%s/%s/knowledge\n' "$principal" "$project"
}

# Build promotion context only from the already-authenticated project result.
# This helper performs no backend or principal lookup; _extract_multi adds the
# field only when its routed set is the same single backend that produced this
# context.
_memories_project_promotion_context() {
  local context="${1:-}" source="${2:-}" active project mode fingerprint person authorized
  [ -n "$context" ] || return 1
  active=$(printf '%s' "$context" | jq -r '.active // false' 2>/dev/null) || return 1
  [ "$active" = "true" ] || return 1
  project=$(printf '%s' "$context" | jq -r '.project_id // empty' 2>/dev/null) || return 1
  mode=$(printf '%s' "$context" | jq -r '.promotion_mode // .promotionMode // empty' 2>/dev/null) || return 1
  fingerprint=$(printf '%s' "$context" | jq -r '.declaration_fingerprint // .declarationFingerprint // empty' 2>/dev/null) || return 1
  person=$(printf '%s' "$context" | jq -r '.person_source // .personSource // empty' 2>/dev/null) || return 1
  authorized=$(printf '%s' "$context" | jq -r '(.person_source_authorized // .personSourceAuthorized // false)' 2>/dev/null) || return 1
  [ "$authorized" = "true" ] || return 1
  [ "$source" = "$person" ] || return 1
  [ "$person" = "person/$(printf '%s' "$context" | jq -r '.principal_id // empty')/$project/knowledge" ] || return 1
  case "$mode" in off|shadow|auto) ;; *) return 1 ;; esac
  printf '%s' "$context" | jq -c --arg project "$project" --arg mode "$mode" --arg fp "$fingerprint" \
    '{project_id:$project,mode:$mode,declaration_fingerprint:$fp,backend_url:(.backend_url // ""),backend_name:(.backend_name // .backend // "")}'
}

# jq def for the text of one transcript entry. It keeps the text of a
# channel reply tool (mcp__*__reply, mcp__*__post_message), because thread and
# chat sessions send the answer through that tool and not as an assistant text
# block. It drops
# hook-injected <system-reminder> items and messages from other Claude
# sessions (<relay>, <project_claude_message>, <cross-session-message>),
# because Claude wrote them and not the user.
_MEMORIES_TURN_TEXT_JQ='def turn_text:
  (.message.content // "")
  | (if type == "string" then [{type: "text", text: .}] elif type == "array" then . else [] end)
  | [
      .[]
      | if .type == "text" then .text
        elif .type == "tool_use" and ((.name // "") | test("__(reply|post_message)$")) then .input.text
        else empty end
      | strings
      | select(test("^\\s*<(system-reminder|relay|project_claude_message|cross-session-message)[\\s>]") | not)
    ]
  | join(" ");'

# jq def that reduces prompt or transcript text to the words a person wrote,
# for use in a search query. Projects sessions wrap each prompt in <wake> and
# <relay> envelopes: the attributes are ids and routing data, and ids in the
# message bodies are opaque. Both only add noise to /search.
_MEMORIES_QUERY_TEXT_JQ='def query_text:
  gsub("<system-reminder\\b[\\s\\S]*?</system-reminder>"; " ")
  | gsub("<system-note\\b[\\s\\S]*?</system-note>"; " ")
  | gsub("<previous-body\\b[\\s\\S]*?</previous-body>"; " ")
  | (if test("<(wake|relay)[\\s>]") then
      ([match("<(message|note|cited)\\b[^>]*>([\\s\\S]*?)</(message|note|cited)>"; "g") | .captures[1].string // ""]
        | join("\n")) as $bodies
      | if ($bodies | test("\\S")) then $bodies else . end
    else . end)
  | gsub("</?[A-Za-z][\\w:-]*(\\s[^<>]*)?/?>"; " ")
  | gsub("[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}"; " ")
  | gsub("(?<![A-Za-z0-9])[a-z]+_[0-9][A-Za-z0-9]{9,}"; " ")
  | gsub("(?<![A-Za-z0-9])(?=[A-Za-z]*[0-9])(?=[0-9]*[A-Za-z])[A-Za-z0-9]{16,}(?![A-Za-z0-9])"; " ");'

_memories_query_text() {
  local text
  text=$(cat)
  printf '%s' "$text" | jq -Rsr "$_MEMORIES_QUERY_TEXT_JQ query_text" 2>/dev/null || printf '%s' "$text"
}

_memories_filter_search_response_for_prefix() {
  local prefix="${1:-}"
  jq -c --arg prefix "$prefix" '
    (.results // []) as $results
    | .results = ($results | map(select(
        ((.source // "") == $prefix)
        or ((.source // "") | startswith($prefix + "/"))
      )))
    | .count = (.results | length)
  '
}

_memories_merge_search_results() {
  local ordered="${1:-false}" limit="${2:-6}"
  if [ "$ordered" = "true" ]; then
    jq -sr --argjson limit "$limit" '
      def dedup_key:
        if (.id? != null) then ["id", .id, (.source // "")]
        else ["text", (.text // ""), "source", (.source // "")]
        end;
      map(select(type == "object") | (.results // [])) | add // []
      | reduce .[] as $item ([];
          if any(.[]; dedup_key == ($item | dedup_key)) then . else . + [$item] end
        )
      | .[0:$limit]
    '
  else
    jq -sr --argjson limit "$limit" '
      def dedup_key:
        if (.id? != null) then ["id", .id, (.source // "")]
        else ["text", (.text // ""), "source", (.source // "")]
        end;
      map(select(type == "object") | (.results // [])) | add // []
      | reduce .[] as $item ([];
          if any(.[]; dedup_key == ($item | dedup_key)) then . else . + [$item] end
        )
      | sort_by(-(.similarity // .rrf_score // 0)) | .[0:$limit]
    '
  fi
}

_memories_label_project_results() {
  local project="${1:-}"
  jq -c --arg project "$project" '
    def clean_provenance:
      tostring
      | gsub("[[:cntrl:]]"; " ")
      | gsub("[[:space:]]+"; " ")
      | .[0:80];
    map(
      if ((.source // "") | startswith("project/" + $project + "/")) then
        . + {provenance_label: ([
          if (.author // "") != "" then "author=" + (.author | clean_provenance) else empty end,
          if (.origin_client // "") != "" then "origin-client=" + (.origin_client | clean_provenance) else empty end
        ] | if length > 0 then "[" + join(", ") + "]" else "" end)}
      else . end
    )
  '
}

_memories_disabled() {
  case "${MEMORIES_DISABLED:-}" in
    1|true|TRUE|yes|YES|on|ON) return 0 ;;
    *) return 1 ;;
  esac
}

# Any of the supported backend-config sources counts as "configured": a
# single-backend MEMORIES_URL, or a backends.yaml resolved by
# _resolve_backends_file (defined below, in the Multi-Backend Config
# section) — the SAME function _load_backends uses to actually load the
# file. Sharing one resolver is deliberate: an earlier version of this gate
# checked CLAUDE_PROJECT_DIR directly while _load_backends checked only the
# payload's cwd, so a repo with `.memories/backends.yaml` at the project
# root but a session cwd in a subdirectory would activate the hook here and
# then have _load_backends fail to find that same file, silently falling
# back to querying http://localhost:8900 — worse than the no-op this gate is
# for. Routing both checks through one function makes that impossible.
#
# This early check runs BEFORE stdin is read, so it calls
# _resolve_backends_file with no cwd argument (payload cwd isn't known yet);
# see that function's docstring for what that omits and why it's safe.
_memories_has_backend_config() {
  [ -n "${MEMORIES_URL:-}" ] && return 0
  _resolve_backends_file >/dev/null
}

# Decide whether hooks should run at all, evaluated in this precedence:
#   1. MEMORIES_DISABLED truthy         -> inactive (handled by caller, see below)
#   2. MEMORIES_ENABLED explicitly set  -> obey it (truthy/falsy)
#   3. MEMORIES_ENABLED unset           -> auto-detect: active iff any
#      supported backend-config source is present (see
#      _memories_has_backend_config)
# This lets a repo commit .claude/settings.json enabling the plugin (for cloud
# sessions) without forcing every clone-without-credentials to see warnings or
# pay curl timeouts: unconfigured is a true, silent no-op by default.
_memories_active() {
  if _memories_disabled; then
    return 1
  fi
  if [ -n "${MEMORIES_ENABLED+x}" ]; then
    case "${MEMORIES_ENABLED}" in
      1|true|TRUE|yes|YES|on|ON) return 0 ;;
      0|false|FALSE|no|NO|off|OFF) return 1 ;;
    esac
  fi
  _memories_has_backend_config
}

_exit_if_disabled() {
  if _memories_disabled; then
    _log_info "Hook disabled by MEMORIES_DISABLED"
    exit 0
  fi
  if _memories_active; then
    return 0
  fi
  if [ -n "${MEMORIES_ENABLED+x}" ]; then
    # Explicit MEMORIES_ENABLED=false (or an unrecognized value with no
    # backend config either) — the user deliberately set something, so a log
    # line is informative and welcome.
    _log_info "Hook disabled by MEMORIES_ENABLED=${MEMORIES_ENABLED}"
    exit 0
  fi
  # Auto-detected inactive: no MEMORIES_ENABLED override and no backend
  # config found — a contributor who never opted in. Do NOT call _log_info
  # here: it would create ~/.config/memories/hook.log (and the directory) on
  # every session/prompt/tool event for someone who never configured
  # anything, which is exactly the noise this gate exists to prevent.
  exit 0
}

# Rotate log if over 1000 lines (called from SessionStart only)
_rotate_log() {
  if [ -f "$MEMORIES_LOG" ] && [ "$(wc -l < "$MEMORIES_LOG" 2>/dev/null)" -gt 1000 ]; then
    tail -500 "$MEMORIES_LOG" > "$MEMORIES_LOG.tmp" && mv "$MEMORIES_LOG.tmp" "$MEMORIES_LOG"
    _log_info "Log rotated (kept last 500 lines)"
  fi
}

_memory_client_prefix() {
  local hook_dir
  hook_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  case "$hook_dir" in
    *"/.codex/"*)
      printf 'codex'
      ;;
    *)
      printf 'claude-code'
      ;;
  esac
}

# Usage headers for GET /usage, the same as the Codex hooks send.
# Sets the array _USAGE_HEADERS for a curl call.
_usage_headers() {
  local sid="${MEMORIES_USAGE_SESSION_ID:-${SESSION_ID:-}}"
  [ -n "$sid" ] || sid=$(printf '%s' "${INPUT:-}" | jq -r '.session_id // .sessionId // empty' 2>/dev/null) || sid=""
  sid=${sid//[$'\r\n']/}
  _USAGE_HEADERS=(
    -H "X-Memories-Client: ${MEMORIES_USAGE_CLIENT:-$(_memory_client_prefix 2>/dev/null || echo claude-code)}"
    -H "X-Memories-Session-Id: $sid"
    -H "X-Memories-Invocation: ${MEMORIES_USAGE_INVOCATION:-${MEMORIES_HOOK_NAME:-hook}}"
  )
}

_default_source_prefixes() {
  local client_prefix
  client_prefix="$(_memory_client_prefix)"
  if [ "$client_prefix" = "codex" ]; then
    printf 'codex/{project},claude-code/{project},learning/{project},wip/{project}'
  else
    printf 'claude-code/{project},codex/{project},learning/{project},wip/{project}'
  fi
}

_default_extract_source() {
  local client_prefix
  client_prefix="$(_memory_client_prefix)"
  printf '%s/{project}' "$client_prefix"
}

_resolve_env_reference() {
  local raw="$1"
  local env_var
  env_var=$(printf '%s' "$raw" | sed -n 's/.*${\([A-Za-z_][A-Za-z0-9_]*\)}.*/\1/p')
  if [ -z "$env_var" ]; then
    printf '%s' "$raw"
    return 0
  fi
  if [ -n "${_MEMORIES_ENV_REF_STRICT:-}" ]; then
    case "$env_var" in
      MEMORIES_*) ;;
      *) printf '%s' "$raw"; return 0 ;;
    esac
  fi
  local env_value
  env_value=$(printenv "$env_var" 2>/dev/null || true)
  if [ -n "$env_value" ]; then
    printf '%s' "$env_value"
  else
    printf '%s' "$raw"
  fi
}


# -- Hook-wide deadline -------------------------------------------------------
# Per-call --max-time tuning cannot bound a hook's TOTAL time by construction,
# and two independent measurements prove it (PR #85 review, round 7):
#   - A single HEALTHY REMOTE backend (~0.7s RTT) across the ~5 sequential
#     recall searches memory-recall.sh makes per session already consumes
#     ~3.7s of a 5s budget with nothing even failing. Sum of per-call caps
#     across N sequential calls has no ceiling tied to the hook's own budget.
#   - A backend whose /health responds promptly but whose /search hangs: the
#     per-backend breaker (7c3d5d8) can't help on the FIRST occurrence,
#     because nothing yet knows THAT backend is bad on THAT endpoint — the
#     first search fan-out still pays a full, flat --max-time against it.
#     Measured 5.65s against a 5s budget even with a healthy local peer.
#
# The fix: one END-TO-END deadline, computed once at hook start, consulted
# before every outbound call. Every call's --max-time is capped to whatever
# is actually left, and once there isn't enough left to justify a call, it
# is skipped rather than attempted — partial context delivered on time
# beats complete context discarded when hooks.json kills the whole process
# at its own timeout (which happens with NO chance to flush partial output).
#
# Only hooks that call _hook_deadline_init opt in. _hook_remaining_s returns
# a large sentinel ("uncapped") when no deadline was initialized this
# invocation, so every OTHER caller of _health_check/_search_memories_multi
# (memory-query.sh, memory-extract.sh, etc. — not wired into this yet) is
# completely unaffected; only memory-recall.sh (SessionStart) and
# memory-subagent-recall.sh (SubagentStart) call _hook_deadline_init.
_MEMORIES_HOOK_BUDGET_MS_DEFAULT=5000   # hooks.json: SessionStart/SubagentStart timeout, ms
_MEMORIES_HOOK_BUDGET_MARGIN_MS=500     # reserved for JSON assembly, MEMORY.md sync, and stdout
                                         # after the last call returns — hooks.json kills the
                                         # whole process at its timeout with no chance to flush,
                                         # so this has to cover the tail, not just network time.
_MEMORIES_HOOK_CALL_RESERVE_S="0.15"    # shell/curl-fork overhead reserved off each call's cap
_MEMORIES_HOOK_MIN_CALL_S="0.3"         # below this much remaining, skip the call entirely

# Wall-clock "now" with sub-second precision, portable across macOS (BSD
# date, no %N) and Linux without adding a new hard dependency: jq is already
# required everywhere in these hooks, and jq's `now` builtin uses the C
# library's own clock, not a shell-out to `date`. Falls back to whole-second
# `date +%s` only if jq itself is somehow unavailable (defensive; jq missing
# is already fatal to virtually everything else these hooks do).
_hook_now_s() {
  jq -n 'now' 2>/dev/null || date +%s
}

# Call once, as early as possible after a hook confirms it's active (right
# after _exit_if_disabled), before any backend call.
_hook_deadline_init() {
  local start
  start=$(_hook_now_s)
  local budget_ms="${MEMORIES_HOOK_BUDGET_MS:-$_MEMORIES_HOOK_BUDGET_MS_DEFAULT}"
  _MEMORIES_HOOK_DEADLINE_S=$(jq -n --argjson start "$start" --argjson budget_ms "$budget_ms" --argjson margin_ms "$_MEMORIES_HOOK_BUDGET_MARGIN_MS" \
    '$start + (($budget_ms - $margin_ms) / 1000)' 2>/dev/null) || _MEMORIES_HOOK_DEADLINE_S=""
}

# Seconds remaining before the deadline (may be negative). Prints a large
# sentinel — "uncapped" — when no deadline was initialized this invocation.
_hook_remaining_s() {
  if [ -z "${_MEMORIES_HOOK_DEADLINE_S:-}" ]; then
    printf '999999'
    return 0
  fi
  local now
  now=$(_hook_now_s)
  jq -n --argjson deadline "$_MEMORIES_HOOK_DEADLINE_S" --argjson now "$now" '$deadline - $now' 2>/dev/null || printf '999999'
}

# True ("true") when there isn't enough deadline left to justify issuing
# another backend call this hook run. Callers (the prefix-search loop, the
# fallback search, the WIP search, ...) should stop issuing further calls,
# log what got skipped, and go with whatever context they already have.
_hook_deadline_exhausted() {
  local remaining
  remaining=$(_hook_remaining_s)
  jq -n --argjson remaining "$remaining" --argjson min "$_MEMORIES_HOOK_MIN_CALL_S" '$remaining < $min' 2>/dev/null || printf 'false'
}

# Prints the --max-time value to use for a single backend call given its
# EXISTING per-call cap ($1) — the smaller of that cap and whatever's left
# on the deadline (minus a small reserve for shell/curl-fork overhead).
# Prints nothing and returns 1 if there isn't enough left to justify issuing
# the call at all; callers MUST check this and skip the call rather than
# pass a near-zero or negative --max-time to curl.
_hook_call_budget() {
  local existing_cap="$1"
  local remaining
  remaining=$(_hook_remaining_s)
  local budget
  budget=$(jq -n --argjson cap "$existing_cap" --argjson remaining "$remaining" --argjson reserve "$_MEMORIES_HOOK_CALL_RESERVE_S" \
    '[$cap, ($remaining - $reserve)] | min' 2>/dev/null) || budget="$existing_cap"
  local ok
  ok=$(jq -n --argjson budget "$budget" --argjson min "$_MEMORIES_HOOK_MIN_CALL_S" '$budget >= $min' 2>/dev/null) || ok="false"
  if [ "$ok" != "true" ]; then
    return 1
  fi
  printf '%s' "$budget"
  return 0
}


# -- Backend circuit breaker --------------------------------------------------
# When a backend is down or slow, every hook on every call pays a full curl
# timeout. After a failure the breaker file makes subsequent calls skip that
# backend instantly until the cooldown elapses (then one half-open retry).
#
# PER-BACKEND, not global (PR #85 review, 5th pass — settled, not a
# follow-up). A single shared breaker meant one dead backend, once tripped,
# blocked EVERY subsequent call to EVERY backend for the rest of the
# cooldown — including healthy ones. Worse, with a routed multi-backend set
# and no per-backend memory, a single SLOW (not instantly-failing) backend
# got re-tried by every one of the ~5-6 sequential searches a SessionStart
# recall makes, each paying its own timeout — blowing the hook's 5s budget
# even though a healthy backend was reachable the whole time (reviewer
# repro: a listener that accepts and never responds).
#
# Every function takes an optional backend NAME (from backends.yaml, or the
# literal string "default" that _load_backends' single-URL fallback uses
# when there's no config file) and defaults to "default" when omitted, which
# resolves to the exact same file every prior single-backend caller already
# used — a true single-backend install, or any caller not yet passing a
# name, is byte-for-byte unchanged.
_MEMORIES_BREAKER_FILE="${MEMORIES_BREAKER_FILE:-$HOME/.config/memories/backend-down}"
_MEMORIES_BREAKER_COOLDOWN="${MEMORIES_BREAKER_COOLDOWN:-60}"

_breaker_file_for() {
  local name="${1:-default}"
  local safe
  safe=$(printf '%s' "$name" | tr -c 'A-Za-z0-9_-' '_')
  if [ -z "$safe" ] || [ "$safe" = "default" ]; then
    printf '%s' "$_MEMORIES_BREAKER_FILE"
  else
    printf '%s.%s' "$_MEMORIES_BREAKER_FILE" "$safe"
  fi
}

_breaker_open() {
  local file
  file=$(_breaker_file_for "${1:-default}")
  [ -f "$file" ] || return 1
  local ts now age
  ts=$(cat "$file" 2>/dev/null)
  case "$ts" in ''|*[!0-9]*) rm -f "$file" 2>/dev/null; return 1 ;; esac
  now=$(date +%s)
  age=$((now - ts))
  [ "$age" -lt "$_MEMORIES_BREAKER_COOLDOWN" ] && return 0
  return 1
}

_breaker_trip() {
  local name="${1:-default}"
  local file
  file=$(_breaker_file_for "$name")
  mkdir -p "$(dirname "$file")" 2>/dev/null
  date +%s > "$file" 2>/dev/null
  _log_warn "Memories backend '$name' unreachable — circuit open for ${_MEMORIES_BREAKER_COOLDOWN}s" 2>/dev/null || true
}

_breaker_reset() {
  local file
  file=$(_breaker_file_for "${1:-default}")
  rm -f "$file" 2>/dev/null
  return 0
}

# Should a failed call be recorded against the backend? Returns 0 to trip.
#
# Arguments: the curl exit code, and curl's %{time_connect} when the caller has it.
# A timeout (curl exit 28) after the connect means the backend is slow, not
# down: a trip on a slow reply marked a healthy backend down for the whole
# cooldown, for every session that shares the breaker file (removed in 5.19.0).
# A timeout with time_connect 0 means no connection was made (the host drops
# packets), so it trips. A failed connection, a TLS failure, or an HTTP error
# also trips.
_should_trip_breaker() {
  [ "$1" != "28" ] && return 0
  [[ "${2:-}" =~ ^[0.]+$ ]]
}

# Health check — returns 0 if the ROUTED search backend set has at least
# one reachable member. Establishes PER-BACKEND breaker state (see above)
# up front so the search fan-out that follows can skip known-bad backends
# outright, rather than re-discovering them one slow timeout at a time.
#
# Fifth pass at this bug (PR #85 review):
#   1. probed the bare MEMORIES_URL default instead of any resolved backend.
#   2. fixed the target, but picked _load_backends' raw .[0] (declaration
#      order) instead of the ROUTED set, so an excluded backend could still
#      be probed and trip a single SHARED breaker that blocked everything.
#   3. fixed to consider the whole routed set (any-reachable = healthy) —
#      correct for the "one dead backend" case, but the shared breaker's
#      early-return path never set MEMORIES_HEALTH_DOWN_NAMES, so a
#      previously-tripped session crashed here under `set -u` (P1-A) — and
#      returning "healthy" the moment ONE backend answered left any
#      SLOW-but-not-yet-failed backend un-probed and un-marked, so
#      _search_memories_multi's fan-out re-discovered it, via a full
#      timeout, on every one of the ~5-6 sequential recall searches a
#      SessionStart makes — blowing the hook's 5s budget even though a
#      healthy backend was reachable the whole time (P1-B).
# This pass: probe every routed backend whose OWN breaker isn't already
# open, IN PARALLEL (bounded by one --max-time, not one per backend), and
# record each one's outcome in ITS OWN breaker via _breaker_trip/_reset —
# so by the time this returns, every backend the search fan-out is about to
# try again already has accurate, individual state to skip by.
#
# Publishes on EVERY return path, no exceptions (this is what P1-A missed
# — only the named variable was audited, not the contract as a whole):
#   MEMORIES_HEALTH_DOWN_NAMES — comma-joined "name (url)" for every routed
#                                backend currently considered down (fresh
#                                failure or already-open breaker). Always a
#                                defined string (possibly empty on success),
#                                never left unset — callers run under `set
#                                -u` and read it immediately after a
#                                non-zero return.
#   MEMORIES_BACKEND_DOWN      — "1" when no routed backend answered, unset
#                                on success (existing convention elsewhere
#                                in this file: read via ${VAR:-0}).
_health_check() {
  MEMORIES_HEALTH_DOWN_NAMES=""

  local backends
  backends=$(_get_backends_for_op "search" 2>/dev/null) || backends="[]"
  local backend_count
  backend_count=$(printf '%s' "$backends" | jq 'length' 2>/dev/null) || backend_count=0

  if [ "${backend_count:-0}" -eq 0 ]; then
    MEMORIES_HEALTH_DOWN_NAMES="no backend resolved for search routing"
    MEMORIES_BACKEND_DOWN=1
    return 1
  fi

  # Deadline-aware: cap the probe's --max-time to whatever's actually left
  # (uncapped/2s when no deadline was initialized — see _hook_call_budget).
  # If there isn't enough left to even probe, don't try — every routed
  # backend is unknown/unreachable for THIS invocation. Breaker state is
  # left untouched, so a later invocation with a fresh deadline still gets
  # a fair re-check rather than being penalized for our own budget, not the
  # backend's.
  local probe_budget
  if ! probe_budget=$(_hook_call_budget 2); then
    MEMORIES_HEALTH_DOWN_NAMES="hook budget exhausted before any health probe"
    MEMORIES_BACKEND_DOWN=1
    return 1
  fi

  local tmpdir
  tmpdir=$(mktemp -d)
  local backend url name safe
  while read -r backend; do
    url=$(printf '%s' "$backend" | jq -r '.url')
    name=$(printf '%s' "$backend" | jq -r '.name')
    safe=$(printf '%s' "$name" | tr -c 'A-Za-z0-9_' '_')

    # Probe even when the breaker is open: a session start must report what
    # it measured, not a trip that another session made.
    (
      connect_time=$(curl -sf --connect-timeout 2 --max-time "$probe_budget" -o /dev/null \
        -w '\n%{time_connect}' "$url/health" 2>/dev/null)
      probe_rc=$?
      connect_time="${connect_time##*$'\n'}"
      if [ "$probe_rc" -eq 0 ]; then
        _breaker_reset "$name"
        : > "$tmpdir/up_${safe}"
      elif ! _should_trip_breaker "$probe_rc" "$connect_time"; then
        # Slow, not down: count it as up and leave the breaker as it is.
        _log_warn "Memories backend '$name' health probe timed out; treating it as slow"
        : > "$tmpdir/up_${safe}"
        : > "$tmpdir/slow_${safe}"
      else
        _breaker_trip "$name"
        printf '%s (%s)' "$name" "$url" > "$tmpdir/down_${safe}"
      fi
    ) &
  done < <(printf '%s' "$backends" | jq -c '.[]')
  wait

  local up_count=0
  local f
  for f in "$tmpdir"/up_*; do
    [ -e "$f" ] || continue
    up_count=$((up_count + 1))
  done
  for f in "$tmpdir"/down_*; do
    [ -e "$f" ] || continue
    if [ -n "$MEMORIES_HEALTH_DOWN_NAMES" ]; then
      MEMORIES_HEALTH_DOWN_NAMES="$MEMORIES_HEALTH_DOWN_NAMES, $(cat "$f")"
    else
      MEMORIES_HEALTH_DOWN_NAMES="$(cat "$f")"
    fi
  done
  for f in "$tmpdir"/slow_*; do
    [ -e "$f" ] && MEMORIES_BACKEND_SLOW=1
  done
  rm -rf "$tmpdir"

  if [ "$up_count" -gt 0 ]; then
    MEMORIES_BACKEND_DOWN=0
    return 0
  fi
  MEMORIES_BACKEND_DOWN=1
  return 1
}

# -- Multi-Backend Config --------------------------------------------------

_BACKENDS_CACHE=""

# Normalize the simple scalar subset accepted by the strict backends.yaml
# validator. Comments start only at an unquoted # preceded by whitespace;
# matching outer quotes are removed after comment stripping.
_memories_yaml_scalar() {
  printf '%s\n' "${1:-}" | awk '
    {
      value = $0
      sub(/^[[:space:]]+/, "", value)
      sub(/[[:space:]]+$/, "", value)
      single_quote = sprintf("%c", 39)
      double_quote = sprintf("%c", 34)
      quote = ""
      output = ""
      previous = ""
      for (i = 1; i <= length(value); i++) {
        character = substr(value, i, 1)
        if (quote == "") {
          if (character == single_quote || character == double_quote) {
            quote = character
          } else if (character == "#" && previous ~ /[[:space:]]/) {
            break
          }
        } else if (character == quote) {
          quote = ""
        }
        output = output character
        previous = character
      }
      sub(/[[:space:]]+$/, "", output)
      if (length(output) >= 2) {
        first = substr(output, 1, 1)
        last = substr(output, length(output), 1)
        if ((first == single_quote || first == double_quote) && last == first) {
          output = substr(output, 2, length(output) - 2)
        }
      }
      print output
    }
  '
}

# Pure-shell YAML parser for backends.yaml — handles the simple flat format only.
# Supports: backends.<name>.url, backends.<name>.api_key, backends.<name>.scenario,
# and routing.<op>: [name1, name2].
_parse_backends_yaml() {
  local file="$1"
  local current_section="" current_name="" backends_json="[]" routing_json="{}"
  local url="" api_key="" scenario="" _routing_current_key=""

  _flush_backend() {
    if [ -n "$current_name" ] && [ -n "$url" ]; then
      # Resolve ${VAR} references without bash 4 indirect expansion.
      local resolved_key resolved_url
      resolved_key="$(_resolve_env_reference "$api_key")"
      resolved_url="$(_resolve_env_reference "$url")"
      backends_json=$(printf '%s' "$backends_json" | jq -c --arg n "$current_name" \
        --arg u "$resolved_url" --arg k "$resolved_key" --arg s "$scenario" \
        '. + [{name: $n, url: $u, api_key: $k, scenario: $s}]')
    fi
    url="" api_key="" scenario="" current_name=""
  }

  while IFS= read -r line; do
    # Skip comments and blank lines
    case "$line" in
      '#'*|'') continue ;;
    esac

    # Top-level sections
    if printf '%s' "$line" | grep -qE '^backends:'; then
      current_section="backends"
      continue
    fi
    if printf '%s' "$line" | grep -qE '^routing:'; then
      current_section="routing"
      continue
    fi

    if [ "$current_section" = "backends" ]; then
      # Backend name line (2-space indent, no further indent)
      if printf '%s' "$line" | grep -qE '^  [a-zA-Z_][a-zA-Z0-9_-]*:'; then
        _flush_backend
        current_name=$(printf '%s' "$line" | sed 's/^ *//;s/:.*//')
      fi
      # Properties (4-space indent)
      if printf '%s' "$line" | grep -qE '^    url:'; then
        url=$(_memories_yaml_scalar "$(printf '%s' "$line" | sed 's/^    url: *//')")
      fi
      if printf '%s' "$line" | grep -qE '^    api_key:'; then
        api_key=$(_memories_yaml_scalar "$(printf '%s' "$line" | sed 's/^    api_key: *//')")
      fi
      if printf '%s' "$line" | grep -qE '^    scenario:'; then
        scenario=$(_memories_yaml_scalar "$(printf '%s' "$line" | sed 's/^    scenario: *//')")
      fi
    fi

    if [ "$current_section" = "routing" ]; then
      # Routing supports two YAML formats:
      #   Inline:  search: [alpha, beta]
      #   Block:   search:\n  - alpha\n  - beta
      if printf '%s' "$line" | grep -qE '^ +- '; then
        # Block list item — append to current routing key (2 or 4 space indent)
        local item
        item=$(printf '%s' "$line" | sed 's/^ *- *//;s/ *$//')
        if [ -n "$item" ] && [ -n "$_routing_current_key" ]; then
          routing_json=$(printf '%s' "$routing_json" | jq -c --arg k "$_routing_current_key" --arg v "$item" \
            '.[$k] = ((.[$k] // []) + [$v])')
        fi
      elif printf '%s' "$line" | grep -qE '^  [a-z_]+:'; then
        local rkey rval
        rkey=$(printf '%s' "$line" | sed 's/^ *//;s/:.*//')
        rval=$(printf '%s' "$line" | sed 's/^[^:]*: *//;s/^ *//;s/ *$//')
        _routing_current_key="$rkey"
        if [ -n "$rval" ]; then
          # Inline format: search: [alpha, beta]
          rval=$(printf '%s' "$rval" | sed 's/\[//;s/\]//;s/,/ /g')
          local rarray="[]"
          for item in $rval; do
            item=$(printf '%s' "$item" | sed 's/^ *//;s/ *$//')
            [ -n "$item" ] && rarray=$(printf '%s' "$rarray" | jq -c --arg v "$item" '. + [$v]')
          done
          routing_json=$(printf '%s' "$routing_json" | jq -c --arg k "$rkey" --argjson v "$rarray" '. + {($k): $v}')
        fi
      fi
    fi
  done < "$file"
  _flush_backend

  jq -nc --argjson b "$backends_json" --argjson r "$routing_json" '{backends: $b, routing: $r}'
}

# Single source of truth for "which backends.yaml file, if any, applies" —
# shared by _memories_has_backend_config (the activation gate, called before
# the hook has read stdin) and _load_backends (called after, once the hook
# knows the payload's .cwd). Precedence:
#   1. $MEMORIES_BACKENDS_FILE            — explicit override, if it exists
#   2. $CLAUDE_PROJECT_DIR/.memories/backends.yaml  — stable project root
#      (falls back to $PWD if CLAUDE_PROJECT_DIR is unset: this plugin is
#      agent-agnostic, and non-Claude-Code callers won't have that variable;
#      $PWD doesn't change mid-script, so this is consistent across every
#      call in a single hook invocation, gate included)
#   3. <cwd arg>/.memories/backends.yaml  — the hook's actual working
#      directory, from the payload's .cwd. Kept as a fallback so an existing
#      cwd-only setup (no root-level file, no CLAUDE_PROJECT_DIR match)
#      still loads — backward compat, do not drop.
#   4. $HOME/.config/memories/backends.yaml — global fallback
#
# `cwd` is optional and only step 3 uses it: the activation gate runs before
# the hook parses stdin, so it has no payload cwd yet and simply omits that
# step (calls this with no argument). Residual limitation: a backends.yaml
# that exists ONLY at a cwd that differs from both CLAUDE_PROJECT_DIR and
# $PWD (e.g. a subdirectory session with no project-root config) is invisible
# to the gate — same class of limitation already documented on
# _memories_has_backend_config — and needs MEMORIES_ENABLED=true to force
# activation; but once running, _load_backends (which DOES pass cwd) still
# finds it, since it goes through this same function.
#
# Prints the resolved path and returns 0, or prints nothing and returns 1.
# Return 0 when ~/.config/memories/trusted-projects lists the folder. A
# project .memories/backends.yaml can change the backend URL and the API key,
# so the hooks read it only from a folder that the user lists there. Write one
# absolute folder path on each line.
_memories_project_backends_trusted() {
  local list="$HOME/.config/memories/trusted-projects" dir line
  [ -f "$list" ] || return 1
  dir=$(CDPATH= cd -P "$1" 2>/dev/null && pwd -P) || return 1
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%%#*}"
    line=$(printf '%s' "$line" | sed -E 's/^[[:space:]]+//;s/[[:space:]]+$//')
    [ -n "$line" ] || continue
    line="${line/#\~/$HOME}"
    [ "$(CDPATH= cd -P "$line" 2>/dev/null && pwd -P)" = "$dir" ] && return 0
  done < "$list"
  return 1
}

_resolve_backends_file() {
  local cwd="${1:-}"
  if [ -n "${MEMORIES_BACKENDS_FILE:-}" ] && [ -f "${MEMORIES_BACKENDS_FILE}" ]; then
    printf '%s' "${MEMORIES_BACKENDS_FILE}"
    return 0
  fi
  local project_dir="${CLAUDE_PROJECT_DIR:-$PWD}"
  if [ -n "$project_dir" ] && [ -f "$project_dir/.memories/backends.yaml" ] && _memories_project_backends_trusted "$project_dir"; then
    printf '%s' "$project_dir/.memories/backends.yaml"
    return 0
  fi
  if [ -n "$cwd" ] && [ -f "$cwd/.memories/backends.yaml" ] && _memories_project_backends_trusted "$cwd"; then
    printf '%s' "$cwd/.memories/backends.yaml"
    return 0
  fi
  if [ -f "$HOME/.config/memories/backends.yaml" ]; then
    printf '%s' "$HOME/.config/memories/backends.yaml"
    return 0
  fi
  return 1
}

_load_backends() {
  # Return cached if already loaded
  if [ -n "$_BACKENDS_CACHE" ]; then
    echo "$_BACKENDS_CACHE" | jq -c '.backends'
    return 0
  fi

  local config_file=""
  config_file=$(_resolve_backends_file "${CWD:-}" 2>/dev/null) || config_file=""
  # A project file can use only ${MEMORIES_*} references.
  case "$config_file" in
    ""|"${MEMORIES_BACKENDS_FILE:-}"|"$HOME/.config/memories/backends.yaml") _MEMORIES_ENV_REF_STRICT="" ;;
    *) _MEMORIES_ENV_REF_STRICT=1 ;;
  esac

  if [ -n "$config_file" ] && [ -f "$config_file" ]; then
    # Parse YAML → JSON.  Try Node.js + js-yaml first (best fidelity),
    # fall back to a pure-shell parser for the simple backends.yaml format.
    local raw=""

    if command -v node >/dev/null 2>&1; then
      # Try to find js-yaml via multiple search paths.  Installed hooks live at
      # ~/.claude/hooks/memory/ (not in the repo), so the relative path to
      # mcp-server/node_modules won't resolve.  We search:
      #   1. Plain require (works if cwd is inside the repo)
      #   2. Relative to this script's directory (works in-repo)
      #   3. Well-known global config location
      local hooks_dir
      hooks_dir="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
      local search_paths="${hooks_dir}/../../../mcp-server/node_modules:${hooks_dir}/../../mcp-server/node_modules"
      search_paths="${search_paths}:$HOME/.config/memories/mcp-server/node_modules"

      raw=$(MEMORIES_ENV_REF_STRICT="${_MEMORIES_ENV_REF_STRICT:-}" NODE_PATH="${search_paths}:${NODE_PATH:-}" node -e "
try {
  const yaml = require('js-yaml');
  const fs = require('fs');
  const data = yaml.load(fs.readFileSync('${config_file}', 'utf8'));
  const strict = process.env.MEMORIES_ENV_REF_STRICT === '1';
  const interp = (v) => { const m = (v||'').match(/\\\$\{(\w+)\}/); return m && (!strict || m[1].startsWith('MEMORIES_')) ? (process.env[m[1]] || v) : v; };
  const backends = Object.entries(data.backends || {}).map(([name, cfg]) => {
    return { name, url: interp(cfg.url || ''), api_key: interp(cfg.api_key || ''), scenario: cfg.scenario || '' };
  });
  console.log(JSON.stringify({ backends, routing: data.routing || {} }));
} catch(e) {
  process.exit(1);
}
" 2>/dev/null) || raw=""
    fi

    # Fallback: pure-shell parser for the simple flat YAML format
    # (handles: backends.<name>.url, .api_key, .scenario; routing.<op>: [list])
    if [ -z "$raw" ]; then
      raw=$(_parse_backends_yaml "$config_file")
    fi
    _BACKENDS_CACHE="$raw"
    # Output just the backends array for simple callers
    echo "$raw" | jq -c '.backends'
  else
    # Fallback to env vars — single backend
    local url="${MEMORIES_URL:-http://localhost:8900}"
    local key="${MEMORIES_API_KEY:-}"
    _BACKENDS_CACHE=$(jq -nc --arg url "$url" --arg key "$key" \
      '{backends: [{name: "default", url: $url, api_key: $key, scenario: ""}], routing: {}}')
    echo "$_BACKENDS_CACHE" | jq -c '.backends'
  fi
}

# A single representative URL for secondary, non-gating purposes (the
# backend-version check curl, naming a host in the 401 credential warning) —
# NOT for health-gating; use _health_check for that, which correctly
# considers the whole routed set rather than one representative pick.
#
# Takes .[0] of the ROUTED search set (_get_backends_for_op "search"), not
# _load_backends' raw declaration order: an earlier version of this function
# used the raw order, which is what let a backend routing.search had
# excluded get treated as "the" backend for warnings and version checks
# (PR #85 review). Reads $CWD from the caller's environment the same way
# _load_backends itself does — call this only after the hook has parsed
# stdin and set $CWD.
_resolve_primary_backend_url() {
  local backends url
  backends=$(_get_backends_for_op "search" 2>/dev/null) || backends="[]"
  url=$(printf '%s' "$backends" | jq -r '.[0].url // empty' 2>/dev/null) || url=""
  if [ -n "$url" ]; then
    printf '%s' "$url"
  else
    printf '%s' "${MEMORIES_URL:-http://localhost:8900}"
  fi
}

_get_backends_for_op() {
  local op="$1"  # search | extract | add | feedback

  # Load full config (with routing)
  _load_backends > /dev/null  # populate cache
  local config="$_BACKENDS_CACHE"
  local backends
  backends=$(echo "$config" | jq -c '.backends')
  local routing
  routing=$(echo "$config" | jq -c '.routing // {}')
  local count
  count=$(echo "$backends" | jq 'length')

  # Single backend — always that one
  if [ "$count" -eq 1 ]; then
    echo "$backends"
    return 0
  fi

  # Check explicit routing first
  local explicit
  explicit=$(echo "$routing" | jq -c --arg op "$op" '.[$op] // empty')
  if [ -n "$explicit" ] && [ "$explicit" != "null" ]; then
    # Filter backends by name
    echo "$backends" | jq -c --argjson names "$explicit" \
      '[.[] | select(.name as $n | $names | index($n))]'
    return 0
  fi

  # Scenario-based routing
  case "$op" in
    search)
      # All backends for search
      echo "$backends"
      ;;
    extract)
      # dev or personal backends only
      echo "$backends" | jq -c '[.[] | select(.scenario == "dev" or .scenario == "personal")]'
      ;;
    add)
      # All writable backends (dev + prod, personal + shared)
      echo "$backends"
      ;;
    feedback)
      # dev or personal only
      echo "$backends" | jq -c '[.[] | select(.scenario == "dev" or .scenario == "personal")]'
      ;;
    *)
      # Default: primary (first)
      echo "$backends" | jq -c '[.[0]]'
      ;;
  esac
}

# -- Multi-Backend Search --------------------------------------------------

# JSON body for one POST /search (also one item of POST /search/batch).
_search_body() {
  local query="$1" prefix="${2:-}" limit="${3:-5}" threshold="${4:-0.4}"
  if [ -n "$prefix" ]; then
    if [ "${PROJECT_CONTEXT_ACTIVE:-false}" = "true" ]; then
      jq -nc --arg q "$query" --arg p "$prefix" --argjson k "$limit" --argjson t "$threshold" \
        '{query: $q, source_prefix: $p, source_boundary: true, k: $k, hybrid: true, threshold: $t}'
    else
      jq -nc --arg q "$query" --arg p "$prefix" --argjson k "$limit" --argjson t "$threshold" \
        '{query: $q, source_prefix: $p, k: $k, hybrid: true, threshold: $t}'
    fi
  else
    jq -nc --arg q "$query" --argjson k "$limit" --argjson t "$threshold" \
      '{query: $q, k: $k, hybrid: true, threshold: $t}'
  fi
}

_search_memories_multi() {
  local query="$1"
  local prefix="${2:-}"
  local limit="${3:-5}"
  local threshold="${4:-0.4}"

  local backends
  backends=$(_get_backends_for_op "search")
  local count
  count=$(echo "$backends" | jq 'length')

  local body
  body=$(_search_body "$query" "$prefix" "$limit" "$threshold")

  if [ "$count" -le 1 ]; then
    # Single backend — direct call (backward compat, no overhead). Breaker
    # keyed by THIS backend's own name (see _breaker_file_for): "default"
    # for a plain MEMORIES_URL install (same file as always), or the
    # backend's real name when routing.search collapsed to exactly one.
    local url key name
    url=$(echo "$backends" | jq -r '.[0].url')
    key=$(echo "$backends" | jq -r '.[0].api_key')
    name=$(echo "$backends" | jq -r '.[0].name // "default"')

    if _breaker_open "$name"; then
      MEMORIES_BACKEND_DOWN=1
      echo '{"results":[],"count":0}'
      return
    fi

    # Deadline-aware --max-time (uncapped/4s when no deadline was
    # initialized). Not enough budget left to justify the call at all ⇒
    # skip it — this is NOT evidence the backend is bad, so its breaker is
    # left untouched (only OUR budget ran out, not the backend).
    local call_budget
    if ! call_budget=$(_hook_call_budget 4); then
      MEMORIES_BACKEND_SLOW=1
      echo '{"results":[],"count":0}'
      return
    fi

    # No -f here: /search is authenticated (unlike /health), and a wrong/missing
    # MEMORIES_API_KEY silently returns nothing forever unless we can tell a 401
    # (credential problem, backend reachable) apart from a connection failure
    # (backend unreachable). -w appends the status code after the body so we can
    # branch on it without a second round-trip.
    local raw curl_rc status out connect_time
    _usage_headers
    raw=$(curl -s --connect-timeout 2 --max-time "$call_budget" -w '\n%{http_code}\n%{time_connect}' -X POST "$url/search" \
      -H "Content-Type: application/json" \
      -H @- <<<"X-API-Key: $key" \
      "${_USAGE_HEADERS[@]}" \
      -d "$body" 2>/dev/null)
    curl_rc=$?
    connect_time="${raw##*$'\n'}"
    raw="${raw%$'\n'*}"
    status="${raw##*$'\n'}"
    out="${raw%$'\n'*}"
    if [ $curl_rc -eq 0 ] && [ -n "$raw" ] && [ "$status" != "$raw" ]; then
      case "$status" in
        2??)
          _breaker_reset "$name"
          printf '%s' "$out"
          ;;
        401)
          # Backend is reachable — this is a credential problem, not downtime.
          # Keep the breaker closed so the session doesn't misreport "unreachable".
          _breaker_reset "$name"
          MEMORIES_AUTH_FAILED=1
          echo '{"results":[],"count":0,"auth_failed":true}'
          ;;
        5??)
          _breaker_trip "$name"
          MEMORIES_BACKEND_DOWN=1
          echo '{"results":[],"count":0}'
          ;;
        *)
          # Reachable, but the request failed (for example 429 when busy).
          _log_warn "Search on backend '$name' returned HTTP $status"
          MEMORIES_BACKEND_SLOW=1
          echo '{"results":[],"count":0}'
          ;;
      esac
    elif _should_trip_breaker "$curl_rc" "$connect_time"; then
      _breaker_trip "$name"
      MEMORIES_BACKEND_DOWN=1
      echo '{"results":[],"count":0}'
    else
      MEMORIES_BACKEND_SLOW=1
      echo '{"results":[],"count":0}'
    fi
    return
  fi

  # Multi-backend: parallel fan-out with background subshells, PER-BACKEND
  # breaker-aware in both directions (PR #85 review, 5th pass):
  #   - a backend whose OWN breaker is already open is skipped outright —
  #     no curl call at all — instead of being re-tried (and re-paying a
  #     full --max-time) on every one of the several sequential recall
  #     searches a single SessionStart makes.
  #   - each backend's OWN outcome here trips/resets ITS OWN breaker, so a
  #     backend that fails (or hangs, once its --max-time is hit) on THIS
  #     call is already known-bad for the NEXT call, not re-discovered from
  #     scratch every time.
  # Use process substitution (< <(...)) so the while loop runs in the
  # current shell and `wait` can actually collect the background jobs.
  #
  # Deadline-aware: one --max-time is computed ONCE for the whole fan-out
  # (all backends start at roughly the same wall-clock moment, so a single
  # shared budget is both simpler and more accurate than recomputing it
  # per-backend). Not enough left to justify attempting the routed set at
  # all ⇒ skip the whole round rather than issue near-zero-timeout calls.
  local call_budget
  if ! call_budget=$(_hook_call_budget 4); then
    MEMORIES_BACKEND_DOWN=1
    echo '{"results":[],"count":0}'
    return
  fi

  local tmpdir
  tmpdir=$(mktemp -d)
  local attempted=0
  while read -r backend; do
    local url key name safe
    url=$(echo "$backend" | jq -r '.url')
    key=$(echo "$backend" | jq -r '.api_key')
    name=$(echo "$backend" | jq -r '.name')
    safe=$(printf '%s' "$name" | tr -c 'A-Za-z0-9_' '_')

    if _breaker_open "$name"; then
      continue
    fi
    attempted=1
    (
      _usage_headers
      result=$(curl -sf --connect-timeout 2 --max-time "$call_budget" -w '\n%{time_connect}' -X POST "$url/search" \
        -H "Content-Type: application/json" \
        -H @- <<<"X-API-Key: $key" \
        "${_USAGE_HEADERS[@]}" \
        -d "$body" 2>/dev/null)
      search_rc=$?
      connect_time="${result##*$'\n'}"
      result="${result%$'\n'*}"
      if [ -n "$result" ]; then
        _breaker_reset "$name"
        # Tag results with _backend
        echo "$result" | jq -c --arg b "$name" '.results[] | . + {_backend: $b}' > "$tmpdir/result_${safe}.jsonl"
      elif _should_trip_breaker "$search_rc" "$connect_time"; then
        _breaker_trip "$name"
      fi
    ) &
  done < <(echo "$backends" | jq -c '.[]')
  wait

  if [ "$attempted" -eq 0 ]; then
    # Every routed backend's breaker was already open — nothing to try,
    # nothing to wait on.
    rm -rf "$tmpdir"
    MEMORIES_BACKEND_DOWN=1
    echo '{"results":[],"count":0}'
    return
  fi

  # Merge results: sort by score, dedup keeping highest-scoring duplicate,
  # then re-sort to guarantee global score ordering after dedup.
  # Intentionally merge on RAW scores (similarity/rrf_score), not relative_score:
  # raw RRF values share one scale across searches against the same backend,
  # while relative_score is normalized per result set (top of every set = 1.0)
  # and would let a single-result set outrank everything. relative_score is for
  # display only.
  cat "$tmpdir"/result_*.jsonl 2>/dev/null | jq -s '
    sort_by(-(.similarity // .rrf_score // 0))
    | unique_by(.text)
    | sort_by(-(.similarity // .rrf_score // 0))
  ' | jq -c '{results: ., count: length}'

  rm -rf "$tmpdir"
}

# -- Batched search fan-out ---------------------------------------------------
# A hook runs several searches per prompt or session start, one per source
# prefix. The spec file has one JSON line per search:
#   {"out": "<file>", "query": "...", "prefix": "...", "limit": N, "threshold": X}
# Each response is written to its "out" file.
#
# A single backend gets one POST /search/batch: one connection, one auth
# lookup, and one breaker verdict. Routed multi-backend setups, and backends
# without a compatible /search/batch, get one request per search in parallel
# through $2 (default _search_memories_multi).
_search_fanout() {
  local spec="$1" single_fn="${2:-_search_memories_multi}"
  [ -s "$spec" ] || return 0
  if _search_memories_batch "$spec"; then
    return 0
  fi
  local item pids=()
  while IFS= read -r item; do
    (
      "$single_fn" \
        "$(printf '%s' "$item" | jq -r '.query')" \
        "$(printf '%s' "$item" | jq -r '.prefix // ""')" \
        "$(printf '%s' "$item" | jq -r '.limit')" \
        "$(printf '%s' "$item" | jq -r '.threshold')" \
        > "$(printf '%s' "$item" | jq -r '.out')" 2>/dev/null || true
    ) &
    pids+=("$!")
  done < "$spec"
  local pid
  for pid in "${pids[@]}"; do
    wait "$pid" 2>/dev/null || true
  done
}

# /search/batch runs every item through the /search code, at the same time,
# from this version on. An older backend runs batch items one after another
# with different ranking, so hooks send it one request per search instead.
_MEMORIES_BATCH_MIN_VERSION="5.16.1"

_version_at_least() {
  jq -n --arg a "$1" --arg b "$2" \
    '($a | split(".") | map(tonumber? // 0)) >= ($b | split(".") | map(tonumber? // 0))' 2>/dev/null \
    | grep -q true
}

# Backend version from /health, cached for 10 minutes per URL. With
# MEMORIES_VERSION_PROBE=0 it reads only the cache, so the prompt hook never
# pays for a probe; the session-start hook probes and fills the cache.
_backend_version() {
  local url="$1"
  local cache="${MEMORIES_BACKEND_VERSION_CACHE:-$HOME/.config/memories/backend-version.json}"
  local now version budget
  now=$(date +%s)
  # Without a probe, an old cached version is better than none: with none,
  # the prompt hook sends one request per search in place of one batch.
  local max_age=600
  [ "${MEMORIES_VERSION_PROBE:-1}" = "1" ] || max_age=31536000
  if [ -f "$cache" ]; then
    version=$(jq -r --arg u "$url" --argjson now "$now" --argjson max "$max_age" \
      'select(.url == $u and ($now - (.checked_at // 0)) < $max) | .version // empty' "$cache" 2>/dev/null) || version=""
    if [ -n "$version" ]; then
      printf '%s' "$version"
      return 0
    fi
  fi
  [ "${MEMORIES_VERSION_PROBE:-1}" = "1" ] || return 1
  budget=$(_hook_call_budget 1) || return 1
  version=$(curl -sf --connect-timeout 2 --max-time "$budget" "$url/health" 2>/dev/null | jq -r '.version // empty' 2>/dev/null) || version=""
  [ -n "$version" ] || return 1
  mkdir -p "$(dirname "$cache")" 2>/dev/null
  jq -nc --arg u "$url" --arg v "$version" --argjson now "$now" '{url: $u, version: $v, checked_at: $now}' \
    > "$cache.$$" 2>/dev/null && mv "$cache.$$" "$cache" 2>/dev/null
  printf '%s' "$version"
}

# Write one response to every "out" file in a spec.
_search_fanout_write_all() {
  local spec="$1" response="$2" out
  while IFS= read -r out; do
    printf '%s' "$response" > "$out"
  done < <(jq -r '.out' "$spec")
}

# One POST /search/batch for every search in a spec. Returns 1 when the
# caller must fall back to one request per search. Otherwise returns 0 after
# it writes every "out" file, with empty results when the backend failed.
_search_memories_batch() {
  local spec="$1"
  local backends
  backends=$(_get_backends_for_op "search")
  [ "$(printf '%s' "$backends" | jq 'length')" = "1" ] || return 1

  local url key name
  url=$(printf '%s' "$backends" | jq -r '.[0].url')
  key=$(printf '%s' "$backends" | jq -r '.[0].api_key')
  name=$(printf '%s' "$backends" | jq -r '.[0].name // "default"')

  local empty='{"results":[],"count":0}'
  if _breaker_open "$name"; then
    MEMORIES_BACKEND_DOWN=1
    _search_fanout_write_all "$spec" "$empty"
    return 0
  fi
  local version
  version=$(_backend_version "$url") || return 1
  _version_at_least "$version" "$_MEMORIES_BATCH_MIN_VERSION" || return 1
  # One request carries every search, so it gets a longer cap than one search.
  local cap=6 call_budget
  if ! call_budget=$(_hook_call_budget "$cap"); then
    MEMORIES_BACKEND_SLOW=1
    _search_fanout_write_all "$spec" "$empty"
    return 0
  fi

  local item body
  body=$(
    while IFS= read -r item; do
      _search_body \
        "$(printf '%s' "$item" | jq -r '.query')" \
        "$(printf '%s' "$item" | jq -r '.prefix // ""')" \
        "$(printf '%s' "$item" | jq -r '.limit')" \
        "$(printf '%s' "$item" | jq -r '.threshold')"
    done < "$spec" | jq -sc '{queries: .}'
  ) || return 1

  local raw curl_rc status out connect_time
  _usage_headers
  raw=$(curl -s --connect-timeout 2 --max-time "$call_budget" -w '\n%{http_code}\n%{time_connect}' -X POST "$url/search/batch" \
    -H "Content-Type: application/json" \
    -H @- <<<"X-API-Key: $key" \
    "${_USAGE_HEADERS[@]}" \
    -d "$body" 2>/dev/null)
  curl_rc=$?
  connect_time="${raw##*$'\n'}"
  raw="${raw%$'\n'*}"
  status="${raw##*$'\n'}"
  out="${raw%$'\n'*}"

  if [ $curl_rc -ne 0 ] || [ -z "$raw" ] || [ "$status" = "$raw" ]; then
    if _should_trip_breaker "$curl_rc" "$connect_time"; then
      _breaker_trip "$name"
      MEMORIES_BACKEND_DOWN=1
    else
      MEMORIES_BACKEND_SLOW=1
    fi
    _search_fanout_write_all "$spec" "$empty"
    return 0
  fi
  case "$status" in
    2??) ;;
    401)
      _breaker_reset "$name"
      MEMORIES_AUTH_FAILED=1
      _search_fanout_write_all "$spec" '{"results":[],"count":0,"auth_failed":true}'
      return 0
      ;;
    404|405|422)
      # The backend is up but has no compatible /search/batch.
      return 1
      ;;
    5??)
      _breaker_trip "$name"
      MEMORIES_BACKEND_DOWN=1
      _search_fanout_write_all "$spec" "$empty"
      return 0
      ;;
    *)
      _log_warn "Batch search on backend '$name' returned HTTP $status"
      MEMORIES_BACKEND_SLOW=1
      _search_fanout_write_all "$spec" "$empty"
      return 0
      ;;
  esac
  _breaker_reset "$name"

  local idx=0 response prefix
  while IFS= read -r item; do
    response=$(printf '%s' "$out" | jq -c --argjson i "$idx" '.results[$i] // {"results":[],"count":0}' 2>/dev/null) \
      || response="$empty"
    prefix=$(printf '%s' "$item" | jq -r '.prefix // ""')
    if [ "${PROJECT_CONTEXT_ACTIVE:-false}" = "true" ] && [ -n "$prefix" ]; then
      response=$(printf '%s' "$response" | _memories_filter_search_response_for_prefix "$prefix") || response="$empty"
    fi
    printf '%s' "$response" > "$(printf '%s' "$item" | jq -r '.out')"
    idx=$((idx + 1))
  done < "$spec"
  return 0
}

# -- Multi-Backend Extract -------------------------------------------------

# jq defs for the Stop hook (finding 5): one {role, text} for each user or
# assistant entry of a Claude Code or a Codex transcript. Tool calls, tool
# results and injected context (<system-reminder>, relays, the Codex
# environment and AGENTS.md entries) give no entry.
_MEMORIES_ENTRY_JQ='def entry_text($blocks):
  ($blocks | if type == "string" then [{type: "text", text: .}] elif type == "array" then . else [] end)
  | [ .[]
      | if (.type == "text" or .type == "input_text" or .type == "output_text") then .text
        elif .type == "tool_use" and ((.name // "") | test("__(reply|post_message)$")) then .input.text
        else empty end
      | strings
      | select(test("^\\s*<(system-reminder|relay|project_claude_message|cross-session-message|environment_context|user_instructions|permissions)[\\s>]") | not)
      | select(test("^\\s*# AGENTS\\.md instructions") | not) ]
  | join(" ");
def entry:
  if .type == "response_item" and (.payload.type // "") == "message" then
    {role: (.payload.role // ""), text: entry_text(.payload.content)}
  elif .type == "user" or .type == "assistant" then
    {role: .type, text: entry_text(.message.content // "")}
  else empty end
  | select((.role == "user" or .role == "assistant") and (.text | test("\\S")));'

# Prints the new part of a session as a JSON array of texts, each of at most
# $3 characters: each user and assistant text after the last call for the
# session, whole. A text longer than $3 is split, never cut.
_memories_new_turn_parts() {
  local transcript="$1" session="$2" cap="${3:-8000}"
  local dir="${MEMORIES_STATE_DIR:-$HOME/.config/memories}/extract-offsets"
  local first_bytes="${MEMORIES_EXTRACT_FIRST_BYTES:-2000000}"
  local key file size off=0 end tmp partial parts
  [ -f "$transcript" ] || return 1
  key=$(printf '%s' "${session:-$transcript}" | cksum | tr ' ' '-')
  file="$dir/$key"
  size=$(wc -c <"$transcript" | tr -d ' ')
  if [ -f "$file" ]; then
    off=$(cat "$file" 2>/dev/null || printf '0')
    case "$off" in ''|*[!0-9]*) off=0 ;; esac
    [ "$off" -le "$size" ] || off=0
  elif [ "$size" -gt "$first_bytes" ]; then
    # The first call of a session that started before this rule.
    off=$((size - first_bytes))
  fi
  tmp=$(mktemp "${TMPDIR:-/tmp}/memories-turn.XXXXXX") || return 1
  tail -c +"$((off + 1))" "$transcript" 2>/dev/null | head -c "$((size - off))" >"$tmp"
  end=$size
  # A line without its newline is still in progress: keep it for the next call.
  if [ -s "$tmp" ] && [ "$(tail -c 1 "$tmp" | wc -l | tr -d ' ')" -eq 0 ]; then
    partial=$(tail -n 1 "$tmp" | wc -c | tr -d ' ')
    end=$((size - partial))
  fi
  parts=$(jq -Rnc --argjson cap "$cap" "$_MEMORIES_ENTRY_JQ"'
    [inputs | fromjson? | entry | .role + ": " + .text]
    | reduce (.[] | . as $m | range(0; $m | length; $cap) | $m[.:. + $cap]) as $p ([];
        if length > 0 and ((.[-1] | length) + 2 + ($p | length)) <= $cap
        then .[-1] += "\n\n" + $p else . + [$p] end)' <"$tmp" 2>/dev/null) || parts=""
  rm -f "$tmp"
  [ -n "$parts" ] || return 1
  if (umask 077; mkdir -p "$dir") 2>/dev/null; then
    printf '%s' "$end" >"$file.tmp.$$" && mv "$file.tmp.$$" "$file"
    find "$dir" -type f -mtime +30 -delete 2>/dev/null || true
  fi
  printf '%s' "$parts"
}

# The spool keeps a request body that no backend took (finding 5). The file
# has the URL and the body, never the key. The next Stop hook sends it again.
_MEMORIES_SPOOL_DIR="${MEMORIES_SPOOL_DIR:-$HOME/.config/memories/spool}"

_extract_spool_add() {
  local url="$1" name="$2" body="$3" dir="$_MEMORIES_SPOOL_DIR" max="${MEMORIES_SPOOL_MAX_FILES:-50}" f n
  (umask 077; mkdir -p "$dir") 2>/dev/null || return 1
  f="$dir/$(date -u +%Y%m%d%H%M%S)-$$-$RANDOM.json"
  (umask 077; jq -nc --arg u "$url" --arg n "$name" --argjson b "$body" '{url: $u, name: $n, body: $b}' >"$f.tmp") \
    && mv "$f.tmp" "$f" || { rm -f "$f.tmp"; return 1; }
  find "$dir" -name '*.json' -mtime +7 -delete 2>/dev/null || true
  n=$(ls -1 "$dir" 2>/dev/null | grep -c '\.json$' || true)
  if [ "$n" -gt "$max" ]; then
    ls -1 "$dir" | grep '\.json$' | sort | head -n "$((n - max))" | while read -r old; do rm -f "$dir/$old"; done
    _log_warn "Extract spool is full; removed the $((n - max)) oldest file(s)"
  fi
  _log_warn "Extract kept in the spool for backend $name"
}

# The spool files that exist now, oldest first.
_extract_spool_list() {
  local dir="$_MEMORIES_SPOOL_DIR"
  [ -d "$dir" ] || return 0
  # A claim older than 10 minutes is from a hook that stopped: free it.
  find "$dir" -name '*.json.sending.*' -mmin +10 2>/dev/null | while read -r c; do mv "$c" "${c%.sending.*}"; done
  ls -1 "$dir" 2>/dev/null | grep '\.json$' | sort | sed "s|^|$dir/|"
}

# Sends the spool files of $1 (one path on each line) again. A resend after a
# timeout can run a second job for the same text; extraction then finds the
# records of the first job.
_extract_spool_flush() {
  local list="${1:-}" backends f claim url name body backend status
  [ -n "$list" ] || return 0
  backends=$(_get_backends_for_op "extract" 2>/dev/null) || return 0
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    claim="$f.sending.$$"
    mv "$f" "$claim" 2>/dev/null || continue
    url=$(jq -r '.url // empty' "$claim" 2>/dev/null || true)
    name=$(jq -r '.name // "default"' "$claim" 2>/dev/null || true)
    body=$(jq -c '.body' "$claim" 2>/dev/null || true)
    backend=$(printf '%s' "$backends" | jq -c --arg u "$url" '[.[] | select(.url == $u)][0] // empty' 2>/dev/null || true)
    if [ -z "$url" ] || [ -z "$body" ] || [ "$body" = "null" ]; then
      rm -f "$claim"; continue
    fi
    if [ -z "$backend" ]; then
      mv "$claim" "$f"; continue
    fi
    status=$(_extract_post "$url" "$(printf '%s' "$backend" | jq -r '.api_key // empty')" "$body" 30)
    case "$status" in
      2??) rm -f "$claim"; _log_info "Spooled extract sent to backend $name" ;;
      000|429|5??) mv "$claim" "$f"; return 0 ;;
      *) rm -f "$claim"; _log_error "Spooled extract refused by backend $name (HTTP $status)" ;;
    esac
  done <<<"$list"
}

_extract_multi() {
  local messages="$1"
  local source="$2"
  local context="${3:-stop}"
  local promotion_context="${4:-}"

  local backends spool=1
  if [ -n "${_MEMORIES_PROJECT_BACKEND_SNAPSHOT:-}" ]; then
    # Active project extraction must use the exact backend and credential that
    # authenticated the project context.  Do not rediscover routing after
    # /api/keys/me; a changed config must not reroute or change credentials.
    backends=$(printf '%s' "$_MEMORIES_PROJECT_BACKEND_SNAPSHOT" | jq -c '[.]')
    # A body bound to the project credential never goes to the spool.
    spool=0
    # Do not retain the credential beyond the one extraction routing decision.
    _MEMORIES_PROJECT_BACKEND_SNAPSHOT=""
  elif [ "${PROJECT_CONTEXT_ACTIVE:-false}" = "true" ]; then
    # An active context without its private authenticated binding is unsafe to
    # broaden through legacy routing; fail closed for this extraction.
    backends='[]'
  else
    backends=$(_get_backends_for_op "extract")
  fi
  # Pass current timestamp as document_at for temporal reasoning
  local doc_at
  doc_at=$(date -u +"%Y-%m-%dT%H:%M:%S+00:00")
  local body
  body=$(jq -nc --arg m "$messages" --arg s "$source" --arg c "$context" --arg d "$doc_at" \
    '{messages: $m, source: $s, context: $c, document_at: $d}')

  # Only attach promotion context when extraction is still bound to the exact
  # single backend that authenticated the project.  A routed fan-out cannot
  # safely reuse one principal lookup, so it retains the legacy body.
  local backend_count promotion_backend_url promotion_backend_name routed_backend_url routed_backend_name
  backend_count=$(printf '%s' "$backends" | jq 'length' 2>/dev/null || printf '0')
  if [ "$backend_count" -eq 1 ] && [ -n "$promotion_context" ] \
    && printf '%s' "$promotion_context" | jq -e '(.project_id | type == "string") and (.mode | type == "string") and (.declaration_fingerprint | type == "string")' >/dev/null 2>&1; then
    promotion_backend_url=$(printf '%s' "$promotion_context" | jq -r '.backend_url // empty' 2>/dev/null || true)
    promotion_backend_name=$(printf '%s' "$promotion_context" | jq -r '.backend_name // .backend // empty' 2>/dev/null || true)
    routed_backend_url=$(printf '%s' "$backends" | jq -r '.[0].url // empty' 2>/dev/null || true)
    routed_backend_name=$(printf '%s' "$backends" | jq -r '.[0].name // "default"' 2>/dev/null || true)
    if [ -n "$promotion_backend_url" ] && [ "$promotion_backend_url" = "$routed_backend_url" ] \
      && { [ -z "$promotion_backend_name" ] || [ "$promotion_backend_name" = "$routed_backend_name" ]; }; then
      body=$(printf '%s' "$body" | jq -c --argjson promotion "$promotion_context" \
        '. + {promotion_context:{project_id:$promotion.project_id,mode:$promotion.mode,declaration_fingerprint:$promotion.declaration_fingerprint}}')
    fi
  fi

  echo "$backends" | jq -c '.[]' | while read -r backend; do
    local url key name
    url=$(echo "$backend" | jq -r '.url')
    key=$(echo "$backend" | jq -r '.api_key')
    name=$(echo "$backend" | jq -r '.name')
    local status
    status=$(_extract_post "$url" "$key" "$body" 30)
    case "$status" in
      2??) ;;
      429|503)
        # The extract queue is full. Retry later in the background, so the
        # hook does not hold the session and the job is not dropped.
        _log_warn "Extract queue full on backend $name (HTTP $status); retrying in the background"
        _extract_retry_later "$url" "$key" "$body" "$name" "$spool" </dev/null >/dev/null 2>&1 &
        disown 2>/dev/null || true
        ;;
      000|5??)
        _log_error "Extract failed for backend $name (HTTP $status)"
        if [ "$spool" = 1 ]; then _extract_spool_add "$url" "$name" "$body" || true; fi
        ;;
      *) _log_error "Extract failed for backend $name (HTTP $status)" ;;
    esac
  done
}

# POST /memory/extract once. Prints the HTTP status, or 000 when no response.
_extract_post() {
  local url="$1" key="$2" body="$3" max_time="$4" raw
  _usage_headers
  raw=$(curl -s --connect-timeout 2 --max-time "$max_time" -w '\n%{http_code}' -X POST "$url/memory/extract" \
    -H "Content-Type: application/json" \
    -H @- <<<"X-API-Key: $key" \
    "${_USAGE_HEADERS[@]}" \
    -d "$body" 2>/dev/null) || true
  printf '%s' "${raw##*$'\n'}"
}

_MEMORIES_EXTRACT_RETRY_DELAYS="${MEMORIES_EXTRACT_RETRY_DELAYS:-5 15 45 120}"

_extract_retry_later() {
  local url="$1" key="$2" body="$3" name="$4" spool="${5:-0}" delay status=""
  for delay in $_MEMORIES_EXTRACT_RETRY_DELAYS; do
    sleep "$delay"
    status=$(_extract_post "$url" "$key" "$body" 30)
    case "$status" in
      2??) _log_info "Extract retry accepted by backend $name"; return 0 ;;
      429|503) ;;
      *) break ;;
    esac
  done
  _log_error "Extract failed for backend $name after retries (HTTP $status)"
  case "$status" in
    000|429|5??) if [ "$spool" = 1 ]; then _extract_spool_add "$url" "$name" "$body" || true; fi ;;
  esac
  return 1
}

# The auto-memory folder of Claude Code for a project folder (finding 31).
# Claude Code changes each character that is not a letter or a digit to "-".
# shortcut: no hash for a name longer than 200 characters; add it if Claude Code paths get that long.
_memories_auto_memory_dir() {
  printf '%s/.claude/projects/%s/memory' "$HOME" "$(printf '%s' "$1" | sed 's/[^a-zA-Z0-9]/-/g')"
}

# The record of the memory ids that memory-query.sh gave as text to a
# session (finding 17). One small owner-only file for each session.
_memories_injected_file() {
  printf '%s/injected/%s' "${MEMORIES_STATE_DIR:-$HOME/.config/memories}" "$(printf '%s' "$1" | cksum | tr ' ' '-')"
}

# Prints the JSON results on stdin without the ids that session $1 got before.
_memories_drop_injected() {
  local file
  file=$(_memories_injected_file "$1")
  if [ -f "$file" ]; then
    jq -c --rawfile seen "$file" '($seen | split("\n") | map(select(. != "") | {(.): true}) | add // {}) as $s
      | map(select($s[(.id // .memory_id // "" | tostring)] | not))'
  else
    cat
  fi
}

# Adds the ids of the JSON results on stdin to the record of session $1.
# Keeps the newest 500 ids, and removes records older than 7 days.
_memories_record_injected() {
  local file dir
  file=$(_memories_injected_file "$1")
  dir=$(dirname "$file")
  (umask 077; mkdir -p "$dir") 2>/dev/null || return 1
  (umask 077
    { cat "$file" 2>/dev/null || true; jq -r '.[] | (.id // .memory_id // empty) | tostring'; } \
      | awk '!seen[$0]++' | tail -n 500 >"$file.tmp.$$") && mv "$file.tmp.$$" "$file" || { rm -f "$file.tmp.$$"; return 1; }
  find "$dir" -type f -mtime +7 -delete 2>/dev/null || true
}

# The context lost the injected text at compaction: forget the record.
_memories_reset_injected() {
  [ -n "$1" ] && rm -f "$(_memories_injected_file "$1")"
  return 0
}
