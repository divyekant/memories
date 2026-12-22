/* ==========================================================================
   Memories Web UI: the header, the address, the side panel and the messages.
   A page has `load()` (reads its data), `view()` (HTML from its data) and,
   if it needs it, `enter(params)` (the address changed).
   ========================================================================== */

import { checkKey, maybe, me } from "./api.js?v=9";
import { act, go, iconButton, toolName } from "./parts.js?v=9";
import { forget } from "./charts.js?v=9";
import { put } from "./morph.js?v=9";
import { attrs, html, num, some } from "./utils.js?v=9";

export const $ = (id) => document.getElementById(id);

// -- What more than one page shows ------------------------------------------------

/** `null`: this key or this server does not give it. */
export const shared = { at: 0, version: "", conflicts: null, clients: null, sources: null, jobs: null };
const FRESH = 30_000;

export async function loadShared(force = false) {
  if (!force && Date.now() - shared.at < FRESH) return;
  shared.at = Date.now();
  const [conflicts, clients, sources, jobs, health] = await Promise.all([
    maybe("/memory/conflicts?limit=100"), maybe("/metrics/clients"), maybe("/sources"),
    me.admin ? maybe("/maintenance/status") : null, shared.version ? null : maybe("/health"),
  ]);
  Object.assign(shared, { conflicts, clients: clients?.enabled ? clients.clients : null, sources, jobs, version: health?.version ?? shared.version });
}

const OFF = "memories-tools-off";
/** The tools that a person does not use now: no warning for them. */
export const toolsOff = () => JSON.parse(localStorage.getItem(OFF) ?? "[]");
export const setToolsOff = (list) => localStorage.setItem(OFF, JSON.stringify(list));
export const silent = () => (shared.clients ?? []).filter((c) => c.silent && !toolsOff().includes(c.client));

/** The days until the server settles a conflict by itself. `null`: it does not, or this key cannot know. */
export const settles = () => (shared.jobs?.jobs.includes("conflict_drain") ? shared.jobs.conflict_min_age_days : null);
/** The server keeps the newer memory only if both have one source and it can archive the other one. */
export const needsYou = (c) => !!c.needs_review || c.source !== c.conflicting_memory?.source || (me.admin && settles() == null);

// -- The address: "#memories?project=storefront" -------------------------------------

const PAGES = {};
export const VIEWS = [["today", "Today"], ["memories", "Memories"], ["monitor", "Monitor"], ["maintain", "Maintain"]];
/** The pages of the UI before version 8. A saved address still works. */
const BEFORE = { dashboard: "today", extractions: "monitor", performance: "monitor", health: "maintain", keys: "settings", "api-keys": "settings" };
export const route = { page: "today", params: new URLSearchParams() };
export const register = (name, page) => { PAGES[name] = page; };

