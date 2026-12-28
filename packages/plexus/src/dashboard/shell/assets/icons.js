// The dashboard's icons: line drawings on a 24 by 24 grid that take the text
// colour, and the Plexus mark. Vanilla screens use `icon`; the React screens
// draw the same `PATHS`.

export const PATHS = {
  active: "M7 4.500l12 7.500-12 7.500z",
  add: "M12 5v14M5 12h14",
  ask: "M4 4h16v12h-8l-5 4.500V16H4zM10 8.600a2 2 0 1 1 2.600 1.900c-.4.2-.6.5-.6 1M12 13.400v.1",
  cancel: "M6 6l12 12M18 6L6 18",
  chat: "M4 4h16v12h-9l-5 4v-4H4zM8 9h8M8 12h5",
  columns: "M4 4h4v16H4zM10 4h4v11h-4zM16 4h4v7h-4z",
  closed: "M9 5l7 7-7 7",
  complete: "M4 12.5l5.5 5.5L20 6.5",
  dark: "M20 14.500A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500z",
  dismiss: "M4 12h16",
  disk: "M4 6c0-1.500 3.500-3 8-3s8 1.500 8 3-3.500 3-8 3-8-1.500-8-3zM4 6v12c0 1.500 3.500 3 8 3s8-1.500 8-3V6M4 12c0 1.500 3.500 3 8 3s8-1.500 8-3",
  edit: "M4 20l1-4L16.500 4.500l3 3L8 19z",
  filter: "M4 6h16M7 12h10M10 18h4",
  full: "M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5",
  hub: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 9V4M14.500 13.500L19 17M9.500 13.500L5 17",
  issue:
    "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11.500a.5.5 0 1 0 0 1 .5.5 0 0 0 0-1z",
  key: "M8 11a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM11 12l8-8M16 7l3 3",
  light:
    "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2.500v2M12 19.500v2M2.500 12h2M19.500 12h2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M5.300 18.700l1.400-1.400M17.300 6.700l1.400-1.400",
  link: "M10 14l4-4M8 11l-3 3a3.500 3.500 0 0 0 5 5l3-3M16 13l3-3a3.500 3.500 0 0 0-5-5l-3 3",
  menu: "M4 7h16M4 12h16M4 17h16",
  message: "M4 5h16v11H11l-5 4v-4H4zM8 9h8M8 12h5",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  open: "M5 9l7 7 7-7",
  page: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6",
  partial: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 4v16",
  palette:
    "M12 3a9 9 0 1 0 0 18c1.500 0 2-1 1.500-2s0-2 1.500-2h2a4 4 0 0 0 4-4c0-5.500-4-10-9-10zM7.500 11h.01M11 7.500h.01M15.500 8.500h.01",
  park: "M8 5v14M16 5v14",
  plug: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4",
  pr: "M6 8.500v7M6 3.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM6 15.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM18 15.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM18 15.500V9a3 3 0 0 0-3-3h-3M14.500 3.500L12 6l2.500 2.500",
  project: "M3 6h7l2 2.500h9V19H3z",
  pulse: "M3 12h4l3-7 4 14 3-7h4",
  save: "M12 4v11M7 10l5 5 5-5M4 20h16",
  send: "M21 3L3 10.500l7 3.500 3.500 7zM21 3L10 14",
  session: "M3 5h18v14H3zM7 10l3 2.500L7 15M13 15h4",
  settings:
    "M3 7h9M18 7h3M3 17h3M12 17h9M18 7a3 3 0 1 1-6 0a3 3 0 1 1 6 0M12 17a3 3 0 1 1-6 0a3 3 0 1 1 6 0",
  shrink: "M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5",
  sync: "M20 11a8 8 0 0 0-14.5-3.500L3 10M3 4v6h6M4 13a8 8 0 0 0 14.5 3.500L21 14M21 20v-6h-6",
  system: "M3 4.500h18v12H3zM8 20.500h8M12 16.500v4",
  task: "M4 4h16v16H4zM8 12l3 3 5-6",
  ticket: "M12 3l9 9-9 9-9-9zM12 9l3 3-3 3-3-3z",
  todo: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z",
  up: "M5 15l7-7 7 7",
  view: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
  waiting:
    "M12 3.500a8.500 8.500 0 1 0 0 17 8.500 8.500 0 0 0 0-17zM12 7.500V12l3 2",
};

/** The mark: a hub, its arms with a fork on two of them, and the end dots. */
export const MARK = {
  lines:
    "M15 16L7 7M15 16V4M15 16L23 11.500M23 11.500L28 5M23 11.500L29.5 14.500M15 16L21.5 25M15 16L10.5 23M10.5 23L4.5 25.500M10.5 23L12 29.500M15 16L3 16.5",
  dots: [
    [15, 16, 4.2],
    [7, 7, 2.4],
    [15, 3.6, 1.9],
    [23, 11.5, 1.5],
    [28, 5, 2.3],
    [29.4, 14.5, 1.8],
    [21.5, 25, 2.4],
    [10.5, 23, 1.5],
    [4.5, 25.5, 2.2],
    [12, 29.4, 1.8],
    [3, 16.5, 1.7],
  ],
};

const NS = "http://www.w3.org/2000/svg";

/** @param {string} tag @param {Record<string, string | number>} attrs */
function part(tag, attrs) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/**
 * An icon. The control around it carries the name.
 * @param {keyof typeof PATHS} name
 * @param {number} [size]
 */
export function icon(name, size = 22) {
  const svg = part("svg", {
    viewBox: "0 0 24 24",
    width: size,
    height: size,
    class: "px-icon",
    "aria-hidden": "true",
  });
  if (name === "more") svg.setAttribute("stroke-width", "4.5");
  svg.append(part("path", { d: PATHS[name] }));
  return svg;
}

/** The Plexus mark. @param {number} [size] */
export function mark(size = 28) {
  const svg = part("svg", {
    viewBox: "0 0 32 32",
    width: size,
    height: size,
    class: "px-mark",
    "aria-hidden": "true",
  });
  svg.append(
    part("path", { d: MARK.lines }),
    ...MARK.dots.map(([cx, cy, r]) => part("circle", { cx, cy, r })),
  );
  return svg;
}
