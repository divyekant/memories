/* ==========================================================================
   Memories Web UI v2 — App Module
   ========================================================================== */

import {
  editableField, actionBadge, approvalToggle, bulkSelectMode, memoryCard, timelineEvent, comparisonPanel,
  figure, figures, section, defList, status, emptyState, errorState, loadingState,
  sourcePath, iconButton, topList, barRow,
} from "./components.js?v=8";
import { h, richText, formatNumber, formatBytes, timeAgo, confidenceColor, confidenceBar, linkTypeColor } from "./utils.js?v=8";
import { icon, mountIcons } from "./icons.js?v=8";
export { h, formatNumber, timeAgo, confidenceColor, confidenceBar, linkTypeColor };

// -- Config & State --------------------------------------------------------

const API_KEY_STORAGE = "memories-api-key";
const THEME_STORAGE = "memories-theme";

const state = {
  apiKey: localStorage.getItem(API_KEY_STORAGE) || "",
  currentPage: null,
};

// Page-scoped callbacks (set by active page, used by global search)
const pageCallbacks = { search: null, reset: null };

// -- API Helper ------------------------------------------------------------

export function authHeaders(hasBody = false) {
  const headers = {};
  if (hasBody) headers["Content-Type"] = "application/json";
  if (state.apiKey) headers["X-API-Key"] = state.apiKey;
  return headers;
}

// Simple response cache (30s TTL) to avoid re-fetching on page navigation
const _apiCache = new Map();
const CACHE_TTL = 30_000;

function _cacheKey(path, options) {
  if (options?.method && options.method !== "GET") return null;
  if (options?.body) return null;
  return path;
}

export async function api(path, options = {}) {
  const defaults = {
    headers: authHeaders(!!options.body),
  };
  const merged = {
    ...defaults,
    ...options,
    headers: { ...defaults.headers, ...(options.headers || {}) },
  };

  // Check cache for GET requests
  const ck = _cacheKey(path, options);
  if (ck && _apiCache.has(ck)) {
    const cached = _apiCache.get(ck);
    if (Date.now() - cached.ts < CACHE_TTL) return cached.data;
    _apiCache.delete(ck);
  }

  const resp = await fetch(path, merged);
  if (!resp.ok) {
    let detail;
    const ct = resp.headers.get("content-type") || "";
    if (ct.includes("application/json")) {
      try {
        const data = await resp.json();
        detail = typeof data.detail === "string"
          ? data.detail
          : data.detail?.message || JSON.stringify(data);
      } catch {
        detail = `HTTP ${resp.status}`;
      }
    } else {
      detail = await resp.text();
    }
    throw new Error(detail || `HTTP ${resp.status}`);
  }
  const ct = resp.headers.get("content-type") || "";
  let result;
  if (ct.includes("application/json")) {
    result = await resp.json();
  } else {
    result = await resp.text();
  }

  // Cache GET responses
  if (ck) _apiCache.set(ck, { data: result, ts: Date.now() });

  return result;
}

// Bust cache for a path (after mutations)
export function invalidateCache(path) {
  if (path) _apiCache.delete(path);
  else _apiCache.clear();
}

// -- State Accessors -------------------------------------------------------

export function getState() {
  return state;
}

export function setApiKey(key) {
  state.apiKey = key;
  if (key) {
    localStorage.setItem(API_KEY_STORAGE, key);
  } else {
    localStorage.removeItem(API_KEY_STORAGE);
  }
  invalidateCache();
  syncKeyStatus();
}

function syncKeyStatus() {
  const el = document.getElementById("apiKeyStatus");
  if (!el) return;
  el.replaceChildren(icon("key", 16), h("span", null, state.apiKey ? "Key saved" : "No key"));
  el.title = state.apiKey ? "An API key is saved in this browser" : "Save an API key in this browser";
  el.classList.toggle("key-active", !!state.apiKey);
  el.classList.toggle("key-inactive", !state.apiKey);
}

// -- Theme System ----------------------------------------------------------

function getSystemTheme() {
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function applyTheme(theme) {
  if (theme === "system") {
    document.documentElement.setAttribute("data-theme", getSystemTheme());
  } else {
    document.documentElement.setAttribute("data-theme", theme);
  }
}

function syncThemeButtons(choice) {
  document.querySelectorAll(".theme-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.themeChoice === choice);
    btn.setAttribute("aria-pressed", String(btn.dataset.themeChoice === choice));
  });
}

function setTheme(choice) {
  localStorage.setItem(THEME_STORAGE, choice);
  applyTheme(choice);
  syncThemeButtons(choice);
}

function initTheme() {
  const saved = localStorage.getItem(THEME_STORAGE) || "system";
  applyTheme(saved);
  syncThemeButtons(saved);

  // Bind theme buttons
  document.querySelectorAll(".theme-btn").forEach((btn) => {
    btn.addEventListener("click", () => setTheme(btn.dataset.themeChoice));
  });

  // Listen for OS theme changes (applies when preference is "system")
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    const current = localStorage.getItem(THEME_STORAGE) || "system";
    if (current === "system") {
      applyTheme("system");
    }
  });
}

// -- Router ----------------------------------------------------------------

const pages = {};

export function registerPage(name, renderFn) {
  pages[name] = renderFn;
}

/** Put the controls of the active page beside the page title. */
function setPageActions(...els) {
  document.getElementById("pageActions")?.replaceChildren(...els);
}

function periodSelect(value, onChange) {
  const names = { today: "Today", "7d": "Last 7 days", "30d": "Last 30 days", all: "All time" };
  const sel = h("select", { className: "select", "aria-label": "Period" },
    ...Object.entries(names).map(([v, label]) => h("option", { value: v, selected: v === value }, label)));
  sel.addEventListener("change", () => onChange(sel.value));
  return sel;
}

function navigate(page) {
  const contentEl = document.getElementById("content");
  const titleEl = document.getElementById("pageTitle");
  if (!contentEl) return;

  // Clean up old content
  contentEl.innerHTML = "";
  contentEl.className = `content-area page-${page}`;
  setPageActions();

  // Update nav active state
  document.querySelectorAll(".nav-item").forEach((item) => {
    item.classList.toggle("active", item.dataset.page === page);
    if (item.dataset.page === page) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });

  // Update page title
  const titles = {
    dashboard: "Dashboard",
    memories: "Memories",
    extractions: "Extractions",
    keys: "API keys",
    health: "Health",
    performance: "Performance",
    settings: "Settings",
  };
  if (titleEl) {
    titleEl.textContent = titles[page] || page;
  }

  state.currentPage = page;

  document.title = `${titles[page] || "Page not found"} | Memories`;
  if (pages[page]) {
    pages[page](contentEl);
  } else {
    if (titleEl) titleEl.textContent = "Page not found";
    contentEl.appendChild(emptyState({
      iconName: "alert",
      title: "This page does not exist",
      text: `There is no page at #/${page}.`,
      action: h("a", { className: "btn", href: "#/dashboard" }, "Open the dashboard"),
    }));
  }
}

function parseHash() {
  const hash = window.location.hash || "#/dashboard";
  const page = hash.replace("#/", "").split("?")[0].split("/")[0];
  return page || "dashboard";
}

function initRouter() {
  window.addEventListener("hashchange", () => {
    navigate(parseHash());
  });

  // Initial route
  navigate(parseHash());
}

// -- Toast Notifications ---------------------------------------------------

/**
 * Show a toast notification.
 * @param {string} message - Toast text
 * @param {"success"|"error"|"warning"|"info"} [type="info"] - Toast type
 * @param {{ label: string, onClick: Function }|null} [action=null] - Optional action button
 */
export function showToast(message, type = "info", action = null) {
  const container = document.getElementById("toastContainer");
  if (!container) return;

  const icons = { success: "check", error: "alert", warning: "alert", info: "memories" };
  const children = [h("span", { className: "toast-icon" }, icon(icons[type] || "memories")), h("span", { className: "toast-text" }, message)];
  if (action && action.label && action.onClick) {
    children.push(h("button", {
      className: "toast-action-btn",
      onclick: (e) => { e.stopPropagation(); action.onClick(); toast.remove(); },
    }, action.label));
  }

  const toast = h("div", { className: `toast toast-${type}` }, ...children);
  container.appendChild(toast);

  // Longer dismiss time (8s) when action is present, normal (4s) without
  setTimeout(() => {
    toast.classList.add("toast-exit");
    toast.addEventListener("animationend", () => {
      toast.remove();
    });
  }, action ? 8000 : 4000);
}

// -- Modal Helper ----------------------------------------------------------

let modalReturnFocus = null;

export function showModal(renderFn, { wide = false } = {}) {
  const overlay = document.getElementById("modalOverlay");
  const content = document.getElementById("modalContent");
  if (!overlay || !content) return;

  if (overlay.hidden) modalReturnFocus = document.activeElement;
  content.innerHTML = "";
  content.classList.toggle("modal-content--wide", wide);
  renderFn(content);
  const title = content.querySelector(".modal-title");
  if (title) content.setAttribute("aria-label", title.textContent);
  overlay.hidden = false;
  (content.querySelector("textarea, input, select") || content).focus();
}

export function hideModal() {
  const overlay = document.getElementById("modalOverlay");
  if (!overlay || overlay.hidden) return;
  overlay.hidden = true;
  if (modalReturnFocus?.isConnected) modalReturnFocus.focus();
  modalReturnFocus = null;
}

/** A form control with its label. note: one line of help below the control. */
function field(label, control, note) {
  control.id ||= `field-${++fieldCount}`;
  return h("div", { className: "field" },
    h("label", { className: "modal-label", htmlFor: control.id }, label),
    control,
    note ? h("p", { className: "field-note" }, note) : null);
}
let fieldCount = 0;

/** Input or textarea with its value set as a property. */
function textInput({ value = "", tag = "input", ...attrs } = {}) {
  const el = h(tag, tag === "input" ? { type: "text", className: "input", ...attrs } : { className: "input textarea", ...attrs });
  el.value = value;
  return el;
}

function selectInput(options, value, attrs = {}) {
  return h("select", { className: "select", ...attrs },
    ...options.map((opt) => {
      const [v, label] = Array.isArray(opt) ? opt : [opt, opt];
      return h("option", { value: v, selected: v === value }, label);
    }));
}

/** Button that shows busyLabel while action runs. An error shows as a toast. */
function actionButton(label, busyLabel, action, className = "btn btn-primary") {
  const btn = h("button", {
    type: "button",
    className,
    onClick: async () => {
      btn.disabled = true;
      btn.textContent = busyLabel;
      try {
        await action();
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        btn.disabled = false;
        btn.textContent = label;
      }
    },
  }, label);
  return btn;
}

function modalActions(...buttons) {
  return h("div", { className: "modal-actions" }, h("button", { type: "button", className: "btn", onClick: hideModal }, "Cancel"), ...buttons);
}

/** Ask before an action that is hard to undo. */
function confirmModal({ title, text, confirmLabel, busyLabel, onConfirm }) {
  showModal((content) => content.append(
    h("h2", { className: "modal-title" }, title),
    h("p", { className: "modal-text" }, text),
    modalActions(actionButton(confirmLabel, busyLabel, async () => { await onConfirm(); hideModal(); }, "btn btn-danger"))));
}

function memoryCount(n) {
  return `${n.toLocaleString()} ${n === 1 ? "memory" : "memories"}`;
}

/** Read a required field, or stop the action with a message. */
function required(input, message) {
  const value = input.value.trim();
  if (!value) { input.focus(); throw new Error(message); }
  return value;
}

/** Merge memories into a new one. onDone(message) runs after the merge. */
async function showMergeModal(selectedIds, onDone) {
  let memories;
  try {
    const resp = await api("/memory/get-batch", { method: "POST", body: JSON.stringify({ ids: selectedIds }) });
    memories = resp.memories || [];
  } catch (err) {
    showToast(`The memories did not load: ${err.message}`, "error");
    return;
  }
  if (memories.length < 2) { showToast("The selected memories did not load", "warning"); return; }

  showModal((content) => {
    const mergedText = textInput({ tag: "textarea", rows: 6, value: memories.map((m) => m.text || "").join("\n\n") });
    const source = textInput({ value: memories[0].source || "" });
    content.append(
      h("h2", { className: "modal-title" }, `Merge ${memoryCount(memories.length)}`),
      h("p", { className: "modal-text" }, "The merge makes one new memory and archives the originals."));
    for (let i = 0; i < memories.length; i += 2) {
      const memB = memories[i + 1] || null;
      content.appendChild(comparisonPanel({ memA: memories[i], memB, labelA: `#${memories[i].id}`, labelB: memB ? `#${memB.id}` : "" }));
    }
    content.append(
      field("Merged text", mergedText),
      field("Source", source),
      modalActions(actionButton("Merge and archive originals", "Merging\u2026", async () => {
        const result = await api("/memory/merge", {
          method: "POST",
          body: JSON.stringify({
            ids: selectedIds,
            merged_text: required(mergedText, "Enter the merged text"),
            source: required(source, "Enter a source"),
          }),
        });
        await onDone(`Merged into #${result.id}. ${memoryCount(result.archived.length)} archived.`);
      })));
  }, { wide: true });
}

