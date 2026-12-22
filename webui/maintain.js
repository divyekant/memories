/* ==========================================================================
   Memories Web UI: Maintain. One question that needs a person, then the jobs
   that keep the store clean and safe.
   ========================================================================== */

import { each, maybe, me, patch, path, post, request } from "./api.js?v=9";
import { $, done, draw, form, needsYou, refresh, register, route, settles, shared, toast } from "./frame.js?v=9";
import { act, changed, fold, go, ins, lines, meta, projectOf, row, rows, toolOf, unit, tx } from "./parts.js?v=9";
import { merge } from "./memory.js?v=9";
import { who } from "./today.js?v=9";
import { ago, clock, dayName, diff, html, num, rich, some, time } from "./utils.js?v=9";

const DAY = 86400e3;
/** Two texts with a different number can be 0.98 alike, so a pair must be almost the same. */
const SAME = 0.99;
const ui = { at: null, dup: null, old: null };
let d = null;

async function load() {
  const [aside, stale, poor, backups] = await Promise.all([
    maybe("/memory/conflicts?deferred=true&limit=100"),
    me.admin ? maybe("/metrics/stale-memories") : null, me.admin ? maybe("/metrics/problem-queries") : null, me.admin ? maybe("/backups") : null,
  ]);
  const ids = (stale?.memories ?? []).map((s) => s.memory_id);
  const texts = ids.length ? await maybe(path("/memories", { ids: ids.slice(0, 500).join(","), limit: 500 })) : null;
  const of = new Map((texts?.memories ?? []).map((m) => [m.id, m]));
  d = { aside: pairs(aside), stale: (stale?.memories ?? []).filter((s) => of.get(s.memory_id) && !of.get(s.memory_id).archived).map((s) => ({ ...s, m: of.get(s.memory_id) })), poor: poor?.queries ?? [], backups: backups?.backups ?? null };
}

// -- Conflicts ---------------------------------------------------------------------------------

/** The conflicts with both texts. A person cannot decide about a text that the key cannot read. */
const pairs = (reply) => (reply?.conflicts ?? []).filter((c) => c.conflicting_memory?.text);
/** First the ones that only a person can settle. */
const open = () => pairs(shared.conflicts).sort((a, b) => needsYou(b) - needsYou(a));
const now = () => { const list = open(); return list.find((c) => c.id === ui.at) ?? list[0]; };

/** One side of a conflict. The words that the other side does not have are marked. */
function card(m, other) {
  const parts = diff(other.text, m.text), whole = parts.length === 1;
  return html`<button type="button" class="say" data-do="keep" data-id="${m.id}"><q>${parts.map((p) => ("same" in p ? rich(p.same) : whole ? rich(p.now) : p.now && html`${ins(p.now.trim())} `))}</q><span class="by">${projectOf(m.source)}, ${who({ source: m.source })}, ${time(m.created_at)}</span><span class="keep">Keep this one</span></button>`;
}
const WHY = { pinned_loser: "The older one is pinned", undated: "One of them has no date" };
function next(c) {
  const [a, b] = [c.source, c.conflicting_memory.source];
  if (a !== b) return `Two ${projectOf(a) !== projectOf(b) ? "projects" : "tools"} disagree, so the server cannot settle this.`;
  if (c.needs_review) return `${WHY[c.needs_review] ?? "The dates are not clear"}, so the server cannot settle this.`;
  if (settles() == null) return me.admin ? "This server settles no conflict by itself." : "";
  const days = Math.ceil(settles() - (Date.now() - new Date(c.created_at)) / DAY);
  return `If you do nothing, the server keeps the newer one ${days > 0 ? `in ${some(days, "day")}` : "in its next check"}.`;
}
function question(c, n, i) {
  const o = c.conflicting_memory;
  return html`<div class="open" id="conflicts"><div class="head"><h2>Which one is true?</h2><span>${i + 1} of ${num(n)}</span></div><div class="pair">${card(c, o)}${card(o, c)}</div><div class="bar">${me.write ? html`${act("Keep both", "keep-both")}${act("Merge them", "merge-pair")}${act("Decide later", "later")}` : ""}<span>${next(c)}</span></div></div>`;
}
function conflicts() {
  const list = open(), total = shared.conflicts?.total ?? list.length, need = list.filter(needsYou).length, days = settles();
  const line = (c, end) => row({ id: c.id, text: rich(c.text), note: c.conflicting_memory.text, cells: [projectOf(c.source), who(c), time(c.created_at)], end });
  return fold("all-conflicts", {
    name: "All conflicts", about: list.length > need && days != null ? `The server settles ${num(list.length - need)} of them after ${some(days, "day")}` : d.aside.length ? `${num(d.aside.length)} more wait, because you put them aside` : list.length ? "Two memories disagree in each one" : "No two memories disagree", value: num(total),
    body: () => html`${list.length ? rows("c-changed", list.map((c) => line(c, act("Decide", "decide", { "data-id": c.id })))) : ""}${total > list.length ? html`<p class="small under">These are ${num(list.length)} of ${num(total)}.</p>` : ""}
      ${d.aside.length ? html`<h3>You put these aside</h3>${rows("c-changed", d.aside.map((c) => line(c, me.write ? act("Decide now", "now", { "data-id": c.id }) : "")))}` : ""}${!list.length && !d.aside.length ? html`<p class="small">Your tools write a conflict when a new memory says the opposite of an old one.</p>` : ""}`,
  });
}

