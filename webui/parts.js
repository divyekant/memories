/* ==========================================================================
   Memories Web UI: the parts that each page uses. Each one returns HTML.
   `data-do` names the action of a button (app.js runs it).
   ========================================================================== */

import { attrs, diff, html, raw, rich } from "./utils.js?v=9";

// -- Icons --------------------------------------------------------------------

const PATHS = {
  chevron: "M5 7l4 4 4-4",
  close: "M4.5 4.5l9 9M13.5 4.5l-9 9",
  grid: "M3.5 3.5h4v4h-4zM10.5 3.5h4v4h-4zM3.5 10.5h4v4h-4zM10.5 10.5h4v4h-4z",
  list: "M3 5h12M3 9h12M3 13h12",
  refresh: "M14.5 9a5.5 5.5 0 1 1-1.7-4M14.7 2.6v2.9h-2.9",
  search: "M8 13.2a5.2 5.2 0 1 0 0-10.4 5.2 5.2 0 0 0 0 10.4zM12 12l3.4 3.4",
  tick: "M4 9.4l3.4 3.4L14 6",
};
export const icon = (name, size = 18, className = "") => html`<svg${attrs({ class: className || null })} width="${size}" height="${size}" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${PATHS[name]}"/></svg>`;
export const PIN = raw('<svg class="pin" width="13" height="13" viewBox="0 0 14 14" fill="currentColor" role="img" aria-label="Pinned"><path d="M5 1h4l-.5 4 2.5 2.5H7.6L7 13l-.6-5.5H3L5.5 5z"/></svg>');
export const TICK = html`<span class="tick" aria-hidden="true">${icon("tick", 14)}</span>`;

// -- Sources: "claude-code/storefront" is the tool and the project ----------------

export const toolOf = (source) => (source ?? "").split("/")[0];
export function projectOf(source) {
  const s = (source ?? "").replace(/\/+$/, ""), i = s.indexOf("/");
  return i < 0 ? s : s.slice(i + 1);
}
const TOOLS = {
  "claude-code": "Claude Code", codex: "Codex", cursor: "Cursor", opencode: "OpenCode",
  "remote-mcp": "Remote connector", "web-ui": "You", learning: "Lessons", wip: "Work in progress", manual: "By hand",
};
export const toolName = (id) => TOOLS[id] ?? id;

// -- Things to press ----------------------------------------------------------------

export const act = (label, action, more = {}) => html`<button type="button" class="act${more.bad ? " bad" : ""}" data-do="${action}"${attrs({ ...more, bad: null })}>${label}</button>`;
export const go = (label, action, more = {}) => html`<button type="button" class="go" data-do="${action}"${attrs(more)}>${label}</button>`;
export const iconButton = (name, label, action, more = {}) => html`<button type="button" class="icon" data-do="${action}" aria-label="${label}" title="${label}"${attrs(more)}>${icon(name)}</button>`;
/** A select in a line of filters. It is bold when it does not have its usual value. */
export const pick = (set, options, value, label, usual = options[0][0]) => html`<select data-set="${set}" aria-label="${label}"${attrs({ class: String(value) === String(usual) ? null : "on" })}>${options.map(([v, text]) => html`<option value="${v}"${attrs({ selected: String(v) === String(value) })}>${text}</option>`)}</select>`;
export const seg = (action, options, value, label) => html`<div class="seg" role="group" aria-label="${label}">${options.map(([v, text]) => html`<button type="button" data-do="${action}" data-v="${v}" aria-pressed="${String(v === value)}">${text}</button>`)}</div>`;

// -- Lists --------------------------------------------------------------------------

export const meta = (cells) => html`<span class="meta">${cells.map((c) => html`<span>${c}</span>`)}</span>`;
/** The text of a line. A long text is cut (styles.css), the panel shows all of it. */
export const tx = (text, note = "") => html`<span class="tx">${text}</span>${note && html`<small>${note}</small>`}`;
/** One line of a list. A press on the line opens the memory `id`. */
export const row = ({ id, text, note, mark = "", cells = [], end = "", className = "", action = "open", pressed }) => html`<li class="row${className ? ` ${className}` : ""}">${id == null
  ? html`<span class="t">${mark}${tx(text, note)}</span>`
  : html`<button type="button" class="t" data-do="${action}" data-id="${id}"${attrs({ "aria-pressed": pressed == null ? null : String(pressed) })}>${mark}${tx(text, note)}</button>`}${meta(cells)}<span class="end">${end}</span></li>`;