function initModal() {
  const overlay = document.getElementById("modalOverlay");
  const content = document.getElementById("modalContent");
  if (!overlay || !content) return;
  // A drag that starts in the dialog and ends on the overlay must not close it.
  let pressedOverlay = false;
  overlay.addEventListener("pointerdown", (e) => { pressedOverlay = e.target === overlay; });
  overlay.addEventListener("click", (e) => { if (e.target === overlay && pressedOverlay) hideModal(); });
  document.addEventListener("keydown", (e) => {
    if (overlay.hidden) return;
    if (e.key === "Escape") { hideModal(); return; }
    if (e.key !== "Tab") return;
    const items = [...content.querySelectorAll("a[href], button, input, select, textarea")].filter((el) => !el.disabled);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === content)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
}

// ==========================================================================
//  Dashboard Page
// ==========================================================================

registerPage("dashboard", async (container) => {
  container.replaceChildren(loadingState());

  try {
    const [stats, extractStatus, folderData] = await Promise.all([
      api("/stats"),
      api("/extract/status"),
      api("/folders").catch(() => null),
    ]);
    const total = stats.total_memories || 0;
    // The list is in ID order, so the newest records are the last ones.
    const latestCount = 5;
    const latest = total
      ? await api(`/memories?offset=${Math.max(0, total - latestCount)}&limit=${latestCount}`)
        .then((d) => (d.memories || []).slice().reverse())
        .catch(() => [])
      : [];
    if (!container.isConnected || state.currentPage !== "dashboard") return;
    container.innerHTML = "";

    // Hero: the size of the store and where the memories come from
    const lastSaved = stats.last_updated || latest[0]?.created_at;
    const hero = h("section", { className: "hero" },
      h("div", { className: "hero-head" },
        h("p", { className: "hero-figure" },
          h("span", { className: "hero-number" }, total.toLocaleString()),
          h("span", { className: "hero-unit" }, total === 1 ? "memory" : "memories")),
        lastSaved ? h("p", { className: "hero-sub" }, `Last saved ${timeAgo(lastSaved)}`) : null
      )
    );
    const folders = (folderData?.folders || []).filter((f) => f.count > 0);
    if (folders.length) hero.appendChild(sourceBar(folders));
    container.appendChild(hero);

    if (!total) {
      container.appendChild(emptyState({
        title: "Nothing is saved yet",
        text: "Your assistants save memories here when their hooks run. You can also write the first one yourself.",
        action: h("a", { className: "btn btn-primary", href: "#/memories?create=1" }, "Create a memory"),
      }));
    }

    const columns = h("div", { className: "columns" });
    if (latest.length) {
      columns.appendChild(section("Latest", {
        actions: [h("a", { className: "text-link", href: "#/memories" }, "All memories")],
      }, h("div", { className: "panel panel--list" },
        ...latest.map((mem) => memoryCard(mem, {
          onActivate: (id) => { window.location.hash = `#/memories?select=${id}`; },
        })))));
    }
    columns.appendChild(section("Server", {}, h("div", { className: "panel" }, defList([
      ["Extraction", extractStatus.enabled ? status("Active", "success") : status("Off", "warning")],
      ["Embedding model", h("span", { className: "font-mono" }, stats.model || "Not available")],
      ["Dimensions", String(stats.dimension ?? "Not available")],
      ...indexSizeRow(stats),
      ["Backups", String(stats.backup_count ?? 0)],
    ]))));
    container.appendChild(columns);

    // Usage
    const usageContainer = h("div", { id: "dashboardUsage" });
    let period = "7d";
    const sessionInput = h("input", {
      type: "search",
      placeholder: "Session ID (optional)",
      "aria-label": "Session ID",
      className: "input",
    });

    async function loadUsage() {
      const sessionId = sessionInput.value.trim();
      usageContainer.classList.add("is-loading");
      try {
        const searchParams = new URLSearchParams({ period });
        if (sessionId) searchParams.set("session_id", sessionId);
        const usage = await api(`/usage?${searchParams.toString()}`);
        const ops = usage.operations || {};
        const count = (name) => formatNumber(ops[name]?.total || 0);
        const totalOps = Object.values(ops).reduce((sum, o) => sum + (o.total || 0), 0);
        const ext = usage.extraction || {};
        const estCost = ext.estimated_cost_usd;

        usageContainer.replaceChildren(figures(
          figure("Searches", count("search")),
          figure("Adds", count("add")),
          figure("Extraction calls", formatNumber(ext.total_calls || 0)),
          figure("Extraction cost", estCost != null ? `$${estCost.toFixed(2)}` : "\u2014", "estimate"),
          figure("All operations", formatNumber(totalOps))
        ));

        const rows = Object.entries(ops).filter(([, o]) => o.total > 0).sort((a, b) => b[1].total - a[1].total);
        if (rows.length) {
          usageContainer.appendChild(h("div", { className: "panel panel--table" }, h("table", { className: "data-table data-table--top" },
            h("thead", null, h("tr", null,
              h("th", null, "Operation"),
              h("th", { className: "num" }, "Total"),
              h("th", null, "Top sources"),
              h("th", null, "Top clients"),
              h("th", null, "Invocation"))),
            h("tbody", null, ...rows.map(([name, o]) => h("tr", null,
              h("td", null, name.charAt(0).toUpperCase() + name.slice(1)),
              h("td", { className: "num" }, h("b", null, formatNumber(o.total))),
              h("td", null, topList(o.by_source, formatNumber)),
              h("td", null, topList(o.by_client, formatNumber)),
              h("td", null, topList(o.by_invocation, formatNumber)))))
          )));
        }
        if (ext.total_calls > 0) usageContainer.appendChild(tokenTable(ext.by_model || {}));
      } catch (err) {
        usageContainer.replaceChildren(errorState("The usage data did not load", err));
      } finally {
        usageContainer.classList.remove("is-loading");
      }
    }

    sessionInput.addEventListener("change", loadUsage);
    sessionInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") loadUsage();
    });
    container.appendChild(section("Usage", {
      actions: [sessionInput, periodSelect(period, (v) => { period = v; loadUsage(); })],
    }, usageContainer));
    await loadUsage();
  } catch (err) {
    container.replaceChildren(errorState("The dashboard did not load", err));
  }
});

/**
 * One bar for the whole store: each part is a source folder, the largest first.
 * A part opens the Memories page with that source.
 */
function sourceBar(folders) {
  const sorted = folders.slice().sort((a, b) => b.count - a.count);
  const total = sorted.reduce((sum, f) => sum + f.count, 0);
  const shown = sorted.slice(0, 6);
  const rest = sorted.slice(6).reduce((sum, f) => sum + f.count, 0);
  const parts = shown.map((f, i) => ({ ...f, step: i, href: `#/memories?source=${encodeURIComponent(f.name)}` }));
  if (rest) parts.push({ name: `${sorted.length - 6} other sources`, count: rest, step: 6 });
  const pct = (f) => {
    const v = (f.count / total) * 100;
    return v < 1 ? "<1%" : `${Math.round(v)}%`;
  };
  const cell = (f, className, ...children) => h(f.href ? "a" : "span", {
    className, href: f.href || null, dataset: { step: f.step },
  }, ...children);

  const bar = h("div", { className: "source-bar" }, ...parts.map((f) => {
    const part = cell(f, "source-bar-part", f.count / total > 0.08 ? h("span", null, pct(f)) : null);
    part.style.flexGrow = f.count;
    part.title = `${f.name}: ${f.count.toLocaleString()} (${pct(f)})`;
    if (f.href) part.tabIndex = -1; // The legend below has the same links for the keyboard.
    return part;
  }));
  bar.setAttribute("aria-hidden", "true");
  return h("div", { className: "source-breakdown" }, bar,
    h("ul", { className: "source-legend", "aria-label": "Memories by source" }, ...parts.map((f) => h("li", null, cell(f, "source-legend-item",
      h("span", { className: "source-swatch", dataset: { step: f.step } }),
      h("span", { className: "source-legend-name" }, f.name),
      h("b", null, f.count.toLocaleString()))))));
}

/** The Rust server keeps its index in Qdrant and reports a size of 0. Then there is no row. */
function indexSizeRow(stats) {
  return stats.index_size_bytes ? [["Index size", formatBytes(stats.index_size_bytes)]] : [];
}

/** Tokens by model. Used by the Dashboard and by Extractions. */
function tokenTable(byModel) {
  const rows = Object.entries(byModel).sort((a, b) => (b[1].calls || 0) - (a[1].calls || 0));
  return h("div", { className: "panel panel--table" }, h("table", { className: "data-table" },
    h("thead", null, h("tr", null,
      h("th", null, "Extraction model"),
      h("th", { className: "num" }, "Calls"),
      h("th", { className: "num" }, "Input tokens"),
      h("th", { className: "num" }, "Output tokens"))),
    h("tbody", null, ...rows.map(([model, d]) => h("tr", null,
      h("td", { className: "font-mono" }, model),
      h("td", { className: "num" }, formatNumber(d.calls || 0)),
      h("td", { className: "num" }, formatNumber(d.input_tokens || 0)),
      h("td", { className: "num" }, formatNumber(d.output_tokens || 0)))))));
}

// ==========================================================================
//  Memories Page
// ==========================================================================

