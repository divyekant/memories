# A failed extraction uses its tries, then fails (2026-11-30)

## Problem

Finding 4 of the product review. A provider error, a reply cut at the token
limit, or a store error gave a normal job result. The job was `completed`
with 0 facts, so the queue retry never ran and no metric showed the failure.

- The stub LLM answered 529 on each call. The job was `completed` in 2.0 s
  with extracted 0 and stored 0.
- A reply cut in the middle of a JSON string gave `completed`, extracted 2,
  stored 0, and no error.

## Decision

dk approved the fix on 2026-11-30.

- Stage 1 (facts): a failed provider call or a reply that cannot be read
  ends the try (`PipelineError::Retry`). After 3 tries the job is `failed`
  with the error. If `EXTRACT_FALLBACK_ADD=true`, the runtime fallback runs
  first, as before.
- Stage 2 (AUDN): a retryable provider error (transport error, HTTP 408,
  409, 429 or 5xx) ends the try. Another AUDN failure, for example a cut
  reply, still gives a fallback add for each fact (`fallback_count`).
- Each provider reads its stop reason. Anthropic `stop_reason: max_tokens`,
  OpenAI `finish_reason: length` and Ollama `done_reason: length` give a
  parse error ("reply cut at the token limit").
- If each action of the job failed with a store error (for example, the store
  is down), the try ends. Nothing was written, so the next try adds no
  duplicate. A refused target (another source, a pinned record, a missing
  record) is the same on each try, so it stays an `error` action, or becomes a
  fallback add (`docs/decisions/2026-12-01-extract-update-supersede.md`), and
  the job completes.
- The usage table `extraction_outcomes` has a new column `error`. A job that
  fails for good writes one row with the error and 0 for each count.
  `GET /metrics/extraction-quality` shows `failed` in `totals` and in each
  `by_source` entry. `extraction_count` counts the failed jobs too.

A failed try runs the LLM calls again. The retry delay is 10 s after try 1
and 20 s after try 2.

## Parity

`parity/intended.json`: `extract-job` (Python rule W7: `completed`; Rust:
`failed` with `error`) and `metrics-extraction-quality` (the `failed` key).

## Tests

- `server/crates/memories-extract/src/provider.rs`,
  `a_reply_cut_at_the_token_limit_is_a_parse_error` and
  `retryable_errors_follow_the_http_rule`.
- `server/crates/memories-server/tests/extract.rs`,
  `a_failed_extraction_is_retried_then_failed` (HTTP 529 and a cut reply:
  3 tries, `failed`, one usage row).
- `server/crates/memories-server/tests/forced_stop.rs`: the 101 jobs on a
  closed provider port now end `failed`.
