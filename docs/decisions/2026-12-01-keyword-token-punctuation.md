# Keyword tokens lose the punctuation at their ends (2026-12-01)

## Problem

Finding 15 of the product review. The keyword (BM25) tokenizer split on
white space only, as the Python server v5.19.0 did. The stored text
"...listens on port 61734." gave the token `61734.`, and the query `61734`
did not match it. Each term at the end of a sentence, in quotes or in
parentheses had the same problem.

## Decision

dk approved the fix on 2026-11-30.

- `rank::scores::doc_tokens` removes punctuation at the two ends of each
  token. The keyword document vectors, the query vectors and the query
  terms use this one function. Punctuation is ASCII punctuation and the
  common Unicode quotes, dashes, stops and brackets.
- Punctuation inside a token stays (`node.js`, `v1.2.3`, `who's`).
- A token of only punctuation (`->`, `...`) stays as it is. Thus the token
  count of each text does not change, and the stored document lengths and
  `avgdl` stay correct.
- This differs from v5.19.0. The golden token cases
  (`parity/golden/rank/tokens.json`) stay the v5 capture.
  `tests/rank_golden.rs` applies the v6 rule to the cases that end in `?`.

## Deploy

The keyword vectors of the stored records keep the old tokens until a
keyword pass writes them again. The automatic pass starts only when
`avgdl` moves, and this change does not move `avgdl`. Production needs one
keyword pass after the deploy. Ask dk before this pass. The server has no
route or command that starts a pass on demand. A pass starts at the next
check when the keyword pass row in `state.db` has no `avgdl` value, or has a
cursor, and the store has 1,000 records or more.

## Parity

`parity/intended.json`: the live bulk case `kw-punct-search` (a keyword-only
search for `61734`; Python has no keyword match, Rust ranks the record with
`61734.` first).

Gate G3 (`server/scripts/gate_g3.sh`, all parts) compares each search
with the Python server, so a lower value is the expected effect of this
change. Both runs pass the gate.

| G3 value | Before | After |
|---|---|---|
| Keyword queries, hybrid top 1 same | 0.9633 | 0.9267 |
| Keyword queries, hybrid top 5 overlap | 0.962 | 0.930 |
| Record-start queries, hybrid top 1 same | 0.9967 | 0.9533 |
| Record-start queries, hybrid top 5 overlap | 0.9773 | 0.954 |
| All corpus queries, hybrid top 10 overlap | 0.9715 | 0.9535 |
| Vector top 10 same | 1.0 | 1.0 |
| LongMemEval recall at 5 (Python 0.94) | 0.94 | 0.94 |
| LongMemEval hybrid top 5 overlap | 0.99 | 0.898 |

`server/scripts/parity_search.sh`: 0 cases differ (its cases use
`hybrid: false`).

## Tests

- `server/crates/memories-engine/src/keyword.rs`,
  `punctuation_at_the_ends_does_not_stop_a_match`.
- `server/crates/memories-engine/tests/rank_golden.rs`, `tokens`.