registerPage("memories", async (container) => {
  const memState = { offset: 0, limit: 20, source: "", total: 0, selected: null, view: "list", searchQuery: "", searchResults: null, sourcePrefixes: [], bulkMode: false, bulkSelect: null };
  const CATEGORIES = ["detail", "decision", "learning"];

  // -- Bulk action handlers --
  async function finishBulk(message) {
    invalidateCache();
    hideModal();
    showToast(message, "success");
    if (memState.bulkSelect) memState.bulkSelect.deselectAll();
    memState.bulkMode = false;
    memState.bulkSelect = null;
    memState.selected = null;
    if (memState.searchQuery) await searchMemories(memState.searchQuery);
    else await loadMemories();
  }

  async function bulkArchive(ids) {
    if (ids.length === 0) return;
    try {
      await api("/memory/archive-batch", { method: "POST", body: JSON.stringify({ ids }) });
      await finishBulk(`${memoryCount(ids.length)} archived`);
    } catch (err) { showToast(err.message, "error"); }
  }

  function bulkDelete(ids) {
    if (ids.length === 0) return;
    confirmModal({
      title: `Delete ${memoryCount(ids.length)}?`,
      // The server makes a snapshot only for more than 10 memories.
      text: `${ids.length > 10 ? "The server takes a snapshot first. An administrator can restore it." : "You cannot undo this."} Pinned memories stay.`,
      confirmLabel: "Delete",
      busyLabel: "Deleting\u2026",
      onConfirm: async () => {
        const result = await api("/memory/delete-batch", { method: "POST", body: JSON.stringify({ ids }) });
        const pinned = result.skipped_pinned?.length || 0;
        await finishBulk(`${memoryCount(result.deleted_count ?? ids.length)} deleted${pinned ? `, ${pinned} pinned kept` : ""}`);
      },
    });
  }

  const patchAll = (ids, patch) => Promise.all(ids.map((id) =>
    api(`/memory/${id}`, { method: "PATCH", body: JSON.stringify(patch) })));

  function bulkRetag(ids) {
    if (ids.length === 0) return;
    showModal((content) => {
      const category = selectInput(CATEGORIES, "detail");
      content.append(
        h("h2", { className: "modal-title" }, `Retag ${memoryCount(ids.length)}`),
        field("Category", category),
        modalActions(actionButton("Retag", "Retagging\u2026", async () => {
          await patchAll(ids, { metadata_patch: { category: category.value } });
          await finishBulk(`${memoryCount(ids.length)} retagged to ${category.value}`);
        })));
    });
  }

  function bulkResource(ids) {
    if (ids.length === 0) return;
    showModal((content) => {
      const source = textInput({ placeholder: "client/project" });
      content.append(
        h("h2", { className: "modal-title" }, `Re-source ${memoryCount(ids.length)}`),
        field("New source", source),
        modalActions(actionButton("Re-source", "Updating\u2026", async () => {
          const newSource = required(source, "Enter a source");
          await patchAll(ids, { source: newSource });
          await finishBulk(`${memoryCount(ids.length)} moved to ${newSource}`);
        })));
    });
  }

  function bulkMerge(ids) {
    if (ids.length < 2) { showToast("Select 2 or more memories to merge", "warning"); return; }
    showMergeModal(ids, finishBulk);
  }

  // -- Delete handler --
  function deleteMemory(id) {
    confirmModal({
      title: "Delete this memory?",
      text: "You cannot undo this. To keep the memory out of searches but not lose it, archive it.",
      confirmLabel: "Delete",
      busyLabel: "Deleting\u2026",
      onConfirm: async () => {
        await api(`/memory/${id}`, { method: "DELETE" });
        invalidateCache();
        showToast("Memory deleted", "success");
        memState.selected = null;
        memState.offset = 0;
        await loadMemories();
      },
    });
  }

  // -- Create memory modal --
  function showCreateMemoryModal() {
    showModal((content) => {
      const text = textInput({ tag: "textarea", rows: 5, placeholder: "One fact, decision or lesson" });
      const source = textInput({ placeholder: "client/project", value: localStorage.getItem("memories-last-source") || memState.source });
      const category = selectInput(CATEGORIES, "detail");
      content.append(
        h("h2", { className: "modal-title" }, "Create a memory"),
        field("Memory", text),
        h("div", { className: "field-row" }, field("Source", source), field("Category", category)),
        modalActions(actionButton("Create", "Creating\u2026", async () => {
          const body = {
            text: required(text, "Enter the memory text"),
            source: required(source, "Enter a source"),
            metadata: { category: category.value },
          };
          await api("/memory/add", { method: "POST", body: JSON.stringify(body) });
          localStorage.setItem("memories-last-source", body.source);
          invalidateCache();
          hideModal();
          showToast("Memory created", "success");
          memState.offset = 0;
          await loadMemories();
        })));
    });
  }

  // -- Extraction modal: form, then a review of each proposed change --
  function showExtractionModal() {
    showModal((content) => {
      const text = textInput({ tag: "textarea", rows: 8, placeholder: "Paste a conversation" });
      const source = textInput({ placeholder: "client/project", value: localStorage.getItem("memories-last-source") || memState.source });
      const mode = selectInput([["stop", "Standard"], ["pre_compact", "Thorough"]], "stop");
      const preview = h("input", { type: "checkbox", checked: true });
      const inputs = [text, source, mode, preview];

      async function pollJob(jobId) {
        const deadline = Date.now() + 120_000;
        for (;;) {
          // A cached reply would hide the end of the job.
          invalidateCache(`/memory/extract/${jobId}`);
          const job = await api(`/memory/extract/${jobId}`);
          if (job.status === "completed") return job;
          if (job.status === "failed") throw new Error(job.error || "The extraction failed");
          if (Date.now() > deadline) throw new Error("The extraction did not finish in 2 minutes");
          await new Promise((r) => setTimeout(r, 1000));
        }
      }

      async function extract() {
        const body = {
          messages: required(text, "Paste a conversation"),
          source: required(source, "Enter a source"),
          context: mode.value,
          dry_run: preview.checked,
        };
        localStorage.setItem("memories-last-source", body.source);
        inputs.forEach((el) => { el.disabled = true; });
        try {
          const { job_id: jobId } = await api("/memory/extract", { method: "POST", body: JSON.stringify(body) });
          if (!jobId) throw new Error("The server did not return a job");
          const { result = {} } = await pollJob(jobId);
          if (body.dry_run) {
            showExtractionReview(content, result.actions || [], body.source);
            return;
          }
          invalidateCache();
          hideModal();
          showToast(`Extraction done: ${result.stored_count || 0} added, ${result.updated_count || 0} updated`, "success");
          memState.offset = 0;
          await loadMemories();
        } finally {
          inputs.forEach((el) => { el.disabled = false; });
        }
      }

      content.append(
        h("h2", { className: "modal-title" }, "Extract memories"),
        h("div", { className: "extract-form" },
          field("Conversation", text),
          h("div", { className: "field-row" }, field("Source", source), field("Depth", mode)),
          h("label", { className: "check-row" }, preview, "Show me the changes before the server saves them")),
        modalActions(actionButton("Extract", "Extracting\u2026", extract)));
    }, { wide: true });
  }

  function showExtractionReview(content, actions, source) {
    const states = actions.map((a) => (a.action === "NOOP" ? "skipped" : "approved"));
    const relation = (a) => {
      if (a.action === "NOOP" && a.existing_id != null) return `Almost the same as memory #${a.existing_id}`;
      if (a.old_id == null) return null;
      return {
        CONFLICT: `In conflict with memory #${a.old_id}`,
        UPDATE: `Replaces the text of memory #${a.old_id}`,
        DELETE: `Deletes memory #${a.old_id}`,
      }[a.action] || null;
    };

    function render() {
      const total = (name) => states.filter((s) => s === name).length;
      const approved = total("approved");
      const setAll = (next) => { states.forEach((_, i) => { if (actions[i].action !== "NOOP") states[i] = next; }); render(); };
      const commitLabel = `Save ${approved} ${approved === 1 ? "change" : "changes"}`;
      const commit = actionButton(commitLabel, "Saving\u2026", async () => {
        await api("/memory/extract/commit", {
          method: "POST",
          body: JSON.stringify({ actions: actions.map((a, i) => ({ ...a, approved: states[i] === "approved" })), source }),
        });
        invalidateCache();
        hideModal();
        showToast(`${approved} ${approved === 1 ? "change" : "changes"} saved`, "success");
        memState.offset = 0;
        await loadMemories();
      });
      commit.disabled = approved === 0;

      content.replaceChildren(
        h("h2", { className: "modal-title" }, "Review the changes"),
        h("div", { className: "extract-shortcuts" },
          h("button", { type: "button", className: "btn btn-sm", onClick: () => setAll("approved") }, "Approve all"),
          h("button", { type: "button", className: "btn btn-sm", onClick: () => setAll("rejected") }, "Reject all"),
          h("span", { className: "extract-summary" }, `${approved} approved, ${total("rejected")} rejected, ${total("skipped")} skipped`)),
        h("div", { className: "extract-results" }, ...actions.map((action, i) => {
          const note = relation(action);
          return h("div", { className: `extract-fact${action.action === "NOOP" ? " extract-fact--noop" : ""}` },
            actionBadge(action.action),
            h("div", { className: "extract-fact-body" },
              h("div", { className: "extract-fact-text" }, action.fact?.text || action.text || ""),
              note ? h("div", { className: "extract-fact-note" }, note) : null),
            approvalToggle({ state: states[i], onChange: (next) => { states[i] = next; render(); } }));
        })),
        modalActions(commit));
    }

    if (actions.length === 0) {
      content.replaceChildren(
        h("h2", { className: "modal-title" }, "Nothing to save"),
        h("p", { className: "modal-text" }, "The extraction found no new facts in this conversation."),
        h("div", { className: "modal-actions" }, h("button", { type: "button", className: "btn", onClick: hideModal }, "Close")));
      return;
    }
    render();
  }

  // -- Build page skeleton --
  function buildSkeleton() {
    const sourceSelect = h("select", { className: "select source-select", id: "sourceSelect", "aria-label": "Source" });
    fillSourceSelect(sourceSelect);
    sourceSelect.addEventListener("change", (e) => {
      memState.source = e.target.value;
      memState.offset = 0;
      memState.selected = null;
      const query = memState.searchQuery;
      if (query) searchMemories(query);
      else loadMemories();
    });

    const viewToggle = h("div", { className: "view-toggle", role: "group", "aria-label": "View" },
      ...[["list", "List view"], ["grid", "Grid view"]].map(([view, label]) =>
        h("button", {
          type: "button", className: "icon-btn", title: label, "aria-label": label, dataset: { view },
          onClick: () => { memState.view = view; renderContent(); },
        }, icon(view))));

    const selectToggleBtn = h("button", {
      type: "button",
      className: "bulk-select-toggle btn",
      onClick: () => {
        memState.bulkMode = !memState.bulkMode;
        if (!memState.bulkMode) memState.bulkSelect = null;
        renderContent();
      },
    });

    setPageActions(
      h("button", { type: "button", className: "btn extract-btn", onClick: showExtractionModal }, icon("extractions"), h("span", null, "Extract")),
      h("button", { type: "button", className: "create-memory-btn btn btn-primary", onClick: showCreateMemoryModal }, icon("plus"), h("span", null, "Create"))
    );

    container.replaceChildren(
      h("div", { className: "memories-toolbar" }, sourceSelect, h("span", { className: "memories-summary", id: "memoriesSummary" }), viewToggle, selectToggleBtn),
      h("div", { id: "memoriesContent", className: "memories-content" }),
      h("div", { className: "pagination", id: "memoriesPagination" })
    );
  }

  function fillSourceSelect(sel) {
    const names = memState.sourcePrefixes.slice();
    if (memState.source && !names.includes(memState.source)) names.unshift(memState.source);
    sel.replaceChildren(
      h("option", { value: "" }, "All sources"),
      ...names.map((name) => h("option", { value: name, selected: name === memState.source }, name)));
  }

  function syncToolbar() {
    container.querySelectorAll(".view-toggle .icon-btn").forEach((btn) => {
      const on = btn.dataset.view === memState.view;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", String(on));
    });
    const selectBtn = container.querySelector(".bulk-select-toggle");
    if (selectBtn) {
      selectBtn.classList.toggle("active", memState.bulkMode);
      selectBtn.textContent = memState.bulkMode ? "Done" : "Select";
    }
    const summary = document.getElementById("memoriesSummary");
    if (summary) {
      const n = memState.searchResults ? memState.searchResults.length : memState.total;
      summary.replaceChildren(memState.searchResults
        ? h("span", null, `${n} ${n === 1 ? "result" : "results"} for \u201C${memState.searchQuery}\u201D`)
        : h("span", null, `${n.toLocaleString()} ${n === 1 ? "memory" : "memories"}`));
      if (memState.searchResults) {
        summary.appendChild(h("button", { type: "button", className: "text-link", onClick: clearSearch }, "Clear search"));
      }
    }
  }

  function clearSearch() {
    const globalSearch = document.getElementById("globalSearch");
    if (globalSearch) globalSearch.value = "";
    memState.offset = 0;
    memState.selected = null;
    loadMemories();
  }

  // -- Render content based on current view mode --
  function renderContent() {
    const contentDiv = document.getElementById("memoriesContent");
    if (!contentDiv) return;
    contentDiv.innerHTML = "";
    syncToolbar();
    renderPagination();

    const memories = memState.searchResults || memState.memories || [];

    if (memories.length === 0) {
      contentDiv.appendChild(memState.searchResults
        ? emptyState({ iconName: "search", title: "No memory matches this search", text: "Use other words, or set the source to All sources." })
        : emptyState({
          title: memState.source ? `No memories in ${memState.source}` : "No memories yet",
          text: "Assistants save memories here when their hooks run. You can also write one.",
          action: h("button", { type: "button", className: "btn btn-primary", onClick: showCreateMemoryModal }, "Create a memory"),
        }));
      return;
    }

    if (memState.bulkMode) {
      memState.bulkSelect = bulkSelectMode({
        items: memories,
        onSelectionChange: (ids) => {
          contentDiv.querySelectorAll("[data-mem-id]").forEach((el) => {
            const on = ids.includes(Number(el.dataset.memId));
            el.classList.toggle("selected", on);
            const box = el.querySelector(".bulk-checkbox");
            if (box) box.checked = on;
          });
        },
        actions: [
          { label: "Archive", onClick: bulkArchive },
          { label: "Retag", onClick: bulkRetag },
          { label: "Re-source", onClick: bulkResource },
          { label: "Merge", onClick: bulkMerge },
          { label: "Delete", style: "btn-danger-quiet", onClick: bulkDelete },
        ],
      });
      memState.bulkSelect.renderBar(contentDiv);
    }

    if (memState.view === "grid") {
      renderGridView(contentDiv, memories);
    } else {
      renderListView(contentDiv, memories);
    }
  }

  // -- List view: the list at the left, the open memory at the right --
  function renderListView(contentDiv, memories) {
    // A wide screen shows both parts, so open the first memory.
    const wide = window.matchMedia("(min-width: 961px)").matches;
    if (!memState.selected && !memState.bulkMode && wide) memState.selected = memories[0];

    const listPanel = h("div", { className: "memories-list-panel" }, ...memories.map(listRow));
    const detailPanel = h("div", { className: "memories-detail-panel", id: "memoryDetailPanel" });
    contentDiv.appendChild(h("div", { className: "memories-layout" }, listPanel, detailPanel));
    updateDetailPanel();
  }

  function listRow(mem) {
    const row = memoryCard(mem, {
      mode: memState.bulkMode ? "select" : "browse",
      onSelect: (id) => memState.bulkSelect.toggle(id),
      onActivate: () => openMemory(mem),
      lead: mem.rrf_score != null ? scoreBadge(mem) : null,
      extras: mem.rrf_score != null ? [feedbackButtons(mem)] : [],
    });
    row.classList.toggle("active", !memState.bulkMode && memState.selected?.id === mem.id);
    return row;
  }

  /** Show a changed memory in the list and in the detail panel. */
  function showUpdated(updated) {
    memState.selected = updated;
    for (const list of [memState.memories, memState.searchResults]) {
      const i = (list || []).findIndex((m) => m.id === updated.id);
      if (i >= 0) list[i] = { ...list[i], ...updated };
    }
    const mem = (memState.searchResults || memState.memories || []).find((m) => m.id === updated.id);
    const row = document.querySelector(`.memories-list-panel [data-mem-id="${updated.id}"]`);
    if (mem && row) row.replaceWith(listRow(mem));
    updateDetailPanel();
  }

  function openMemory(mem) {
    memState.selected = mem;
    document.querySelectorAll(".memories-list-panel .memory-item").forEach((el) => {
      el.classList.toggle("active", el.dataset.memId === String(mem.id));
    });
    document.querySelector(".memories-layout")?.classList.add("show-detail");
    updateDetailPanel();
  }

  // -- Search score. The breakdown loads on hover or focus (admin key only). --
  function scoreText(mem) {
    // rrf_score is RRF rank fusion (bounded near 1/60) — render the
    // set-relative score; fall back to raw only for legacy responses.
    const isRelative = mem.relative_score != null;
    return `${Math.round((isRelative ? mem.relative_score : mem.rrf_score) * 100)}%`;
  }

  let globalTooltip = null; // only one tooltip visible at a time
  function clearGlobalTooltip() {
    if (globalTooltip) { globalTooltip.remove(); globalTooltip = null; }
  }

  function scoreBadge(mem) {
    const badge = h("span", {
      className: "search-result-score",
      tabindex: "0",
      "aria-label": `Relevance ${scoreText(mem)} of the best result`,
    }, scoreText(mem));
    let hovering = false;

    async function show() {
      clearGlobalTooltip();
      hovering = true;
      let body;
      try {
        const explainBody = { query: memState.searchQuery, k: 20, hybrid: true };
        if (memState.source) explainBody.source_prefix = memState.source;
        const { explain = {} } = await api("/search/explain", { method: "POST", body: JSON.stringify(explainBody) });
        const scoreOf = (list) => (list || []).find((c) => c.id === mem.id)?.score.toFixed(2) ?? "None";
        body = defList([
          ["Meaning match", scoreOf(explain.vector_candidates)],
          ["Keyword match", scoreOf(explain.bm25_candidates)],
          ["Confidence", mem.confidence != null ? mem.confidence.toFixed(2) : "None"],
          ["Combined score", mem.rrf_score.toFixed(4)],
        ]);
      } catch {
        body = h("p", null, "The score details need an admin key.");
      }
      if (!hovering || !badge.isConnected) return;
      globalTooltip = h("div", { className: "score-tooltip", role: "tooltip" },
        h("div", { className: "score-tooltip-title" }, "Relevance to the best result"), body);
      document.body.appendChild(globalTooltip);
      const rect = badge.getBoundingClientRect();
      const width = globalTooltip.offsetWidth;
      const below = rect.bottom + 8 + globalTooltip.offsetHeight < window.innerHeight;
      globalTooltip.style.left = `${Math.min(Math.max(8, rect.left + rect.width / 2 - width / 2), window.innerWidth - width - 8)}px`;
      globalTooltip.style.top = below ? `${rect.bottom + 8}px` : `${rect.top - globalTooltip.offsetHeight - 8}px`;
    }
    function hide() { hovering = false; clearGlobalTooltip(); }

    badge.addEventListener("mouseenter", show);
    badge.addEventListener("mouseleave", hide);
    badge.addEventListener("focus", show);
    badge.addEventListener("blur", hide);
    return badge;
  }

  function feedbackButtons(mem) {
    const send = (signal, on, off) => async () => {
      try {
        await api("/search/feedback", {
          method: "POST",
          body: JSON.stringify({ memory_id: mem.id, query: memState.searchQuery, signal }),
        });
        on().classList.add(signal === "useful" ? "active-useful" : "active-not-useful");
        off().classList.remove("active-useful", "active-not-useful");
        showToast("Feedback saved", "success");
      } catch (err) { showToast(err.message, "error"); }
    };
    const upBtn = iconButton("up", "This result is relevant", send("useful", () => upBtn, () => downBtn), "feedback-btn");
    const downBtn = iconButton("down", "This result is not relevant", send("not_useful", () => downBtn, () => upBtn), "feedback-btn");
    return h("span", { className: "feedback-btns" }, upBtn, downBtn);
  }

  // -- Helper: PATCH a memory field and refresh --
  async function patchMemoryField(memId, patch) {
    try {
      await api(`/memory/${memId}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      invalidateCache();
      showUpdated(await api(`/memory/${memId}`));
      showToast("Memory updated", "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  // -- Action color mapping for audit events --
  const auditActionColors = {
    "memory.created": "success",
    // Legacy/backward compat (may appear in old audit entries)
    "add": "success",
    "memory.updated": "info",
    "memory.linked": "info",
    "memory.pinned": "primary",
    "memory.unpinned": "info",
    "memory.archived": "warning",
    "memory.unarchived": "info",
    "memory.merged": "info",
    // Future (events planned but not yet emitted)
    "conflict.detected": "error",
    // Legacy/backward compat (may appear in old audit entries)
    "delete": "error",
    "memory.deleted": "error",
    "extract": "primary",
    "snapshot.created": "info",
    "feedback.retracted": "warning",
    "memory.missed": "warning",
    "extraction.profile_updated": "info",
    "memory.consolidated": "info",
    "memory.pruned": "warning",
    "memory.deduplicated": "info",
    "index.rebuilt": "info",
  };

  // -- Detail panel: the open memory --
  async function updateDetailPanel() {
    const detailPanel = document.getElementById("memoryDetailPanel");
    if (!detailPanel) return;

    if (!memState.selected || memState.bulkMode) {
      detailPanel.replaceChildren(emptyState({ text: memState.bulkMode ? "Select memories in the list, then choose an action." : "Select a memory to read it." }));
      return;
    }

    const mem = memState.selected;
    detailPanel.innerHTML = "";

    const back = h("button", {
      type: "button", className: "btn btn-quiet detail-back",
      onClick: () => document.querySelector(".memories-layout")?.classList.remove("show-detail"),
    }, icon("back"), "All memories");

    // The memory itself: the largest text of the page
    const textContainer = h("div", { className: "detail-text" });
    const textField = editableField(textContainer, {
      value: mem.text || "",
      type: "text",
      label: "Memory text",
      clickToEdit: false,
      onSave: (newVal) => patchMemoryField(mem.id, { text: newVal }),
    });

    const flags = h("div", { className: "detail-flags" });
    if (mem.pinned) flags.appendChild(h("span", { className: "badge badge-primary" }, icon("pin", 14), "Pinned"));
    if (mem.archived) flags.appendChild(h("span", { className: "badge badge-muted" }, "Archived"));
    const conflictArea = h("span");
    flags.appendChild(conflictArea);
    loadConflictBadge(mem.id, conflictArea);

    const isPinned = !!mem.pinned;
    const actions = h("div", { className: "detail-actions" },
      h("button", { type: "button", className: "btn btn-quiet", onClick: () => textField.edit() }, icon("edit"), "Edit"),
      h("button", {
        type: "button", className: "btn btn-quiet", title: isPinned ? "Unpin memory" : "Pin memory",
        onClick: () => patchMemoryField(mem.id, { pinned: !isPinned }),
      }, icon("pin"), isPinned ? "Unpin" : "Pin"),
      h("button", { type: "button", className: "btn btn-quiet", onClick: () => toggleArchive(mem) }, icon("archive"), mem.archived ? "Unarchive" : "Archive"),
      h("button", { type: "button", className: "btn btn-danger-quiet", onClick: () => deleteMemory(mem.id) }, icon("trash"), "Delete")
    );

    const tabs = h("div", { className: "detail-tabs", role: "tablist" });
    const tabContent = h("div", { className: "detail-tab-content", role: "tabpanel" });
    const tabDefs = [
      { key: "overview", label: "Overview", render: () => renderOverviewTab(mem, tabContent) },
      { key: "lifecycle", label: "Lifecycle", render: () => renderLifecycleTab(mem, tabContent) },
      { key: "links", label: "Links", render: () => loadLinks(mem.id, tabContent) },
    ];
    // A change to the open memory keeps the tab. A different memory starts at the overview.
    if (memState.tabFor !== mem.id) Object.assign(memState, { tab: "overview", tabFor: mem.id });

    function renderTabs() {
      tabs.replaceChildren(...tabDefs.map(({ key, label }) => h("button", {
        type: "button",
        role: "tab",
        "aria-selected": String(memState.tab === key),
        className: `detail-tab${memState.tab === key ? " active" : ""}`,
        onClick: () => {
          if (memState.tab === key) return;
          memState.tab = key;
          renderTabs();
          tabs.querySelector(".active").focus();
        },
      }, label)));
      tabContent.innerHTML = "";
      tabDefs.find((t) => t.key === memState.tab).render();
    }

    detailPanel.appendChild(h("article", { className: "detail" },
      h("div", { className: "detail-header" }, back, actions),
      flags, textContainer, tabs, tabContent));
    detailPanel.scrollTop = 0;
    renderTabs();
  }

  async function toggleArchive(mem) {
    const wasArchived = !!mem.archived;
    const setArchived = async (archived) => {
      await api(`/memory/${mem.id}`, { method: "PATCH", body: JSON.stringify({ archived }) });
      invalidateCache();
      showUpdated(await api(`/memory/${mem.id}`));
    };
    try {
      await setArchived(!wasArchived);
      showToast(wasArchived ? "Memory unarchived" : "Memory archived", "success", {
        label: "Undo",
        onClick: () => setArchived(wasArchived).catch((err) => showToast(err.message, "error")),
      });
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  // -- Overview tab: the facts about the memory --
  function renderOverviewTab(mem, container) {
    const editable = (options) => {
      const el = h("div", { className: "meta-value" });
      editableField(el, options);
      return el;
    };
    const category = mem.category || (mem.metadata && mem.metadata.category) || "detail";
    const rows = [
      ["Source", editable({
        value: mem.source || "", type: "input", label: "Edit source",
        onSave: (newVal) => patchMemoryField(mem.id, { source: newVal }),
      })],
      ["Category", editable({
        value: category, type: "select", options: ["decision", "learning", "detail"], label: "Edit category",
        onSave: (newVal) => patchMemoryField(mem.id, { metadata_patch: { category: newVal } }),
      })],
      ["Created", mem.created_at
        ? h("span", { title: mem.created_at }, `${new Date(mem.created_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })} (${timeAgo(mem.created_at)})`)
        : "Not recorded"],
    ];
    if (mem.confidence != null) {
      rows.push(["Confidence", h("span", { className: "meta-confidence" }, confidenceBar(mem.confidence, "md"),
        mem.confidence < 1 ? h("span", { className: "decay-status" }, "Decays with time. A search that uses the memory restores it.") : null)]);
    }
    rows.push(["ID", h("span", { className: "font-mono" }, String(mem.id))]);
    container.appendChild(defList(rows));
  }

  // -- Lifecycle tab --
  async function renderLifecycleTab(mem, container) {
    const origin = detectOriginMethod(mem);
    const feedbackContainer = h("div");
    const timelineContainer = h("div", { className: "lifecycle-timeline" });
    const quiet = (text) => h("p", { className: "quiet-line" }, text);
    container.replaceChildren(
      h("div", { className: "lifecycle-origin" }, icon(origin.icon),
        h("span", null, origin.label),
        h("span", { className: "text-muted" }, mem.created_at ? timeAgo(mem.created_at) : "Date not recorded")),
      h("div", { className: "lifecycle-section" }, h("h3", { className: "sub-title" }, "Feedback"), feedbackContainer),
      h("div", { className: "lifecycle-section" }, h("h3", { className: "sub-title" }, "History"), timelineContainer)
    );

    try {
      const fbData = await api(`/search/feedback/history?memory_id=${mem.id}&limit=10`);
      const fbEntries = fbData.entries || fbData || [];
      if (!Array.isArray(fbEntries) || fbEntries.length === 0) throw new Error("empty");
      fbEntries.forEach((entry) => {
        const useful = entry.signal === "useful";
        feedbackContainer.appendChild(h("div", { className: "feedback-history-row" },
          status(useful ? "Useful" : "Not useful", useful ? "success" : "error"),
          h("span", { className: "feedback-query", title: entry.query || "" }, entry.query || ""),
          h("span", { className: "text-faint" }, entry.ts ? timeAgo(entry.ts) : ""),
          h("button", {
            type: "button",
            className: "text-link",
            onClick: async () => {
              try {
                await api(`/search/feedback/${entry.id}`, { method: "DELETE" });
                invalidateCache();
                showToast("Feedback retracted", "success");
                renderLifecycleTab(mem, container);
              } catch (err) { showToast(err.message, "error"); }
            },
          }, "Retract")));
      });
    } catch {
      feedbackContainer.replaceChildren(quiet("No feedback yet"));
    }

    try {
      const data = await api(`/audit?resource_id=${mem.id}&limit=20`);
      const entries = data.entries || data || [];
      if (!Array.isArray(entries) || entries.length === 0) throw new Error("empty");
      entries.forEach((entry) => {
        const action = entry.action || "";
        const words = action.replace(/^memory\./, "").replace(/[._]/g, " ");
        timelineContainer.appendChild(timelineEvent({
          color: auditActionColors[action] || "info",
          title: words.charAt(0).toUpperCase() + words.slice(1),
          detail: entry.source_prefix
            ? `by ${entry.source_prefix}`
            : (entry.key_name ? `with the key ${entry.key_name}` : null),
          timestamp: entry.ts,
        }));
      });
    } catch {
      timelineContainer.replaceChildren(quiet("No history available"));
    }
  }

  // Detect how a memory entered the system
  function detectOriginMethod(mem) {
    // Fields may be at the top level (flat API response) or nested under metadata
    const meta = mem.metadata || {};
    if (mem.extraction_job_id || mem.extract_source || meta.extraction_job_id || meta.extract_source) {
      return { icon: "extractions", label: "Extraction" };
    }
    // Check for supersedes links (merge result)
    if (mem.supersedes || mem.merged_from || meta.supersedes || meta.merged_from) {
      return { icon: "merge", label: "Merge" };
    }
    if (mem.imported || mem.import_source || meta.imported || meta.import_source) {
      return { icon: "download", label: "Import" };
    }
    return { icon: "edit", label: "Manual add" };
  }

  // -- Links tab: linked memories with the text of the other memory --
  async function loadLinks(memoryId, container) {
    const linksList = h("div", null, loadingState());
    container.replaceChildren(
      h("div", { className: "linked-memories-header" },
        h("h3", { className: "sub-title" }, "Linked memories"),
        h("button", { type: "button", className: "btn btn-sm", onClick: () => showAddLinkModal(memoryId) }, icon("plus", 16), "Add link")),
      linksList);

    try {
      const data = await api(`/memory/${memoryId}/links?include_incoming=true`);
      const links = data.links || [];
      if (links.length === 0) {
        linksList.replaceChildren(h("p", { className: "quiet-line" }, "No linked memories"));
        return;
      }

      const targetOf = (link) => (link.direction === "outgoing" ? link.to_id : link.from_id);
      const targetMems = {};
      await Promise.all(links.map(async (link) => {
        targetMems[targetOf(link)] = await api(`/memory/${targetOf(link)}`).catch(() => null);
      }));
      linksList.innerHTML = "";

      const renderLinkGroup = (groupLinks, dirLabel) => {
        if (groupLinks.length === 0) return;
        linksList.appendChild(h("h4", { className: "linked-memories-dir" }, dirLabel));
        groupLinks.forEach((link) => {
          const targetId = targetOf(link);
          const ltype = link.link_type || link.type || "related_to";
          const targetMem = targetMems[targetId];
          linksList.appendChild(h("div", { className: "linked-memory-item" },
            h("div", { className: "linked-memory-body" },
              h("span", { className: "linked-memory-type", style: { color: linkTypeColor(ltype) } }, ltype.replace(/_/g, " ")),
              h("button", {
                type: "button", className: "linked-memory-text", disabled: !targetMem,
                onClick: () => openMemory(targetMem),
              }, targetMem ? targetMem.text || "" : `Memory #${targetId} is not available`)),
            iconButton("close", "Remove link", async () => {
              try {
                await api(`/memory/${memoryId}/link/${targetId}?type=${encodeURIComponent(ltype)}`, { method: "DELETE" });
                invalidateCache();
                showToast("Link removed", "success");
                loadLinks(memoryId, container);
              } catch (err) { showToast(err.message, "error"); }
            }, "linked-memory-remove")
          ));
        });
      };

      renderLinkGroup(links.filter((l) => l.direction === "outgoing"), "Outgoing");
      renderLinkGroup(links.filter((l) => l.direction === "incoming"), "Incoming");
    } catch {
      linksList.replaceChildren(h("p", { className: "quiet-line" }, "The links did not load"));
    }
  }

  // -- Show add-link modal --
  function showAddLinkModal(memoryId) {
    showModal((content) => {
      let selectedTargetId = null;
      const resultsDiv = h("div", { className: "link-search-results" });
      const searchInput = h("input", { type: "search", id: "linkSearch", className: "input", placeholder: "Search, then press Enter" });
      const typeSelect = h("select", { className: "select", id: "linkType" },
        ...["related_to", "reinforces", "supersedes", "blocked_by", "caused_by"].map((t) => h("option", { value: t }, t.replace(/_/g, " "))));

      searchInput.addEventListener("keydown", async (e) => {
        if (e.key !== "Enter") return;
        const query = searchInput.value.trim();
        if (!query) return;
        try {
          const data = await api("/search", { method: "POST", body: JSON.stringify({ query, k: 10, hybrid: true }) });
          const results = (data.results || []).filter((r) => r.id !== memoryId);
          resultsDiv.replaceChildren(...results.map((r) => {
            const row = h("button", {
              type: "button",
              className: "link-search-result",
              onClick: () => {
                selectedTargetId = r.id;
                resultsDiv.querySelectorAll(".link-search-result").forEach((d) => d.classList.toggle("selected", d === row));
              },
            },
              h("span", { className: "link-search-text" }, (r.text || "").slice(0, 160)),
              h("span", { className: "memory-item-foot" }, sourcePath(r.source), r.confidence != null ? confidenceBar(r.confidence, "sm") : null));
            return row;
          }));
          if (!results.length) resultsDiv.replaceChildren(h("p", { className: "quiet-line" }, "No memory matches this search"));
        } catch (err) { showToast(err.message, "error"); }
      });

      const confirmBtn = h("button", {
        className: "btn btn-primary",
        onClick: async () => {
          if (!selectedTargetId) { showToast("Select a memory first", "warning"); return; }
          try {
            await api(`/memory/${memoryId}/link`, {
              method: "POST",
              body: JSON.stringify({ to_id: selectedTargetId, type: typeSelect.value }),
            });
            invalidateCache();
            showToast("Link added", "success");
            hideModal();
            updateDetailPanel();
          } catch (err) { showToast(err.message, "error"); }
        },
      }, "Add link");

      content.append(
        h("h2", { className: "modal-title" }, "Link a memory"),
        h("label", { className: "modal-label", htmlFor: "linkSearch" }, "Memory to link"), searchInput, resultsDiv,
        h("label", { className: "modal-label", htmlFor: "linkType" }, "Relation"), typeSelect,
        h("div", { className: "modal-actions" }, h("button", { className: "btn", onClick: hideModal }, "Cancel"), confirmBtn));
    });
  }

  // -- Check if memory has conflicts --
  async function loadConflictBadge(memoryId, container) {
    try {
      const data = await api("/memory/conflicts");
      const conflicts = data.conflicts || data || [];
      const hasConflict = Array.isArray(conflicts) && conflicts.some(
        (c) => c.id === memoryId || c.conflicts_with === memoryId
          || c.conflicting_memory?.id === memoryId
      );
      if (hasConflict) {
        container.appendChild(h("a", { className: "conflict-badge badge badge-error", href: "#/health" }, icon("alert", 14), "In conflict. Resolve it in Health"));
      }
    } catch { /* non-critical */ }
  }

  // -- Grid view: a card opens the memory in the list view --
  function renderGridView(contentDiv, memories) {
    contentDiv.appendChild(h("div", { className: "memory-grid-view" }, ...memories.map((mem) => memoryCard(mem, {
      className: "memory-card",
      mode: memState.bulkMode ? "select" : "browse",
      onSelect: (id) => memState.bulkSelect.toggle(id),
      onActivate: () => {
        memState.view = "list";
        renderContent();
        openMemory(mem);
        document.querySelector(".memories-list-panel .memory-item.active")?.scrollIntoView({ block: "center" });
      },
      lead: mem.rrf_score != null ? scoreBadge(mem) : null,
    }))));
  }

  // -- Pagination with jump-to-page --
  function renderPagination() {
    const pag = document.getElementById("memoriesPagination");
    if (!pag) return;
    pag.innerHTML = "";
    // Search results have one page.
    pag.hidden = !!memState.searchResults || memState.total === 0;
    if (pag.hidden) return;

    const totalPages = Math.max(1, Math.ceil(memState.total / memState.limit));
    const currentPage = Math.floor(memState.offset / memState.limit) + 1;
    const goTo = (page) => {
      memState.offset = (page - 1) * memState.limit;
      memState.selected = null;
      loadMemories();
    };

    const prevBtn = iconButton("left", "Previous page", () => goTo(currentPage - 1));
    prevBtn.disabled = currentPage <= 1;
    const nextBtn = iconButton("right", "Next page", () => goTo(currentPage + 1));
    nextBtn.disabled = currentPage >= totalPages;

    const jumpInput = h("input", { type: "number", className: "input page-jump-input", value: currentPage, min: 1, max: totalPages, "aria-label": "Page" });
    const jump = () => {
      const page = parseInt(jumpInput.value, 10);
      if (isNaN(page) || page < 1 || page > totalPages) jumpInput.value = currentPage;
      else if (page !== currentPage) goTo(page);
    };
    jumpInput.addEventListener("keydown", (e) => { if (e.key === "Enter") jump(); });
    jumpInput.addEventListener("blur", jump);

    const sizeSelect = h("select", { className: "select page-size-select", "aria-label": "Memories per page" },
      ...[20, 50, 100, 200].map((n) => h("option", { value: n, selected: n === memState.limit }, `${n} per page`)));
    sizeSelect.addEventListener("change", () => {
      memState.limit = parseInt(sizeSelect.value, 10);
      goTo(1);
    });

    pag.append(
      h("div", { className: "pagination-controls" }, prevBtn, jumpInput, h("span", { className: "text-muted" }, `of ${totalPages.toLocaleString()}`), nextBtn),
      sizeSelect);
  }

  // -- Load memories from API --
  // Only the newest list or search request may change the page.
  let request = 0;

  async function loadMemories() {
    const mine = ++request;
    document.getElementById("memoriesContent")?.replaceChildren(loadingState());
    try {
      let url = `/memories?offset=${memState.offset}&limit=${memState.limit}`;
      if (memState.source) {
        url += `&source=${encodeURIComponent(memState.source)}`;
      }
      const data = await api(url);
      if (mine !== request) return;
      memState.memories = data.memories || [];
      memState.total = data.total || 0;
      memState.searchResults = null;
      memState.searchQuery = "";
      renderContent();
    } catch (err) {
      if (mine !== request) return;
      document.getElementById("memoriesContent")?.replaceChildren(errorState("The memories did not load", err));
    }
  }

  // -- Search memories --
  async function searchMemories(query) {
    const mine = ++request;
    document.getElementById("memoriesContent")?.replaceChildren(loadingState());
    try {
      const searchBody = { query, k: 20, hybrid: true };
      if (memState.source) searchBody.source_prefix = memState.source;
      const data = await api("/search", {
        method: "POST",
        body: JSON.stringify(searchBody),
      });
      if (mine !== request) return;
      memState.searchQuery = query;
      memState.searchResults = data.results || [];
      memState.selected = null;
      renderContent();
    } catch (err) {
      if (mine !== request) return;
      document.getElementById("memoriesContent")?.replaceChildren(errorState("The search did not run", err));
    }
  }

  // -- Expose search trigger for global search integration --
  pageCallbacks.search = searchMemories;
  pageCallbacks.reset = clearSearch;

  // -- Source folders for the dropdown --
  async function loadSourcePrefixes() {
    try {
      const { folders = [] } = await api("/folders");
      memState.sourcePrefixes = folders.map((f) => f.name).filter((name) => name && name !== "(ungrouped)");
      const sel = document.getElementById("sourceSelect");
      if (sel) fillSourceSelect(sel);
    } catch { /* non-critical */ }
  }

  // -- Initial render --
  // The address can hold ?q=<search>, ?select=<id>, ?source=<source> or ?create=1.
  const params = new URLSearchParams((window.location.hash.split("?")[1] || ""));
  const hashQuery = params.get("q") || "";
  const selectId = /^\d+$/.test(params.get("select") || "") ? Number(params.get("select")) : null;
  memState.source = params.get("source") || "";

  buildSkeleton();
  loadSourcePrefixes();

  const globalSearch = document.getElementById("globalSearch");
  const pendingQuery = globalSearch?.value?.trim();

  if (selectId != null) {
    // Load the memory by ID and select it directly
    await loadMemories();
    try {
      openMemory(await api(`/memory/${selectId}`));
      document.querySelector(".memories-list-panel .memory-item.active")?.scrollIntoView({ block: "center" });
    } catch {
      showToast(`Memory #${selectId} not found`, "error");
    }
  } else if (hashQuery) {
    if (globalSearch) globalSearch.value = hashQuery;
    await searchMemories(hashQuery);
  } else if (pendingQuery && !memState.source) {
    await searchMemories(pendingQuery);
  } else {
    if (globalSearch) globalSearch.value = "";
    await loadMemories();
  }
  if (params.get("create")) showCreateMemoryModal();
});