const set = (id, body) => patch(`/memory/${id}`, body);
const flag = (c, value) => set(c.id, { metadata_patch: { conflicts_with: value } });
let busy = false;
async function keep(id) {
  if (busy) return;
  busy = true;
  const c = now(), win = c.id === id ? c : c.conflicting_memory, lose = c.id === id ? c.conflicting_memory : c;
  document.querySelectorAll(".say").forEach((e) => e.classList.add(Number(e.dataset.id) === win.id ? "yes" : "no"));
  try {
    await Promise.all([(async () => { await set(lose.id, { archived: true }); await flag(c, null); })(), new Promise((ok) => setTimeout(ok, 500))]);
    await done("Settled. The other one is in the archive", async () => { await set(lose.id, { archived: false }); await flag(c, c.conflicts_with); });
  } finally {
    busy = false;
    document.querySelectorAll(".say").forEach((e) => e.classList.remove("yes", "no"));
  }
}

// -- The jobs ----------------------------------------------------------------------------------------

const stale = () => fold("stale", {
  name: "Never helps", about: d.stale.length ? "Your tools get it, but rate it not useful" : "Each memory that your tools rated has helped", value: num(d.stale.length),
  body: () => (d.stale.length ? rows("c-rate", d.stale.map(({ m, retrievals, not_useful: bad }) => row({ id: m.id, text: rich(m.text), note: `Returned ${some(retrievals, "time")}, rated not useful ${some(bad, "time")}`, cells: [projectOf(m.source)], end: act("Archive it", "stale", { "data-id": m.id }) }))) : html`<p class="small">A tool can rate an answer. A memory that gets only bad ratings comes here.</p>`),
});
const poor = () => fold("poor", {
  name: "Bad results", about: d.poor.length ? "Most ratings of these searches are bad" : "No search has many bad ratings", value: num(d.poor.length),
  body: () => (d.poor.length ? rows("c-rate", d.poor.map((q) => html`<li class="row"><button type="button" class="t" data-do="search" data-v="${q.query}">${tx(q.query)}</button>${meta([`${num(q.not_useful)} of ${num(q.total)} bad`])}<span class="end">${act("Search again", "search", { "data-v": q.query })}</span></li>`)) : html`<p class="small">A search comes here when most of its ratings are not useful.</p>`),
});

