// Summarise a run-server.mjs log: one line per SSE connection.
//   node spikes/SP-7/summarize.mjs <out-dir>

import fs from 'node:fs';
import path from 'node:path';

const outDir = path.resolve(process.argv[2] ?? 'sp7-out');
const entries = fs
  .readFileSync(path.join(outDir, 'log.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l));

/** @type {Map<number, any>} */
const conns = new Map();
for (const e of entries) {
  if (e.ev === 'sse.open') {
    conns.set(e.conn, { conn: e.conn, label: e.label, opened: e.iso, pings: 0, changes: 0 });
  }
  const c = conns.get(e.conn);
  if (!c) continue;
  if (e.ev === 'sse.ping') {
    c.pings += 1;
    c.last_ping = e.iso;
    c.alive_min = +(e.alive_ms / 60_000).toFixed(1);
  }
  if (e.ev === 'sse.change') c.changes += 1;
  if (e.ev === 'sse.close') {
    c.closed = e.iso;
    c.alive_min = +(e.alive_ms / 60_000).toFixed(1);
  }
}
// Each change frame a page receives makes it fetch /api/q; count by browser.
/** @type {Record<string, number>} */
const acks = {};
for (const e of entries) {
  if (e.ev === 'req' && e.path === '/api/q') acks[e.agent] = (acks[e.agent] ?? 0) + 1;
}
console.table([...conns.values()]);
console.log('/api/q requests by browser (1 on load + 1 per change received):', acks);