// ==========================================================================
//  Global Search Wiring
// ==========================================================================

(function initGlobalSearch() {
  const globalSearch = document.getElementById("globalSearch");
  if (!globalSearch) return;

  globalSearch.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const query = globalSearch.value.trim();

    if (!query) {
      // Reset to normal list if on memories page
      if (state.currentPage === "memories" && pageCallbacks.reset) {
        pageCallbacks.reset();
      }
      return;
    }

    if (state.currentPage === "memories" && pageCallbacks.search) {
      pageCallbacks.search(query);
    } else {
      // Navigate to memories page; the page will pick up the query from the input
      window.location.hash = "#/memories";
    }
  });

  // The "/" key moves to the search field, except while the user types.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest?.("input, textarea, select, [contenteditable]") || !document.getElementById("modalOverlay").hidden) return;
    e.preventDefault();
    globalSearch.focus();
    globalSearch.select();
  });

  // Handle clearing via the search clear button (type=search)
  globalSearch.addEventListener("search", () => {
    if (globalSearch.value === "" && state.currentPage === "memories" && pageCallbacks.reset) {
      pageCallbacks.reset();
    }
  });
})();

// ==========================================================================
//  Extractions Page
// ==========================================================================

registerPage("extractions", async (container) => {
  let period = "7d";

  async function load() {
    try {
      const [extractStatus, usage, quality] = await Promise.all([
        api("/extract/status"),
        api(`/usage?period=${period}`),
        // Only an admin key can read the quality. Other keys see the page without it.
        api(`/metrics/extraction-quality?period=${period}`).catch(() => null),
      ]);
      if (state.currentPage !== "extractions") return;

      const ext = usage.extraction || {};
      const totals = quality?.totals;
      const kept = totals?.extracted > 0
        ? Math.round(((totals.stored + totals.updated) / totals.extracted) * 100)
        : null;

      const nodes = [figures(
        figure("Status", extractStatus.enabled ? status("Active", "success") : status("Off", "warning"),
          extractStatus.enabled
            ? [extractStatus.provider, extractStatus.model].filter(Boolean).join(", ")
            : "Set EXTRACT_PROVIDER to turn it on"),
        figure("Model calls", formatNumber(ext.total_calls ?? 0)),
        figure("Cost", ext.estimated_cost_usd != null ? `$${ext.estimated_cost_usd.toFixed(2)}` : "\u2014", "estimate"),
        figure("Queue", String(extractStatus.queue_depth ?? 0), `${extractStatus.workers ?? 0} workers`)
      )];

      if (kept != null) {
        nodes.push(section(`Quality: ${kept}%`, {
          note: "The share of extracted facts that changed the store: saved as new, or used to update a memory.",
          actions: [h("a", { className: "text-link", href: "#/health" }, "Open Health")],
        }, h("div", { className: "panel" }, outcomeBar(totals))));
      }

      if (Object.keys(ext.by_model || {}).length) {
        nodes.push(section("Tokens by model", {}, tokenTable(ext.by_model)));
      }
      container.replaceChildren(...nodes);
    } catch (err) {
      container.replaceChildren(errorState("The extraction data did not load", err));
    }
  }

  setPageActions(periodSelect(period, (v) => { period = v; load(); }));
  container.replaceChildren(loadingState());
  await load();
});

