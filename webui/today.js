/* ==========================================================================
   Memories Web UI: Today. One sentence says what happened since yesterday.
   The parts of the sentence choose the list below it.
   ========================================================================== */

import { get, maybe, me, path, post } from "./api.js?v=9";
import { $, done, draw, needsYou, refresh, register, shared, toast, visit } from "./frame.js?v=9";
import { act, ask, changed, del, go, icon, meta, none, opened as lines, projectOf, row, rows, toolName, toolOf, tx } from "./parts.js?v=9";
import { ago, attrs, html, midnight, num, rich, some, time } from "./utils.js?v=9";

const CHANGED = "replaced,edited,moved,category", REMOVED = "archived,deleted";
const FEW = { changed: 7, removed: 7, asked: 6, learned: 6 };
const ANSWERS = "memories-answers"; // the questions that a person answered: { question id: memory id }

const ui = { tab: null, size: { ...FEW }, open: false };
let data = null;
const mems = new Map(); // the memories that the lists show

const answers = () => JSON.parse(localStorage.getItem(ANSWERS) ?? "{}");
export function keepAnswer(question, memory) {
  const all = Object.entries({ ...answers(), [question]: memory }).slice(-200);
  localStorage.setItem(ANSWERS, JSON.stringify(Object.fromEntries(all)));
}

/** The memories of an answer. The one that a person wrote for it comes first. */
const answered = (q) => [...new Set([answers()[q.id], ...q.results.map((r) => r.memory_id)])].filter((id) => id != null);

const since = () => midnight(1).toISOString();
async function details(ids) {
  const list = [...new Set(ids)].slice(0, 500);
  if (!list.length) return;
  const r = await maybe(path("/memories", { ids: list.join(","), uses: true, limit: 500 }));
  for (const id of list) mems.set(id, null);
  for (const m of r?.memories ?? []) mems.set(m.id, m);
}

async function load() {
  const from = since(), list = (kind, limit) => maybe(path("/changes", { since: from, kind, limit }));
  const [changes, removed, learned, asked] = await Promise.all([
    list(CHANGED, ui.size.changed), list(REMOVED, ui.size.removed),
    maybe(path("/changes/projects", { since: from, kind: "added", each: 3 })),
    me.admin ? maybe(path("/questions", { since: from, limit: ui.size.asked, unanswered: ui.open })) : null,
  ]);
  const on = !!changes?.enabled, c = changes?.counts ?? {}, sum = (kinds) => kinds.split(",").reduce((n, k) => n + (c[k] ?? 0), 0);
  data = {
    on, changes, removed, learned: learned?.projects ?? [], asked: asked?.enabled ? asked : null,
    n: { learned: c.added ?? 0, changed: sum(CHANGED), removed: sum(REMOVED), asked: asked?.enabled ? asked.total : 0 },
  };
  if (ui.open && data.asked) data.n.asked = (await get(path("/questions", { since: from, limit: 1 }))).total;
  if (!ui.tab) ui.tab = ["changed", "learned", "asked", "removed"].find((t) => data.n[t]) ?? "learned";
  const shown = (data.asked?.questions ?? []).filter((q) => lines[`ask-${q.id}`]).flatMap(answered);
  await details([...shown, ...data.learned.slice(0, ui.size.learned).flatMap((p) => p.changes.flatMap((x) => x.memory_ids))]);
}

// -- The lists -------------------------------------------------------------------

const BY_SERVER = ["conflict_drain", "policy", "prune", "consolidation"];
export const who = (c) => (BY_SERVER.includes(c.reason) ? "The server" : toolName(c.client || toolOf(c.source)));
const uses = (m) => (m?.uses ? some(m.uses, "use") : "not used");

