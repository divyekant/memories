/* ==========================================================================
   Memories Web UI: Monitor. One line for each question about the server and
   the tools. A line opens in place and shows the numbers behind it.
   ========================================================================== */

import { get, maybe, me, path } from "./api.js?v=9";
import { $, draw, refresh, register, route, setToolsOff, shared, sheet, silent, toast, toolsOff } from "./frame.js?v=9";
import { act, ask, fold, iconButton, pick, projectOf, row, rows, table, toolName, unit } from "./parts.js?v=9";
import { bars, chart, spark } from "./charts.js?v=9";
import { projects } from "./memories.js?v=9";
import { ago, dayName, duration, html, megabytes, millis, num, percent, rate, rich, some, thousands, time } from "./utils.js?v=9";

const PERIODS = [[1, "Last hour"], [6, "Last 6 hours"], [24, "Last 24 hours"], [168, "Last 7 days"], [336, "Last 14 days"]];
const ui = { hours: Number(localStorage.getItem("memories-period")) || 168, session: "", route: "POST /search" };
let d = null;

async function load() {
  if (!me.admin) { d = {}; return; }
  const { hours, session } = ui, of = (name) => maybe(path(`/metrics/${name}`, { hours })), one = (p) => (session ? null : p());
  const [activity, usage, sessions, clients, search, links, dated, ratings, learning, history, live, extract, stats] = await Promise.all([
    maybe(path("/metrics/activity", { hours, session_id: session, points: 56 })), maybe(path("/usage", { hours, session_id: session })),
    session ? maybe(path("/usage", { hours })) : null, maybe(path("/metrics/clients", { hours })),
    one(() => of("search-quality")), one(() => of("graph-search")), one(() => of("temporal-search")), one(() => maybe(path("/ratings", { hours, limit: 8 }))), one(() => of("extraction-quality")),
    one(() => of("history")), one(() => get("/metrics")), maybe("/extract/status"), maybe("/stats"),
  ]);
  const rated = ratings?.ratings?.length ? await maybe(path("/memories", { ids: [...new Set(ratings.ratings.map((r) => r.memory_id))].join(","), limit: 500 })) : null;
  d = { activity: activity?.enabled ? activity : null, usage: usage?.enabled ? usage : null, sessions, clients: clients?.enabled ? clients.clients : null, search, links, dated, ratings: ratings?.ratings ?? [], learning, history: history?.enabled ? history : null, live, extract, stats,
    texts: new Map((rated?.memories ?? []).map((m) => [m.id, m])) };
}

// -- Numbers in time ------------------------------------------------------------------------

/** The values of one series of /metrics/activity, with their times. */
const values = (name) => d.activity?.series[name] ?? [];
const points = (name, per = 1) => values(name).map((v, i) => [(d.activity.start + (i + 0.5) * d.activity.step_sec) * 1000, v * per]);
const span = () => ({ from: Date.now() - ui.hours * 3600e3, to: Date.now() });
const sum = (list) => list.reduce((n, v) => n + v, 0);
const starts = () => d.history.starts.map((s) => s.ts * 1000);
/** The samples of the server process, one point for each interval. */
const samples = (f) => d.history.process.map((p) => [p.ts * 1000, f(p)]);
const timeline = (title, series, fmt, height, marks) => chart({ title, series, fmt, height, marks, gap: d.history.bucket_sec * 3000, ...span() });
const session = () => (ui.session ? "in this session" : "");

// -- One fold for each question ----------------------------------------------------------------

