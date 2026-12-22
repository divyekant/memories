/* ==========================================================================
   Memories Web UI: the start of the page. Each press, choice and key press
   comes here, and the action with its name runs.
   ========================================================================== */

import { me } from "./api.js?v=9";
import { $, draw, refresh, route, say, send, show, toast, undo } from "./frame.js?v=9";
import { opened } from "./parts.js?v=9";
import * as today from "./today.js?v=9";
import * as memories from "./memories.js?v=9";
import * as memory from "./memory.js?v=9";
import * as monitor from "./monitor.js?v=9";
import * as maintain from "./maintain.js?v=9";
import * as settings from "./settings.js?v=9";

const ACTIONS = {
  close: () => $("sheet").close(),
  undo,
  skip: () => $("main").focus(),
  retry: () => { me.state = ""; return refresh(true); },
  "unrate-one": (b) => { const r = monitor.rating(b.dataset.id); return memory.unrate(r.id, { memory_id: r.memory_id, query: r.query, signal: r.signal }); },
  ...today.actions, ...memories.actions, ...memory.actions, ...monitor.actions, ...maintain.actions, ...settings.actions,
};
const SETS = { ...memories.sets, ...memory.sets, ...monitor.sets };
const TYPED = { ...memories.typed, ...memory.typed };
const FORMS = { sheet: () => send(), gate: () => settings.useKey("gate"), mykey: () => settings.useKey("mykey") };

/** Runs an action one time. What is wrong is in the open form, or in a message. */
async function run(f, el) {
  if (el?.dataset.busy) return;
  if (el) el.dataset.busy = "1";
  try {
    await f();
  } catch (e) {
    if (e.status === 401) { me.state = "key"; $("sheet").close(); draw(); return; }
    if (el?.matches("form") && $("wrong")) say(e.message); else toast(e.message);
    if (!(e.status >= 0) && e.constructor !== Error) console.error(e);
  } finally {
    if (el) delete el.dataset.busy;
  }
}

document.addEventListener("click", (e) => {
  const line = e.target.closest("summary");
  if (line) return toggle(e, line.parentNode);
  const b = e.target.closest("[data-do]");
  if (b) { if (!b.disabled) run(() => ACTIONS[b.dataset.do](b), b); return; }
  // A press outside closes the panel, but not a panel with a text that is not saved.
  if (e.target === $("sheet") && !memory.unsaved()) $("sheet").close();
});
document.addEventListener("submit", (e) => {
  e.preventDefault();
  const f = e.target, button = f.querySelector(".go:not([type=button])");
  if (button) button.disabled = true;
  run(FORMS[f.dataset.form], f).finally(() => { if (button) button.disabled = false; });
});
document.addEventListener("input", (e) => TYPED[e.target.id]?.(e.target));
document.addEventListener("change", (e) => {
  const el = e.target, f = SETS[el.dataset.set] ?? settings.sets[el.id];
  if (f) run(() => f(el.value));
});
const PAGE_OPENED = { today: today.opened, maintain: maintain.opened };
/** A line opens or closes. Its content is made when it opens. */
function toggle(e, line) {
  const name = line.dataset.fold, open = !line.open;
  opened[name] = open;
  if (line.matches(".part")) return; // the browser opens it
  e.preventDefault();
  draw();
  if (open) run(() => PAGE_OPENED[route.page]?.(name));
}

document.addEventListener("keydown", (e) => {
  if (e.key !== "/" || e.ctrlKey || e.metaKey || e.target.closest("input, textarea, select, dialog")) return;
  e.preventDefault();
  if (route.page !== "memories") location.hash = "#memories";
  setTimeout(() => $("q")?.focus(), 60);
});
$("sheet").addEventListener("cancel", (e) => { if (memory.unsaved()) { e.preventDefault(); toast("Save the text or cancel it first"); } });
$("sheet").addEventListener("close", () => { document.body.append($("toast")); });

/** Shows the page of the address, and the memory that it names. */
async function start() {
  await show();
  const id = Number(route.params.get("open") ?? route.params.get("select"));
  if (id && me.state === "ok") run(() => memory.openMemory(id));
}
addEventListener("hashchange", start);
addEventListener("online", () => refresh(true));
document.addEventListener("visibilitychange", () => { if (!document.hidden && me.state === "ok" && !$("sheet").open) refresh(); });

start();
