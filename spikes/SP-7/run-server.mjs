// Live runner for the SP-7 browser checks.
//   node spikes/SP-7/run-server.mjs <out-dir> [minutes]
// Listens on 127.0.0.1 port 0, writes <out-dir>/state.json (port, control
// token) and appends every log entry to <out-dir>/log.jsonl. Pings every 20 s
// (api/http.md S5) and sends a change frame every 60 s; stops after [minutes].

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createSpikeServer } from './pair-server.mjs';

const outDir = path.resolve(process.argv[2] ?? 'sp7-out');
const minutes = Number(process.argv[3] ?? 40);
fs.mkdirSync(outDir, { recursive: true });
const logFile = path.join(outDir, 'log.jsonl');
const token = randomBytes(16).toString('hex');

const spike = createSpikeServer({
  now: () => Date.now(),
  newCode: () => randomBytes(32).toString('base64url'),
  newSessionId: () => randomBytes(32).toString('base64url'),
  log: (e) => fs.appendFileSync(logFile, `${JSON.stringify({ iso: new Date().toISOString(), ...e })}\n`),
  controlToken: token,
});

spike.server.listen(0, '127.0.0.1', () => {
  const addr = /** @type {import('node:net').AddressInfo} */ (spike.server.address());
  fs.writeFileSync(
    path.join(outDir, 'state.json'),
    JSON.stringify({ port: addr.port, token, pid: process.pid }),
  );
  console.log(`SP-7 server on 127.0.0.1:${addr.port}, log ${logFile}`);
});

const ping = setInterval(spike.tick, 20_000);
const change = setInterval(spike.change, 60_000);
const stop = () => {
  clearInterval(ping);
  clearInterval(change);
  spike.close();
  console.log('SP-7 server stopped');
};
setTimeout(stop, minutes * 60_000);
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
