// The tray icon image: one distinct picture per state, valid PNG data.

import assert from "node:assert/strict";
import test from "node:test";
import { inflateSync } from "node:zlib";
import {
  encodePng,
  iconKey,
  iconState,
  renderIconPixels,
  SERVER_COLOURS,
} from "../../src/icon.js";

test("ux:UX-tray-17 every server state, needs-you flag and theme gives a distinct image", () => {
  const seen = new Set();
  for (const server of /** @type {const} */ ([
    "running",
    "starting",
    "stopped",
    "failed",
  ])) {
    for (const needsYou of [false, true]) {
      for (const dark of [false, true]) {
        const px = renderIconPixels({ server, needsYou }, { dark, scale: 2 });
        seen.add(px.data.toString("base64"));
      }
    }
  }
  assert.equal(seen.size, 16);
});

test("ux:UX-tray-17 states map to dots; sizes and PNG are right at 1x, 2x and 3x", () => {
  assert.deepEqual(iconState("Needs you", 1), {
    server: "running",
    needsYou: true,
  });
  assert.equal(iconState("Stopped", 0).server, "stopped");
  assert.equal(iconState("Upgrade needed", 0).server, "failed");
  assert.notEqual(
    iconKey(iconState("Running", 0), true),
    iconKey(iconState("Running", 0), false),
  );
  for (const scale of [1, 2, 3]) {
    const img = renderIconPixels(iconState("Running", 0), {
      dark: true,
      scale,
    });
    assert.deepEqual([img.width, img.height], [34 * scale, 18 * scale]);
    const png = encodePng(img);
    assert.equal(png.readUInt32BE(16), img.width);
    const idat = png.indexOf("IDAT");
    const len = png.readUInt32BE(idat - 4);
    const raw = inflateSync(png.subarray(idat + 4, idat + 4 + len));
    assert.equal(raw.length, (img.width * 4 + 1) * img.height);
  }
});

/**
 * Mean alpha and mean colour distance from the letters, over the pixels of one
 * dot's box.
 * @param {{ width: number, data: Buffer }} img
 * @param {number[]} box x0, y0, x1, y1 in pixels
 */
function dotStats(img, box) {
  let alpha = 0;
  let covered = 0;
  let n = 0;
  for (let y = box[1]; y < box[3]; y++) {
    for (let x = box[0]; x < box[2]; x++) {
      const a = img.data[(y * img.width + x) * 4 + 3];
      alpha += a;
      if (a > 0) covered++;
      n++;
    }
  }
  return { meanAlpha: alpha / n, covered };
}

test("ux:UX-tray-17 an off indicator is a thin low-contrast outline, an on indicator a large filled disc", () => {
  const scale = 4;
  const leftBox = [0, 0, 10 * scale, 18 * scale];
  const rightBox = [24 * scale, 0, 34 * scale, 18 * scale];
  for (const dark of [true, false]) {
    const off = renderIconPixels(
      { server: "stopped", needsYou: false },
      { dark, scale },
    );
    const on = renderIconPixels(
      { server: "running", needsYou: true },
      { dark, scale },
    );
    for (const box of [leftBox, rightBox]) {
      const o = dotStats(off, box);
      const n = dotStats(on, box);
      assert.ok(n.covered > o.covered * 2, "on covers over twice the area");
      assert.ok(n.meanAlpha > o.meanAlpha * 3, "on is much more opaque");
    }
    // The centre of an off indicator is empty; the centre of an on one is solid.
    const centre = (/** @type {any} */ img, /** @type {number} */ cx) =>
      img.data[(9 * scale * img.width + cx * scale) * 4 + 3];
    assert.equal(centre(off, 4), 0);
    assert.equal(centre(off, 29), 0);
    assert.equal(centre(on, 4), 255);
    assert.equal(centre(on, 29), 255);
  }
});

/** @param {number[]} rgb */
const luminance = (rgb) => {
  const [r, g, b] = rgb.map((c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test("ux:UX-tray-17 Starting differs from Running in lightness by a contrast ratio of at least 2:1, in both themes", () => {
  for (const theme of /** @type {const} */ (["dark", "light"])) {
    const a = luminance(SERVER_COLOURS[theme].running);
    const b = luminance(SERVER_COLOURS[theme].starting);
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    assert.ok(ratio >= 2, `${theme}: ${ratio.toFixed(2)}`);
  }
});
