# Hooks: project name rule and trusted project backends (2026-11-30)

## Problem

Finding 6 of the v6.0.0 product review. The hooks took the project name from
the folder. A cloud session runs in `/home/user`, which is not a git
repository. Each cloud session of each project wrote to `claude-code/user`.
On 2026-11-29, production had 8,508 records in `claude-code/user`, 853 in
`claude-code/projects`, 165 in `claude-code/dk` and 11 in `claude-code/src`.
`memory-commit.sh` did not use the shared resolver. A removed worktree gave
its own name (for example `claude-code/agitated-greider-f59d06`).

Finding 8 of the same review. A project `.memories/backends.yaml` had
priority over the global configuration, and its values could use any
`${VAR}`. A cloned repository could send the API key and the transcripts to
another host.

## Decision

dk approved both fixes on 2026-11-30.

Project name. `_memories_resolve_project` (both `_lib.sh` copies) uses the
first rule that gives a name:

1. `MEMORIES_PROJECT`.
2. The git root name. A worktree gives its main repository.
3. A removed worktree below `<repo>/.claude/worktrees/` gives `<repo>`.
4. A folder with no repository below it gives its own name.
5. A folder with one repository below it gives that repository.
6. A folder with 2 or more repositories below it gives the repository that
   the `tool_use` inputs of the last 400 transcript lines name most.
7. Otherwise `_unscoped`, with a log warning.

A generic name (`user`, `users`, `projects`, `home`, `root`, `tmp`, `src`,
`unknown`, the login name, the home folder name) is never a result. All
capture and recall hooks call the resolver, `memory-commit.sh` included.
Recall in a folder with 2 or more repositories and no single name searches
the prefixes of each repository (`_memories_resolve_projects`).

Names that are correct today do not change. The rule does not use the git
remote name, because a remote name that differs from the folder name would
split the history of a project.

Trusted project backends. The hooks and the stdio MCP server read a project
`.memories/backends.yaml` only when `~/.config/memories/trusted-projects`
lists the folder (one absolute path on each line). A project file can use
only `${MEMORIES_*}` variables. The global file and `MEMORIES_BACKENDS_FILE`
keep the old rule.

## Results

- A user with a project `backends.yaml` must add the folder to
  `trusted-projects`. Before that, the hooks use the global configuration.
- The fix reaches cloud sessions only after an npm release of `memories-mcp`
  and a new snapshot build.
- The records that are in the generic sources stay there. Their move is a
  separate step that needs a dry run and an OK from dk.
