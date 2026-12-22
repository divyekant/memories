# Visual design of the web UI (2026-12-22)

## Problem

dk asked for a web UI that looks better. A capture of 16 screens (dark and
light, computer and phone) showed these problems:

- Each page was a grid of equal boxes. No item was the first one to read.
- Gold was on each border, label and link, so it had no meaning.
- Labels were in capitals, down to 10 px. The faint text had a contrast below
  4.5 in both themes.
- The icons were Unicode characters and emoji. The font Philosopher never
  loaded.
- The same data showed two times on the Dashboard, Extractions, Health and
  Performance pages.
- On a phone, three screens were wider than the display.

## Decision

The brand stays: black or cream, gold, Philosopher for titles, Inter for the
rest. There is no build step and no new dependency.

- **One main item for each page.** The Dashboard starts with the number of
  memories and one gold bar that shows where they come from. The other pages
  start with one row of figures or with the work itself.
- **Gold has three meanings:** the selected item, the main action, and an
  amount of memory. Borders are neutral.
- **Status colors** show a state only. A word or an icon always stands next to
  the color. A solid red button shows only in the dialog that confirms a
  delete.
- **Text** is in sentence case. The sizes follow the 1.25 scale from 16 px. The
  smallest text is 12.8 px.
- **Icons** are inline SVG drawings in `webui/icons.js`.
- **Tokens:** `webui/styles.css` sets each color one time, at the top. A theme
  has 12 base colors at most. Other shades come from `color-mix()` of a base
  color. `.kalos.yaml` has the same palettes.
- **Data shows one time.** A figure that a server cannot give is not shown, for
  example the index size, which is always 0 on the Rust server.
- **Each error says what to do.** A missing key and a key without the admin
  role each have their own message, with a link to the key form.

`tests/test_web_ui.py` checks the contrast of the text colors, the number of
colors, the smallest text size, the fonts, the icons and the capitals.

## The button "Rebuild Index" is removed

- `POST /index/build` does no work on the Rust server
  (`docs/rust-rewrite/maintenance.md`).
- On the Python server v5.19.0 it replaces all memories with the workspace
  files. The button did not say so.

The route stays the same on both servers.

## Not changed

- No server route and no reply. `parity/intended.json` needs no entry.
- The Python server serves the same `webui/` folder. Pages that read Rust-only
  data, such as the performance history, show the live data in its place.