function answers() {
  const { search: q, links, dated, activity } = d, n = activity.totals.searches, ranks = q && q.rank_distribution.top_3 + q.rank_distribution.rank_4_plus;
  const hour = 3600 / activity.step_sec, found = activity.found_by, HOW = [["direct", "Meaning and keywords"], ["direct+graph", "The same, and a link"], ["graph", "A link only"]].filter(([k]) => found[k]);
  return fold("answers", {
    name: "Answers", about: session() || (ranks ? `${percent(q.rank_distribution.top_3, ranks)} of the results were in the top 3` : "What your tools asked"), value: unit(num(n), n === 1 ? "search" : "searches"), line: spark(values("searches")),
    body: () => html`${chart({ title: "Searches in one hour", series: [{ name: "Searches", main: true, points: points("searches", hour) }], fmt: rate, height: 150, ...span() })}
      ${q ? html`<p class="small">Your tools used ${num(q.unique_memories_retrieved)} of ${num(d.stats?.total_memories)} memories.</p>` : ""}
      ${HOW.length ? html`<h3>How the results were found</h3>${bars(HOW.map(([k, name]) => [name, found[k]]))}` : ""}
      ${links || dated ? html`<p class="small">${links ? `${some(links.total_graph_searches, "search", "searches")} got ${some(links.total_graph_results, "result")} through a link between memories. ` : ""}${dated?.total_temporal_searches ? `${some(dated.total_temporal_searches, "search", "searches")} had a date: ${num(dated.since_only)} with a start only, ${num(dated.until_only)} with an end only and ${num(dated.range_queries)} with both. The server found ${num(dated.auto_detected)} of these dates in the words.` : ""}</p>` : ""}
      ${q ? html`<h3>Ratings</h3><p class="small">${num(q.feedback.useful)} useful, ${num(q.feedback.not_useful)} not useful.${q.feedback.useful + q.feedback.not_useful > d.ratings.length && d.ratings.length ? ` These are the newest ${d.ratings.length}.` : ""}</p>${d.ratings.length ? rows("c-rate", d.ratings.map((r) => { const m = d.texts.get(r.memory_id); return row({ id: m ? r.memory_id : null, text: m ? rich(m.text) : `Memory ${r.memory_id} is deleted`, note: `For “${r.query}”`, cells: [r.signal === "useful" ? "Useful" : "Not useful"], end: act("Take it back", "unrate-one", { "data-id": r.id }) }); })) : ""}` : ""}`,
  });
}

function learning() {
  const n = d.activity.totals.conversations, stored = sum(values("stored")), failed = sum(values("failed")), t = d.learning?.totals, s = d.extract;
  const state = s && html`<p class="small">${s.enabled ? `Learning is on${s.model ? `, with ${s.model}` : ""}. ${s.queue_depth ? `${some(s.queue_depth, "conversation")} of at most ${num(s.queue_max)} wait in the queue.` : "Nothing waits in the queue."}` : "Learning is off on this server: it has no model to read conversations."}</p>`;
  const kinds = t ? [["saved as new", t.stored, "c1"], ["updated a memory", t.updated, "c2"], ["known already", t.noop + (t.gated ?? 0), "c3"]] : [];
  const list = Object.entries(d.learning?.by_source ?? {}).reduce((all, [source, x]) => { const p = projectOf(source), a = all.get(p) ?? { facts: 0, kept: 0, talks: 0 }; a.facts += x.extracted; a.kept += x.stored + x.updated; a.talks += x.extraction_count; return all.set(p, a); }, new Map());
  const by = [...list].sort((a, b) => b[1].facts - a[1].facts), rest = by.slice(12).reduce((a, [, x]) => ({ facts: a.facts + x.facts, kept: a.kept + x.kept, talks: a.talks + x.talks }), { facts: 0, kept: 0, talks: 0 });
  const line = (name, x) => [name, num(x.talks), num(x.facts), percent(x.kept, x.facts)];
  return fold("learning", {
    name: "Learning", about: html`From ${some(n, "conversation")}, ${failed ? html`<b class="flag">${num(failed)} failed</b>` : "0 failed"}`, value: unit(num(stored), "new"), line: spark(values("stored")),
    body: () => html`${t?.extracted ? html`<div class="split" role="img" aria-label="${kinds.map(([w, v]) => `${num(v)} ${w}`).join(", ")}">${kinds.map(([, v, c]) => html`<i class="${c}" style="flex:${Math.max(1, v)}"></i>`)}</div><ul class="legend">${kinds.map(([w, v, c]) => html`<li class="${c}"><b>${num(v)}</b> ${w}</li>`)}<li><b>${num(t.conflict)}</b> in conflict</li><li><b>${num(t.deleted)}</b> removed a memory</li><li><b>${num(t.links_created)}</b> links made</li>${t.fallback ? html`<li><b>${num(t.fallback)}</b> saved without a check</li>` : ""}</ul>
      <p class="small">${some(t.extracted, "fact")} in total.</p>` : chart({ title: "New memories", series: [{ name: "New", main: true, points: points("stored") }], fmt: num, height: 150, ...span() })}${state}
      ${by.length ? html`<h3>By project</h3>${table(["Project", "Conversations", "Facts", "Kept"], [...by.slice(0, 12).map(([p, x]) => line(p, x)), ...(by.length > 12 ? [line(some(by.length - 12, "other project"), rest)] : [])])}` : ""}`,
  });
}

