/* ==========================================================================
   Memories Web UI — Reusable Components
   ========================================================================== */

import { h, timeAgo, richText, confidenceBar } from "./utils.js?v=8";
import { icon } from "./icons.js?v=8";

// -- Page building blocks --------------------------------------------------

/** One number with its name. tone: "success" | "warning" | "error" */
export function figure(label, value, sub, tone) {
  return h("div", { className: "figure" },
    h("div", { className: "figure-label" }, label),
    h("div", { className: `figure-value${tone ? ` tone-${tone}` : ""}` }, value),
    sub ? h("div", { className: "figure-sub" }, sub) : null
  );
}

/** A row of figures that share one surface. */
export function figures(...items) {
  return h("div", { className: "figures" }, ...items);
}

/** A titled section. note: one line of help. actions: elements at the right. */
export function section(title, { note, actions = [], className = "" } = {}, ...children) {
  return h("section", { className: `section ${className}`.trim() },
    h("div", { className: "section-head" },
      h("div", null,
        h("h2", { className: "section-title" }, title),
        note ? h("p", { className: "section-note" }, note) : null
      ),
      actions.length ? h("div", { className: "section-actions" }, ...actions) : null
    ),
    ...children
  );
}

/** Name and value pairs. rows: [[name, value | Node, note?], ...] */
export function defList(rows) {
  return h("dl", { className: "def-list" },
    ...rows.map(([name, value, note]) => h("div", { className: "def-row" },
      h("dt", null, name, note ? h("span", { className: "def-note" }, note) : null),
      h("dd", null, value)
    ))
  );
}

/** A state word with a dot, so the color is not the only signal. */
export function status(label, tone) {
  return h("span", { className: `status status--${tone}` }, label);
}

/** Message for a page or a panel with no data. compact: one quiet line. */
export function emptyState({ iconName = "memories", title, text, action, compact = false }) {
  return h("div", { className: `empty-state${compact ? " empty-state--compact" : ""}` },
    h("div", { className: "empty-state-icon" }, icon(iconName, compact ? 18 : 28)),
    h("div", { className: "empty-state-body" },
      title ? h("div", { className: "empty-state-title" }, title) : null,
      text ? h("div", { className: "empty-state-text" }, text) : null
    ),
    action || null
  );
}

/** Page error. A missing key, or a key without the admin role, gives the way to the key form. */
export function errorState(title, err) {
  const message = err?.message || String(err);
  if (/admin key required/i.test(message)) {
    return emptyState({
      iconName: "key",
      title: "This page needs an admin key",
      text: "The key saved in this browser does not have the admin role.",
      action: h("a", { className: "btn", href: "#/keys" }, "Use another key"),
    });
  }
  if (/api key|unauthori[sz]ed|HTTP 401/i.test(message)) {
    return emptyState({
      iconName: "key",
      title: "This server needs an API key",
      text: "Save a key in this browser to see your memories.",
      action: h("a", { className: "btn btn-primary", href: "#/keys" }, "Enter a key"),
    });
  }
  return emptyState({ iconName: "alert", title, text: message });
}

export function loadingState() {
  return h("div", { className: "loading-state", role: "status", "aria-label": "Loading" },
    h("div", { className: "loading-spinner" }));
}

/** Source path with the client part quiet: claude-code / storefront / checkout */
export function sourcePath(source) {
  const parts = (source || "No source").split("/").filter(Boolean);
  const el = h("span", { className: "source-path", title: source || "" });
  parts.forEach((part, i) => {
    if (i) el.appendChild(h("span", { className: "source-sep" }, "/"));
    el.appendChild(h("span", { className: i === 0 && parts.length > 1 ? "source-root" : "" }, part));
  });
  return el;
}

/** Icon button. label is the accessible name and the tooltip. */
export function iconButton(name, label, onClick, className = "") {
  return h("button", { type: "button", className: `icon-btn ${className}`.trim(), title: label, "aria-label": label, onClick }, icon(name));
}

/** Largest entries of a { name: count } map, one on each line. */
export function topList(map, format, limit = 3) {
  const top = Object.entries(map || {}).sort((a, b) => b[1] - a[1]).slice(0, limit);
  if (!top.length) return h("span", { className: "text-faint" }, "None");
  return h("ul", { className: "top-list" },
    ...top.map(([name, count]) => h("li", null, h("span", { title: name }, name), h("b", null, format(count))))
  );
}

