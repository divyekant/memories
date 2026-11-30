# Prefix delete stops at a "/" boundary (2026-11-30)

## Problem

`POST /memory/delete-by-prefix` and `DELETE /memories?source=` matched the
prefix with a plain `startswith`, as Python v5.19.0 did. A prefix also matched
each sibling source with a longer name. For example,
`memory_delete_by_source("claude-code/memories")` deleted each record of
`claude-code/memories-site` too. Product review 2026-11-30, finding 11.

## Decision

dk approved the fix on 2026-11-30.

- The two routes delete the records whose source is the prefix, or is below
  the prefix at a "/" boundary (`source_matches_scope(source, prefix, true)`).
  `a/b` matches `a/b` and `a/b/c`, not `a/bc`. A trailing "/" of the prefix
  does not change the match.
- `POST /memory/delete-by-source` does not change. It is a substring match by
  name (`source_pattern`).
- The MCP tool `memory_delete_by_source`:
  - refuses a prefix with no "/" (for example `claude-code`);
  - without `confirm: true`, returns the count of a server dry run and
    deletes nothing;
  - with `confirm: true`, calls `DELETE /memories?source=`. The server makes
    the snapshot, so the tool no longer calls `POST /snapshots` first.

## Parity

`parity/intended.json`, case `dbp-sibling-dry`: a dry run with the prefix
`eval/graph/synth/config/a`. Python lists three records of sibling sources.
Rust lists none. The other delete cases of `parity/bulk_scenario.py` use
prefixes at a boundary, so both servers delete the same records.

## Test

- `server/crates/memories-engine/src/writes/bulk.rs`, unit test
  `prefix_delete_stops_at_a_slash`.
- `server/crates/memories-engine/tests/bulk.rs` (Qdrant and the embedder).
- `mcp-server/test/lib-tools.test.mjs`, test of `memory_delete_by_source`.