function cost() {
  const x = d.usage.extraction, models = Object.entries(x.by_model ?? {}), usd = x.estimated_cost_usd ?? sum(values("cost_usd"));
  return fold("cost", {
    name: "Cost", about: models.length === 1 ? `${some(x.total_calls, "call")} to ${models[0][0]}` : x.total_calls ? `${some(x.total_calls, "call")} to ${models.length} models` : "No call to a model", value: `$${usd.toFixed(2)}`, line: spark(values("cost_usd")),
    body: () => (models.length ? html`${table(["Model", "Calls", "Tokens in", "Tokens out"], models.map(([m, v]) => [m, num(v.calls), thousands(v.input_tokens), thousands(v.output_tokens)]))}<p class="small under">The cost is an estimate from the list prices of the models.</p>` : html`<p class="small">Learning did not use a model in this time.</p>`),
  });
}

const NAMES = {
  "POST /search": "Search", "POST /search/batch": "Many searches", "POST /memory/extract": "Learn from a conversation", "POST /memory/add": "Add a memory", "POST /memory/add-batch": "Add memories", "POST /backup": "Make a backup",
  "GET /memories": "List memories", "GET /memory/{id}": "Read a memory", "PATCH /memory/{id}": "Change a memory", "DELETE /memory/{id}": "Delete a memory", "GET /memory/conflicts": "List conflicts", "GET /usage": "Usage numbers",
  "GET /metrics": "Metrics", "GET /health": "Health check", "GET /health/ready": "Ready check", "GET /stats": "Store numbers", "GET /changes": "List changes", "GET /questions": "List questions", "GET /sources": "List projects", "GET /export": "Export",
};
/** Each route with its numbers of the period. Without the history: the numbers since the start. */
function speeds() {
  if (!d.history) return Object.entries(d.live?.routes ?? {}).map(([key, r]) => ({ key, count: r.count, errors: r.error_count, half: null, slow: r.p95_latency_ms, max: r.max_latency_ms, mean: r.avg_latency_ms, points: [] }));
  return Object.entries(d.history.routes).filter(([, r]) => r.count).map(([key, r]) => {
    const mean = (f) => r.points.reduce((n, p) => n + p[f] * p.count, 0) / r.count;
    return { key, count: r.count, errors: r.errors, half: mean("p50"), slow: mean("p95"), max: Math.max(...r.points.map((p) => p.max)), mean: d.live?.routes?.[key]?.avg_latency_ms, points: r.points };
  });
}
function speed() {
  const all = speeds().sort((a, b) => b.count - a.count), search = all.find((r) => r.key === "POST /search") ?? all[0];
  if (!search) return fold("speed", { name: "Speed", about: "No request in this time", value: "", body: () => html`<p class="small">Choose a longer period.</p>` });
  const r = all.find((x) => x.key === ui.route) ?? search, what = search.key === "POST /search" ? "searches" : "requests", at = (f) => r.points.map((p) => [p.ts * 1000, p[f]]);
  return fold("speed", {
    name: "Speed", about: `The slowest 5% of ${what} take ${millis(search.slow)}`, value: search.half == null ? unit(...millis(search.mean).split(" ")) : unit(...millis(search.half).split(" ")), line: spark(search.points.map((p) => p.p50)),
    body: () => html`<p class="lead">${pick("route", all.map((x) => [x.key, NAMES[x.key] ?? x.key]), r.key, "Route", r.key)} ${r.half == null ? `takes ${millis(r.mean)} on average.` : `takes ${millis(r.half)}.`} The slowest 5% take ${millis(r.slow)} or more. The longest took ${millis(r.max)}.</p>
      ${d.history ? timeline(r.key, [{ name: "Half of the requests are faster", points: at("p50") }, { name: "Slowest 5%", main: true, points: at("p95") }], millis, 190, starts()) : html`<p class="small">The server keeps no history of its speed, so these are the numbers since its last start. Set <code>METRICS_HISTORY_INTERVAL_SEC=60</code> to keep one.</p>`}
      <h3>${all.length === 1 ? "One route" : `All ${all.length} routes`}</h3>${table(["Route", "Requests", "Errors", d.history ? "Median" : "Average", "Slowest 5%", "Longest"], all.map((x) => ({ on: x.key === r.key, cells: [html`<button type="button" data-do="route" data-v="${x.key}">${NAMES[x.key] ? html`${NAMES[x.key]} <small>${x.key}</small>` : x.key}</button>`, num(x.count), x.errors ? html`<b class="flag">${num(x.errors)}</b>` : "0", millis(x.half ?? x.mean), millis(x.slow), millis(x.max)] })))}`,
  });
}

