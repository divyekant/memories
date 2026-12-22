/* ==========================================================================
   Memories Web UI: HTML templates, words for numbers and times, text diff.
   No other file writes HTML from a string that is not an `html` template.
   ========================================================================== */

/** HTML that is safe to put in the page. Only `html` and `raw` make it. */
export class Html {
  constructor(text) { this.text = text; }
  toString() { return this.text; }
}

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (value) => String(value).replace(/[&<>"']/g, (c) => ENTITIES[c]);
export const raw = (text) => new Html(text);

function put(value) {
  if (value == null || value === false || value === true) return "";
  if (value instanceof Html) return value.text;
  return Array.isArray(value) ? value.map(put).join("") : esc(value);
}

/** A template that escapes each value. An `Html` value and a list of them stay as they are. */
export const html = (parts, ...values) =>
  new Html(parts.reduce((out, part, i) => out + part + (i < values.length ? put(values[i]) : ""), ""));

/** Attributes from an object. `false` and `null` leave an attribute out, `true` sets it. */
export const attrs = (map) => raw(Object.entries(map)
  .filter(([, v]) => v != null && v !== false)
  .map(([k, v]) => (v === true ? ` ${k}` : ` ${k}="${esc(v)}"`)).join(""));

/** Text with `code` spans. No other markup is read. */
export const rich = (text) => raw(esc(text ?? "").replace(/`([^`\n]+)`/g, "<code>$1</code>"));

// -- Numbers ----------------------------------------------------------------

export const num = (n) => Math.round(n ?? 0).toLocaleString("en-US");
/** "1 memory", "2,310 memories" */
export const some = (n, one, many = `${one}s`) => `${num(n)} ${Math.round(n) === 1 ? one : many}`;
const short = (v) => v.toFixed(1).replace(/\.0$/, "");
export const percent = (part, total) => (total > 0 ? `${Math.round((100 * part) / total)}%` : "0%");
/** A rate: one decimal below 10. */
export const rate = (v) => (v < 10 ? short(v) : num(v));
export const millis = (v) => (v == null ? "None" : v >= 1000 ? `${short(v / 1000)} s` : v < 10 ? `${short(v)} ms` : `${Math.round(v)} ms`);
export const megabytes = (kb) => (kb >= 1024 * 1024 ? `${short(kb / 1024 / 1024)} GB` : `${Math.round(kb / 1024)} MB`);
export const thousands = (n) => (n >= 1e6 ? `${short(n / 1e6)}M` : n >= 1e4 ? `${num(n / 1e3)}k` : num(n));

// -- Times ------------------------------------------------------------------

const date = (value) => (typeof value === "number" ? new Date(value) : new Date(value ?? NaN));
/** Local midnight, `back` days ago. */
export function midnight(back = 0) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - back);
  return d;
}

/** "today", "yesterday", "Saturday", "3 October", "3 October 2025" */
export function dayName(value) {
  const d = date(value);
  if (Number.isNaN(d.getTime())) return "";
  if (d >= midnight(0)) return "today";
  if (d >= midnight(1)) return "yesterday";
  if (d >= midnight(6)) return d.toLocaleDateString("en-GB", { weekday: "long" });
  const year = d.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year });
}

/** "now", "5 minutes ago", "3 hours ago", then the day. */
export function ago(value) {
  const minutes = (Date.now() - date(value).getTime()) / 60_000;
  if (Number.isNaN(minutes)) return "";
  if (minutes < 1) return "now";
  if (minutes < 60) return `${some(Math.floor(minutes), "minute")} ago`;
  if (minutes < 60 * 12) return `${some(Math.floor(minutes / 60), "hour")} ago`;
  return dayName(value);
}

export const clock = (value) => date(value).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** A time with its exact value on hover. */
export function time(value, words = dayName) {
  const d = date(value);
  if (Number.isNaN(d.getTime())) return "";
  const exact = d.toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short" });
  return html`<time datetime="${d.toISOString()}" title="${exact}">${words(value)}</time>`;
}

/** "35 seconds", "12 minutes", "5 hours", "3 days" */
export function duration(seconds) {
  if (seconds < 60) return some(seconds, "second");
  if (seconds < 3600) return some(Math.floor(seconds / 60), "minute");
  if (seconds < 172800) return some(Math.floor(seconds / 3600), "hour");
  return some(Math.floor(seconds / 86400), "day");
}

// -- What changed between two texts -------------------------------------------

const DIFF_MAX = 400; // words
const words = (text) => (text ?? "").match(/\S+\s*/g) ?? [];

/**
 * The parts of two texts: [{ same }, { old, now }, ...]. Texts that share less
 * than half of their words are one part: a mark on each second word says nothing.
 */
export function diff(before, after) {
  const a = words(before), b = words(after);
  const whole = [{ old: (before ?? "").trim(), now: (after ?? "").trim() }];
  if (!a.length || !b.length || a.length > DIFF_MAX || b.length > DIFF_MAX) return whole;
  const [x, y] = [a, b].map((list) => list.map((w) => w.trim()));
  // The length of the longest common part of a[i..] and b[j..].
  const table = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i][j] = x[i] === y[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  if (table[0][0] * 2 < Math.max(a.length, b.length)) return whole;
  const parts = [];
  const add = (key, word) => {
    let last = parts.at(-1);
    if (!last || (key === "same") !== ("same" in last)) parts.push(last = key === "same" ? { same: "" } : { old: "", now: "" });
    last[key] += word;
  };
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && x[i] === y[j]) { add("same", b[j]); i++; j++; }
    else if (j >= b.length || (i < a.length && table[i + 1][j] >= table[i][j + 1])) add("old", a[i++]);
    else add("now", b[j++]);
  }
  return parts;
}