/** What happened to the extracted facts, as one bar with a legend. */
function outcomeBar(t) {
  const parts = [
    ["Saved as new", t.stored || 0, 0],
    ["Updated a memory", t.updated || 0, 2],
    ["Already known", t.noop || 0, 5],
  ].filter(([, n]) => n > 0);
  const total = parts.reduce((sum, [, n]) => sum + n, 0) || 1;
  return h("div", { className: "source-breakdown" },
    h("div", { className: "source-bar", "aria-hidden": "true" }, ...parts.map(([name, n, step]) => {
      const part = h("span", { className: "source-bar-part", dataset: { step }, title: `${name}: ${n.toLocaleString()}` },
        n / total > 0.08 ? h("span", null, `${Math.round((n / total) * 100)}%`) : null);
      part.style.flexGrow = n;
      return part;
    })),
    h("ul", { className: "source-legend" }, ...parts.map(([name, n, step]) => h("li", null, h("span", { className: "source-legend-item" },
      h("span", { className: "source-swatch", dataset: { step } }),
      h("span", { className: "source-legend-name" }, name),
      h("b", null, n.toLocaleString()))))));
}

// ==========================================================================
//  API Keys Page
// ==========================================================================

registerPage("keys", async (container) => {
  const ROLES = [["read-only", "Read only"], ["read-write", "Read and write"], ["admin", "Admin"]];
  const roleName = (role) => (ROLES.find(([v]) => v === role) || [role, role])[1];

  // -- The key that this browser sends --
  const keyInput = h("input", { type: "password", className: "input key-input", placeholder: "API key", "aria-label": "API key", autocomplete: "off" });
  keyInput.value = state.apiKey || "";
  const keyState = h("div", { className: "key-state", id: "keyStatus", role: "status" });

  async function checkKey() {
    if (!state.apiKey) {
      keyState.replaceChildren(status("No key saved. A server without keys works without one.", "muted"));
      return null;
    }
    try {
      invalidateCache("/api/keys/me");
      const me = await api("/api/keys/me");
      keyState.replaceChildren(status(`Works. Role: ${roleName(me.role)}`, "success"));
      return me;
    } catch (err) {
      keyState.replaceChildren(status(`The server refused this key: ${err.message}`, "error"));
      return null;
    }
  }

  const keyForm = h("form", { className: "key-form" }, keyInput,
    h("button", { type: "submit", className: "btn btn-primary" }, "Save"),
    h("button", {
      type: "button", className: "btn",
      onClick: async () => {
        keyInput.value = "";
        setApiKey("");
        showToast("API key removed from this browser", "info");
        await loadManagement();
      },
    }, "Remove"));
  keyForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const val = keyInput.value.trim();
    if (!val) { keyInput.focus(); showToast("Enter a key", "warning"); return; }
    setApiKey(val);
    await loadManagement();
  });

  const management = h("div");
  container.replaceChildren(
    section("This browser", { note: "The browser keeps the key and sends it with each request to this server." },
      h("div", { className: "panel" }, keyForm, keyState)),
    management);

  // -- All keys of the server (admin only) --
  async function loadManagement() {
    const me = (await checkKey()) || (await api("/api/keys/me").catch(() => null));
    if (!container.isConnected) return;
    if (me?.role !== "admin") {
      management.replaceChildren(section("All keys", {},
        emptyState({ iconName: "key", title: "An admin key manages the keys", text: "Save an admin key above to create, change or revoke keys." })));
      return;
    }
    await loadKeys();
  }

  async function loadKeys() {
    const createBtn = h("button", { type: "button", className: "btn btn-primary", onClick: openCreateModal }, icon("plus"), "Create key");
    const note = "Give each client its own key, and limit it to the sources that it needs.";
    try {
      invalidateCache("/api/keys");
      const { keys = [] } = await api("/api/keys");
      const active = keys.filter((k) => !k.revoked);
      const revoked = keys.filter((k) => k.revoked);
      management.replaceChildren(section("All keys", { note, actions: [createBtn] }, keys.length
        ? keyTable([...active, ...revoked])
        : emptyState({ iconName: "key", title: "No keys yet", text: "Create a key for each client that connects to this server." })));
    } catch (err) {
      management.replaceChildren(section("All keys", { note }, errorState("The keys did not load", err)));
    }
  }

  function keyTable(keys) {
    const when = (iso, none) => h("span", { title: iso || "" }, iso ? timeAgo(iso) : none);
    return h("div", { className: "panel panel--table" }, h("table", { className: "data-table data-table--stack key-table" },
      h("thead", null, h("tr", null, ...["Key", "Role", "Sources", "Created", "Last used", "Requests", ""].map((name, i) =>
        h("th", { className: i === 5 ? "num" : "" }, name || h("span", { className: "sr-only" }, "Actions"))))),
      h("tbody", null, ...keys.map((k) => h("tr", { className: k.revoked ? "key-row-revoked" : "" },
        h("td", { className: "key-name-cell" },
          h("div", { className: "key-name" }, k.name || "Unnamed", k.revoked ? h("span", { className: "badge badge-muted" }, "Revoked") : null),
          k.key_prefix ? h("div", { className: "font-mono text-muted" }, `${k.key_prefix}\u2026`) : null),
        h("td", { dataset: { label: "Role" } }, roleName(k.role)),
        h("td", { dataset: { label: "Sources" } }, k.prefixes?.length
          ? h("div", { className: "chips" }, ...k.prefixes.map((p) => h("span", { className: "chip" }, p)))
          : "All"),
        h("td", { dataset: { label: "Created" } }, when(k.created_at, "Not recorded")),
        h("td", { dataset: { label: "Last used" } }, when(k.last_used_at, "Never")),
        h("td", { className: "num", dataset: { label: "Requests" } }, formatNumber(k.usage_count ?? 0)),
        h("td", { className: "key-actions-cell" }, k.revoked ? null : h("div", { className: "row-actions" },
          iconButton("edit", `Edit ${k.name || "key"}`, () => openEditModal(k)),
          iconButton("trash", `Revoke ${k.name || "key"}`, () => openRevokeModal(k), "icon-btn--danger")))
      )))));
  }

  // -- Create and edit --
  function keyFields(key = {}) {
    const name = textInput({ value: key.name || "", placeholder: "CI pipeline" });
    const role = selectInput(ROLES, key.role || "read-write");
    const prefixes = textInput({ value: (key.prefixes || []).join(", "), placeholder: "myapp/, shared/" });
    return {
      nodes: [field("Name", name), field("Role", role), field("Sources", prefixes, "Separate the prefixes with commas. Leave this empty to allow all sources.")],
      read() {
        if (!name.value.trim()) { name.focus(); throw new Error("Enter a name"); }
        return { name: name.value.trim(), role: role.value, prefixes: prefixes.value.split(",").map((s) => s.trim()).filter(Boolean) };
      },
    };
  }

  function openCreateModal() {
    showModal((content) => {
      const fields = keyFields();
      content.append(
        h("h2", { className: "modal-title" }, "Create a key"),
        ...fields.nodes,
        modalActions(actionButton("Create key", "Creating\u2026", async () => {
          const result = await api("/api/keys", { method: "POST", body: JSON.stringify(fields.read()) });
          invalidateCache();
          loadKeys();
          showCreatedKey(content, result);
        })));
    });
  }

  function showCreatedKey(content, result) {
    const copyBtn = h("button", { type: "button", className: "btn btn-primary" }, "Copy");
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(result.key);
        copyBtn.textContent = "Copied";
      } catch {
        showToast("The browser did not allow the copy. Select the key and copy it.", "error");
      }
    });
    content.replaceChildren(
      h("h2", { className: "modal-title" }, `Copy the key for ${result.name}`),
      h("p", { className: "modal-text" }, "The server shows this key one time only."),
      h("div", { className: "key-created" }, h("code", { className: "key-created-value" }, result.key), copyBtn),
      h("div", { className: "modal-actions" }, h("button", { type: "button", className: "btn", onClick: hideModal }, "Done")));
    copyBtn.focus();
  }

  function openEditModal(key) {
    showModal((content) => {
      const fields = keyFields(key);
      content.append(
        h("h2", { className: "modal-title" }, `Edit ${key.name || "key"}`),
        ...fields.nodes,
        modalActions(actionButton("Save", "Saving\u2026", async () => {
          await api(`/api/keys/${key.id}`, { method: "PATCH", body: JSON.stringify(fields.read()) });
          invalidateCache();
          hideModal();
          showToast("Key saved", "success");
          loadKeys();
        })));
    });
  }

  function openRevokeModal(key) {
    confirmModal({
      title: `Revoke ${key.name || "this key"}?`,
      text: "Each client that uses this key loses access immediately. You cannot undo this.",
      confirmLabel: "Revoke",
      busyLabel: "Revoking\u2026",
      onConfirm: async () => {
        await api(`/api/keys/${key.id}`, { method: "DELETE" });
        invalidateCache();
        showToast("Key revoked", "success");
        loadKeys();
      },
    });
  }

  await loadManagement();
});