function work() {
  const p = d.history?.process ?? [];
  if (!d.history) {
    const r = d.live?.requests ?? {};
    return fold("load", { name: "Load", about: `${some(r.error_count ?? 0, "request")} failed since the start`, value: unit(num(r.active_http_requests ?? 0), "open"), body: () => html`<p class="small">The server keeps no history of its load. Set <code>METRICS_HISTORY_INTERVAL_SEC=60</code> to keep one.</p>` });
  }
  const minutes = d.history.bucket_sec / 60, asked = sum(p.map((x) => x.requests)), bad = sum(p.map((x) => x.errors));
  const small = (title, series, fmt) => timeline(title, series, fmt, 90);
  return fold("load", {
    name: "Load", about: bad ? `${some(bad, "request")} of ${num(asked)} failed` : "No request failed", value: unit(rate(p.length ? asked / (p.length * minutes) : 0), "a minute"), line: spark(p.map((x) => x.requests)),
    body: () => html`<div class="three">${small("Requests a minute", [{ name: "Requests", main: true, points: samples((x) => x.requests / minutes) }], rate)}${small("Failed requests", [{ name: "Failed", main: true, points: samples((x) => (x.requests ? (100 * x.errors) / x.requests : 0)) }], (v) => `${rate(v)}%`)}${small("Work", [{ name: "Open", points: samples((x) => x.active_max) }, { name: "Waiting", main: true, points: samples((x) => x.extract_depth_max) }], rate)}</div>
      <p class="small">Work: the requests that are open at one time, and the conversations that wait to be read.</p>`,
  });
}

function ram() {
  const p = d.live?.memory?.process ?? {}, up = d.live?.uptime_sec, began = d.history ? starts().filter((t) => t > Date.now() - ui.hours * 3600e3).length : 0;
  return fold("server-memory", {
    name: "Server memory", about: up == null ? "" : `Started ${duration(up)} ago`, value: unit(...megabytes(p.rss_kb ?? 0).split(" ")), line: d.history ? spark(d.history.process.map((x) => x.rss_kb), 0.8 * Math.min(...d.history.process.map((x) => x.rss_kb))) : "",
    body: () => html`${d.history ? timeline("Memory of the server", [{ name: "Memory", main: true, points: samples((x) => x.rss_max_kb) }], megabytes, 150, starts()) : ""}<p class="small">${d.history ? `The server started ${some(began, "time")} in this period. ` : ""}${p.rss_high_water_kb ? `The most since the last start is ${megabytes(p.rss_high_water_kb)}.` : ""}</p>`,
  });
}

