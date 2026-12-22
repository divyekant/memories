/* ==========================================================================
   Memories Web UI: one memory in the side panel, and the forms that add,
   move, merge, link and delete memories.
   ========================================================================== */

import { each, get, maybe, me, patch, path, post, remove } from "./api.js?v=9";
import { $, done, form, isOpen, need, resheet, route, say, shared, sheet, toast, value, visit } from "./frame.js?v=9";
import { act, categories, changed, del, field, go, hits, input, lines, part, projectOf, seg, select, toolName, toolOf, tx } from "./parts.js?v=9";
import { bars } from "./charts.js?v=9";
import { put } from "./morph.js?v=9";
import * as memories from "./memories.js?v=9";
import { keepAnswer, putBack, question, who } from "./today.js?v=9";
import { ago, attrs, html, num, rich, some, time } from "./utils.js?v=9";

const RELATIONS = { related_to: "Related to", reinforces: "Reinforces", supersedes: "Supersedes", blocked_by: "Blocked by", caused_by: "Caused by" };
const relation = (type) => RELATIONS[type] ?? type;
const count = (n) => some(n, "memory", "memories");

// -- Where a memory is: the tool and the project -------------------------------------------

const can = (source) => !me.prefixes || me.prefixes.some((p) => source === p || source.startsWith(p.endsWith("/") ? p : `${p}/`));
const toolIds = () => new Set((shared.sources?.sources ?? []).map((s) => toolOf(s.name)).concat("claude-code", "codex", "cursor", "learning", "wip"));
/** A person writes a project, or a full source such as "codex/storefront". */
function sourceOf(text, tool) {
  const t = text.trim().replace(/^\/+|\/+$/g, "");
  return t.includes("/") && toolIds().has(toolOf(t)) ? t : `${tool}/${t}`;
}
/** All tools read "learning/<project>". A key with a scope can write only in its sources. */
function newSource(text) {
  const all = ["learning", "claude-code", "codex", ...(me.prefixes ?? []).map(toolOf)].map((tool) => sourceOf(text, tool));
  return all.find(can) ?? all[0];
}
const names = () => html`<datalist id="names">${memories.projects().slice(0, 300).map(([n]) => html`<option value="${n}"></option>`)}</datalist>`;
const LAST = "memories-last-project";
const usual = () => (route.page === "memories" && memories.filters.project) || localStorage.getItem(LAST) || (me.prefixes ? projectOf(me.prefixes[0]) : memories.projects()[0]?.[0]) || "";
const where = (text) => (text.trim() ? `The server keeps it in ${newSource(text)}.${newSource(text).startsWith("learning/") ? " All your tools read it." : ""}` : "");
const projectField = (text) => html`${field("project", "Project", input("project", { list: "names", value: text }))}${names()}<p class="small where" id="where">${where(text)}</p>`;
const categoryField = (v = "decision") => field("category", "Category", select("category", categories(v), v));

// -- One memory ---------------------------------------------------------------------------------

let on = null; // the memory in the panel, with its data
export const current = () => on?.m;
const text = () => on.m.text ?? "";
export const unsaved = () => !!$("edit") && $("edit").value.trim() !== text().trim();