/** Horizontal bar with its name and its value. share: 0 to 1 */
export function barRow(name, share, valueText) {
  return h("div", { className: "bar-row" },
    h("span", { className: "bar-row-name", title: name }, name),
    h("span", { className: "bar-row-value" }, valueText),
    h("span", { className: "bar-row-track" },
      h("span", { className: "bar-row-fill", style: { width: `${Math.max(0, Math.min(1, share)) * 100}%` } }))
  );
}

// -- editableField ---------------------------------------------------------
// Edit-in-place field. type: "text" is a textarea, "input" is an input, "select" is a dropdown.
// clickToEdit: false shows plain text; the caller starts the edit with the returned edit().
export function editableField(container, { value, type = "input", options, onSave, onCancel, clickToEdit = true, label = "Edit" }) {
  const display = clickToEdit
    ? h("button", {
      type: "button",
      className: "editable-field",
      title: label,
      onclick: () => switchToEdit(),
    }, h("span", null, value || "(empty)"), icon("edit", 14))
    : h("div", { className: "editable-static" }, value ? richText(value) : "(empty)");

  function switchToEdit() {
    if (container.querySelector(".editable-actions")) return;
    container.innerHTML = "";
    let input;
    if (type === "text") {
      input = h("textarea", { className: "editable-textarea", "aria-label": label });
      input.textContent = value || "";
      // Auto-size to content height
      requestAnimationFrame(() => {
        input.style.height = "auto";
        input.style.height = Math.max(120, input.scrollHeight + 4) + "px";
      });
      input.addEventListener("input", () => {
        input.style.height = "auto";
        input.style.height = input.scrollHeight + 4 + "px";
      });
    } else if (type === "select") {
      input = h("select", { className: "editable-select", "aria-label": label },
        ...(options || []).map(opt =>
          h("option", { value: opt, selected: opt === value }, opt)
        )
      );
    } else {
      input = h("input", { className: "editable-input", type: "text", value: value || "", "aria-label": label });
    }
    const saveBtn = h("button", {
      className: "btn btn-sm btn-primary",
      onclick: () => {
        const newVal = input.value;
        if (onSave) onSave(newVal);
      },
    }, "Save");
    const cancelBtn = h("button", {
      className: "btn btn-sm",
      onclick: () => {
        container.innerHTML = "";
        container.appendChild(display);
        if (onCancel) onCancel();
      },
    }, "Cancel");
    const actions = h("div", { className: "editable-actions" }, saveBtn, cancelBtn);
    container.appendChild(input);
    container.appendChild(actions);
    input.focus();
  }

  container.appendChild(display);
  return { edit: switchToEdit };
}

// -- actionBadge -----------------------------------------------------------
// Styled badge for AUDN actions: ADD, UPDATE, DELETE, NOOP, CONFLICT
export function actionBadge(action) {
  const colors = {
    ADD: "success", UPDATE: "info", DELETE: "error",
    NOOP: "muted", CONFLICT: "warning",
  };
  const variant = colors[action] || "muted";
  const words = { ADD: "Add", UPDATE: "Update", DELETE: "Delete", NOOP: "No change", CONFLICT: "Conflict" };
  return h("span", { className: `badge badge-${variant}` }, words[action] || action);
}

// -- approvalToggle --------------------------------------------------------
// Three-state button: approved, then rejected, then skipped
export function approvalToggle({ state = "skipped", onChange }) {
  const names = { approved: "Approved", rejected: "Rejected", skipped: "Skipped" };
  const icons = { approved: "check", rejected: "close", skipped: "minus" };
  const btn = h("button", {
    type: "button",
    title: `${names[state]}. Click to change.`,
    "aria-label": names[state],
    className: `approval-toggle approval-toggle--${state}`,
    onclick: () => {
      const next = state === "approved" ? "rejected"
        : state === "rejected" ? "skipped" : "approved";
      if (onChange) onChange(next);
    },
  }, icon(icons[state], 16));
  return btn;
}

