# Writes complete or stop before a change (2026-12-01)

Product review 2026-11-30, findings 12, 19 and 27. dk approved the fixes on
2026-11-30.

## Problem

- Finding 12: each write route ran inside the request future. When a client
  closed the connection, the server dropped the future. A point could be in
  Qdrant and not in the catalog. In a local test, 200 adds with a client limit
  near the add time gave 68 points in Qdrant and 38 records in the catalog.
- Finding 19: each bulk delete, dedupe and reembed made a full Qdrant snapshot,
  and no code deleted these snapshots. `snapshots/manifest.json` was written
  in place, so a cut file stopped each later bulk delete with HTTP 500.
- Finding 27:
  1. `POST /import?strategy=smart` deleted each matched record first and added
     the new records at the end. A pinned match gave HTTP 500 after the
     deletes, so records were lost with no replacement.
  2. The Qdrant gRPC client used its default limit of 5 s. A write past the
     limit could be in effect in Qdrant while the server answered 500.
  3. After a failed step, the journal completed a supersede or a merge, then
     returned the first error. A client retry made a second active
     replacement.

## Decision

- Each request that is not a `GET` runs in its own task
  (`finish_writes` in `memories-server/src/lib.rs`). The handler waits for the
  task. A closed connection drops only the wait, so the write and the restore
  routes complete.
- `Writer::snapshot` keeps the newest 3 safety snapshots
  (`SAFETY_SNAPSHOTS`) and deletes the older ones in Qdrant and in the
  manifest. A manual snapshot (`POST /snapshots`) stays. If Qdrant answers
  404 for an old snapshot, the entry goes. If the delete fails for another
  reason, the entry stays for the next call. Qdrant names a snapshot by the
  second, so an old entry that shares a file with a kept entry is removed from
  the manifest only. The manifest goes to `manifest.json.tmp`, then a rename
  replaces `manifest.json`.
- The compose files mount `/qdrant/snapshots` in a volume, so a new Qdrant
  container keeps the snapshot files.
- Smart import checks each match that it will replace (it exists, it is not
  pinned) before the first change. It adds the new records, then deletes the
  matches. A pinned match still gives HTTP 500, as in Python v5.19.0, but no
  record changes.
- Each gRPC call has a limit of 30 s (`GRPC_TIMEOUT`). After a failed
  `upsert`, `replace_payload` or `delete`, the store reads the points back
  (`QdrantStore::holds`). If the points hold the written state, the write
  succeeded. `set_payload` has no read-back.
- `Writer::close` returns `Ok` when the journal completes the write after a
  failed step (the new record of a supersede or a merge is stored, or the
  delete is done). Otherwise it returns the first error.

## Parity

No golden case changes. The changes affect only a closed connection, a failed
Qdrant call, a pinned match of a smart import, and the snapshot list after
more than 3 safety snapshots. Python v5.19.0 lists each snapshot of the
manifest; this server lists at most 3 safety snapshots and each manual one.

A smart import with 2 lines that match the same stored record now counts 2
updates. Before this change, the second line did not see the deleted record.

## Deploy

The first bulk delete, dedupe or reembed after the deploy deletes each old
safety snapshot but the newest 3. On production this is about 36 snapshots.

## Test

- `server/crates/memories-server/tests/write_crash.rs`,
  `closed_connections_leave_no_add_between_two_steps`.
- `server/crates/memories-engine/tests/bulk.rs`,
  `safety_snapshots_keep_the_newest_three`.
- `server/crates/memories-server/tests/backup.rs`,
  `smart_import_checks_each_match_before_a_delete`.
- `server/crates/memories-store/tests/qdrant_store.rs`,
  `a_read_back_tells_if_a_write_is_in_effect`.
- `server/crates/memories-engine/src/writes/journal.rs`,
  `a_completed_write_returns_ok_not_the_first_error`.
