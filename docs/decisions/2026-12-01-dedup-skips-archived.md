# The dedup scan leaves out archived records (2026-12-01)

## Problem

Finding 16 of the product review. A supersede makes an archived old record
and an active new record. The similarity of the two is 0.90 to 0.97. The
scan of `POST /memory/deduplicate` had no archive filter, so it paired the
two records and removed the higher ID. The higher ID is the active record.

The scan also runs with no lock. The check under the lock read only the
catalog source, so a record that changed after the scan could be removed.

## Decision

dk approved the fix on 2026-11-30.

- The dedup scan leaves out archived records. `find_duplicates` for the
  consolidation of the maintenance jobs does not change.
- Under the write lock, the dedup reads each record of each pair again. A
  pair stays only if both records exist, are not archived, have the same
  source, and have the text and `updated_at` of the scan.

## Parity

`parity/intended.json`: the live bulk case `dedup-archived-dry` (Python
pairs the archived record of a supersede with its replacement; Rust does
not). The golden replay of `server/scripts/parity_bulk.sh` leaves out
`dedup-dry` for the same reason.

## Tests

- `server/crates/memories-engine/tests/bulk.rs`,
  `deduplicate_skips_archived_records` (Qdrant).
