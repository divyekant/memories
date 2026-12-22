/* ==========================================================================
   Memories Web UI: Memories. Find a memory, look at it, correct many at one
   time. The address keeps the search and the filters.
   ========================================================================== */

import { get, me, path, post } from "./api.js?v=9";
import { $, register, refresh, route, shared, sheet, toast, visit } from "./frame.js?v=9";
import { PIN, TICK, act, hits, go, icon, iconButton, input, none, pick, projectOf, row, toolName, toolOf } from "./parts.js?v=9";
import { bars } from "./charts.js?v=9";
import { put } from "./morph.js?v=9";
import { html, num, rich, some, time } from "./utils.js?v=9";

const NONE = { q: "", state: "active", project: "", category: "", tool: "", order: "new", page: 1, per: 25 };
const f = { ...NONE };
const ui = { grid: localStorage.getItem("memories-grid") === "1", picked: null, k: 25 };
let found = { list: [], total: 0, search: false }, asked = 0, timer = 0;

export const filters = f;
export const searching = () => (route.page === "memories" && f.q.trim() ? f.q.trim() : "");
export const result = (id) => found.list.find((m) => m.id === id) ?? null;

/** The filters are in the address, so Back and a saved link work. */
function keepAddress() {
  const q = new URLSearchParams(Object.entries(f).filter(([k, v]) => v && v !== NONE[k])).toString();
  history.replaceState(null, "", `#memories${q ? `?${q}` : ""}`);
}

// -- Projects and tools, from the sources of the store ---------------------------------

