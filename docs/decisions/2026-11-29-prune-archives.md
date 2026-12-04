# Prune archives, and prune and consolidation are off by default (2026-11-29)

## Problem

The weekly prune of Python v5.19.0 and Rust 6.0.0 deleted each record that no
search returned and that was older than 60 days (120 days for a decision or a
learning). The delete was permanent. On production, the run of 2026-11-29
deleted 953 records (647 details, 156 learnings, 150 decisions), and the run
of 2026-11-22 deleted 501. With the same rule, the run of 2026-12-06 would
delete about 1,790 records, and about 21,000 in 120 days.

The rule has these defects:

- "No search returned the record" is a weak sign. Only `POST /search` and
  `POST /search/batch` write a retrieval row. `POST /search/evidence`,
  `GET /memory/{id}`, the list routes, the web UI and the lookups of the
  extraction pipeline write none.
- A decision or a learning is often correct for a long time before a query
  matches it. 68,000 of the 96,000 production records have these categories.
- One flag, `MAINTENANCE_ENABLED`, started the prune, the consolidation and
  the conflict queue together.
- Consolidation replaces a cluster with LLM text and deletes the members. It
  also merges records of different sources: of 167 merged production records
  with known members, 92 took members from another source.

## Decision

dk approved the change on 2026-11-29.

- A prune archives. It does not delete. `POST /maintenance/prune` and the
  scheduled prune set `archived: true` and `_prune_archived_at` on each
  candidate. `PATCH /memory/{id}` with `archived: false` brings a record back.
- A decision or a learning is never a prune candidate.
- One prune run archives at most 500 records. The other candidates wait for
  the next run.
- A record with `_prune_archived_at` is never a candidate again. Thus a
  record that a user restored stays.
- The scheduled prune needs `MAINTENANCE_PRUNE=true`. The scheduled
  consolidation needs `MAINTENANCE_CONSOLIDATION=true`. The two defaults are
  `false`. With `MAINTENANCE_ENABLED=true` and no other setting, only the
  conflict queue runs. It archives the older record of a conflict and deletes
  nothing.

The reply of `POST /maintenance/prune` keeps its keys. `pruned` is now the
count of archived records.

Not changed:

- The candidate rule for a detail: no retrieval row, older than 60 days, not
  pinned, not archived, not a `project/` source.
- `POST /maintenance/consolidate`. It stays a manual admin call with the
  Python behavior.

## Difference from Python

Python v5.19.0 deletes the candidates, and a decision or a learning is a
candidate after 120 days. The live parity check
`server/scripts/parity_maintenance.sh` thus no longer runs the two prune
cases. `parity/intended.json` has no entry, because no compared case is left.
The golden case `prune-dry` (no candidates) stays the same.

## Open

- Closed by `2026-12-01-maintenance-archive-trail.md` (findings 2 and 21):
  consolidation archives the members with `superseded_by` and `supersedes`
  links, and a cluster has one source. Each automatic archive, the prune
  included, writes one `memory.auto_archived` audit row when `AUDIT_LOG=true`.
  Scheduled consolidation stays off (`MAINTENANCE_CONSOLIDATION=false`) until
  dk turns it on.
- The records that earlier runs deleted are not restored by this change.

## Test

- `prune_takes_old_unretrieved_details_only` (engine unit test).
- `compact_prune_and_reembed` in
  `server/crates/memories-engine/tests/maintenance.rs` (Qdrant and the
  embedder; a CI step runs it): a pruned record stays, with `archived` and
  `_prune_archived_at`.
- `scheduler_jobs_follow_the_flags` (server unit test).
