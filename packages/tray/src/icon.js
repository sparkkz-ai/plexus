// The tray icon: the letters PX with a status dot on each side. The left dot
// is the server (green running, amber starting, red failed, an empty outline
// when stopped); the right dot is "needs you" (an empty outline when nothing
// waits, a large orange disc when something does). An off indicator is a thin
// outline in the letter colour at low opacity, so it recedes; an on indicator
// is a larger, bright, filled disc. It is drawn in code as a plain RGBA bitmap and encoded as PNG, with
// no asset files and no dependency.
//
// macOS template images are single-colour, so the dots could not keep their
// colour. The icon is therefore a normal (non-template) bitmap in two themes:
// light letters for a dark menu bar, dark letters for a light one. The app
// swaps the image when the system theme changes.

import { deflateSync } from "node:zlib";
import { STATES } from "./main/states.js";

/** @typedef {"running" | "starting" | "stopped" | "failed"} ServerDot */
/** @typedef {{ server: ServerDot, needsYou: boolean }} IconState */
/** @typedef {"wide" | "square"} Layout */

// Starting is a dark amber so it differs from Running in lightness, not only
// in hue (relative luminance: dark 0.22 against 0.61, light 0.06 against 0.19).
export const SERVER_COLOURS = {
  dark: {
    running: [40, 235, 90],
    starting: [196, 104, 0],
    stopped: [255, 255, 255],
    failed: [255, 72, 60],
  },
  light: {
    running: [36, 138, 61],
    starting: [110, 55, 0],
    stopped: [28, 28, 30],
    failed: [215, 0, 21],
  },
};
const NEEDS_COLOUR = { dark: [255, 150, 0], light: [226, 105, 0] };
const LETTERS = { dark: [255, 255, 255], light: [28, 28, 30] };
/** Opacity of an off indicator's outline. */
const OFF_ALPHA = 0.22;
/** Outline width of an off indicator, in layout units. */
const OFF_STROKE = 1;

/** @param {import("./main/states.js").TrayState} state @param {number} count */
export function iconState(state, count) {
  /** @type {ServerDot} */
  let server = "failed";
  if (state === STATES.running || state === STATES.needsYou) {
    server = "running";
  } else if (state === STATES.starting) server = "starting";
  else if (state === STATES.stopped) server = "stopped";
  return { server, needsYou: state === STATES.needsYou || count > 0 };
}

/** @param {IconState} s @param {boolean} dark @param {string} layout */
export const iconKey = (s, dark, layout = "wide") =>
  `${layout}:${dark ? "dark" : "light"}:${s.server}:${s.needsYou ? "needs" : "idle"}`;

// Glyph strokes in a unit box (x right, y down).
const P = [
  [
    [0, 0],
    [0, 1],
  ],
  [
    [0, 0],
    [0.62, 0],
    [0.88, 0.1],
    [0.97, 0.27],
    [0.88, 0.44],
    [0.62, 0.54],
    [0, 0.54],
  ],
];
const X = [
  [
    [0, 0],
    [1, 1],
  ],
  [
    [1, 0],
    [0, 1],
  ],
];

const LAYOUTS = {
  wide: {
    w: 34,
    h: 18,
    stroke: 1.9,
    r: 4.4,
    rOff: 3,
    dots: [
      [4.6, 9],
      [29.4, 9],
    ],
    glyphs: [
      { g: P, x: 10.5, y: 4, w: 5.6, h: 10 },
      { g: X, x: 18.4, y: 4, w: 6, h: 10 },
    ],
  },
  square: {
    w: 16,
    h: 16,
    stroke: 1.5,
    r: 3.6,
    rOff: 2.6,
    dots: [
      [4, 3.8],
      [12, 3.8],
    ],
    glyphs: [
      { g: P, x: 1.5, y: 8.2, w: 5.5, h: 7.4 },
      { g: X, x: 8.5, y: 8.2, w: 6, h: 7.4 },
    ],
  },
};

