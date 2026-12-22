# Web UI: pages and visual design (2026-12-22)

## Purpose

dk agreed on this purpose before the design:

> The Memories UI lets you trust what your tools remember. It shows what they
> learned and changed, and what they used. You can correct it in one step.

The UI also gives transparency (each person who has a key can look at each
memory), monitoring, maintenance and actions. No option of the UI before it
may go away. It must work with about 100,000 memories in about 100 projects.

dk approved the fourth prototype on 2026-12-22. This record says what the
build keeps from it.

## Decision: pages

| Page | It answers | Before |
|---|---|---|
| **Today** | What did my tools learn, change, remove and ask since yesterday? | New |
| **Memories** | Is this memory correct? | Memories, Dashboard (projects) |
| **Monitor** | Do my tools save, and does the server work? | Dashboard, Extractions, Performance, Health (quality) |
| **Maintain** | What needs me? | Health (conflicts, stale memories, problem queries), Settings (export) |
| **Settings** | Who can connect? | API keys, Settings |

- **One sentence and one list on each page.** On Today, the parts of the
  sentence choose the list. On Monitor, Maintain and Settings, each line opens
  in place.
- **A memory opens at the side**, over each page. It has the text, why it
  matched, who used it, its links, its history and all fields.
- **The first action is the correct one.** A person corrects a memory where they
  see it: "Put it back" on a change, "Tell them" on a question with no answer,
  one press on the correct memory of a conflict.
- **A change has an Undo.** A delete has no undo. The UI asks first, and sends
  `purge` (`2026-12-22-history-and-undo.md`).
- **Only conflicts between two sources ask for a person.** The server settles the
  other conflicts itself after some days, so the page does not count them as
  work.
- **A silent tool** shows on each page, next to the button to add a memory. A
  person can turn the warning off for a tool that they do not use now. This
  browser keeps the choice.
- The addresses of the UI before (`#/dashboard`, `#/health` and others) open the
  page that has their content now.

## Decision: visual design

- **Two fonts.** Philosopher is for the sentence of a page and for the text of an
  open memory. All other text is Inter.
- **Gold.** Bright gold marks what needs the person, and what a chart shows. Dark
  gold is text that a person can press. The main button is black (cream in the
  dark theme). There are no boxes around content: space and thin lines make the
  groups.
- **Colors.** `webui/styles.css` has 10 colors, at the top. Each other tone is a
  `color-mix()` of them. `light-dark()` makes the two themes from one list. The
  dark background is a warm black (`#13110b`) and not `#0a0a0a`, as in the
  approved prototype.
- **Status colors** always have a word next to them.
- **Text** is in sentence case, 13 px or more, with a contrast of 4.5 or more. A
  long text is cut to 3 lines in a list. The side panel shows all of it.
- **Phone.** The four pages are at the bottom. The side panel comes from the
  bottom. Each button is 44 px high or more.
- **Motion** follows an action of the person only, and stops when the device asks
  for less motion.

`tests/test_web_ui.py` checks the options, the escape of the texts, the contrast,
the colors, the fonts and the text sizes.

## Decision: code

There is no build step and no new dependency. The UI is 13 modules in `webui/`.
A page returns HTML from an `html` template that escapes each value. `morph.js`
changes only the parts that are different, so that the focus, a typed text and an
open line stay. No other module writes HTML into the page.

## The UI and the Python server

The pages read routes that only the Rust server has
(`2026-12-22-web-ui-server-reads.md`). With the Python server v5.19.0, Today says
that the history is off, and lists have no filters. A rollback to the image of
v5.19.0 or v7.0.1 also brings its own UI back, because each image contains its
`webui/` folder.

## Removed: "Rebuild Index"

`POST /index/build` does no work on the Rust server
(`docs/rust-rewrite/maintenance.md`). On the Python server it replaces all
memories with the workspace files, and the button did not say so. The route stays.
