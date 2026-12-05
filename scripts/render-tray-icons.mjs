// Renders the tray icon in every state on a light and a dark menu bar to one
// PNG, for a look without a real tray: node scripts/render-tray-icons.mjs out.png
import { writeFileSync } from "node:fs";
import { encodePng, renderIconPixels } from "../packages/tray/src/icon.js";

const out = process.argv[2] ?? "tray-icons.png";
const scale = 4;
const servers = ["running", "starting", "stopped", "failed"];
const cell = { w: 34 * scale + 16, h: 18 * scale + 16 };
const width = cell.w * servers.length * 2;
const height = cell.h * 2;
const data = Buffer.alloc(width * height * 4);

for (const [row, dark] of [false, true].entries()) {
  const bg = dark ? [38, 38, 40] : [236, 236, 238];
  for (let y = row * cell.h; y < (row + 1) * cell.h; y++) {
    for (let x = 0; x < width; x++) data.set([...bg, 255], (y * width + x) * 4);
  }
  for (const [si, server] of servers.entries()) {
    for (const [ni, needsYou] of [false, true].entries()) {
      const img = renderIconPixels({ server, needsYou }, { dark, scale });
      const ox = (si * 2 + ni) * cell.w + 8;
      const oy = row * cell.h + 8;
      for (let y = 0; y < img.height; y++) {
        for (let x = 0; x < img.width; x++) {
          const i = (y * img.width + x) * 4;
          const a = img.data[i + 3] / 255;
          const j = ((oy + y) * width + ox + x) * 4;
          for (let c = 0; c < 3; c++) {
            data[j + c] = Math.round(
              img.data[i + c] * a + data[j + c] * (1 - a),
            );
          }
        }
      }
    }
  }
}
writeFileSync(out, encodePng({ width, height, data }));
