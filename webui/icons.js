/* ==========================================================================
   Memories Web UI — Icons
   Line icons on a 24 px grid. One stroke width, no fills, no emoji.
   ========================================================================== */

const SVG_NS = "http://www.w3.org/2000/svg";

const PATHS = {
  dashboard: ["M4 4h7v9H4z", "M13 4h7v5h-7z", "M13 11h7v9h-7z", "M4 15h7v5H4z"],
  memories: ["M4 9h16v11H4z", "M6 6.5h12", "M8 4h8", "M8 13h8", "M8 16h5"],
  extractions: ["M12 3v11", "M7.5 10l4.5 4.5 4.5-4.5", "M4 15v5h16v-5"],
  key: ["M8 11a4 4 0 1 0 0 8 4 4 0 0 0 0-8z", "M11 12.2L20 4", "M16.5 7.2l2.6 2.8"],
  health: ["M3 12h4l3-7 4 14 3-7h4"],
  performance: ["M4 4v16h16", "M7.5 15l4-5 3.5 3 5-7"],
  settings: ["M4 8h9", "M17 8h3", "M15 6v4", "M4 16h3", "M11 16h9", "M9 14v4"],
  search: ["M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13z", "M15.5 15.5L20 20"],
  plus: ["M12 5v14", "M5 12h14"],
  pin: ["M9 4h6", "M10 4v6l-3 4h10l-3-4V4", "M12 14v6"],
  archive: ["M4 5h16v4H4z", "M5.5 9v10h13V9", "M10 13h4"],
  trash: ["M5 7h14", "M9 7V4h6v3", "M7 7l1 13h8l1-13", "M10.5 11v5", "M13.5 11v5"],
  edit: ["M5 19l1-4L16 5l3 3L9 18z", "M13.5 7.5l3 3"],
  link: ["M10 14l4-4", "M11 7l2-2a4.2 4.2 0 0 1 6 6l-2 2", "M13 17l-2 2a4.2 4.2 0 0 1-6-6l2-2"],
  check: ["M5 12.5l4.5 4.5L19 7.5"],
  close: ["M6 6l12 12", "M18 6L6 18"],
  minus: ["M6 12h12"],
  back: ["M20 12H4", "M10 6l-6 6 6 6"],
  left: ["M14.5 6l-6 6 6 6"],
  right: ["M9.5 6l6 6-6 6"],
  up: ["M8 11l4-7a2 2 0 0 1 2 2v4h5l-1.5 9H8z", "M8 11H4v8h4"],
  down: ["M16 13l-4 7a2 2 0 0 1-2-2v-4H5l1.5-9H16z", "M16 13h4V5h-4"],
  refresh: ["M20 12a8 8 0 1 1-2.4-5.7", "M20 4v5h-5"],
  sun: ["M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z", "M12 3v1.5", "M12 19.5V21", "M3 12h1.5", "M19.5 12H21", "M5.6 5.6l1.1 1.1", "M17.3 17.3l1.1 1.1", "M5.6 18.4l1.1-1.1", "M17.3 6.7l1.1-1.1"],
  moon: ["M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z"],
  system: ["M4 5h16v11H4z", "M9 20h6", "M12 16v4"],
  alert: ["M12 4l9 16H3z", "M12 10v4.5", "M12 17v.5"],
  list: ["M4 7h16", "M4 12h16", "M4 17h16"],
  grid: ["M4 4h6.5v6.5H4z", "M13.5 4H20v6.5h-6.5z", "M4 13.5h6.5V20H4z", "M13.5 13.5H20V20h-6.5z"],
  menu: ["M4 7h16", "M4 12h16", "M4 17h16"],
  select: ["M4 5h14v14H4z", "M8 12l2.5 2.5L15 9.5"],
  download: ["M12 4v11", "M7.5 11l4.5 4.5 4.5-4.5", "M5 20h14"],
  merge: ["M6 4v4c0 4 6 4 6 8v4", "M18 4v4c0 4-6 4-6 8"],
  spark: ["M12 3l1.8 6.2L20 12l-6.2 2.8L12 21l-1.8-6.2L4 12l6.2-2.8z"],
};

export function icon(name, size = 18) {
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [k, v] of Object.entries({
    viewBox: "0 0 24 24", width: size, height: size, class: "icon",
    fill: "none", stroke: "currentColor", "stroke-width": 1.6,
    "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true",
  })) svg.setAttribute(k, v);
  for (const d of PATHS[name] || []) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  }
  return svg;
}

/** Fill each `<span data-icon="name">` of the static page. */
export function mountIcons(root = document) {
  root.querySelectorAll("[data-icon]").forEach((el) => el.replaceChildren(icon(el.dataset.icon)));
}