function changeRow(c) {
  const back = !!c.undone_at, id = (back && c.old_ids[0]) || c.memory_ids[0] || null, project = projectOf(c.source);
  let text, note;
  if (c.count > 1 && !c.memory_ids.length) text = `${some(c.count, "memory", "memories")} at one time: ${c.kind === "moved" ? `${c.old_value} is ${c.new_value} now` : c.kind}`;
  else if (c.kind === "moved") [text, note] = [rich(c.new_text), `Moved from ${projectOf(c.old_value)} to ${projectOf(c.new_value)}`];
  else if (c.kind === "category") [text, note] = [rich(c.new_text), `${c.old_value ? `Its category was ${c.old_value}` : "It had no category"}. Now it is ${c.new_value ?? "not set"}`];
  else text = changed(c.old_text, c.new_text, { back });
  return row({ id, text, note, cells: [project, back ? "You" : who(c), back ? time(c.undone_at, ago) : time(c.ts)], end: c.can_undo && me.write ? act("Put it back", "put-back", { "data-id": c.id }) : "" });
}

const WHY = {
  merge: "Merged into another memory", conflict: "Another memory was right", conflict_drain: "A newer memory replaced it",
  duplicate: "It repeats another memory", policy: "The time to keep it is over", prune: "No tool used it",
  consolidation: "Joined with other memories", extraction: "A conversation said that it is not true now",
};
function goneRow(c) {
  const id = c.memory_ids[0] ?? null, text = c.new_text ?? c.old_text, by = who(c), project = projectOf(c.source);
  if (c.undone_at) return row({ id, text: rich(text), cells: [project, "You", time(c.undone_at, ago)] });
  if (!text) return row({ id: null, text: c.count > 1 ? `${some(c.count, "memory", "memories")} at one time` : "Deleted for good, so its text is gone", cells: [project, by, time(c.ts)] });
  const why = WHY[c.reason] ?? `${by} ${c.kind} it`;
  return row({ id: c.kind === "deleted" ? null : id, text: del(text), note: why, cells: [project, by, time(c.ts)], end: c.can_undo && me.write ? act("Bring it back", "put-back", { "data-id": c.id }) : "" });
}

const more = (list, total, tab, word) => (total > list.length ? act(`Show ${total > list.length + 100 ? "100 more" : `all ${num(total)}`}${word}`, "more", { "data-v": tab }) : "");

function told(question) {
  const list = answered(question), mine = answers()[question.id];
  if (!list.length) return none("Your tools know nothing about this.", me.write ? go("Tell them", "answer", { "data-id": question.id }) : "");
  if (list.some((id) => !mems.has(id))) return html`<div class="wait small-wait" role="status" aria-label="Loading"><i></i><i></i></div>`;
  const clash = new Set((shared.conflicts?.conflicts ?? []).flatMap((c) => [c.id, c.conflicts_with]));
  return rows("c-told", list.map((id) => {
    const m = mems.get(id);
    if (!m) return row({ id: null, text: html`<span class="soft">Memory ${id} is deleted now</span>` });
    const say = id === mine ? "You told them after this" : m.archived ? "Archived now" : clash.has(id) ? html`<b class="flag">Another memory disagrees</b>` : uses(m);
    return row({ id, text: m.archived ? del(m.text) : rich(m.text), cells: [say] });
  }));
}

const LISTS = {
  learned() {
    const shown = data.learned.slice(0, ui.size.learned), rest = data.learned.length - shown.length;
    return html`${shown.map((p) => html`<section><h2>${p.project}<span>${num(p.count)}</span></h2>
      ${rows("c-learned", p.changes.map((c) => { const id = c.memory_ids[0], m = mems.get(id); return row({ id: m ? id : null, text: m?.archived ? del(m.text) : rich(m?.text ?? c.new_text), cells: [m?.category ?? "detail", m?.archived ? "archived" : uses(m), time(c.ts)] }); }))}
      ${p.count > p.changes.length ? act(`Show all ${num(p.count)}`, "project", { "data-id": p.project }) : ""}</section>`)}
      ${rest ? act(`Show ${some(rest, "more project")}`, "more", { "data-v": "learned" }) : ""}`;
  },
  changed: () => html`${rows("c-changed", data.changes.changes.map(changeRow))}${more(data.changes.changes, data.changes.total, "changed", "")}`,
  removed: () => html`${rows("c-changed", data.removed.changes.map(goneRow))}${more(data.removed.changes, data.removed.total, "removed", "")}`,
  asked() {
    const { questions, total, unanswered } = data.asked, mine = answers();
    return html`<div class="rows c-asked">${questions.map((q) => html`<details class="row1" data-fold="ask-${q.id}"${attrs({ open: !!lines[`ask-${q.id}`] })}><summary><span class="t">${tx(q.query)}</span>${meta([
      q.project || "all projects", toolName(q.client) || "Not known", q.count || mine[q.id] ? time(q.ts, ago) : html`<b class="flag">No answer</b>`])}${icon("chevron", 16, "chev")}</summary>${lines[`ask-${q.id}`] ? told(q) : ""}</details>`)}</div>
      ${more(questions, total, "asked", "")}
      <p class="small">${ui.open ? "Your tools got no answer to these questions." : "Open a question to see what the tool was told."} ${ui.open ? act("Show all questions", "unanswered") : unanswered ? act(`${some(unanswered, "question")} had no answer`, "unanswered") : ""}</p>`;
  },
};
const EMPTY = { learned: "Your tools learned nothing new.", changed: "No memory changed.", removed: "No memory went away.", asked: "Your tools asked nothing." };

