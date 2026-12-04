# An extraction UPDATE supersedes the old memory (2026-12-01)

## Problem

Finding 13 of the product review. The extraction UPDATE archived the old
record, then added the new record. The two steps had no journal entry.

- If the add failed, the old record stayed archived with no replacement.
- `"new_text": null` stored a memory with the text `None`.
- An UPDATE on a pinned or archived target, or with the ID as a string, lost
  the fact (action `skipped` or `error`).
- A job that ran at a stop (SIGTERM) ran again from the start at the next
  start.

## Decision

dk approved the fix on 2026-11-30.

- An UPDATE calls `Writer::supersede`. It adds the new record first, then
  archives the old record (`superseded_by`), with a journal entry. After the
  supersede, the old record gets `is_latest: false`, as before. A failure of
  this last step is logged and does not fail the action.
- The new text is `new_text` only when it is a string that is not blank.
  Otherwise the new text is the fact text.
- `EXTRACT_REFUSED_TARGET_ADD` (Rust only, default `true`): an UPDATE whose
  target is pinned, archived, missing or not a number adds the fact as a new
  memory (action `fallback_add` with `refused_old_id`). The novelty gate
  runs on this add. `fallback_count` does not count it. `false` gives the
  v5.19.0 rule.
- A refused target never makes a job retry. This keeps the rule of finding 4
  (`docs/decisions/2026-11-30-extract-failure-retry.md`): only a run where
  each action failed with a store error ends the try.
- `POST /memory/extract/commit` keeps the v5.19.0 rule for a refused target.
  The caller approved each action, so the server does not change an action.
- At a stop, each extraction worker takes no new job. The server waits up to
  30 s for the running job. A job that does not end in 30 s stays `running`
  in `state.db`, and the next start puts it back in the queue.

## Parity

The golden pipeline replay (`server/scripts/parity_pipeline.sh`) runs with
`EXTRACT_REFUSED_TARGET_ADD=false`, as with `EXTRACT_FOREIGN_TARGET_ADD`.
With the default, the case `audn-all-actions` gives `fallback_add` for the
UPDATE on the pinned seed record (Python: `skipped`, reason `protected`), and
the IDs of the later cases move by one. No bulk case calls a provider that
answers, so `parity/intended.json` has no entry for this change.

## Tests

- `server/crates/memories-server/tests/extract_foreign.rs`,
  `an_update_supersedes_and_keeps_the_fact_of_a_refused_target` (Qdrant).
- `server/crates/memories-server/tests/extract.rs`,
  `a_stop_lets_the_running_job_finish`.