export async function openMemory(id) {
  on = { id, m: memories.result(id), query: memories.searching(), why: null };
  on.n = sheet("Memory", on.m ? panel() : html`<div class="wait" role="status" aria-label="Loading"><i></i><i></i><i></i></div>`, read);
  if (on.m) redraw();
  await read();
}
async function read() {
  const o = on, { id } = o;
  let m;
  try {
    m = await get(`/memory/${id}`);
  } catch (e) {
    if (isOpen(o.n)) resheet("Memory", html`<p>${e.status === 404 ? "This memory is deleted." : `${e.message}.`}</p>`);
    return;
  }
  o.m = { ...o.m, ...m, archived: !!m.archived, pinned: !!m.pinned };
  if (isOpen(o.n)) redraw();
  const [changes, questions, links, ratings, audit] = await Promise.all([
    maybe(path("/changes", { memory_id: id, limit: 100 })), me.admin ? maybe(path("/questions", { memory_id: id, limit: 5 })) : null,
    maybe(`/memory/${id}/links?include_incoming=true`), maybe(path("/search/feedback/history", { memory_id: id, limit: 20 })),
    me.admin ? maybe(`/audit?resource_id=${id}&limit=50`) : null,
  ]);
  const others = (links?.links ?? []).map((l) => (l.from_id === id ? l.to_id : l.from_id));
  const list = others.length ? await maybe(path("/memories", { ids: others.join(","), limit: 500 })) : null;
  Object.assign(o, { changes: changes?.changes ?? [], questions, links: links?.links ?? [], ratings: ratings?.entries ?? [], audit: audit?.entries ?? [], others: new Map((list?.memories ?? []).map((x) => [x.id, x])) });
  if (isOpen(o.n)) redraw();
  if (o.query && !o.why && me.admin && memories.result(id)) {
    const { explain } = await post("/search/explain", { query: o.query, k: 100, hybrid: true, include_archived: true }).catch(() => ({}));
    if (explain) o.why = explain;
    if (isOpen(o.n)) redraw();
  }
}
/** Draws the panel again. A text that is not saved stays. */
function redraw() {
  resheet(on.m.archived ? "Your tools do not use this" : "Your tools use this", panel());
  if ($("edit")) edited();
}

const certain = (v) => html`${Math.round(v * 100)}%<span class="meter"><b style="width:${Math.round(v * 100)}%"></b></span><small>It falls with time. A use restores it.</small>`;
const learnedBy = (m) => {
  const c = on.changes?.find((x) => x.kind === "added"), client = c?.client || toolOf(m.source);
  return client === "web-ui" ? "You wrote it" : `By ${toolName(client)}`;
};
/** The last change of the text, if it is in use. */
const before = () => {
  const c = on.changes?.find((x) => ["replaced", "edited"].includes(x.kind) && x.memory_ids[0] === on.id);
  return c?.old_text && !c.undone_at ? c : null;
};

function panel() {
  const { m } = on, off = m.archived, w = me.write, x = before(), project = projectOf(m.source), category = m.category ?? "detail";
  return html`<label class="vh" for="edit">Text of the memory</label><textarea id="edit" class="hero" rows="1" ${attrs({ readonly: off || !w })}>${m.text}</textarea>
    <div class="bar" id="dirty" hidden>${go("Save", "save")}${act("Cancel", "revert")}</div>
    ${w ? html`<div class="bar" id="clean">${off ? act("Bring it back", "restore") : html`${act("Edit", "edit")}${act(m.pinned ? "Unpin" : "Pin", "pin")}${act("Archive", "archive")}`}${act("Delete", "ask-delete", { bad: true })}</div>` : ""}
    <dl>${w ? html`<div class="f"><dt><label for="src">Project</label></dt><dd><input id="src" data-set="src" list="names" autocomplete="off" value="${project}">${names()}</dd></div>
    <div class="f"><dt><label for="kind">Category</label></dt><dd><select id="kind" data-set="kind">${categories(category).map(([c]) => html`<option${attrs({ selected: c === category })}>${c}</option>`)}</select></dd></div>`
    : html`<div><dt>Project</dt><dd>${project}</dd></div><div><dt>Category</dt><dd>${category}</dd></div>`}
    <div><dt>Learned</dt><dd>${learnedBy(m)}, ${time(m.created_at, ago)}</dd></div>
    ${m.confidence != null ? html`<div><dt>Certain</dt><dd>${certain(m.confidence)}</dd></div>` : ""}
    ${x ? html`<div><dt>Before</dt><dd>${rich(x.old_text)}${x.can_undo && w ? html`<span class="bar">${act("Put it back", "back", { "data-id": x.id })}${x.kind === "replaced" ? act("Keep both", "back-both", { "data-id": x.id }) : ""}</span>` : ""}</dd></div>` : ""}</dl>
    ${why()}${on.links ? html`${used()}${linked()}${history()}` : ""}${all()}`;
}

