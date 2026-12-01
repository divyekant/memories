# Three extraction details (2026-12-01)

## Problem

Product review 2026-11-30, finding 41. dk approved the fix on 2026-11-30.

1. The single-call mode sent only the first `max_facts * 500` characters of
   the messages to the LLM (15,000 with the default profile). The rest of a
   long turn was lost. This is the server side of finding 5.
2. `POST /memory/extract` had no idempotency. The hook spool of finding 5
   resends a request after a timeout, so one turn could run 2 jobs.
3. The profile field `enabled: false` had no effect.

## Decision

1. The single-call prompt has all of the messages, in one call. The standard
   mode already sends all of the text in one call. The route limits the text
   to `MAX_EXTRACT_MESSAGE_CHARS` (default 120,000), so no split is
   necessary.
2. The route makes a SHA-256 hash of the caller key ID, `source`, `context`,
   `debug`, `dry_run`, `document_at`, `promotion_context` and `messages`.
   `state.db` keeps the hash with the job (column `dedup_key`; a start adds
   the column to an older `state.db`). A request with the same hash gets the
   first job (HTTP 202, `"repeat": true`, the status of that job) while that
   job is `queued` or `running`, or for 1 hour after it is `completed`
   (`REPEAT_WINDOW_SEC`). A `failed` job does not count, so a resend after a
   failure runs again. The key ID is in the hash, so a repeat always gets a
   job that the same key can read. The window covers a spool resend at the
   next hook run. The queued path checks and adds the job in one SQLite
   transaction.
3. A profile with `enabled: false` (the resolved profile of the source)
   makes a job that completes at once with no LLM call, with the result
   `skipped_reason: "profile_disabled"` and all counts 0. The reply is the
   usual 202 with `status: "completed"`, so the MCP tool and the hooks need
   no change.

## Parity

No golden or live parity case sends the same extract request twice, uses
`enabled: false`, or has text above the single-call cut.
`parity_extract.sh`, `parity_pipeline.sh` and `parity_bulk.sh` show no
difference. The v5 server has no `state.db`, so a rollback ignores the new
column.

## Test

- `server/crates/memories-store/src/queue.rs`, `a_repeat_gets_the_first_job`.
- `server/crates/memories-server/tests/extract.rs`,
  `a_repeat_gets_the_first_job_and_a_disabled_profile_skips`.
- `server/crates/memories-extract/src/text.rs`,
  `single_call_sends_all_of_the_text`; `tests/extract_text.rs`.
