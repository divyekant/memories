/* ==========================================================================
   Memories Web UI: changes only the parts of the page that are different.
   The focus, a text that a person types and an open line stay as they are.
   ========================================================================== */

const key = (n) => n.id || n.dataset?.fold || "";
const same = (a, b) => a.nodeName === b.nodeName && key(a) === key(b);

function attributes(a, b) {
  for (const { name, value } of b.attributes) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
}

/** `a` is in the page. It becomes the same as `b`. */
function change(a, b) {
  if (a.nodeType !== Node.ELEMENT_NODE) { if (a.data !== b.data) a.data = b.data; return; }
  const text = a.defaultValue; // of an input or a textarea
  attributes(a, b);
  children(a, b);
  if (a.nodeName === "SELECT") { if (a.value !== b.value) a.value = b.value; }
  else if (text !== undefined && text !== b.defaultValue) a.value = b.defaultValue;
}

function children(a, b) {
  const known = new Map();
  for (const n of a.children) if (key(n)) known.set(key(n), n);
  let at = a.firstChild;
  for (const n of [...b.childNodes]) {
    const old = known.get(key(n)) ?? (at && !key(at) ? at : null);
    if (!old || !same(old, n)) { a.insertBefore(n, at); continue; }
    if (old === at) at = at.nextSibling; else a.insertBefore(old, at);
    change(old, n);
  }
  while (at) { const next = at.nextSibling; at.remove(); at = next; }
}

const last = new WeakMap();
/** Shows `content` in the element. `fresh`: makes all of it new. */
export function put(el, content, fresh = false) {
  const next = String(content ?? "");
  if (!fresh && last.get(el) === next) return;
  if (fresh || !last.has(el)) {
    el.innerHTML = next;
  } else {
    const t = document.createElement(el.nodeName);
    t.innerHTML = next;
    children(el, t);
  }
  last.set(el, next);
}
