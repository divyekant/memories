# Stop hook: send the whole turn, keep a failed send

Date: 2026-11-30. Status: accepted (dk: "Fix 5"). Review finding 5.

## Problem

The Stop hook sent the last 4 user or assistant texts of the transcript, each
cut at 2,000 characters. In a turn with many tool calls, the 4 texts were all
assistant texts, so the user message was not sent. A text of 10 characters or
fewer ("use pnpm") was dropped. A send that failed with a status other than
429 or 503 was logged and lost. The Codex hook read only the Claude Code
transcript shape, so it sent only `last_assistant_message`.

## Decision

- The hook keeps a byte offset for each session in
  `~/.config/memories/extract-offsets/`. It sends each user and assistant
  text after the offset, whole. A line that is not complete stays for the
  next Stop.
- A long turn goes in 2 or more requests of at most `MEMORIES_EXTRACT_MSG_CAP`
  (8,000) characters. A text is split, never cut. At most
  `MEMORIES_EXTRACT_MAX_PARTS` (8) requests go for one Stop; the newest parts
  are kept.
- A request that no backend takes (no reply, HTTP 5xx, or 429/503 after the
  retries) goes to `~/.config/memories/spool/`, with the URL and the body but
  not the key. The next Stop hook sends the spool in the background. A body
  bound to a project credential does not go to the spool.
- One jq reader handles the Claude Code and the Codex transcript shapes.

## Limits

- The server single-call mode reads the first `max_facts * 500` characters
  (15,000 with the default 30). A request of 8,000 characters is below this.
- `POST /memory/extract` has no idempotency key. A resend after a timeout can
  run a second job for the same text. The second job finds the records of the
  first job, so the novelty gate makes equal facts a noop.
- The first Stop of a session that started before this change reads at most
  the last 2,000,000 bytes of the transcript.
