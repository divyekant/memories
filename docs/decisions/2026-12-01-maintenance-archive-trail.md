# Automatic jobs archive, keep one source, and leave a trail (2026-12-01)

## Problem

Findings 2 and 21 of the product review.

- An extraction DELETE deleted the Qdrant point of any record of the job
  source. The ID did not have to be one that the AUDN prompt showed. A DELETE
  with the ID of an unrelated record returned `completed`, and the record was
  gone.
- A consolidation added 1 or 2 merged texts and deleted the 3 to 11 members.
  A reply item that was not a string was stored as its text: `[null]` stored
  the text `None`.
- The consolidation cluster search had no source limit. A seed in one project
  took members of another project. The prune review found 92 of 167 merged
  records with members from another source.
- The conflict job (03:30 UTC) resolved each conflict within 24 hours, so
  `GET /memory/conflicts` was always empty on production.
- No automatic archive or delete wrote an audit row with the ID.

## Decision

dk approved findings 2 and 21 on 2026-11-30.

### Extraction (`EXTRACT_TARGET_GUARD`, Rust only, default `true`)

- In a job, a DELETE, UPDATE or CONFLICT target must be a record that the
  AUDN prompt showed (the similar memories of any fact). The single-call
  prompt shows no record, so it has no valid target.
- A refused target follows the rule of finding 13
  (`2026-12-01-extract-update-supersede.md`):
  - An UPDATE or CONFLICT adds the fact as a new memory (`fallback_add` with
    `refused_old_id`). With `EXTRACT_REFUSED_TARGET_ADD=false`, the action is
    `skipped` with reason `not_shown`.
  - A DELETE is `skipped` with reason `not_shown`.
  - A refused target is not a store error, so it never makes the job retry
    (finding 4, `2026-11-30-extract-failure-retry.md`).
- A DELETE in a job archives the record: `archived: true` and
  `archived_by_extraction_job: <job id>`. The action stays `delete`, with
  `archived: true`, and `deleted_count` counts it, so that clients keep the
  same fields.
- `POST /memory/extract/commit` keeps the v5.19.0 rule (no target check, a
  real delete). The caller approved each action.
- `false` gives the v5.19.0 rule, for the parity runs.

### Consolidation (`CONSOLIDATION_ARCHIVE`, Rust only, default `true`)

- The cluster search uses `source_exact` with the source of the seed. One
  cluster has one source.
- The members are archived with `superseded_by` (the first merged record).
  Each merged record has a `supersedes` link to each member, and
  `consolidated_from`. A journal entry (`merge`) completes the archive after
  a stop. The engine result has `archived_ids` in place of `deleted_ids`.
- Each item of the LLM reply must be a string that is not blank. Any other
  reply is `unparseable consolidation response`, and nothing changes. This
  rule has no switch.
- `false` gives the v5.19.0 rule (all sources, delete), for the parity runs.
- The scheduled consolidation stays off on production
  (`MAINTENANCE_CONSOLIDATION=false`, PR #173) until dk turns it on.

### Conflict job (`MAINTENANCE_CONFLICT_MIN_AGE_DAYS`, Rust only, default 7)

- The scheduled job resolves only a conflict whose flagging record has a
  `created_at` 7 days ago or more. A newer conflict, or one with no date,
  stays in `GET /memory/conflicts`. The job archives the older record of a
  pair, as before. It never deletes. The log line gives the count of
  conflicts that wait for review.
- `POST /memory/conflicts/resolve` has no age limit and keeps its v5 reply.
- `0` gives the v5.19.0 rule.

### Trail

- Each automatic archive writes one audit row: action
  `memory.auto_archived`, key `system`, key name the job (`extraction`,
  `consolidation`, `conflict_drain` or `prune`), `resource_id` the ID,
  `source_prefix` the source of the record, and `metadata.job`. An
  extraction row also has `job_id` and `reason` (`delete`, or `update` for
  the old record of a supersede). A conflict row has `kept`.
- The rows exist only when `AUDIT_LOG=true`. Production has
  `AUDIT_LOG=false`, and this change does not change the default. To turn
  the trail on in production is a deploy setting: ask dk.

## Parity

- `server/scripts/parity_pipeline.sh` (both runs) sets
  `EXTRACT_TARGET_GUARD=false`. With the default, the case
  `audn-all-actions` keeps the deleted seed record as an archived record, and
  the case `scoped-key-permissions` gives `skipped` (`not_shown`) where
  Python gives an error action.
- `server/scripts/parity_maintenance.sh` sets `CONSOLIDATION_ARCHIVE=false`.
  With the default, the consolidation finds other clusters (one source each),
  and the later record counts differ, because the members stay as archived
  records.
- These are scenario runs with the switch off, as for
  `EXTRACT_REFUSED_TARGET_ADD`, so `parity/intended.json` has no entry. The
  tests below check the v6 rules.

## Tests

- `server/crates/memories-server/tests/extract_foreign.rs`:
  `a_job_delete_archives_and_a_target_out_of_the_prompt_is_refused` and
  `a_consolidation_archives_the_members_and_needs_string_items` (Qdrant).
- `server/crates/memories-engine/tests/maintenance.rs`:
  `consolidation_finds_clusters_and_replaces_them` (one source, archived
  members with links).
- `server/crates/memories-engine/tests/bulk.rs`:
  `a_new_conflict_waits_for_review`.
- `server/crates/memories-server/tests/admin.rs`:
  `a_job_archive_writes_one_row_for_each_record`.