const OPS = { search: ["search", "searches"], search_batch: ["group of searches", "groups of searches"], search_evidence: ["search for evidence", "searches for evidence"], extract: ["conversation read", "conversations read"], add: ["memory written", "memories written"], delete: ["memory deleted", "memories deleted"], update: ["memory changed", "memories changed"], get: ["memory read", "memories read"], merge: ["merge", "merges"], supersede: ["memory replaced by hand", "memories replaced by hand"], link: ["link made", "links made"] };
const HOW = { hook: "by itself", tool: "by the tool", "web-ui": "on this page", cli: "in a terminal" };
/** "storefront 28, infra 6 and 4 more" */
function largest(map, name) {
  const all = new Map();
  for (const [k, n] of Object.entries(map ?? {})) { const w = k.startsWith("(") ? "not known" : name(k); all.set(w, (all.get(w) ?? 0) + n); }
  const list = [...all].sort((a, b) => (a[0] === "not known") - (b[0] === "not known") || b[1] - a[1]);
  return list.slice(0, 3).map(([w, n]) => `${w} ${num(n)}`).join(", ") + (list.length > 3 ? ` and ${list.length - 3} more` : "");
}
function tools() {
  const list = d.clients ?? [], quiet = silent(), off = toolsOff(), used = list.filter((c) => !off.includes(c.client));
  const ops = Object.entries(d.usage?.operations ?? {}).sort((a, b) => b[1].total - a[1].total);
  return fold("tools", {
    name: "Tools", about: quiet.length ? html`<i class="dot warn"></i>${quiet.length === 1 ? `${toolName(quiet[0].client)} is silent` : `${quiet.length} tools are silent`}` : list.length ? "All of them save" : "No tool in this time", value: ui.session ? "" : unit(quiet.length ? `${used.length - quiet.length} of ${used.length}` : used.length, "save"),
    body: () => html`${list.length && !ui.session ? table(["Tool", "Searches", "Conversations", "By hand", "Last saved", "Last seen"], list.map((c) => { const q = quiet.some((x) => x.client === c.client); return [html`${toolName(c.client)}${off.includes(c.client) ? html` <small>off</small> ${act("Watch it", "tool-on", { "data-v": c.client })}` : ""}`, num(c.searches), num(c.conversations), num(c.by_hand), q ? html`<b class="flag">${time(c.last_saved, ago)}</b>` : time(c.last_saved, ago) || "never", time(c.last_seen, ago)]; })) : ""}
      ${ops.length ? html`<h3>All operations</h3><ul class="ops">${ops.map(([op, o]) => html`<li><span><b>${num(o.total)}</b> ${OPS[op]?.[o.total === 1 ? 0 : 1] ?? op.replace(/_/g, " ")}</span><span>${[largest(o.by_source, projectOf), largest(o.by_client, toolName), largest(o.by_invocation, (k) => HOW[k] ?? k)].map((x) => html`${x}<br>`)}</span></li>`)}</ul>` : ""}`,
  });
}

/** The count of memories in this time. The line starts a little below the lowest count. */
function grown() {
  const n = (d.history?.process ?? []).map((x) => x.memories).filter((v) => v != null);
  return n.length ? spark(n, 0.9 * Math.min(...n)) : "";
}
function storage() {
  const s = shared.sources, list = projects(), total = s?.total ?? d.stats?.total_memories ?? 0;
  return fold("storage", {
    name: "Storage", about: s && total ? `${percent(total - s.archived, total)} are active, ${percent(s.archived, total)} are archived` : "No memory yet", value: unit(num(total), total === 1 ? "memory" : "memories"), line: grown(),
    body: () => html`${bars(list.slice(0, 6).map(([name, n]) => [name, n, { "data-do": "project", "data-id": name }]))}${list.length > 6 ? act(`Show all ${num(list.length)} projects`, "projects") : ""}`,
  });
}

// -- The page -------------------------------------------------------------------------------------------

