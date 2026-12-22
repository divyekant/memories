/* ==========================================================================
   Memories Web UI: the calls to the server, the access key and its rights.
   ========================================================================== */

const KEY = "memories-api-key";

export const savedKey = () => localStorage.getItem(KEY) ?? "";
export const saveKey = (value) => (value ? localStorage.setItem(KEY, value) : localStorage.removeItem(KEY));

/** A reply that is not OK. `status` 0: the server did not answer. */
export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** The server writes one sentence, or a list of the fields that are wrong. */
function sentence(detail, status) {
  if (typeof detail === "string" && detail) return detail;
  if (Array.isArray(detail) && detail[0]?.msg) return `${detail[0].loc?.at(-1) ?? "Request"}: ${detail[0].msg}`;
  return `The server answered with the error ${status}`;
}

export async function request(path, { method = "GET", body } = {}) {
  const headers = { "X-Memories-Client": "web-ui" };
  if (savedKey()) headers["X-API-Key"] = savedKey();
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let reply;
  try {
    reply = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, "The server does not answer");
  }
  if (!reply.ok) {
    const detail = await reply.json().then((r) => r.detail, () => null);
    throw new ApiError(reply.status, sentence(detail, reply.status));
  }
  return reply;
}

const waiting = new Map();
/** GET. Two parts of a page that ask for the same path at one time share the reply. */
export function get(path) {
  if (!waiting.has(path)) {
    waiting.set(path, request(path).then((r) => r.json()).finally(() => waiting.delete(path)));
  }
  return waiting.get(path);
}
/** GET of a part that this key or this server can lack: then `null`. */
export const maybe = (path) => get(path).catch((e) => {
  if ([403, 404, 503].includes(e.status)) return null;
  throw e;
});
const send = (method) => async (path, body) => (await request(path, { method, body })).json();
export const post = send("POST");
export const patch = send("PATCH");
export const remove = send("DELETE");

/** The path with the parameters that have a value. */
export function path(base, params) {
  const q = Object.entries(params).filter(([, v]) => v != null && v !== "" && v !== false);
  return q.length ? `${base}?${new URLSearchParams(q)}` : base;
}

/** `list.map(fn)` with at most 6 requests at one time. */
export async function each(list, fn) {
  const rest = [...list.entries()], out = [];
  const work = async () => { for (let next; (next = rest.shift());) out[next[0]] = await fn(next[1]); };
  await Promise.all(Array.from({ length: Math.min(6, list.length) }, work));
  return out;
}

/** What the saved key can do. `state`: "ok", "key" (it needs another key) or "down". */
export const me = { state: "", role: "", admin: false, write: false, prefixes: null };

export async function checkKey() {
  try {
    const r = await get("/api/keys/me");
    Object.assign(me, { state: "ok", role: r.role, admin: r.role === "admin", write: r.role !== "read-only", prefixes: r.prefixes?.length ? r.prefixes : null });
  } catch (e) {
    Object.assign(me, { state: [401, 403].includes(e.status) ? "key" : "down", role: "", admin: false, write: false, prefixes: null });
  }
  return me;
}
