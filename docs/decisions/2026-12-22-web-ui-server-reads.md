# Server reads for the web UI (2026-12-22)

## Problem

The web UI must show what the tools learned, used and changed, with about
100,000 memories and 100 projects. The routes of v5.19.0 could not give this:

- No route told what a tool asked and which memories it got.
- No route told that a tool stopped to save memories.
- `GET /memories` had one filter (`source`) and one order (the ID), so the UI
  loaded pages of the full list.
- The numbers of the usage routes had fixed periods.

## Decision

All of these are additions. A request without the new parameters gets the reply
of v5.19.0, so `parity/intended.json` needs no entry.

- **`GET /questions`** (admin). `usage.db` has two new tables, `asks` and
  `ask_results`. A hook asks the same question in many scopes at one time. The
  route shows these searches as one question. A question stays `HISTORY_DAYS`,
  because it can contain the text of a prompt.
- **`GET /metrics/clients`** (admin). A tool is silent when it saved on 3 or more
  of the last 14 days, saved nothing for 48 hours, and the server had requests
  on 2 or more days after that. The last condition keeps a free weekend out.
- **`GET /sources`**, **`GET /metrics/activity`**, **`GET /ratings`** and
  **`GET /maintenance/status`**: the counts of each source, the numbers in
  equal steps of time, the newest ratings, and the jobs that run each day.
- **`GET /memories`** has the filters `ids`, `project`, `tool`, `category`,
  `archived` and `pinned`, the orders `new`, `old` and `used`, and `uses`.
- **`hours`** (1 to 8760) on the usage routes, in place of `period`.
- **`source_prefixes`** on `POST /search`, for a project that more than one
  tool writes.
- **`archive`** on `POST /memory/deduplicate`, so that a person can take it
  back. **`sample`** on `POST /maintenance/prune`, so that a person sees what
  it would archive.

## Speed

Measured with 100,000 invented memories on a computer with 4 cores (local
Qdrant 1.15.4, release build): each list route answers in less than 0.1
seconds. The search for duplicates compared one pair at a time and took 73
seconds. It now compares blocks of 64 rows on half of the cores and takes 10
seconds, with the same pairs.

## Not on the Python server

The Python server v5.19.0 does not have these routes. See
`2026-12-22-web-ui-pages.md`.