/** "since Saturday", "for 3 hours": the last time that a tool saved. */
const quietFor = (c) => (c.last_saved ? `has saved nothing since ${dayName(c.last_saved) === "today" ? ago(c.last_saved) : dayName(c.last_saved)}` : "saves nothing");
function strip() {
  const quiet = silent();
  if (!quiet.length) return "";
  const [c] = quiet;
  return ask(`${toolName(c.client)} ${quietFor(c)}${quiet.length > 1 ? `. ${some(quiet.length - 1, "more tool")} too` : ""}`, html`${act("Show me how to fix it", "fix", { "data-v": c.client })}${act("I do not use it now", "tool-off", { "data-v": c.client })}`);
}
function view() {
  const quiet = silent(), n = (shared.clients ?? []).filter((c) => !toolsOff().includes(c.client)).length;
  const say = !me.admin || !shared.clients ? "" : quiet.length ? html` <em>${quiet.length === 1 ? "One tool is silent." : `${quiet.length} tools are silent.`}</em>` : n ? html` <em>${n === 1 ? "Your tool saves." : `All ${n} tools save.`}</em>` : html` <em>No tool uses it now.</em>`;
  if (!me.admin) return html`<h1><em>The server works.</em></h1><p>This access key cannot see the numbers of the server. A key with the role Admin can.</p>`;
  const sessions = Object.values((d.sessions ?? d.usage)?.operations ?? {}).reduce((all, o) => { for (const [k, v] of Object.entries(o.by_session ?? {})) if (!k.startsWith("(")) all.set(k, (all.get(k) ?? 0) + v); return all; }, new Map());
  return html`<h1>${say ? "The server works." : html`<em>The server works.</em>`}${say}</h1>${strip()}
    <div class="ctl"><span class="picks">${pick("hours", PERIODS, ui.hours, "Period", 168)}<span class="pickin${ui.session ? " on" : ""}"><input id="session" data-set="session" list="sessions" autocomplete="off" placeholder="All sessions" aria-label="Session" value="${ui.session}">${ui.session ? act("Clear", "session-clear") : ""}</span><datalist id="sessions">${[...sessions].sort((a, b) => b[1] - a[1]).slice(0, 200).map(([s, v]) => html`<option value="${s}">${some(v, "operation")}</option>`)}</datalist></span><span class="right"><span class="wide">New each minute</span>${iconButton("refresh", "Refresh now", "refresh")}</span></div>
    ${d.activity ? html`${answers()}${learning()}` : ""}${d.usage ? cost() : ""}
    ${ui.session ? "" : html`${speed()}${work()}${ram()}`}${d.usage || d.clients ? tools() : ""}${ui.session ? "" : storage()}
    ${d.usage ? "" : html`<p class="small under">This server does not count what your tools do. Set <code>USAGE_TRACKING=true</code> to see answers, learning, cost and tools.</p>`}
    ${ui.session ? html`<p class="small under">Speed, load, server memory and storage have no numbers for one session.</p>` : ""}`;
}

/** What a person can do when a tool saves nothing. */
const FIX = {
  "claude-code": ["In Claude Code, run /mcp. The server with the name memories must be connected.", "Run /hooks. The memories hooks must be in the list."],
  codex: ["In a terminal, run codex mcp list. The server with the name memories must be in the list.", "Start Codex again. It reads its settings only at the start."],
  cursor: ["In Cursor, open Settings, then MCP.", "Turn the memories server off, then on."],
  opencode: ["Look for memories in the settings file of OpenCode.", "Start OpenCode again."],
  "remote-mcp": ["In the app, open the settings of the connector.", "Disconnect it, then connect it again."],
};
function fix(client) {
  const name = toolName(client), c = (shared.clients ?? []).find((x) => x.client === client) ?? {};
  sheet(`${name} is silent`, html`<p>${name} saved memories on ${some(c.days_saved ?? 0, "day")} of the last weeks. It ${quietFor(c)}.</p><ol>${[...(FIX[client] ?? [`Look at the connection to the memories server in ${name}.`, `Start ${name} again.`]), "Look at the access key of the tool in Settings. A revoked key saves nothing.", `Ask ${name} something about your project.`].map((s) => html`<li>${s}</li>`)}</ol><p class="small">The warning goes away when ${name} saves again.</p><div class="bar"><a class="act" href="#settings">Open Settings</a>${act("I do not use it now", "tool-off", { "data-v": client })}</div>`);
}
function off(client, isOff) {
  const list = toolsOff().filter((c) => c !== client);
  setToolsOff(isOff ? [...list, client] : list);
  draw();
}

export const actions = {
  route: (b) => { ui.route = b.dataset.v; draw(); $("speed").scrollIntoView({ block: "start" }); },
  "session-clear": () => { ui.session = ""; return refresh(); },
  async refresh() { await refresh(true); toast("The numbers are new"); },
  fix: (b) => fix(b.dataset.v),
  "tool-off": (b) => { const c = b.dataset.v; $("sheet").close(); off(c, true); toast(`${toolName(c)} is off. The page does not watch it`, async () => off(c, false)); },
  "tool-on": (b) => { off(b.dataset.v, false); toast(`The page watches ${toolName(b.dataset.v)}`); },
};
/** The ratings of this page, for the action "Take it back". */
export const rating = (id) => d.ratings.find((r) => r.id === Number(id));
export const sets = {
  hours: (v) => { ui.hours = Number(v); localStorage.setItem("memories-period", v); return refresh(); },
  session: (v) => { ui.session = v.trim(); return refresh(); },
  route: (v) => { ui.route = v; draw(); },
};

register("monitor", { load, view });
setInterval(() => { if (route.page === "monitor" && me.state === "ok" && !document.hidden && !$("sheet").open) refresh(true); }, 60_000);
