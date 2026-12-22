/* ==========================================================================
   Memories Web UI: Settings. Access keys, this browser, the theme and what
   the server runs.
   ========================================================================== */

import { checkKey, me, get, maybe, patch, post, remove, saveKey, savedKey } from "./api.js?v=9";
import { $, done, draw, form, need, refresh, register, shared, sheet, toast, value } from "./frame.js?v=9";
import { act, del, facts, field, fold, go, input, meta, opened, seg, select } from "./parts.js?v=9";
import { ago, attrs, html, megabytes, num, some, time } from "./utils.js?v=9";

const ROLES = { "read-only": "Read only", "read-write": "Read and write", admin: "Admin" };
let d = null;

async function load() {
  const [keys, health, stats, extract] = await Promise.all([me.admin ? maybe("/api/keys") : null, get("/health"), me.admin ? maybe("/stats") : null, me.admin ? maybe("/extract/status") : null]);
  d = { keys: keys?.keys ?? null, health, stats, extract };
}

// -- Access keys ----------------------------------------------------------------------------

function keys() {
  const list = [...d.keys].sort((a, b) => a.revoked - b.revoked), live = list.filter((k) => !k.revoked).length;
  const line = (k) => html`<li class="row${k.revoked ? " off" : ""}"><span class="t">${k.revoked ? del(k.name) : k.name}<small>${k.key_prefix}…, made ${time(k.created_at)}, ${some(k.usage_count, "request")}</small></span>${meta(k.revoked ? ["Revoked"] : [ROLES[k.role] ?? k.role, k.prefixes?.length ? k.prefixes.join(", ") : "all projects", time(k.last_used_at, ago) || "never used"])}<span class="end">${k.revoked ? "" : html`${act("Edit", "key", { "data-id": k.id })}${act("Revoke", "revoke", { "data-id": k.id })}`}</span></li>`;
  return fold("keys", {
    name: "Access keys", about: "Who can connect to the server", value: num(live),
    body: () => html`${list.length ? html`<ul class="rows c-key">${list.map(line)}</ul>` : html`<p class="small">No key yet. Your tools use the key of the server.</p>`}<div class="bar">${go("Create a key", "key")}</div>`,
  });
}
const scope = (role) => (role === "admin" ? "An administrator can read and change all projects." : "Write a tool and a project, for example claude-code/storefront. Put a comma between them.");
function keyForm(k) {
  const role = k?.role ?? "read-write";
  form(k ? "Edit the key" : "Create a key", html`${field("name", "Name", input("name", { placeholder: "Laptop", value: k?.name }))}${field("role", "Role", select("role", Object.entries(ROLES), role))}<div id="scoped"${attrs({ hidden: role === "admin" })}>${field("prefixes", "Can use", input("prefixes", { list: "sources", placeholder: "claude-code/storefront", value: k?.prefixes?.join(", ") }))}</div><datalist id="sources">${(shared.sources?.sources ?? []).slice(0, 300).map((s) => html`<option value="${s.name}"></option>`)}</datalist><p class="small under" id="scope">${scope(role)}</p>`, k ? "Save" : "Create it", async () => {
    const admin = value("role") === "admin", body = { name: need("name", "Give the key a name."), role: value("role"), prefixes: admin ? [] : need("prefixes", "Write what the key can use.").split(",").map((s) => s.trim()).filter(Boolean) };
    if (k) { await patch(`/api/keys/${k.id}`, body); return done("Key saved"); }
    const r = await post("/api/keys", body);
    sheet("Copy the key now", html`<p>The server shows this key one time only.</p><p class="quote code" id="secret">${r.key}</p><div class="bar">${go("Copy", "copy")}${act("Done", "close")}</div>`);
    await refresh(true);
  });
  $("name").focus();
}
async function copy(b) {
  try {
    await navigator.clipboard.writeText($("secret").textContent);
    b.textContent = "Copied";
  } catch {
    getSelection().selectAllChildren($("secret"));
    b.textContent = "Selected, now copy it";
  }
}

