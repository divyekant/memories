# History of changes, with undo (2026-12-22)

## Problem

Tools change memories without a person. Before this decision, the store had
only the newest text. A person could not see what a tool changed, and could
not take one change back. The audit log has the action and the ID, but not the
text, and it is off by default.

## Decision

- **`changes.db`** (SQLite, in `DATA_DIR`) keeps one row for each write: the
  kind, the IDs, the source, the text before and after it, the client and the
  reason. The engine writes the row after the write (`writes/history.rs`). If
  the row fails, the write stays and the server logs a warning.
- **`HISTORY_DAYS`** (default 30) is the time that a row stays. `0` turns the
  history off. The routes then answer `{"enabled": false}`.
- **First start.** The server fills the history from the dates of the records
  that it has, so that the first page is not empty. These rows have no old
  text.
- **Undo.** `POST /changes/{id}/undo` takes one change back. It refuses (409)
  if the memory changed again after this change. An undo never overwrites a
  newer change.
- **Redo.** `POST /changes/{id}/redo` does the change again. The **Undo** of
  the message in the web UI uses it.
- **Large writes.** A write of more than 1,000 memories leaves one row with
  their number and no texts.
- **Access.** A scoped key sees only the changes of the sources that it can
  read. An undo needs write access to each source of the change. Both write an
  audit row (`memory.change_undone`, `memory.change_redone`).

## The text of a deleted memory

A delete keeps the text in `changes.db` for `HISTORY_DAYS`, so that an undo can
bring the memory back. This is new: before, a delete removed the text from the
store immediately (a backup could have it).

- `purge=true` on `DELETE /memory/{id}`, or `"purge": true` in
  `POST /memory/delete-batch`, keeps no text. It also removes the texts of the
  earlier changes of this memory.
- The web UI always sends `purge`. Its question says that the delete is final.
- A delete by a tool does not send `purge`. The memory shows on the page Today
  below **removed**, with **Bring it back**.
- An undo of a delete makes the memory again with its ID and its own links.
  The links from other memories do not come back.

A person who wants the v7.0.1 rule sets `HISTORY_DAYS=0`.

## Not chosen

- **The audit log as the source.** It has no texts, it is off by default, and
  it has its own time to live.
- **A version list in each Qdrant point.** Each search would load it.

## Not on the Python server

The Python server v5.19.0 does not write or read `changes.db`. A rollback
ignores the file. After a new cutover, the changes of the rollback time are not
in the history.