export const rows = (columns, list) => html`<ul class="rows ${columns}">${list}</ul>`;
export const lines = (list) => html`<ul class="lines">${list.map((l) => html`<li>${l}</li>`)}</ul>`;
export const table = (head, body) => html`<table><thead><tr>${head.map((h) => html`<th scope="col">${h}</th>`)}</tr></thead><tbody>${body.map((r) => html`<tr${attrs({ class: r.on ? "on" : null })}>${(r.cells ?? r).map((c) => html`<td>${c}</td>`)}</tr>`)}</tbody></table>`;
export const facts = (list) => html`<dl>${list.map(([name, value]) => html`<div><dt>${name}</dt><dd>${value}</dd></div>`)}</dl>`;
export const none = (text, button = "") => html`<div class="none"><p>${text}</p>${button}</div>`;
export const ask = (text, buttons) => html`<div class="ask"><span>${text}</span>${buttons}</div>`;

/** The lines that are open. The page can draw again and they stay open. */
export const opened = {};
/** One line that opens in place. `body` runs only when the line is open. */
export const fold = (id, { name, about = "", value = "", line = "", body }) => html`<details class="fold" id="${id}" data-fold="${id}"${attrs({ open: !!opened[id] })}><summary><b>${name}</b><span class="about">${about}</span>${line}<span class="value">${value}</span>${icon("chevron", 16, "chev")}</summary><div class="in">${opened[id] ? body() : ""}</div></details>`;
export const part = (id, name, isOpen, body) => html`<details class="part" data-fold="${id}"${attrs({ open: opened[id] ?? isOpen })}><summary>${name}${icon("chevron", 16, "chev")}</summary><div>${body}</div></details>`;
export const unit = (n, word) => html`${n} <small>${word}</small>`;

// -- Texts ---------------------------------------------------------------------------

export const del = (text) => html`<del>${rich(text)}</del>`;
export const ins = (text) => html`<ins>${rich(text)}</ins>`;
/** A long part with no change shows only the words near the change. */
function near(text, first, last) {
  const w = text.trim().split(/\s+/), keep = 9;
  if (w.length <= keep * 2 + 4) return text;
  const start = w.slice(0, keep).join(" "), end = w.slice(-keep).join(" ");
  if (first) return `… ${end} `;
  return last ? `${start} …` : `${start} … ${end} `;
}
/** One text with what went away and what is new. `back`: the change went back. */
export function changed(old, now, { back = false } = {}) {
  const parts = diff(old, now);
  return parts.map((p, i) => {
    if ("same" in p) return rich(near(p.same, i === 0, i === parts.length - 1));
    const [all, here] = back ? [p.now, p.old] : [p.old, p.now];
    const gone = all && near(all, false, false).trim();
    // A mark on a whole text says nothing.
    const fresh = here && (parts.length === 1 ? rich(here) : html`${ins(here.trim())} `);
    return html`${gone && html`${del(gone)} `}${fresh}`;
  });
}
/** The words of the search, marked in the text. */
export function hits(text, query) {
  const stems = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2).map((w) => (w.length > 6 ? w.slice(0, 6) : w));
  if (!stems.length) return rich(text);
  return (text ?? "").split(/(\s+)/).map((w) => {
    const bare = w.toLowerCase().replace(/^[^\p{L}\p{N}]+/u, "");
    return bare && stems.some((s) => bare.startsWith(s)) ? html`<ins>${w}</ins>` : w;
  });
}

// -- Fields of a form -------------------------------------------------------------------

export const field = (id, label, control) => html`<label class="field" for="${id}"><span>${label}</span>${control}</label>`;
export const input = (id, more = {}) => html`<input id="${id}" autocomplete="off"${attrs(more)}>`;
export const select = (id, options, value) => html`<select id="${id}">${options.map(([v, text = v]) => html`<option value="${v}"${attrs({ selected: v === value })}>${text}</option>`)}</select>`;
export const CATEGORIES = [["decision"], ["learning"], ["detail"]];
/** The three usual categories, and the one that the memory has. */
export const categories = (value) => (value && !CATEGORIES.some(([c]) => c === value) ? [...CATEGORIES, [value]] : CATEGORIES);