// -- The page --------------------------------------------------------------------------------------

export const THEME = "memories-theme";
const theme = () => localStorage.getItem(THEME) ?? "system";
export function setTheme(v) {
  localStorage.setItem(THEME, v);
  if (v === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = v;
}

const role = () => ROLES[me.role] ?? me.role;
const browser = () => fold("browser", {
  name: "This browser", about: savedKey() ? `It has a key with the role ${role()}` : "The server asks for no key", value: "Connected",
  body: () => html`${me.prefixes ? html`<p>This key can use ${me.prefixes.join(", ")}.</p>` : ""}${savedKey() ? act("Remove the key from this browser", "forget") : html`<form class="bar in" data-form="mykey"><label class="vh" for="mykey">Access key</label><input id="mykey" type="password" autocomplete="current-password" placeholder="Access key"><button class="go">Save</button></form>`}`,
});
function server() {
  const { health: h, stats: s, extract: x } = d, j = shared.jobs;
  const JOBS = { conflict_drain: `settle conflicts after ${some(j?.conflict_min_age_days ?? 0, "day")}`, prune: "archive old memories", consolidation: "join memories that say the same" };
  return fold("server", {
    name: "Server", about: "What runs, and with which models", value: h.version,
    body: () => facts([
      x && ["Learning", x.enabled ? `On${x.model ? `, with ${x.model}` : ""}${x.provider ? ` from ${x.provider}` : ""}` : "Off"],
      ["Search", `${h.model}, ${num(h.dimension)} dimensions`],
      s && ["Store", `${some(s.total_memories, "memory", "memories")}${s.index_size_bytes ? `, ${megabytes(s.index_size_bytes / 1024)}` : ""}${s.last_updated ? `, changed ${ago(s.last_updated)}` : ""}`],
      s && ["Backups", num(s.backup_count)],
      j && ["Jobs", j.jobs.length ? `Each day: ${j.jobs.map((n) => JOBS[n] ?? n).join(", ")}` : "No job runs by itself"],
      j && ["History", j.history_days ? `${some(j.history_days, "day")} of changes and questions` : "Off"],
    ].filter(Boolean)),
  });
}
const view = () => html`<h1><em>Settings</em></h1>${d.keys ? keys() : ""}${browser()}
  <div class="fold flat" id="theme"><b>Theme</b>${seg("theme", [["system", "Same as device"], ["light", "Light"], ["dark", "Dark"]], theme(), "Theme")}</div>${server()}`;

/** Saves the key of this browser, if the server accepts it. */
export async function useKey(id) {
  const key = value(id), before = savedKey();
  if (!key) return $(id).focus();
  saveKey(key);
  await checkKey();
  if (me.state === "ok") { toast("This browser can connect now"); return refresh(true); }
  const why = me.state === "down" ? "The server does not answer." : "The server does not know this key.";
  saveKey(before);
  me.state = before ? "" : "key";
  if ($("gate-error")) $("gate-error").textContent = why; else toast(why);
  return $(id)?.select();
}

export const actions = {
  key: (b) => keyForm(d.keys.find((k) => k.id === b.dataset.id)),
  revoke(b) {
    const k = d.keys.find((x) => x.id === b.dataset.id);
    form(`Revoke ${k.name}?`, html`<p>Each tool that uses this key loses access immediately. You cannot undo this.</p>${k.last_used_at ? html`<p class="small under">Its last use was ${ago(k.last_used_at)}.</p>` : ""}`, "Revoke it", async () => { await remove(`/api/keys/${k.id}`); await done("Key revoked"); });
  },
  copy,
  async forget() { const was = savedKey(); saveKey(""); me.state = ""; await refresh(true); toast("Key removed from this browser", async () => { saveKey(was); me.state = ""; }); },
  theme(b) { setTheme(b.dataset.v); draw(); },
};
export const sets = { role(v) { $("scoped").hidden = v === "admin"; $("scope").textContent = scope(v); } };

register("settings", { load, view, enter() { if (!("keys" in opened)) opened.keys = true; } });