function why() {
  const r = on.query && memories.result(on.id);
  if (!r) return "";
  const score = (list) => list?.find((c) => c.id === on.id)?.score, top = on.why?.bm25_candidates?.[0]?.score;
  const meaning = score(on.why?.vector_candidates), words = score(on.why?.bm25_candidates), all = r.relative_score ?? 0;
  const list = [meaning != null && ["Meaning", 100 * meaning], words != null && top && ["Keywords", (100 * words) / top], r.confidence != null && ["Certain", 100 * r.confidence], ["Together", 100 * all]].filter(Boolean);
  return part("why", `Why it matched: ${Math.round(100 * all)}%`, true, html`${bars(list, (v) => `${Math.round(v)}%`)}${r.match_type?.includes("graph") ? html`<p class="small">${r.match_type === "graph" ? "Only a link to another result found it." : "A link to another result helped."}</p>` : ""}
    ${me.write ? html`<div class="bar">${act("This result helps", "rate", { "data-v": "useful" })}${act("It does not help", "rate", { "data-v": "not_useful" })}</div>` : ""}`);
}
function used() {
  const { questions: q, ratings } = on, n = q?.total ?? 0;
  if (!q && !ratings.length) return "";
  const list = [
    ...(q?.questions ?? []).map((x) => html`<button type="button" class="other" data-do="search" data-v="${x.query}"><span class="tx">${x.query}</span><small>${[toolName(x.client) || "Not known", x.project].filter(Boolean).join(", ")}, ${time(x.ts, ago)}</small></button>`),
    ...ratings.map((r) => html`<span>${r.signal === "useful" ? "Useful" : "Not useful"} for “${r.query}”</span>${me.admin ? act("Take it back", "unrate", { "data-id": r.id }) : ""}`),
  ];
  const days = q?.days ? `the last ${some(q.days, "day")}` : "the history";
  return part("uses", n ? `${some(n, "use")} in ${days}` : `No use in ${days}`, !!list.length, html`${list.length ? lines(list) : html`<p class="small">No tool got this memory as an answer.</p>`}${n > (q?.questions.length ?? 0) ? html`<p class="small">These are the newest ${q.questions.length}.</p>` : ""}`);
}
function linked() {
  const list = on.links.map((l, i) => {
    const out = l.from_id === on.id, id = out ? l.to_id : l.from_id, m = on.others.get(id), say = out ? relation(l.type) : `${relation(l.type)}, from the other one`;
    return html`${m ? html`<button type="button" class="other" data-do="open" data-id="${id}"><small>${say}</small><span class="tx">${m.archived ? del(m.text) : rich(m.text)}</span></button>` : html`<span class="other"><small>${say}</small>Memory ${id} is not available</span>`}${me.write ? act("Remove", "unlink", { "data-v": i, "aria-label": "Remove the link" }) : ""}`;
  });
  return part("links", list.length ? some(list.length, "link") : "No links", !!list.length, html`${list.length ? lines(list) : ""}${me.write ? act("Add a link", "link") : ""}`);
}