// ==========================================================================
//  Settings Page
// ==========================================================================

registerPage("settings", async (container) => {
  container.replaceChildren(loadingState());

  try {
    const [extractStatus, stats] = await Promise.all([api("/extract/status"), api("/stats")]);
    if (!container.isConnected) return;

    const mono = (text) => h("span", { className: "font-mono" }, text);

    const themePicker = h("div", { className: "theme-switcher theme-switcher--labels", role: "group", "aria-label": "Color theme" },
      ...[["system", "system", "System"], ["dark", "moon", "Dark"], ["light", "sun", "Light"]].map(([value, iconName, label]) =>
        h("button", { type: "button", className: "theme-btn", dataset: { themeChoice: value }, onClick: () => setTheme(value) }, icon(iconName), label)));

    container.replaceChildren(
      section("Appearance", {}, h("div", { className: "panel" }, defList([
        ["Theme", themePicker, "System follows the setting of your device."],
      ]))),
      section("Server", {}, h("div", { className: "panel" }, defList([
        ["Extraction", extractStatus.enabled ? status("Active", "success") : status("Off", "warning"), "Turns conversations into memories."],
        ["Extraction provider", extractStatus.provider || "Not set"],
        ["Extraction model", mono(extractStatus.model || "Not set")],
        ["Embedding model", mono(stats.model || "Not available")],
        ...indexSizeRow(stats),
        ["Backups", String(stats.backup_count ?? 0), "On the disk of this server."],
      ]))),
      section("Data", {}, h("div", { className: "panel" }, defList([
        ["Export", actionButton("Export all memories", "Exporting\u2026", exportMemories, "btn"), "Downloads one file with all memories. The store does not change."],
      ])))
    );
    syncThemeButtons(localStorage.getItem(THEME_STORAGE) || "system");
  } catch (err) {
    container.replaceChildren(errorState("The settings did not load", err));
  }

  async function exportMemories() {
    // GET /export streams the full corpus as NDJSON (header line first).
    // The list route caps its limit at 5000, so it cannot export the store.
    const resp = await fetch("/export", { headers: authHeaders(false) });
    if (!resp.ok) throw new Error(`Export failed: HTTP ${resp.status}`);
    const text = await resp.text();
    const lines = text.trim() ? text.trim().split("\n") : [];
    const exported = Math.max(lines.length - 1, 0); // first line is the header
    const url = URL.createObjectURL(new Blob([text], { type: "application/x-ndjson" }));
    const a = h("a", { href: url, download: `memories-export-${new Date().toISOString().slice(0, 10)}.ndjson` });
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`Exported ${exported.toLocaleString()} memories`, "success");
  }
});

// ==========================================================================
//  Health Page
// ==========================================================================