const sources = () => shared.sources?.sources ?? [];
export function projects() {
  const all = new Map();
  for (const s of sources()) all.set(projectOf(s.name), (all.get(projectOf(s.name)) ?? 0) + s.count);
  return [...all].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
const tools = () => [...new Set(sources().map((s) => toolOf(s.name)))].sort((a, b) => toolName(a).localeCompare(toolName(b)));
/** The sources that a search can use, or `null` for all. */
function searchIn() {
  if (!f.project && !f.tool) return null;
  return sources().map((s) => s.name).filter((n) => (!f.project || projectOf(n) === f.project) && (!f.tool || toolOf(n) === f.tool));
}

// -- Data ----------------------------------------------------------------------------------

const fits = (m) => (f.state === "all" || (f.state === "active" ? !m.archived : m[f.state])) && (!f.category || m.category === f.category);
async function find() {
  const query = f.q.trim();
  if (query) {
    const source_prefixes = searchIn();
    if (source_prefixes && !source_prefixes.length) return { list: [], total: 0, search: true };
    const r = await post("/search", { query, k: ui.k, hybrid: true, include_archived: f.state !== "active", ...(source_prefixes && { source_prefixes }) });
    const inProject = new Set(source_prefixes);
    const list = r.results.filter((m) => fits(m) && (!source_prefixes || inProject.has(m.source)));
    return { list, total: list.length, search: true, more: r.results.length >= ui.k && ui.k < 100 };
  }
  const r = await get(path("/memories", {
    project: f.project, tool: f.tool, category: f.category, order: f.order, uses: true,
    archived: { active: "false", archived: "true" }[f.state], pinned: f.state === "pinned" ? "true" : null,
    limit: f.per, offset: (f.page - 1) * f.per,
  }));
  return { list: r.memories, total: r.total, search: false, pages: Math.max(1, Math.ceil(r.total / f.per)) };
}
async function load() {
  const turn = ++asked, r = await find();
  if (turn !== asked) return; // a newer search is on its way
  if (r.pages && f.page > r.pages) { f.page = r.pages; keepAddress(); return load(); }
  found = r;
}
/** A filter changed. */
function changed(patch) {
  Object.assign(f, { page: 1 }, patch);
  if ("q" in patch) ui.k = 25;
  if (ui.picked) ui.picked = [];
  keepAddress();
  drawn();
  clearTimeout(timer);
  timer = setTimeout(() => refresh().catch((e) => toast(e.message)), "q" in patch ? 250 : 0);
}

// -- The page ------------------------------------------------------------------------------------

function item(m) {
  const text = found.search ? hits(m.text, f.q) : rich(m.text), on = ui.picked?.includes(m.id);
  const match = found.search && m.relative_score != null ? `${Math.round(m.relative_score * 100)}% match` : m.uses ? some(m.uses, "use") : "not used";
  return row({
    id: m.id, action: ui.picked ? "select" : "open", pressed: ui.picked ? on : null, className: on ? "sel" : "",
    mark: ui.picked ? TICK : "", text: html`${m.pinned ? PIN : ""}${m.archived && f.state !== "archived" ? html`<s>${text}</s>` : text}`,
    cells: [projectOf(m.source), m.category ?? "detail", match, time(m.created_at)],
  });
}
const EMPTY = { active: "No memory fits these filters.", all: "No memory fits these filters.", archived: "Nothing is in the archive.", pinned: "No memory is pinned. Open a memory to pin it." };
/** What the list says when it has no row. */
function empty(search) {
  if (search) return none("Your tools know nothing about this.");
  if (projects().length) return none(EMPTY[f.state]);
  return none("No memory yet. Your tools add memories when they work.", me.write ? go("Add the first one", "add") : "");
}

function controls() {
  const any = f.state !== NONE.state || f.project || f.category || f.tool, n = projects().length;
  return html`<span class="picks">${pick("state", [["active", "Active"], ["archived", "Archived"], ["pinned", "Pinned"], ["all", "Active and archived"]], f.state, "State")}<button type="button" data-do="projects" class="sel${f.project ? " on" : ""}">${f.project || some(n, "project")}</button>${pick("category", [["", "All categories"], ["decision", "Decisions"], ["learning", "Learnings"], ["detail", "Details"]], f.category, "Category")}${pick("tool", [["", "All tools"], ...tools().map((t) => [t, toolName(t)])], f.tool, "Tool")}${f.q.trim() ? "" : pick("order", [["new", "Newest first"], ["old", "Oldest first"], ["used", "Most used first"]], f.order, "Order")}${any ? act("Clear", "clear") : ""}</span>
    <span class="right"><span role="status">${found.search ? (found.total ? some(found.total, "match", "matches") : "No match") : some(found.total, "memory", "memories")}</span>${iconButton(ui.grid ? "list" : "grid", ui.grid ? "Show a list" : "Show a grid", "grid")}${me.write ? act(ui.picked ? "Done" : "Select", "selecting") : ""}</span>`;
}
function listing() {
  const { list, search, more, pages } = found, n = ui.picked?.length ?? 0;
  const many = (label, action, least = 1) => act(label, action, { disabled: n < least });
  return html`<ul class="rows c-mem${ui.grid ? " grid" : ""}">${list.length ? list.map(item) : html`<li>${empty(search)}</li>`}</ul>
    ${more ? act("Show more", "more-results") : ""}
    ${pages > 1 ? html`<div class="pages">${act("Back", "page", { "data-v": -1, disabled: f.page < 2 })}<label>Page <input id="page" data-set="page" inputmode="numeric" value="${f.page}" aria-label="Page"> of ${num(pages)}</label>${act("Next", "page", { "data-v": 1, disabled: f.page >= pages })}${pick("per", [25, 50, 100].map((v) => [v, `${v} on a page`]), f.per, "Memories on a page")}</div>` : ""}
    ${ui.picked ? html`<div class="tray"><b>${n ? some(n, "memory", "memories") : "Select memories"}</b>${act(list.length && list.every((m) => ui.picked.includes(m.id)) ? "Select none" : "Select all", "select-all")}${f.state === "archived" ? many("Bring back", "many-restore") : many("Archive", "many-archive")}${many("Category", "many-category")}${many("Move", "many-move")}${many("Merge", "many-merge", 2)}${many("Delete", "many-delete")}</div>` : ""}`;
}
const view = () => html`<h1 class="vh">Memories</h1><label class="vh" for="q">Words in the memory</label><div class="find">${icon("search", 22)}<input id="q" type="search" autocomplete="off" enterkeyhint="search"></div><div class="ctl" id="ctl"></div><div id="list"></div>`;
/** The search field is not drawn again, so a person can type while the list changes. */
function drawn() {
  if (route.page !== "memories" || !$("list")) return;
  const q = $("q"), all = sources().reduce((n, s) => n + s.count, 0);
  if (q.value !== f.q && document.activeElement !== q) q.value = f.q;
  q.placeholder = all ? `Search ${some(all, "memory", "memories")}` : "Search";
  put($("ctl"), controls());
  put($("list"), listing());
}

// -- Projects ---------------------------------------------------------------------------------------

function projectList(words) {
  const list = projects().filter(([name]) => name.toLowerCase().includes(words.trim().toLowerCase()));
  return list.length ? bars(list.map(([name, n]) => [name, n, { "data-do": "project", "data-id": name }])) : html`<p class="small">No project has this name.</p>`;
}
export function openProjects() {
  sheet("Projects", html`<label class="vh" for="find">Name of the project</label>${input("find", { type: "search", placeholder: "Find a project" })}${route.page === "memories" && f.project ? act("Show all projects", "all-projects") : ""}<div id="plist">${projectList("")}</div>`);
}

const picked = () => { ui.picked = ui.picked ? null : []; document.body.classList.toggle("picking", !!ui.picked); };
/** The memories that are selected, with their data. */
export const selection = () => found.list.filter((m) => ui.picked?.includes(m.id));
export const selectNone = () => { ui.picked = []; };
const select = (id) => { ui.picked = ui.picked.includes(id) ? ui.picked.filter((x) => x !== id) : [...ui.picked, id]; drawn(); };

export const actions = {
  projects: openProjects,
  "all-projects": () => { $("sheet").close(); changed({ project: "" }); },
  clear: () => changed({ ...NONE, q: f.q, per: f.per, order: f.order }),
  grid() { ui.grid = !ui.grid; localStorage.setItem("memories-grid", ui.grid ? "1" : "0"); drawn(); },
  selecting() { picked(); drawn(); },
  select: (b) => select(Number(b.dataset.id)),
  "select-all"() {
    const all = found.list.map((m) => m.id);
    ui.picked = all.every((id) => ui.picked.includes(id)) ? [] : all;
    drawn();
  },
  page: (b) => { changed({ page: f.page + Number(b.dataset.v) }); scrollTo(0, 0); },
  async "more-results"() { ui.k = Math.min(100, ui.k + 25); await refresh(); },
};
export const sets = {
  state: (v) => changed({ state: v }), category: (v) => changed({ category: v }), tool: (v) => changed({ tool: v }), order: (v) => changed({ order: v }),
  per: (v) => { localStorage.setItem("memories-per", v); changed({ per: Number(v) }); },
  page: (v) => { changed({ page: Math.min(found.pages, Math.max(1, parseInt(v.replace(/\D/g, ""), 10) || 1)) }); scrollTo(0, 0); },
};
export const typed = {
  q: (el) => { if (el.value.trim() === f.q.trim()) { f.q = el.value; return; } changed({ q: el.value }); },
  find: (el) => put($("plist"), projectList(el.value)),
};

/** The address of the page chooses the filters. */
function enter(params) {
  const p = Object.fromEntries(params);
  Object.assign(f, NONE, { per: Number(localStorage.getItem("memories-per")) || NONE.per });
  for (const k of ["q", "state", "project", "category", "tool", "order"]) if (p[k]) f[k] = p[k];
  if (Number(p.page) > 1) f.page = Number(p.page);
  if (Number(p.per)) f.per = Number(p.per);
  ui.picked = null;
  ui.k = 25;
  if ($("q")) $("q").value = f.q;
}
/** Opens the page with a search, from another page. */
export const search = (q) => visit("memories", { q });

register("memories", { load, view, drawn, enter });