const SAID = {
  added: "Added", archived: "Archived", restored: "Brought back", pinned: "Pinned", unpinned: "Unpinned", deleted: "Deleted", redone: "Changed again",
  "memory.linked": "Linked to another memory", "memory.unlinked": "A link was removed", "memory.link_removed": "A link was removed", "memory.supersede": "It replaced a memory",
};
const COVERED = /^memory\.(created|added|updated|archived|unarchived|restored|pinned|unpinned|deleted|merged|change_\w+)$/;
function history() {
  const events = on.changes.map((c) => {
    const old = c.old_ids.includes(on.id);
    const say = c.kind === "replaced" ? (old ? "Another memory replaced it" : "It replaced an older memory") : c.kind === "edited" ? html`Corrected: ${changed(c.old_text, c.new_text)}`
      : c.kind === "moved" ? `Moved from ${c.old_value} to ${c.new_value}` : c.kind === "category" ? `Category: ${c.new_value ?? "none"}` : SAID[c.kind] ?? c.kind;
    return [c.ts, html`${say}<small>${who(c)}${c.undone_at ? ", taken back later" : ""}</small>`];
  });
  for (const e of on.audit) if (!COVERED.test(e.action)) events.push([e.ts, html`${SAID[e.action] ?? e.action.replace(/^memory\./, "").replace(/[._]/g, " ")}${e.key_name ? html`<small>With the key ${e.key_name}</small>` : ""}`]);
  events.sort((a, b) => new Date(b[0]) - new Date(a[0]));
  return part("history", "History", false, events.length ? html`<ul class="hist">${events.map(([ts, say]) => html`<li>${time(ts)}<span>${say}</span></li>`)}</ul>` : html`<p class="small">The server keeps no history of this memory.</p>`);
}
/** Each field that the server has, for a person who wants to inspect it. */
const FIELDS = { id: "ID", source: "Source", created_at: "Learned", updated_at: "Changed", last_reinforced_at: "Last used", document_at: "Date in the text", confidence: null, text: null, category: null, links: null, timestamp: null, archived: null, pinned: null, previous_text: null, uses: null, last_used: null };
function all() {
  const list = Object.entries(on.m).filter(([k, v]) => v != null && v !== "" && FIELDS[k] !== null && !/^(rrf|base_rrf|relative|graph|match|similarity|score)/.test(k));
  list.sort(([a], [b]) => (Object.keys(FIELDS).indexOf(a) + 1 || 99) - (Object.keys(FIELDS).indexOf(b) + 1 || 99));
  return part("fields", "All fields", false, html`<dl>${list.map(([k, v]) => html`<div><dt>${FIELDS[k] ?? k.replace(/_/g, " ")}</dt><dd>${/_at$/.test(k) ? new Date(v).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : typeof v === "object" ? JSON.stringify(v) : String(v)}</dd></div>`)}</dl>`);
}

// -- Correct one memory ----------------------------------------------------------------------------------

const set = (id, body) => patch(`/memory/${id}`, body);
/** Changes a field of the open memory. The panel stays open, and Undo sets the old value. */
async function change(body, inverse, message, close = false) {
  const { id } = on;
  await set(id, body);
  await done(message, () => set(id, inverse), { close });
}
export function edited() {
  const dirty = unsaved();
  $("dirty").hidden = !dirty;
  if ($("clean")) $("clean").hidden = dirty;
}

async function rate(signal) {
  const { id, query } = on;
  await post("/search/feedback", { memory_id: id, query, signal });
  const mine = async () => (await get(path("/search/feedback/history", { memory_id: id, limit: 1 }))).entries[0];
  await done("Rating saved", me.admin ? async () => { const r = await mine(); if (r) await remove(`/search/feedback/${r.id}`); } : null, { close: false });
}
export async function unrate(id, again) {
  await remove(`/search/feedback/${id}`);
  await done("Rating removed", again ? () => post("/search/feedback", again) : null, { close: false });
}

function askDelete() {
  const { id, m } = on;
  form("Delete this memory?", html`<p class="quote">${m.text}</p><p>You cannot undo this. The text goes away from the history too. If you only want your tools to stop using it, archive it.</p>${m.pinned ? html`<p class="small">This memory is pinned.</p>` : ""}`, "Delete it", async () => {
    await remove(path(`/memory/${id}`, { purge: true, force: m.pinned }));
    await done("Deleted");
  });
}

let linkFrom = 0, linkTimer = 0;
function linkForm() {
  linkFrom = on.id;
  sheet("Link a memory", html`<p class="quote">${text()}</p>${field("rel", "This one is", select("rel", Object.entries(RELATIONS), "related_to"))}${field("other", "The other", input("other", { type: "search", placeholder: "Words in the other memory" }))}<ul id="others" class="lines"></ul><div class="bar">${act("Cancel", "open", { "data-id": on.id })}</div>`);
  $("other").focus();
}
function findOthers(words) {
  clearTimeout(linkTimer);
  linkTimer = setTimeout(async () => {
    const query = words.trim();
    const id = /^#?(\d+)$/.exec(query)?.[1];
    const found = !query ? [] : id ? [await get(`/memory/${id}`).catch(() => null)].filter(Boolean) : (await post("/search", { query, k: 6, hybrid: true }).catch(() => ({ results: [] }))).results;
    if (!$("others") || value("other") !== query) return;
    const list = found.filter((m) => m.id !== linkFrom).slice(0, 5);
    put($("others"), list.length || !query ? html`${list.map((m) => html`<li><button type="button" class="other" data-do="link-to" data-id="${m.id}">${tx(hits(m.text, query), projectOf(m.source))}</button></li>`)}` : html`<li><span class="soft">No memory has these words.</span></li>`);
  }, 250);
}