registerPage("health", async (container) => {
  let period = "7d";
  let showAllConflicts = false;

  const percent = (n, total) => (total > 0 ? Math.round((n / total) * 100) : 0);
  const adminOnly = () => emptyState({ compact: true, iconName: "key", text: "Only an admin key can read this." });
  const allGood = (text) => emptyState({ compact: true, iconName: "check", text });

  async function loadHealthPage() {
    const results = await Promise.allSettled([
      api("/memory/conflicts"),
      api(`/metrics/extraction-quality?period=${period}`),
      api(`/metrics/search-quality?period=${period}`),
      api("/metrics/problem-queries"),
      api("/metrics/stale-memories"),
      api(`/metrics/graph-search?period=${period}`),
      api(`/metrics/temporal-search?period=${period}`),
    ]);
    if (state.currentPage !== "health") return;
    if (results.every((r) => r.status === "rejected")) {
      container.replaceChildren(errorState("The health data did not load", results[0].reason));
      return;
    }
    // null = not loaded. Most of these routes need an admin key.
    const valueOf = (i) => (results[i].status === "fulfilled" ? results[i].value : null);
    const conflictData = valueOf(0);
    const conflicts = conflictData?.conflicts || (Array.isArray(conflictData) ? conflictData : []);
    const extraction = valueOf(1);
    const searches = valueOf(2);
    const problemQueries = valueOf(3)?.queries ?? null;
    const staleMemories = valueOf(4)?.memories ?? null;

    container.replaceChildren(
      summary({ conflictData, conflicts, extraction, searches }),
      conflictSection(conflictData, conflicts),
      h("div", { className: "columns" }, problemSection(problemQueries), staleSection(staleMemories)),
      h("div", { className: "columns" }, extractionSection(extraction), searchSection(searches, valueOf(5), valueOf(6), extraction)));
  }

  function summary({ conflictData, conflicts, extraction, searches }) {
    const none = () => h("span", { className: "text-faint" }, "\u2014");
    const t = extraction?.totals;
    const fb = searches?.feedback;
    const signals = (fb?.useful || 0) + (fb?.not_useful || 0);
    return figures(
      figure("Conflicts", conflictData ? String(conflicts.length) : none(),
        conflicts.length ? "need a decision" : "none open", conflicts.length ? "warning" : null),
      t ? figure("Extraction quality", t.extracted > 0 ? `${percent(t.stored + t.updated, t.extracted)}%` : none(), "of extracted facts changed the store")
        : figure("Extraction quality", none(), "admin key needed"),
      fb ? figure("Search quality", signals ? `${Math.round((fb.useful_ratio ?? 0) * 100)}%` : none(), signals ? `of ${signals.toLocaleString()} ratings are positive` : "no ratings in this period")
        : figure("Search quality", none(), "admin key needed"),
      t ? figure("Failed extractions", String(t.failed ?? 0), `of ${(extraction.extraction_count || 0).toLocaleString()} in this period`, t.failed > 0 ? "error" : null)
        : figure("Failed extractions", none(), "admin key needed"));
  }

  function conflictSection(conflictData, conflicts) {
    const note = "Two memories that say different things. Keep one, merge them, or decide later.";
    if (!conflictData) return section("Conflicts", { note }, h("div", { className: "panel" }, adminOnly()));
    if (!conflicts.length) return section("Conflicts", { note }, h("div", { className: "panel" }, allGood("No open conflicts.")));

    const side = (label, mem) => h("div", { className: "conflict-side" },
      h("div", { className: "conflict-side-label" }, label, mem?.source ? sourcePath(mem.source) : null),
      h("div", { className: "conflict-side-text" }, mem?.text ? richText(mem.text) : "This memory is not available"));
    const shown = showAllConflicts ? conflicts : conflicts.slice(0, 3);
    const rest = conflicts.length - shown.length;
    return section("Conflicts", { note },
      h("div", { className: "panel panel--list" },
        ...shown.map((conflict) => h("div", { className: "conflict-card" },
          h("div", { className: "conflict-pair" }, side("A", conflict), side("B", conflict.conflicting_memory)),
          h("div", { className: "conflict-actions" },
            h("button", { type: "button", className: "btn btn-sm", onClick: () => showConflictModal(conflict) }, "Resolve")))),
        rest > 0 ? h("button", { type: "button", className: "panel-more", onClick: () => { showAllConflicts = true; loadHealthPage(); } },
          `Show ${rest} more`) : null));
  }

  function problemSection(queries) {
    return section("Problem queries", { note: "Searches with many negative ratings. Run one again to see what is missing." },
      h("div", { className: "panel panel--list" }, ...(queries === null ? [adminOnly()] : !queries.length ? [allGood("No query has many negative ratings.")]
        : queries.map((q) => h("div", { className: "list-row" },
          h("div", { className: "list-row-body" },
            h("div", { className: "list-row-title" }, q.query),
            h("div", { className: "list-row-note" }, `${q.not_useful} of ${q.total} ratings are negative`)),
          h("a", { className: "btn btn-sm", href: `#/memories?q=${encodeURIComponent(q.query)}` }, "Search again"))))));
  }

  function staleSection(memories) {
    const archive = async (id) => {
      await api(`/memory/${id}`, { method: "PATCH", body: JSON.stringify({ archived: true }) });
      invalidateCache();
      showToast("Memory archived", "success");
      loadHealthPage();
    };
    return section("Stale memories", { note: "Memories that searches return often, but nobody rates as useful." },
      h("div", { className: "panel panel--list" }, ...(memories === null ? [adminOnly()] : !memories.length ? [allGood("No stale memories.")]
        : memories.map((m) => {
          const title = h("a", { className: "list-row-title text-link", href: `#/memories?select=${m.memory_id}` }, `Memory #${m.memory_id}`);
          // The route returns the ID only, so read the text for the title.
          api(`/memory/${m.memory_id}`).then((mem) => { if (mem.text) title.textContent = mem.text; }).catch(() => {});
          return h("div", { className: "list-row" },
            h("div", { className: "list-row-body" }, title,
              h("div", { className: "list-row-note" }, `Returned ${m.retrievals} times, ${m.not_useful} negative ${m.not_useful === 1 ? "rating" : "ratings"}`)),
            actionButton("Archive", "Archiving\u2026", () => archive(m.memory_id), "btn btn-sm"));
        }))));
  }

  function extractionSection(extraction) {
    const sources = Object.entries(extraction?.by_source || {})
      .filter(([, d]) => d.extracted > 0)
      .sort((a, b) => b[1].extracted - a[1].extracted);
    return section("Extraction quality by source", { note: "The share of extracted facts that changed the store." },
      h("div", { className: "panel" }, ...(!extraction ? [adminOnly()] : !sources.length ? [emptyState({ compact: true, iconName: "extractions", text: "No extractions in this period." })]
        : sources.map(([source, d]) => {
          const rate = percent(d.stored + d.updated, d.extracted);
          return barRow(source, rate / 100, `${rate}%`);
        }))));
  }

  function searchSection(searches, graph, temporal, extraction) {
    if (!searches && !graph && !temporal) return section("Search", {}, h("div", { className: "panel" }, adminOnly()));
    const rows = [];
    const rd = searches?.rank_distribution;
    if (searches) {
      rows.push(["Ratings", `${(searches.feedback?.useful || 0).toLocaleString()} positive, ${(searches.feedback?.not_useful || 0).toLocaleString()} negative`]);
      if (rd) rows.push(["Results in the top 3", `${percent(rd.top_3 || 0, (rd.top_3 || 0) + (rd.rank_4_plus || 0))}%`]);
    }
    if (graph) rows.push(["Searches that used links", (graph.total_graph_searches || 0).toLocaleString(), `${(graph.total_graph_results || 0).toLocaleString()} results came through a link`]);
    if (temporal) rows.push(["Searches with a date", (temporal.total_temporal_searches || 0).toLocaleString(), `${temporal.range_queries || 0} with a start and an end`]);
    if (extraction?.totals) rows.push(["Links made by the server", (extraction.totals.links_created || 0).toLocaleString()]);
    return section("Search", { note: "How searches found their results in this period." }, h("div", { className: "panel" }, defList(rows)));
  }

  // -- Conflict resolution modal. No option deletes a memory. --
  function showConflictModal(conflict) {
    const memA = conflict;
    const memB = conflict.conflicting_memory || { id: conflict.conflicts_with, text: "", source: "" };
    const idA = conflict.id;
    const idB = memB.id || conflict.conflicts_with;
    const patch = (id, body) => api(`/memory/${id}`, { method: "PATCH", body: JSON.stringify(body) });
    const done = (message) => {
      invalidateCache();
      hideModal();
      showToast(message, "success");
      loadHealthPage();
    };

    const keepA = async () => {
      if (idB) await patch(idB, { archived: true });
      await patch(idA, { metadata_patch: { conflicts_with: null } });
      done("Conflict resolved. Memory A stays, memory B is in the archive.");
    };
    const keepB = async () => {
      await patch(idA, { archived: true });
      // The memory that stays can have no conflicts_with field.
      if (idB) await patch(idB, { metadata_patch: { conflicts_with: null } }).catch(() => {});
      done("Conflict resolved. Memory B stays, memory A is in the archive.");
    };
    const defer = async () => {
      await patch(idA, { metadata_patch: { deferred: true } });
      if (idB) await patch(idB, { metadata_patch: { deferred: true } });
      done("Conflict deferred. This page does not show it again.");
    };

    showModal((content) => content.append(
      h("h2", { className: "modal-title" }, "Resolve the conflict"),
      h("p", { className: "modal-text" }, "The memory that you do not keep goes to the archive. You can unarchive it later."),
      comparisonPanel({
        memA, memB, labelA: `Memory A, #${idA}`, labelB: `Memory B, #${idB}`,
        actionA: actionButton("Keep A", "Saving\u2026", keepA, "btn"),
        actionB: actionButton("Keep B", "Saving\u2026", keepB, "btn"),
      }),
      modalActions(
        actionButton("Defer", "Deferring\u2026", defer, "btn"),
        h("button", { type: "button", className: "btn", disabled: !idB, onClick: () => showMergeModal([idA, idB], done) }, "Merge both"))), { wide: true });
  }

  setPageActions(periodSelect(period, (v) => { period = v; loadHealthPage(); }));
  container.replaceChildren(loadingState());
  await loadHealthPage();
});

// ==========================================================================
//  Performance Page: latency, throughput, errors, memory, restarts
// ==========================================================================

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs, text) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
  if (text != null) el.textContent = text;
  return el;
}

function fmtMs(v) {
  if (v == null || Number.isNaN(v)) return "\u2014";
  if (v >= 1000) return `${(v / 1000).toFixed(v >= 10_000 ? 1 : 2)} s`;
  return `${v >= 100 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, "")} ms`;
}

const fmtMb = (mb) => (mb ? `${Math.round(mb).toLocaleString()} MB` : "\u2014");
const fmtCount = (v) => (v < 10 ? v.toFixed(1).replace(/\.0$/, "") : Math.round(v).toLocaleString());

function fmtDuration(sec) {
  const d = Math.floor(sec / 86400);
  const hr = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d) return `${d}d ${hr}h`;
  if (hr) return `${hr}h ${m}m`;
  return m ? `${m}m` : "<1m";
}

/** Round steps (1, 2, 2.5 or 5 x 10^n) from 0 to a value at or above max. */
function valueTicks(max, count = 4) {
  if (!(max > 0)) return [0, 1];
  const raw = max / count;
  const base = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * base).find((n) => n >= raw);
  const ticks = [0];
  while (ticks[ticks.length - 1] < max) ticks.push(+(ticks.length * step).toPrecision(6));
  return ticks;
}

/** Full local hours or days between from and to (seconds). */
function timeTicks(from, to, count) {
  const steps = [300, 600, 900, 1800, 3600, 7200, 10_800, 14_400, 21_600, 43_200, 86_400, 172_800, 259_200, 604_800];
  const step = steps.find((s) => (to - from) / s <= count) || steps[steps.length - 1];
  const offset = new Date(from * 1000).getTimezoneOffset() * 60;
  const ticks = [];
  for (let t = Math.ceil((from - offset) / step) * step + offset; t <= to; t += step) ticks.push(t);
  const label = (ts) => {
    const d = new Date(ts * 1000);
    return step >= 86_400
      ? d.toLocaleDateString([], { month: "short", day: "numeric" })
      : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  };
  return ticks.map((ts) => [ts, label(ts)]);
}

/**
 * Line chart as inline SVG at the width of its container, so the text keeps its size.
 * series: [{ name, color, step, values: [[ts, v], ...] }]. markers: server starts.
 * The pointer or the arrow keys move a guide line that shows the values.
 */