function readAddress() {
  const [name, query] = location.hash.replace(/^#\/?/, "").split("?");
  const page = BEFORE[name] ?? name;
  route.page = PAGES[page] ? page : "today";
  route.params = new URLSearchParams(query);
}
export function visit(page, params = {}) {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
  const next = `#${page}${q ? `?${q}` : ""}`;
  if (location.hash === next) return show();
  location.hash = next; // "hashchange" calls show()
}

export async function show() {
  readAddress();
  $("sheet").close();
  PAGES[route.page].enter?.(route.params);
  draw();
  scrollTo(0, 0);
  await refresh();
}

/** Reads the data of the page again, then draws it. */
export async function refresh(force = false) {
  const name = route.page, page = PAGES[name];
  if (me.state !== "ok") await checkKey();
  if (me.state === "ok") {
    try {
      await Promise.all([loadShared(force), page.load(force)]);
      page.error = null;
      page.ready = true;
    } catch (e) {
      page.error = e;
      if (e.status === 401) me.state = "key";
    }
  }
  if (name === route.page) draw();
}

const gate = () => html`<h1>${me.state === "down" ? html`<em>The server does not answer.</em>` : html`<em>This browser needs an access key.</em> Then you can see what your tools remember.`}</h1>
  ${me.state === "down" ? go("Try again", "retry") : html`<form class="bar gate" data-form="gate"><label class="vh" for="gate">Access key</label><input id="gate" type="password" autocomplete="current-password" placeholder="Access key"><button class="go">Open</button></form>
  <p class="small" id="gate-error" role="alert"></p><p class="small">The key stays in this browser. An administrator of the server can make one in Settings.</p>`}`;
const problem = (e) => html`<h1><em>This page did not load.</em></h1><p class="small">${e.message}.</p><div class="bar">${go("Try again", "retry")}</div>`;
const waiting = html`<div class="wait" role="status" aria-label="Loading"><i></i><i></i><i></i><i></i></div>`;

function status() {
  if (!shared.clients) return me.state === "ok" ? html`<i class="dot"></i>Connected` : "";
  const quiet = silent();
  if (quiet.length) return html`<i class="dot warn"></i>${quiet.length === 1 ? `${toolName(quiet[0].client)} is silent` : `${quiet.length} tools are silent`}`;
  return shared.clients.length ? html`<i class="dot"></i>All tools save` : html`<i class="dot"></i>Connected`;
}

let shown = "";
export function draw() {
  const page = PAGES[route.page], n = (shared.conflicts?.conflicts ?? []).filter(needsYou).length;
  put($("nav"), VIEWS.map(([id, label]) => html`<a href="#${id}"${attrs({ "aria-current": id === route.page ? "page" : null })}>${label}${id === "maintain" && n ? html`<b aria-label="${some(n, "conflict")}">${num(n)}</b>` : ""}</a>`).map(String).join(""));
  put($("stat"), status());
  $("add").hidden = !me.write;
  $("gear").toggleAttribute("aria-current", route.page === "settings");
  document.title = `${VIEWS.find(([id]) => id === route.page)?.[1] ?? "Settings"} - Memories`;
  forget();
  const locked = me.state === "key" || me.state === "down";
  document.body.classList.toggle("locked", locked);
  const what = locked ? "gate" : route.page;
  put($("main"), locked ? gate() : page.error && !page.ready ? problem(page.error) : page.ready ? page.view() : waiting, what !== shown);
  shown = what;
  page.drawn?.();
}

// -- Messages -------------------------------------------------------------------------

let timer = 0, takeBack = null;
/** `undo`: an async function that takes the last action back. */
export function toast(text, undo = null) {
  clearTimeout(timer);
  takeBack = undo;
  const t = $("toast"), s = $("sheet");
  (s.open ? s : document.body).append(t); // a page behind an open panel takes no clicks
  t.hidden = false;
  put(t, html`<span>${text}</span>${undo ? html`<button type="button" data-do="undo">Undo</button>` : ""}`);
  timer = setTimeout(() => { t.hidden = true; }, undo ? 9000 : 6000);
}
export async function undo() {
  const f = takeBack;
  if (!f) return;
  takeBack = null;
  await f();
  toast("Undone");
  await reread();
}
/** An action changed the store: say it, then read the page and the open panel again. */
export async function done(text, undoIt = null, { close = true } = {}) {
  if (close) $("sheet").close();
  toast(text, undoIt);
  await reread();
}
const reread = () => Promise.all([refresh(true), $("sheet").open ? again?.() : null]);

// -- The side panel -----------------------------------------------------------------------

let again = null, turn = 0;
/** `rereadIt` reads the data of the panel again after an action. Returns a number for `isOpen`. */
export function sheet(title, content, rereadIt = null) {
  const s = $("sheet"), p = $("panel");
  again = rereadIt;
  submit = null;
  put(p, html`<div class="top"><span>${title}</span>${iconButton("close", "Close", "close")}</div>${content}`, true);
  if (!s.open) s.showModal();
  if (!$("toast").hidden) s.append($("toast"));
  s.scrollTop = 0;
  return ++turn;
}
export const isOpen = (n) => n === turn && $("sheet").open;
/** Draws the open panel again at the same place. */
export const resheet = (title, content) => put($("panel"), html`<div class="top"><span>${title}</span>${iconButton("close", "Close", "close")}</div>${content}`);

let submit = null;
/** A form in the side panel. `send` runs on the main button and on Enter. */
export function form(title, content, label, send) {
  const n = sheet(title, html`<form data-form="sheet">${content}<p class="wrong" id="wrong" role="alert"></p><div class="bar"><button class="go">${label}</button>${act("Cancel", "close")}</div></form>`);
  submit = send;
  return n;
}
export const send = () => submit?.();
/** A line above the buttons of the form: what is wrong, or what the server does now. */
export const say = (text) => { if ($("wrong")) put($("wrong"), text); };
export const value = (id) => $(id)?.value.trim() ?? "";
/** The value of a field that must have one. */
export function need(id, message) {
  const v = value(id);
  if (v) return v;
  $(id).focus();
  throw new Error(message);
}
