// The tray icon image: one distinct picture per state, valid PNG data.

import assert from "node:assert/strict";
import test from "node:test";
import { inflateSync } from "node:zlib";
import {
  encodePng,
  iconKey,
  iconState,
  renderIconPixels,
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
