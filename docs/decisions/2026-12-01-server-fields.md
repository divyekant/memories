# Caller metadata cannot set server fields (2026-12-01)

## Problem

Product review 2026-11-30, finding 33. dk approved the fix on 2026-11-30.

- A caller could set `archived`, `pinned`, `superseded_by` and `entity_key`
  in the metadata of an add. Python v5.19.0 stored them. It dropped the
  authorship fields (`author`, `contributors`, `source_memory_ids`,
  `promotion`) with no error.
- `POST /memory/supersede` accepted an empty `new_text` of any length.
- An upsert on an archived record left it archived, so the new text stayed
  hidden.

## Internal callers

These callers write records with server fields. They do not go through the
public add routes, so the check does not apply to them:

- The extraction pipeline and the fallback add (`Writer::add_memories`,
  `Writer::supersede` from `srv/pipeline.rs`).
- `POST /import` and `POST /backup/restore` (`srv/backup.rs`). Import keeps
  `pinned`, `links` and the other fields of `custom_fields`.
- The MCP tools call the public routes. They send only `document_at` in
  metadata.

## Decision

- `POST /memory/add`, `/memory/add-batch`, `/memory/upsert`,
  `/memory/upsert-batch` and `POST /memory/{id}/supersede` refuse a server
  field in `metadata` with HTTP 422
  `metadata field is set by the server: <field>`. The server fields are
  `archived`, `pinned`, `superseded_by`, `supersedes`, `previous_text`,
  `entity_key`, `is_latest`, `conflicts_with`, `links`,
  `last_reinforced_at`, each field of `RESERVED_METADATA_FIELDS` except
  `origin_client`, and each field that starts with `_policy_`.
- `origin_client` stays a caller field. The engine normalizes it, and a
  trusted principal replaces it.
- A key with the role admin can still set the server fields. An admin key can
  set them with PATCH and `/import` too. The parity seed and its golden
  captures use the admin key to add conflict markers. A change of this rule
  needs a new golden capture.
- `new_text` of `POST /memory/supersede` has 1 to 50,000 characters, as the
  text of each other add.
- An upsert on an archived record unarchives it. A record with
  `superseded_by` stays archived, because its newer record is the live one.

## Parity

`parity/intended.json`, cases `fields-upsert-get`, `fields-supersede-empty`
and `fields-add-rw` of `parity/bulk_scenario.py`.

## Test

`server/crates/memories-server/tests/scope.rs` (Qdrant and the embedder),
tests `a_public_add_cannot_set_server_fields` and
`an_upsert_unarchives_its_record`. `tests/backup.rs` shows that import keeps
`pinned`.