// -- Add ---------------------------------------------------------------------------------------------------

let answer = null, draft = null;
function addForm(mode, given = {}) {
  const ways = answer ? "" : seg("add", [["one", "Write one"], ["talk", "From a conversation"]], mode, "Way to add");
  const project = given.project ?? answer?.project ?? usual();
  if (mode === "talk") {
    form("Add memories", html`${ways}<label class="vh" for="talk">Conversation</label><textarea id="talk" class="plain" placeholder="Paste a conversation">${given.text ?? ""}</textarea>${projectField(project)}${field("depth", "Depth", select("depth", [["stop", "Standard"], ["pre_compact", "Thorough"]], "stop"))}<label class="check"><input type="checkbox" id="first" checked><span>Show me the changes before the server saves them</span></label>`, "Find the facts", readTalk);
    $("talk").focus();
  } else {
    form(answer ? answer.query : "Add memories", html`${ways}<label class="vh" for="new">New memory</label><textarea id="new" placeholder="One fact, decision or lesson">${given.text ?? ""}</textarea>${projectField(project)}${categoryField()}`, answer ? "Tell them" : "Add it", addOne);
    $("new").focus();
  }
}
const target = () => { const p = need("project", "Name a project."), source = newSource(p); localStorage.setItem(LAST, p); return source; };
async function addOne() {
  const words = need("new", "Write the memory."), source = target(), q = answer;
  const r = await post("/memory/add", { text: words, source, metadata: { category: value("category") }, deduplicate: true });
  if (r.id == null && r.blocked_by != null) {
    if (!q) return say(html`Your tools know this already. ${act("Open the memory", "open", { "data-id": r.blocked_by })}`);
    keepAnswer(q.id, r.blocked_by);
    return done("Your tools know this already");
  }
  if (q) keepAnswer(q.id, r.id);
  await done("Your tools know it now", () => remove(`/memory/${r.id}`));
}

const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function readTalk() {
  const messages = need("talk", "Paste a conversation."), source = target(), dry_run = $("first").checked, project = value("project");
  say("The server reads the conversation. This can take a minute.");
  const { job_id: job } = await post("/memory/extract", { messages, source, context: value("depth"), dry_run });
  if (!job) throw new Error("The server did not start the work.");
  for (const end = Date.now() + 120_000; ;) {
    const j = await get(`/memory/extract/${job}`);
    if (j.status === "failed") throw new Error(`The server did not read it: ${j.error ?? "no reason given"}`);
    if (j.status === "completed") {
      const r = j.result ?? {};
      if (!dry_run) return done(`${num(r.stored_count ?? 0)} added, ${num(r.updated_count ?? 0)} updated`);
      draft = { source, project, messages, list: (r.actions ?? []).map((a) => ({ a, yes: a.action !== "NOOP" })), old: new Map() };
      const ids = draft.list.map(({ a }) => a.old_id).filter((id) => id != null);
      if (ids.length) for (const m of (await maybe(path("/memories", { ids: ids.join(","), limit: 500 })))?.memories ?? []) draft.old.set(m.id, m);
      return review();
    }
    if (Date.now() > end) throw new Error("The server did not finish in 2 minutes. Look at Monitor, Learning.");
    await pause(800);
  }
}
const DRAFTS = { ADD: "New", UPDATE: "Corrects a memory", DELETE: "Removes a memory", CONFLICT: "Another memory disagrees", NOOP: "Known already" };
function review() {
  const { list, old } = draft, n = list.filter((d) => d.yes).length;
  if (!list.length) return sheet("The server found nothing to keep", html`<p>This conversation has no fact, decision or lesson that your tools need.</p><div class="bar">${act("Change the conversation", "talk-again")}${act("Close", "close")}</div>`);
  const item = ({ a, yes }, i) => {
    const now = a.new_text ?? a.fact?.text ?? a.text ?? "", was = old.get(a.old_id)?.text;
    const body = a.action === "DELETE" ? del(was ?? `Memory ${a.old_id}`) : a.action === "UPDATE" && was ? changed(was, now) : rich(now);
    return html`<li class="draft"><p>${body}</p>${a.action === "CONFLICT" && was ? html`<p class="small">Now: ${was}</p>` : ""}<div><small>${DRAFTS[a.action] ?? a.action}${a.fact?.category ? `, ${a.fact.category}` : ""}</small>${a.action === "NOOP" ? (a.existing_id != null ? act("Open the memory", "open", { "data-id": a.existing_id }) : "") : act(yes ? "Do not save this" : "Save this too", "approve", { "data-v": i, "aria-pressed": String(yes) })}</div></li>`;
  };
  form(`The server found ${some(list.length, "fact")}`, html`<ul>${list.map(item)}</ul><div class="bar">${act("Approve all", "approve-all")}${act("Reject all", "reject-all")}</div>`, n ? `Save ${n}` : "Save nothing", commit);
}
async function commit() {
  const { list, source } = draft, n = list.filter((d) => d.yes).length;
  if (!n) return done("Nothing saved");
  const r = await post("/memory/extract/commit", { actions: list.map(({ a, yes }) => ({ ...a, approved: yes })), source });
  await done(`${num((r.stored_count ?? 0) + (r.updated_count ?? 0) || n)} saved`);
}