function view() {
  const { n } = data, need = (shared.conflicts?.conflicts ?? []).filter(needsYou).length;
  const say = (tab, label, end = "") => html`<span class="nb"><button type="button" data-do="tab" data-v="${tab}" aria-pressed="${String(ui.tab === tab)}">${label}</button>${end}</span>`;
  const sentence = html`Since yesterday, your tools ${say("learned", `learned ${n.learned ? some(n.learned, "thing") : "nothing"}`, ",")} ${say("changed", `changed ${n.changed ? num(n.changed) : "nothing"}`, data.asked ? "," : "")}${data.asked ? "" : " and"} ${say("removed", `removed ${n.removed ? num(n.removed) : "nothing"}`, data.asked ? "" : ".")}${data.asked ? html` and ${say("asked", `asked ${some(n.asked, "time")}`, ".")}` : ""}`;
  return html`<h1>${data.on ? sentence : html`<em>The history is off.</em> This server does not keep what your tools change.`}</h1>
    ${need ? ask(`${some(need, "conflict")} ${need === 1 ? "needs" : "need"} your decision`, html`<a class="act" href="#maintain">Decide</a>`) : ""}
    ${data.on ? html`<div id="day">${n[ui.tab] ? LISTS[ui.tab]() : none(EMPTY[ui.tab], html`<a class="act" href="#memories">See all memories</a>`)}</div>`
    : html`<p>Set <code>HISTORY_DAYS</code> on the server to 1 or more, then start it again.</p><p><a class="act" href="#memories">See all memories</a></p>`}`;
}

/** A question opened: read the memories of its answer. */
export async function opened(name) {
  const q = data.asked?.questions.find((x) => `ask-${x.id}` === name);
  const ids = q ? answered(q).filter((id) => !mems.has(id)) : [];
  if (ids.length) { await details(ids); draw(); }
}

const find = (id) => [...(data.changes?.changes ?? []), ...(data.removed?.changes ?? [])].find((c) => c.id === Number(id));
/** Takes a change back. The Undo of the message does it again. */
export async function putBack(id, { keep = "old", text = "It is back", redo = true, close } = {}) {
  await post(`/changes/${id}/undo`, { keep });
  await done(text, redo ? () => post(`/changes/${id}/redo`) : null, { close });
}

export const actions = {
  tab: (b) => { ui.tab = b.dataset.v; draw(); },
  async more(b) {
    const tab = b.dataset.v;
    ui.size[tab] = tab === "learned" ? data.learned.length : Math.min(ui.size[tab] + 100, tab === "asked" ? 200 : 500);
    await refresh();
  },
  async unanswered() { ui.open = !ui.open; ui.size.asked = FEW.asked; await refresh(); },
  "put-back": (b) => {
    const c = find(b.dataset.id);
    return putBack(b.dataset.id, { text: c?.kind === "replaced" || c?.kind === "edited" ? "The old one is back" : "It is back", redo: c?.kind !== "deleted" });
  },
  project: (b) => { $("sheet").close(); visit("memories", { project: b.dataset.id }); },
};
export const question = (id) => data?.asked?.questions.find((q) => q.id === Number(id));

register("today", { load, view, enter() { ui.size = { ...FEW }; } });
