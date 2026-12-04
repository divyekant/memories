# Duplicate checks read only the target source (2026-11-30)

## Problem

The duplicate checks used "similar" as "same". The embedding model gives a
fact with one changed value almost the same vector as the old fact. A local
measurement of 90 fact pairs (2026-11-30) gave these results:

| Class | Median similarity | 0.85 or more | 0.97 or more |
|---|---|---|---|
| Same fact, reworded | 0.897 | 25 of 30 | 2 of 30 |
| One value changed | 0.945 | 24 of 30 | 9 of 30 |
| Another fact, same topic | 0.493 | 0 of 30 | 0 of 30 |

No threshold separates a reworded fact from a changed fact. Each check also
read all sources. Thus (findings 1 and 10 of the product review):

- Extraction: the novelty gate (0.85) made a changed fact a noop. A near
  record of another project was enough.
- `POST /memory/add` with `on_duplicate=supersede`: 0.90 to 0.97 archived the
  nearest record, also a record of another project. 0.97 or more skipped the
  add as "identical", also for a changed version, number or date.
- The legacy `deduplicate` flag and the extraction add (0.90) dropped the
  text when another project had a similar record.

## Decision

dk approved the fix on 2026-11-30. `DUPLICATE_SAME_SOURCE` (Rust only,
default `true`) controls these rules:

- Each duplicate check reads only the target source: `add_with_doctrine`,
  `add_memories` with `deduplicate`, the extraction novelty gate and the
  extraction runtime fallback.
- `on_duplicate=supersede`: a similarity of `DOCTRINE_IDENTICAL_THRESHOLD`
  or more is "identical" only if the texts are equal after normalization
  (case, spaces, end punctuation). Else the add supersedes the record.
- Extraction novelty gate: a hit with equal text stays a noop
  (`reason: novelty_gate`). Another hit supersedes the near record of the
  job source, as an UPDATE does. The action is `update` with
  `reason: novelty_gate` and `similarity`, and counts in `updated_count`.
  A pinned or archived near record gives `skipped`, `reason: protected`.
- The usage table `extraction_outcomes` has a new column `gated`.
  `GET /metrics/extraction-quality` shows `gated` in `totals` and in each
  `by_source` entry. `noop` still counts all noops.

The threshold 0.85 stays. In the measurement, no pair of different facts
reached 0.72, so a hit is a fact on the same subject.

`DUPLICATE_SAME_SOURCE=false` gives the v5.19.0 rules.

## Parity

- `parity/intended.json`: `dup-other-source` and `dup-changed-value` (live
  cases in `parity/bulk_scenario.py`). The `gated` key of
  `/metrics/extraction-quality` is in the bulk case `quality-new-keys`
  (`2026-11-30-extract-failure-retry.md`).
- `server/scripts/parity_pipeline.sh` sets `DUPLICATE_SAME_SOURCE=false`,
  because the golden capture `debug-trace` has a gate hit of 0.919 that is
  not equal text.
- The golden case `add-on-dup-supersede` (500 to 600 requests, 0.987) is a
  supersede on Rust, and the later IDs of that capture move by one. Replay
  `parity/golden/golden.ndjson` with `DUPLICATE_SAME_SOURCE=false`.

## Tests

- `server/crates/memories-engine/tests/writes.rs`,
  `duplicate_checks_stay_in_the_target_source`.
- `server/crates/memories-server/tests/extract_foreign.rs`,
  `the_gate_reads_the_job_source_and_supersedes_a_changed_value` (both
  values of the variable, gate on).
- `server/crates/memories-server/tests/usage_db.rs`,
  `extraction_quality_counts_gate_drops_apart_from_noops`.