// -- Many memories at one time --------------------------------------------------------------------------------

const quotes = (list) => html`<ul class="quotes">${list.slice(0, 4).map((m) => html`<li>${rich(m.text)}</li>`)}</ul>${list.length > 4 ? html`<p class="small">and ${num(list.length - 4)} more</p>` : ""}`;
/** Changes each memory of the list. Undo gives each one its old value. */
async function many(list, body, inverse, message) {
  await each(list, (m) => set(m.id, body(m)));
  memories.selectNone();
  await done(message, () => each(list, (m) => set(m.id, inverse(m))));
}
async function archiveMany(archived) {
  const list = memories.selection(), ids = list.map((m) => m.id);
  const to = (v) => (v ? post("/memory/archive-batch", { ids }) : each(ids, (id) => set(id, { archived: false })));
  await to(archived);
  memories.selectNone();
  await done(archived ? `${count(ids.length)} archived` : `${count(ids.length)} back`, () => to(!archived));
}
/** `then`: work after the merge, for example the end of a conflict. */
export function merge(list, then = null) {
  form("Merge into one memory", html`${quotes(list)}<label class="vh" for="new">New text</label><textarea id="new">${list.map((m) => m.text).join("\n")}</textarea>${field("project", "Project", input("project", { list: "names", value: projectOf(list[0].source) }))}${names()}<p class="small">The old ones go to the archive.</p>`, "Merge them", async () => {
    const merged_text = need("new", "Write the new text."), source = sourceOf(need("project", "Name a project."), toolOf(list[0].source));
    const r = await post("/memory/merge", { ids: list.map((m) => m.id), merged_text, source });
    await then?.();
    memories.selectNone();
    await done("Merged", async () => {
      await each(list, (m) => set(m.id, { archived: false }));
      await set(r.id, { archived: true });
    });
  });
}

