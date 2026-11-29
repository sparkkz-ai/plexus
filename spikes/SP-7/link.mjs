// Issue a pairing link for a browser label from a running run-server.mjs.
//   node spikes/SP-7/link.mjs <out-dir> <label>
// Prints the one-time link (valid 60 s). Spike only: the real server never
// prints a pairing link to a terminal (api/http.md section 5).

import fs from 'node:fs';
import path from 'node:path';

const outDir = path.resolve(process.argv[2] ?? 'sp7-out');
const label = process.argv[3] ?? 'unlabelled';
const { port, token } = JSON.parse(fs.readFileSync(path.join(outDir, 'state.json'), 'utf8'));
const res = await fetch(
  `http://127.0.0.1:${port}/__spike/link?label=${encodeURIComponent(label)}`,
  { headers: { 'X-Spike-Token': token } },
);
console.log(await res.text());