const wait = html`<div class="wait small-wait" role="status" aria-label="Loading"><i></i><i></i></div>`;
const duplicates = () => fold("dup", {
  name: "Duplicates", about: ui.dup?.n === 0 ? "No duplicates" : "Two memories that say the same thing", value: ui.dup?.n != null ? num(ui.dup.n) : "",
  body() {
    if (!ui.dup || ui.dup.busy) return html`${wait}<p class="small">The server compares all memories. For 100,000 memories this takes about 10 seconds.</p>`;
    if (!ui.dup.n) return html`<p class="small">No two active memories of one source say the same thing.</p>`;
    return html`${rows("c-pairs", ui.dup.pairs.map((p) => row({ id: p.id_b, ...(p.text_a.trim() === p.text_b.trim() ? { text: rich(p.text_a), note: "The same text, two times" } : { text: changed(p.text_b, p.text_a) }), cells: [projectOf(p.source)] })))}<div class="bar">${go(`Archive ${some(ui.dup.n, "duplicate")}`, "dup")}<span>${ui.dup.found > ui.dup.pairs.length ? `These are ${ui.dup.pairs.length} of the ${num(ui.dup.found)} pairs. ` : ""}The first memory of each pair stays.</span></div>`;
  },
});
const old = () => fold("old", {
  name: "Old memories", about: ui.old?.n === 0 ? "No old memories" : "Details that no tool used for a long time", value: ui.old?.n != null ? num(ui.old.n) : "",
  body() {
    if (!ui.old || ui.old.busy) return html`${wait}<p class="small">The server looks at the use of each memory.</p>`;
    if (!ui.old.n) return html`<p class="small">Your tools used each detail that is older than 60 days.</p>`;
    return html`${rows("c-pairs", ui.old.list.map((m) => row({ id: m.id, text: rich(m.text), cells: [html`${projectOf(m.source)}<br>${time(m.created_at)}`] })))}<div class="bar">${go(`Archive ${num(ui.old.n)}`, "old")}<span>${ui.old.n > ui.old.list.length ? `These are ${ui.old.list.length} of them. ` : ""}You can bring each one back.</span></div>`;
  },
});
/** The two long scans run when their line opens. */
export async function opened(name) {
  if (name !== "dup" && name !== "old") return;
  if (ui[name]) return;
  ui[name] = { busy: true };
  draw();
  try {
    if (name === "dup") {
      const r = await post("/memory/deduplicate", { threshold: SAME, dry_run: true, archive: true });
      ui.dup = { n: r.would_remove ?? 0, found: r.duplicate_pairs, pairs: r.pairs ?? [] };
    } else {
      const r = await post("/maintenance/prune?dry_run=true&sample=6");
      const list = r.sample?.length ? (await maybe(path("/memories", { ids: r.sample.join(","), limit: 500 })))?.memories ?? [] : [];
      ui.old = { n: r.candidates, list };
    }
  } catch (e) {
    ui[name] = null;
    toast(e.message);
  }
  if (route.page === "maintain") draw();
}
/** Archives many memories. Undo uses the history, if it has each one of them. */
async function clean(name, run, count) {
  const since = new Date(Date.now() - 1000).toISOString(), n = count(await run());
  const r = await maybe(path("/changes", { since, kind: "archived", limit: 500 })), list = (r?.changes ?? []).filter((c) => c.can_undo && c.reason === { dup: "duplicate", old: "prune" }[name]);
  const all = list.reduce((s, c) => s + c.memory_ids.length, 0) >= n && n > 0;
  ui[name] = { n: 0, found: 0, pairs: [], list: [] };
  await done(`${some(n, "memory", "memories")} archived`, all ? async () => { await each(list, (c) => post(`/changes/${c.id}/undo`, { keep: "old" })); ui[name] = null; opened(name); } : null);
}

