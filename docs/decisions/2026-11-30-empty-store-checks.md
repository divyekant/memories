# Empty store checks at start and in /health/ready (2026-11-30)

## Problem

If Qdrant starts with an empty volume, the server makes an empty collection
and serves 0 memories with `status: ok`. `GET /health/ready` was a constant:
on production it gave `{"metadata_count":0,"qdrant_count":0,"ready":true}`
with 96,000 memories in the store. Product review 2026-11-30, finding 7.

## Decision

dk approved the fix on 2026-11-30.

1. Start. `Engine::open` stops with a clear message when the collection has
   no records and `state.db` counts records (`doc_count` above 0). A fresh
   install has no `doc_count`, so it starts. A store that a user emptied
   with deletes has `doc_count` 0, so it starts. The message tells how to
   start with an empty store on purpose (remove `doc_count` from `state.db`).
2. Migration. `migrate` stops when `state.db` has no record of a run (no
   finished hash and no started hash) and `memories_v2` holds records. This
   applies in shadow mode too. Without this check, a run on a new or lost
   `state.db` adds to the records of the Rust server, and a shadow run
   deletes them. An unfinished run (started hash present) continues as
   before.
3. `GET /health/ready` compares the exact Qdrant count with the catalog
   count, as `is_ready` of Python v5.19.0 does:
   - Equal: 200 `{"ready": true, "status": "ready", "qdrant_count": N, "metadata_count": N}`.
   - Not equal: 503 `{"detail": {"ready": false, "status": "degraded", ...}}`.
   - Qdrant error: 503 `{"detail": {"ready": false, "status": "error", "error": "..."}}`.
   - No store (`QDRANT_URL` is empty): 200 with the two counts 0, as before.

A write between the two reads can make the counts differ for a moment. The
route reads the counts up to 3 times, 250 ms apart, and gives 503 only when
all reads differ. The image `HEALTHCHECK`, `docker-compose.yml` and
`docker-compose.snippet.yml` call `memories-server healthcheck`, which reads
`/health`, not `/health/ready`. Thus a 503 of this route does not make the
production container unhealthy. Only `docker-compose.eval.yml` (the eval
instance) and the eval tools read `/health/ready`.

## Parity

The reply of `/health/ready` with a store is now the Python v5.19.0 reply.
`parity/intended.json` has no entry for it. The start and migration refusals
have no Python equivalent: v5 had no `state.db`.

## Test

- `server/crates/memories-engine/src/engine.rs`, unit test
  `an_empty_store_with_counted_records_does_not_open`.
- `server/crates/memories-server/tests/migrate.rs` (Qdrant).
- `server/crates/memories-server/tests/backup.rs`,
  `ready_compares_the_store_count_with_the_catalog` (Qdrant and the
  embedder).