export const actions = {
  open: (b) => openMemory(Number(b.dataset.id)),
  search: (b) => { $("sheet").close(); visit("memories", { q: b.dataset.v }); },
  edit() { const t = $("edit"); t.focus(); t.setSelectionRange(t.value.length, t.value.length); },
  revert() { $("edit").value = on.m.text; edited(); },
  save() {
    const now = need("edit", "A memory needs a text."), was = on.m.text;
    return change({ text: now }, { text: was }, "Corrected");
  },
  pin: () => change({ pinned: !on.m.pinned }, { pinned: on.m.pinned }, on.m.pinned ? "Unpinned" : "Pinned"),
  archive: () => change({ archived: true }, { archived: false }, "Archived", true),
  restore: () => change({ archived: false }, { archived: true }, "It is back"),
  "ask-delete": askDelete,
  back: (b) => putBack(b.dataset.id, { text: "The old one is back" }),
  "back-both": (b) => putBack(b.dataset.id, { keep: "both", text: "Your tools use both", close: false }),
  rate: (b) => rate(b.dataset.v),
  unrate: (b) => { const r = on.ratings.find((x) => x.id === Number(b.dataset.id)); return unrate(r.id, { memory_id: r.memory_id, query: r.query, signal: r.signal }); },
  async unlink(b) {
    const l = on.links[b.dataset.v];
    await remove(path(`/memory/${l.from_id}/link/${l.to_id}`, { type: l.type }));
    await done("Link removed", () => post(`/memory/${l.from_id}/link`, { to_id: l.to_id, type: l.type }), { close: false });
  },
  link: linkForm,
  async "link-to"(b) {
    const id = linkFrom, to = Number(b.dataset.id), type = value("rel");
    await post(`/memory/${id}/link`, { to_id: to, type });
    openMemory(id);
    toast("Linked", () => remove(path(`/memory/${id}/link/${to}`, { type })));
  },
  add: (b) => { const text = value("new") || value("talk"), project = $("project")?.value; if (!b.dataset.v) answer = null; addForm(b.dataset.v ?? "one", { text, project }); },
  answer: (b) => { answer = question(b.dataset.id); addForm("one"); },
  approve: (b) => { const d = draft.list[b.dataset.v]; d.yes = !d.yes; review(); },
  "approve-all": () => { for (const d of draft.list) d.yes = d.a.action !== "NOOP"; review(); },
  "reject-all": () => { for (const d of draft.list) d.yes = false; review(); },
  "talk-again": () => addForm("talk", { text: draft.messages, project: draft.project }),
  "many-archive": () => archiveMany(true),
  "many-restore": () => archiveMany(false),
  "many-category"() {
    const list = memories.selection();
    form(`Category of ${count(list.length)}`, html`${quotes(list)}${categoryField()}`, "Change the category", () => {
      const category = value("category");
      return many(list, () => ({ metadata_patch: { category } }), (m) => ({ metadata_patch: { category: m.category ?? null } }), `Category: ${category}`);
    });
  },
  "many-move"() {
    const list = memories.selection();
    form(`Move ${count(list.length)}`, html`${quotes(list)}${field("project", "Project", input("project", { list: "names" }))}${names()}<p class="small">You can also write a tool and a project, for example codex/storefront.</p>`, "Move them", () => {
      const p = need("project", "Name a project.");
      return many(list, (m) => ({ source: sourceOf(p, toolOf(m.source)) }), (m) => ({ source: m.source }), `Moved to ${p}`);
    });
  },
  "many-merge": () => merge(memories.selection()),
  "many-delete"() {
    const list = memories.selection(), pinned = list.filter((m) => m.pinned).length;
    form(`Delete ${count(list.length)}?`, html`${quotes(list)}<p>You cannot undo this. If you only want your tools to stop using them, archive them.</p>${list.length > 10 ? html`<p class="small">The server makes a backup first.</p>` : ""}${pinned ? html`<p class="small">${pinned === 1 ? "One of them is pinned and stays." : `${pinned} of them are pinned and stay.`}</p>` : ""}`, "Delete them", async () => {
      const r = await post("/memory/delete-batch", { ids: list.map((m) => m.id), purge: true });
      memories.selectNone();
      await done(`${count(r.deleted_count ?? list.length)} deleted`);
    });
  },
};
export const sets = {
  src(v) {
    const { m } = on, source = v.trim() && sourceOf(v, toolOf(m.source));
    if (!source || source === m.source) { $("src").value = projectOf(m.source); return null; }
    return change({ source }, { source: m.source }, `Moved to ${projectOf(source)}`);
  },
  kind: (v) => change({ metadata_patch: { category: v } }, { metadata_patch: { category: on.m.category ?? null } }, `Category: ${v}`),
};
export const typed = { edit: edited, other: (el) => findOthers(el.value), project: (el) => { if ($("where")) $("where").textContent = where(el.value); } };