const exact = (s) => (Date.now() - s * 1000 < 2 * DAY ? `${dayName(s * 1000)} at ${clock(s * 1000)}` : `${dayName(s * 1000)}, ${clock(s * 1000)}`);
function backup() {
  const list = d.backups ?? [], last = list[0];
  const by = (name) => ({ manual: "By hand", pre_restore: "Before a restore", pre_delete: "Before a delete", auto: "By itself" }[name.replace(/_\d{8}_\d{6}$/, "")] ?? name.replace(/_\d{8}_\d{6}$/, "").replace(/_/g, " "));
  return fold("backup", {
    name: "Backup", about: last ? `The server keeps ${shared.jobs ? `the newest ${num(shared.jobs.max_backups)}` : num(list.length)}` : "The server has no backup", value: last ? time(last.created * 1000, ago) : "None",
    body: () => html`<div class="bar">${go("Back up now", "backup")}${act("Export all memories", "export")}</div>${list.length ? html`<h3>Go back to a backup</h3>${lines(list.map((b) => html`<span>${exact(b.created)}<small>${by(b.name)}</small></span>${act("Restore", "restore-backup", { "data-v": b.name })}`))}` : ""}`,
  });
}
async function exportAll() {
  toast("The server writes the file");
  const file = await (await request("/export")).text(), n = Math.max(file.trim().split("\n").length - 1, 0); // the first line is the header
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([file], { type: "application/x-ndjson" }));
  a.download = `memories-export-${new Date().toISOString().slice(0, 10)}.ndjson`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  toast(`Exported ${some(n, "memory", "memories")}`);
}

// -- The page --------------------------------------------------------------------------------------------

function view() {
  const list = open(), need = list.filter(needsYou).length, c = now();
  return html`<h1>${need ? html`<em>${some(need, "conflict")} ${need === 1 ? "needs" : "need"} you.</em> The rest can wait.` : html`<em>Nothing needs you now.</em>`}</h1>
    ${c ? question(c, list.length, list.indexOf(c)) : ""}${conflicts()}
    ${me.admin ? html`${stale()}${poor()}${duplicates()}${old()}${backup()}` : html`<p class="small under">A key with the role Admin can also clean up the store and make a backup.</p>`}`;
}

export const actions = {
  keep: (b) => (me.write ? keep(Number(b.dataset.id)) : null),
  async "keep-both"() { const c = now(); await flag(c, null); await done("Your tools use both", () => flag(c, c.conflicts_with)); },
  "merge-pair"() { const c = now(); merge([c, c.conflicting_memory], () => flag(c, null)); },
  async later() { const c = now(), to = (v) => set(c.id, { metadata_patch: { deferred: v } }); await to(true); await done("It waits in All conflicts", () => to(null)); },
  async now(b) { const id = Number(b.dataset.id); await set(id, { metadata_patch: { deferred: null } }); ui.at = id; await refresh(true); $("conflicts")?.scrollIntoView({ block: "center" }); },
  decide(b) { ui.at = Number(b.dataset.id); draw(); $("conflicts").scrollIntoView({ block: "center" }); },
  async stale(b) { const id = Number(b.dataset.id); await set(id, { archived: true }); await done("Archived", () => set(id, { archived: false })); },
  dup: () => clean("dup", () => post("/memory/deduplicate", { threshold: SAME, dry_run: false, archive: true }), (r) => r.archived ?? 0),
  old: () => clean("old", () => post("/maintenance/prune?dry_run=false"), (r) => r.pruned),
  async backup() { await post("/backup?prefix=manual"); await done("Backup made"); },
  export: exportAll,
  "restore-backup"(b) {
    const name = b.dataset.v, x = d.backups.find((y) => y.name === name), at = exact(x.created);
    form("Restore this backup?", html`<p>All memories go back to their state from ${at}. The store loses the newer memories.</p><p>The server makes a backup first, so you can come back to the state of now. The history and the access keys do not change.</p>`, "Restore it", async () => {
      await post("/restore", { backup_name: name });
      ui.dup = ui.old = null;
      await done(`Restored from ${at}`);
    });
  },
};

register("maintain", { load, view, enter() { ui.at = null; } });