function lineChart({ title, note, series, markers = [], from, to, fmt }) {
  const plot = h("div", { className: "chart-plot", tabindex: "0", role: "img", "aria-label": `${title}. ${series.map((s) => s.name).join(" and ")}.` });
  const tip = h("div", { className: "chart-tip", hidden: true });
  const shownMarkers = markers.filter((m) => m >= from && m <= to);
  const times = [...new Set(series.flatMap((s) => s.values.map(([ts]) => ts)))].sort((a, b) => a - b);
  let place = null;
  let index = -1;

  function draw(W) {
    const H = 200, L = 58, R = 12, T = 10, B = 26;
    const ticks = valueTicks(Math.max(0, ...series.flatMap((s) => s.values.map(([, v]) => v))));
    const top = ticks[ticks.length - 1];
    const x = (ts) => L + ((ts - from) / Math.max(1, to - from)) * (W - L - R);
    const y = (v) => T + (1 - v / top) * (H - T - B);
    const svg = svgEl("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, "aria-hidden": "true" });

    ticks.forEach((v) => svg.append(
      svgEl("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: v === 0 ? "chart-base" : "chart-rule" }),
      svgEl("text", { x: L - 8, y: y(v) + 4, class: "chart-axis", "text-anchor": "end" }, fmt(v) === "\u2014" ? "0" : fmt(v))));
    timeTicks(from, to, Math.max(2, Math.floor((W - L) / 90))).forEach(([ts, label]) => {
      if (x(ts) < L + 16 || x(ts) > W - R - 16) return;
      svg.append(svgEl("text", { x: x(ts), y: H - 6, class: "chart-axis", "text-anchor": "middle" }, label));
    });
    shownMarkers.forEach((m) => svg.append(svgEl("line", { x1: x(m), x2: x(m), y1: T, y2: H - B, class: "chart-marker" })));

    series.forEach((s) => {
      // Break the line where samples are missing (server down or history off).
      const gap = 3 * (s.step || 60);
      const d = s.values.map(([ts, v], i) =>
        `${i === 0 || ts - s.values[i - 1][0] > gap ? "M" : "L"}${x(ts).toFixed(1)},${y(v).toFixed(1)}`).join("");
      if (d) svg.append(svgEl("path", { d, class: "chart-line", style: `stroke: ${s.color}` }));
    });

    const guide = svgEl("line", { y1: T, y2: H - B, class: "chart-guide", visibility: "hidden" });
    const dots = series.map((s) => svgEl("circle", { r: 4, class: "chart-dot", style: `fill: ${s.color}`, visibility: "hidden" }));
    svg.append(guide, ...dots);
    plot.replaceChildren(svg, tip);

    place = (i) => {
      index = i;
      const ts = times[i];
      if (ts == null) {
        guide.setAttribute("visibility", "hidden");
        dots.forEach((dot) => dot.setAttribute("visibility", "hidden"));
        tip.hidden = true;
        return;
      }
      guide.setAttribute("x1", x(ts));
      guide.setAttribute("x2", x(ts));
      guide.setAttribute("visibility", "visible");
      const rows = series.map((s, n) => {
        const point = s.values.find(([t]) => t === ts);
        dots[n].setAttribute("visibility", point ? "visible" : "hidden");
        if (!point) return null;
        dots[n].setAttribute("cx", x(ts));
        dots[n].setAttribute("cy", y(point[1]));
        return h("div", { className: "chart-tip-row" },
          h("span", { className: "chart-key", style: { background: s.color } }), h("b", null, fmt(point[1])), h("span", null, s.name));
      });
      tip.replaceChildren(h("div", { className: "chart-tip-time" },
        new Date(ts * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })), ...rows.filter(Boolean));
      tip.hidden = false;
      const right = x(ts) + 12 + tip.offsetWidth < W;
      tip.style.left = `${right ? x(ts) + 12 : Math.max(0, x(ts) - 12 - tip.offsetWidth)}px`;
    };
    plot.onpointermove = (e) => {
      if (!times.length) return;
      const px = e.clientX - plot.getBoundingClientRect().left;
      const ts = from + ((px - L) / (W - L - R)) * (to - from);
      place(times.reduce((best, t, i) => (Math.abs(t - ts) < Math.abs(times[best] - ts) ? i : best), 0));
    };
    if (index >= 0) place(index);
  }

  plot.addEventListener("pointerleave", () => place?.(-1));
  plot.addEventListener("blur", () => place?.(-1));
  plot.addEventListener("keydown", (e) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!move || !times.length) return;
    e.preventDefault();
    place(index < 0 ? times.length - 1 : Math.min(times.length - 1, Math.max(0, index + move)));
  });
  let width = 0;
  new ResizeObserver(([entry]) => {
    const w = Math.floor(entry.contentRect.width);
    if (w > 0 && w !== width) { width = w; draw(w); }
  }).observe(plot);

  return h("div", { className: "panel chart" },
    h("div", { className: "chart-head" },
      h("h3", { className: "chart-title" }, title, note ? h("span", { className: "chart-note" }, note) : null),
      h("div", { className: "chart-legend" },
        ...series.map((s) => h("span", null, h("span", { className: "chart-key", style: { background: s.color } }), s.name)),
        shownMarkers.length ? h("span", null, h("span", { className: "chart-key chart-key--marker" }), "Server start") : null)),
    plot);
}

let performanceTimer = null;

registerPage("performance", async (container) => {
  const RANGES = [["1", "Last hour"], ["6", "Last 6 hours"], ["24", "Last 24 hours"], ["168", "Last 7 days"], ["336", "Last 14 days"]];
  let hours = "24";
  let selectedRoute = null;
  let data = null;
  let showAllRoutes = false;

  async function load() {
    invalidateCache("/metrics");
    invalidateCache(`/metrics/history?hours=${hours}`);
    const [mRes, hRes] = await Promise.allSettled([api("/metrics"), api(`/metrics/history?hours=${hours}`)]);
    if (state.currentPage !== "performance") return;
    if (mRes.status !== "fulfilled") {
      container.replaceChildren(errorState("The metrics did not load", mRes.reason));
      return;
    }
    const to = Math.floor(Date.now() / 1000);
    data = {
      live: mRes.value,
      hist: hRes.status === "fulfilled" && hRes.value.enabled ? hRes.value : null,
      historyOff: hRes.status === "fulfilled",
      from: to - Number(hours) * 3600,
      to,
    };
    draw();
  }

  const rateTone = (rate) => (rate > 0.05 ? " tone-error" : rate > 0.01 ? " tone-warning" : "");

  /** Route list: history totals when there is history, else the live counters. */
  function routeRows() {
    const routes = data.hist?.routes || {};
    const live = data.live.routes || {};
    return Object.keys(data.hist ? routes : live).map((key) => {
      const r = routes[key];
      const l = live[key] || {};
      if (!r) return { key, count: l.count || 0, errors: l.error_count || 0, p50: null, p95: l.p95_latency_ms, max: l.max_latency_ms, avg: l.avg_latency_ms };
      return {
        key,
        count: r.count,
        errors: r.errors,
        p50: r.points.reduce((sum, p) => sum + p.p50 * p.count, 0) / Math.max(1, r.count),
        p95: Math.max(...r.points.map((p) => p.p95)),
        max: Math.max(...r.points.map((p) => p.max)),
        avg: l.avg_latency_ms,
      };
    }).sort((a, b) => b.count - a.count);
  }

  function draw() {
    const { live, hist, from, to } = data;
    const rows = routeRows();
    if (!rows.some((r) => r.key === selectedRoute)) {
      selectedRoute = (rows.find((r) => r.key === "POST /search") || rows[0] || {}).key || null;
    }
    const nodes = [summary(live, hist)];
    if (hist) nodes.push(charts(hist, from, to));
    else {
      nodes.push(emptyState({
        compact: true,
        iconName: "performance",
        text: data.historyOff
          ? "The history is off on this server (METRICS_HISTORY_INTERVAL_SEC=0)."
          : "This server keeps no history. The table shows the values since the last start.",
      }));
    }
    nodes.push(section("Routes", { note: hist ? "Select a route to see its latency in the first chart." : "Since the last start." },
      rows.length ? routeTable(rows, !!hist) : emptyState({ compact: true, iconName: "performance", text: "No requests yet." })));
    container.replaceChildren(...nodes);
  }

  function summary(live, hist) {
    const process = hist?.process || [];
    const requests = process.reduce((sum, p) => sum + p.requests, 0);
    const errors = process.reduce((sum, p) => sum + p.errors, 0);
    const errorRate = hist ? (requests ? (errors / requests) * 100 : 0) : (live.requests?.error_rate_pct ?? 0);
    const starts = hist?.starts.length ?? 0;
    // The newest bucket is not full yet, so use the one before it.
    const full = process[process.length - 2] || process[process.length - 1];
    const rss = (live.memory?.process?.rss_kb || 0) / 1024;
    const peak = Math.max(rss, ...process.map((p) => p.rss_max_kb / 1024));
    const ex = live.extract || {};
    return figures(
      figure("Requests a minute", full ? fmtCount(full.requests / (full.samples * hist.interval_sec / 60)) : "\u2014", hist ? `${formatNumber(requests)} in this period` : "no history"),
      figure("Error rate", `${errorRate.toFixed(2).replace(/\.?0+$/, "")}%`, hist ? `${formatNumber(errors)} HTTP 4xx and 5xx` : "since the last start",
        rateTone(errorRate / 100).replace(" tone-", "")),
      figure("Server memory", fmtMb(rss), hist ? `highest ${fmtMb(peak)}` : null),
      figure("Extraction queue", String(ex.queue_depth ?? 0), `${ex.workers ?? 0} workers, room for ${formatNumber(ex.queue_max ?? 0)}`,
        (ex.queue_depth || 0) > (ex.queue_max || 1) * 0.8 ? "warning" : null),
      figure("Uptime", fmtDuration(live.uptime_sec || 0), hist ? `${starts} ${starts === 1 ? "start" : "starts"} in this period` : "since the last start"));
  }

  function charts(hist, from, to) {
    const main = "var(--color-chart-1)";
    const second = "var(--color-chart-2)";
    const step = hist.bucket_sec;
    const perMinute = (p, key) => p[key] / (p.samples * hist.interval_sec / 60 || 1);
    const line = (name, color, valueOf) => ({ name, color, step, values: hist.process.map((p) => [p.ts, valueOf(p)]) });
    const markers = hist.starts.map((s) => s.ts);
    const common = { markers, from, to };
    const route = hist.routes[selectedRoute];
    return h("div", { className: "chart-grid" },
      route ? lineChart({
        ...common, title: "Latency", note: selectedRoute, fmt: fmtMs,
        series: [
          { name: "Slowest 5% (p95)", color: main, step, values: route.points.map((p) => [p.ts, p.p95]) },
          { name: "Median (p50)", color: second, step, values: route.points.map((p) => [p.ts, p.p50]) },
        ],
      }) : null,
      lineChart({
        ...common, title: "Requests a minute", fmt: fmtCount,
        series: [line("Requests", main, (p) => perMinute(p, "requests")), line("Errors", "var(--color-error-text)", (p) => perMinute(p, "errors"))],
      }),
      lineChart({
        ...common, title: "Server memory", fmt: (v) => (v === 0 ? "0" : fmtMb(v)),
        series: [line("Highest", main, (p) => p.rss_max_kb / 1024), line("Average", second, (p) => p.rss_kb / 1024)],
      }),
      lineChart({
        ...common, title: "Work in progress", note: "highest number", fmt: fmtCount,
        series: [line("Queued extractions", main, (p) => p.extract_depth_max), line("Open requests", second, (p) => p.active_max)],
      }));
  }

  function routeTable(rows, selectable) {
    const select = (key) => {
      selectedRoute = key;
      draw();
      container.querySelector('.route-button[aria-pressed="true"]')?.focus({ preventScroll: true });
    };
    const heads = [["Route"], ["Requests", "num"], ["Errors", "num"], ["Median", "num"], ["p95", "num", selectable ? "The highest p95 of one interval in this period" : "Of the newest samples"], ["Slowest", "num"], ["Average", "num", "Since the last start"]];
    const shown = showAllRoutes ? rows : rows.filter((r, i) => i < 12 || r.key === selectedRoute);
    const more = rows.length > shown.length
      ? h("button", { type: "button", className: "panel-more", onClick: () => { showAllRoutes = true; draw(); } }, `Show all ${rows.length} routes`)
      : null;
    return h("div", { className: "panel panel--table" }, h("table", { className: `data-table route-table${selectable ? " route-table--select" : ""}` },
      h("thead", null, h("tr", null, ...heads.map(([name, className, title]) => h("th", { className, title }, name)))),
      h("tbody", null, ...shown.map((r) => {
        const [method, ...path] = r.key.split(" ");
        const name = [h("span", { className: "route-method" }, method), path.join(" ")];
        return h("tr", { className: selectable && r.key === selectedRoute ? "selected" : "", onClick: () => { if (selectable) select(r.key); } },
          h("td", { className: "font-mono" }, selectable
            ? h("button", { type: "button", className: "route-button", "aria-pressed": String(r.key === selectedRoute) }, ...name)
            : h("span", null, ...name)),
          h("td", { className: "num" }, formatNumber(r.count)),
          h("td", { className: `num${rateTone(r.errors / r.count)}` }, r.count ? `${((r.errors / r.count) * 100).toFixed(1).replace(/\.0$/, "")}%` : "0%"),
          ...[r.p50, r.p95, r.max, r.avg].map((v) => h("td", { className: "num" }, fmtMs(v))));
      }))), more);
  }

  setPageActions(
    selectRange(),
    iconButton("refresh", "Refresh", load));
  function selectRange() {
    const sel = selectInput(RANGES, hours, { "aria-label": "Period" });
    sel.addEventListener("change", () => { hours = sel.value; load(); });
    return sel;
  }

  container.replaceChildren(loadingState());
  await load();
  clearInterval(performanceTimer);
  performanceTimer = setInterval(() => {
    if (state.currentPage !== "performance") clearInterval(performanceTimer);
    else load();
  }, 60_000);
});

// -- Mobile Sidebar --------------------------------------------------------

function initMobileSidebar() {
  const menuBtn = document.getElementById("menuBtn");
  const sidebar = document.querySelector(".sidebar");
  const overlay = document.getElementById("sidebarOverlay");
  if (!menuBtn || !sidebar || !overlay) return;

  function setOpen(open) {
    sidebar.classList.toggle("open", open);
    overlay.classList.toggle("visible", open);
    menuBtn.setAttribute("aria-expanded", String(open));
  }

  menuBtn.addEventListener("click", () => {
    setOpen(true);
    sidebar.querySelector(".nav-item.active")?.focus();
  });
  overlay.addEventListener("click", () => setOpen(false));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && sidebar.classList.contains("open")) { setOpen(false); menuBtn.focus(); }
  });
  document.querySelectorAll(".nav-item").forEach((item) => item.addEventListener("click", () => setOpen(false)));
}

// -- Boot ------------------------------------------------------------------

mountIcons();
// The router owns the hash, so the skip link moves the focus itself.
document.querySelector(".skip-link")?.addEventListener("click", (e) => {
  e.preventDefault();
  document.getElementById("content").focus();
});
initTheme();
syncKeyStatus();
initModal();
initMobileSidebar();
initRouter();

// Fetch and display version in sidebar
(async () => {
  try {
    const data = await api("/health");
    const el = document.getElementById("sidebarVersion");
    if (el && data.version) el.textContent = `v${data.version}`;
  } catch { /* silent */ }
})();
