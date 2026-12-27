// The dashboard's icons: line drawings on a 24 by 24 grid that take the text
// colour, and the Plexus mark. Vanilla screens use `icon`; the React screens
// draw the same `PATHS`.

export const PATHS = {
  add: "M12 5v14M5 12h14",
  ask: "M4 4h16v12h-9l-5 4v-4H4zM10 8.5a2 2 0 1 1 2.5 2v.8M12.5 13.5v.1",
  cancel: "M6 6l12 12M18 6L6 18",
  chat: "M4 4h16v12h-9l-5 4v-4H4zM8 9h8M8 12h5",
  closed: "M9 5l7 7-7 7",
  complete: "M4 12.5l5.5 5.5L20 6.5",
  dismiss: "M4 12h16",
  filter: "M4 6h16M7 12h10M10 18h4",
  menu: "M4 7h16M4 12h16M4 17h16",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  open: "M5 9l7 7 7-7",
  park: "M8 5v14M16 5v14",
  session: "M10 4H4v16h16v-6M14 4h6v6M20 4l-9 9",
  settings:
    "M3 7h9M18 7h3M3 17h3M12 17h9M18 7a3 3 0 1 1-6 0a3 3 0 1 1 6 0M12 17a3 3 0 1 1-6 0a3 3 0 1 1 6 0",
  sync: "M20 11a8 8 0 0 0-14.5-3.500L3 10M3 4v6h6M4 13a8 8 0 0 0 14.5 3.500L21 14M21 20v-6h-6",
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