/**
 * @param {number} px @param {number} py
 * @param {number[]} a @param {number[]} b
 */
function segDist(px, py, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const t = Math.max(
    0,
    Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / (dx * dx + dy * dy)),
  );
  return Math.hypot(px - a[0] - t * dx, py - a[1] - t * dy);
}

/**
 * The icon as straight-alpha RGBA pixels.
 * @param {IconState} s
 * @param {{ dark: boolean, scale: number, layout?: Layout }} o
 */
export function renderIconPixels(s, o) {
  const theme = o.dark ? "dark" : "light";
  const lay = LAYOUTS[o.layout ?? "wide"];
  const width = Math.round(lay.w * o.scale);
  const height = Math.round(lay.h * o.scale);
  const letters = LETTERS[theme];
  const sample = 4;

  /** @type {{ rgb: number[], a: number, test: (x: number, y: number) => boolean }[]} */
  const shapes = [];
  const server = SERVER_COLOURS[theme][s.server];
  const needs = NEEDS_COLOUR[theme];
  /** @type {[number[], boolean, number[]][]} */
  const dotSpecs = [
    [lay.dots[0], s.server !== "stopped", server],
    [lay.dots[1], s.needsYou, needs],
  ];
  for (const [c, on, rgb] of dotSpecs) {
    shapes.push(
      on
        ? {
            rgb,
            a: 1,
            test: (x, y) => Math.hypot(x - c[0], y - c[1]) <= lay.r,
          }
        : {
            rgb: letters,
            a: OFF_ALPHA,
            test: (x, y) => {
              const d = Math.hypot(x - c[0], y - c[1]);
              return d <= lay.rOff && d >= lay.rOff - OFF_STROKE;
            },
          },
    );
  }
  for (const { g, x: gx, y: gy, w, h } of lay.glyphs) {
    const strokes = g.map((line) =>
      line.map(([x, y]) => [gx + x * w, gy + y * h]),
    );
    shapes.push({
      rgb: letters,
      a: 0.92,
      test: (x, y) =>
        strokes.some((line) =>
          line.some(
            (p, i) => i > 0 && segDist(x, y, line[i - 1], p) <= lay.stroke / 2,
          ),
        ),
    });
  }

  const out = Buffer.alloc(width * height * 4);
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < sample; sy++) {
        for (let sx = 0; sx < sample; sx++) {
          const x = (px + (sx + 0.5) / sample) / o.scale;
          const y = (py + (sy + 0.5) / sample) / o.scale;
          const hit = shapes.find((sh) => sh.test(x, y));
          if (hit) {
            r += hit.rgb[0] * hit.a;
            g += hit.rgb[1] * hit.a;
            b += hit.rgb[2] * hit.a;
            a += hit.a;
          }
        }
      }
      const i = (py * width + px) * 4;
      if (a > 0) {
        out[i] = Math.round(r / a);
        out[i + 1] = Math.round(g / a);
        out[i + 2] = Math.round(b / a);
        out[i + 3] = Math.round((a / (sample * sample)) * 255);
      }
    }
  }
  return { width, height, data: out };
}

/** @type {number[]} */
const CRC_TABLE = [];
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

/** @param {Buffer} buf */
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** @param {string} type @param {Buffer} data */
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** @param {{ width: number, height: number, data: Buffer }} img */
export function encodePng({ width, height, data }) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  head[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    data.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * The icon as a multi-resolution Electron image: 1x, 2x and 3x.
 * @param {any} nativeImage
 * @param {IconState} s
 * @param {{ dark: boolean, platform?: string }} o
 */
export function createIconImage(nativeImage, s, o) {
  const layout = o.platform === "darwin" ? "wide" : "square";
  const image = nativeImage.createEmpty();
  for (const scaleFactor of [1, 2, 3]) {
    image.addRepresentation({
      scaleFactor,
      buffer: encodePng(
        renderIconPixels(s, { dark: o.dark, scale: scaleFactor, layout }),
      ),
    });
  }
  return image;
}
