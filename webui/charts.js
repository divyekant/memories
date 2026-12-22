/* ==========================================================================
   Memories Web UI: charts. SVG in HTML text, with the values on hover.
   ========================================================================== */

import { put } from "./morph.js?v=9";
import { attrs, clock, dayName, html, num } from "./utils.js?v=9";

const drawn = []; // the charts of the page: { series, fmt, from, to }
export const forget = () => { drawn.length = 0; };

/** A time on the axis: the hour in the last two days, else the day. */
const moment = (ms) => (Date.now() - ms < 90_000 ? "now" : Date.now() - ms < 48 * 3600e3 ? `${dayName(ms) === "today" ? "" : "yesterday, "}${clock(ms)}` : dayName(ms));

/**
 * Lines on one time axis. `series`: [{ name, main, points: [[ms, value]] }].
 * `marks`: times in ms, for example the starts of the server.
 */
export function chart({ title, series, fmt, from, to, height = 190, marks = [], gap }) {
  const all = series.flatMap((s) => s.points.map((p) => p[1]));
  if (!all.length) return html`<figure class="chart"><figcaption><span>${title}</span></figcaption><p class="small">No data in this time.</p></figure>`;
  const top = Math.max(...all) * 1.12 || 1, id = drawn.push({ series, fmt, from, to }) - 1;
  const x = (t) => ((t - from) / (to - from)) * 100, y = (v) => 100 - (v / top) * 100;
  const line = (s) => {
    // A hole in the data is a hole in the line.
    let d = "", last = null;
    for (const [t, v] of s.points) {
      d += `${last == null || (gap && t - last > gap) ? "M" : "L"}${x(t).toFixed(2)} ${y(v).toFixed(2)}`;
      last = t;
    }
    return html`<path class="${s.main ? "s1" : "s2"}" d="${d}" vector-effect="non-scaling-stroke"/>`;
  };
  const say = series.map((s) => { const v = s.points.map((p) => p[1]); return v.length ? `${s.name} from ${fmt(Math.min(...v))} to ${fmt(Math.max(...v))}` : s.name; }).join(", ");
  return html`<figure class="chart" data-chart="${id}"><figcaption><span>${title}</span>${series.length > 1 ? series.map((s) => html`<span class="key ${s.main ? "s1" : "s2"}">${s.name}</span>`) : ""}${marks.length ? html`<span class="key start">Server start</span>` : ""}</figcaption>
    <div class="plot" style="height:${height}px" tabindex="0" role="img" aria-label="${title}: ${say}"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path class="grid" d="M0 50H100M0 100H100" vector-effect="non-scaling-stroke"/>${marks.filter((t) => t >= from && t <= to).map((t) => html`<path class="mark" d="M${x(t).toFixed(2)} 0V100" vector-effect="non-scaling-stroke"/>`)}${series.map(line)}</svg>${Math.max(...all) ? html`<span class="y">${fmt(top / 2)}</span>` : ""}<i class="cur" hidden></i><div class="tip" hidden></div></div>
    <div class="x"><span>${moment(from)}</span><span>${moment((from + to) / 2)}</span><span>${moment(to)}</span></div></figure>`;
}

/** The small line in the summary of a fold. `floor` is the value at the bottom. */
export function spark(values, floor = 0) {
  if (values.length < 2 || !Math.max(...values)) return "";
  const top = Math.max(...values) * 1.05, y = (v) => (27 - ((v - floor) / (top - floor || 1)) * 24).toFixed(1);
  return html`<svg class="spark" viewBox="0 0 124 30" preserveAspectRatio="none" aria-hidden="true"><polyline points="${values.map((v, i) => `${(2 + (i / (values.length - 1)) * 116).toFixed(1)},${y(v)}`).join(" ")}"/><circle cx="118" cy="${y(values.at(-1))}" r="2.6"/></svg>`;
}

/** Bars with a name and a value. `list`: [name, value, attributes of a button]. */
export function bars(list, fmt = num) {
  const top = Math.max(...list.map((r) => r[1]), 1e-9);
  return html`<ul class="bars">${list.map(([name, value, press]) => {
    const inner = html`<span>${name}</span><i><b style="width:${Math.max(0.8, (value / top) * 100).toFixed(1)}%"></b></i><em>${fmt(value)}</em>`;
    return html`<li>${press ? html`<button type="button"${attrs(press)}>${inner}</button>` : html`<div>${inner}</div>`}</li>`;
  })}</ul>`;
}

/** Shows the values at the pointer, or at the time that the arrow keys chose. */
function probe(plot, part) {
  document.querySelectorAll(".cur, .tip").forEach((e) => { if (!plot?.contains(e)) e.hidden = true; });
  const c = plot && drawn[plot.parentNode.dataset.chart];
  if (!c) return;
  const box = plot.querySelector("svg").getBoundingClientRect(), t = c.from + part * (c.to - c.from);
  const at = (s) => s.points.reduce((a, b) => (Math.abs(b[0] - t) < Math.abs(a[0] - t) ? b : a), s.points[0] ?? [t, 0]);
  const time = at(c.series.find((s) => s.points.length))[0], left = ((time - c.from) / (c.to - c.from)) * box.width;
  const [cur, tip] = [plot.querySelector(".cur"), plot.querySelector(".tip")];
  cur.hidden = tip.hidden = false;
  cur.style.left = `${left}px`;
  put(tip, html`<span>${dayName(time)}, ${clock(time)}</span>${c.series.map((s) => html`<b class="key ${s.main ? "s1" : "s2"}">${c.fmt(at(s)[1])}</b>`)}`);
  tip.style.left = `${left}px`;
  tip.style.translate = `${left > box.width / 2 ? "calc(-100% - 10px)" : "10px"} 0`;
  plot.dataset.at = part;
}
const point = (e) => {
  const plot = e.target.closest?.(".plot"), box = plot?.querySelector("svg").getBoundingClientRect();
  probe(plot, box && Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)));
};
document.addEventListener("pointermove", point);
document.addEventListener("pointerdown", point);
document.addEventListener("keydown", (e) => {
  const plot = e.target.closest?.(".plot"), step = { ArrowLeft: -0.02, ArrowRight: 0.02 }[e.key];
  if (!plot || !step) return;
  e.preventDefault();
  probe(plot, Math.max(0, Math.min(1, Number(plot.dataset.at ?? 1) + step)));
});