// -- bulkSelectMode --------------------------------------------------------
// Manages checkbox selection state and action bar
export function bulkSelectMode({ items, onSelectionChange, actions }) {
  const selected = new Set();

  function toggle(id) {
    if (selected.has(id)) selected.delete(id);
    else selected.add(id);
    if (onSelectionChange) onSelectionChange([...selected]);
    updateBar();
  }

  function selectAll() {
    items.forEach(i => selected.add(i.id));
    if (onSelectionChange) onSelectionChange([...selected]);
    updateBar();
  }

  function deselectAll() {
    selected.clear();
    if (onSelectionChange) onSelectionChange([]);
    updateBar();
  }

  let barEl = null;

  function renderBar(container) {
    barEl = h("div", { className: "bulk-action-bar" },
      h("label", { className: "bulk-select-all" },
        h("input", {
          type: "checkbox",
          onchange: (e) => e.target.checked ? selectAll() : deselectAll(),
        }),
        "Select all"
      ),
      h("span", { className: "bulk-count" }, `${selected.size} selected`),
      h("div", { className: "bulk-actions" },
        ...(actions || []).map(a =>
          h("button", {
            className: `btn btn-sm ${a.style || ""}`,
            onclick: () => a.onClick([...selected]),
            disabled: selected.size === 0,
          }, a.label)
        )
      )
    );
    container.prepend(barEl);
  }

  function updateBar() {
    if (barEl) {
      const count = barEl.querySelector(".bulk-count");
      if (count) count.textContent = `${selected.size} selected`;
      barEl.querySelectorAll(".bulk-actions .btn").forEach(b => {
        b.disabled = selected.size === 0;
      });
    }
  }

  return { toggle, selectAll, deselectAll, isSelected: (id) => selected.has(id), selected, renderBar };
}

// -- memoryCard ------------------------------------------------------------
// One memory in a list, in the grid, or on the dashboard.
// mode "select" shows a checkbox and calls onSelect; the other modes call onActivate.
// lead and extras: more elements for the start and the end of the last line (score, feedback).
export function memoryCard(mem, { mode = "browse", isSelected = false, onSelect, onActivate, className = "memory-item", lead = null, extras = [] }) {
  const selecting = mode === "select";
  const act = () => (selecting ? onSelect?.(mem.id) : onActivate?.(mem.id));
  const text = h("button", { type: "button", className: "memory-item-text", onclick: act }, mem.text ? richText(mem.text) : "(no text)");
  const card = h("div", {
    className: `${className}${isSelected ? " selected" : ""}`,
    dataset: { memId: mem.id },
  },
    selecting ? h("input", {
      type: "checkbox",
      checked: isSelected,
      className: "bulk-checkbox",
      "aria-label": `Select memory ${mem.id}`,
      onclick: act,
    }) : null,
    h("div", { className: "memory-item-body" },
      text,
      h("div", { className: "memory-item-foot" },
        lead,
        mem.pinned ? h("span", { className: "memory-flag", title: "Pinned" }, icon("pin", 14)) : null,
        sourcePath(mem.source),
        mem.archived ? h("span", { className: "badge badge-muted" }, "Archived") : null,
        mem.created_at ? h("span", { className: "memory-item-time", title: new Date(mem.created_at).toLocaleString() }, timeAgo(mem.created_at)) : null,
        ...extras
      )
    )
  );
  return card;
}

// -- timelineEvent ---------------------------------------------------------
// Vertical timeline row: colored dot + title + detail + timestamp
export function timelineEvent({ color = "info", title, detail, timestamp }) {
  return h("div", { className: "timeline-event" },
    h("span", { className: `timeline-dot timeline-dot--${color}` }),
    h("div", { className: "timeline-content" },
      h("span", { className: "timeline-title" }, title),
      detail ? h("span", { className: "timeline-detail" }, detail) : null,
      timestamp ? h("span", { className: "timeline-ts" }, timeAgo(timestamp)) : null,
    ),
  );
}

// -- comparisonPanel -------------------------------------------------------
// Two memories side by side. The sides have equal weight: the reader decides.
export function comparisonPanel({ memA, memB, labelA = "Memory A", labelB = "Memory B", actionA = null, actionB = null }) {
  const side = (mem, label, action) => h("div", { className: "comparison-side" },
    h("div", { className: "comparison-label" }, label),
    h("div", { className: "comparison-text" }, mem.text ? richText(mem.text) : "This memory is not available"),
    h("div", { className: "comparison-foot" },
      sourcePath(mem.source),
      mem.created_at ? h("span", { title: new Date(mem.created_at).toLocaleString() }, timeAgo(mem.created_at)) : null,
      mem.confidence != null ? confidenceBar(mem.confidence, "sm") : null),
    action
  );
  return h("div", { className: "comparison-panel" }, side(memA, labelA, actionA), memB ? side(memB, labelB, actionB) : null);
}
