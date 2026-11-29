#!/usr/bin/env node
// Runs the Orca CLI the way the host-orca plugin would: from a process that is
// not inside an Orca session (no ORCA_* variables), with an argument array.
// Usage: node spikes/SP-2/orca-clean.mjs [--log <file>] -- <orca args...>
// Prints stdout and stderr; with --log, appends a JSON line per call.
import { execFile } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import process from 'node:process';

const argv = process.argv.slice(2);
let log;
if (argv[0] === '--log') {
  log = argv[1];
  argv.splice(0, 2);
}
if (argv[0] === '--') argv.shift();

const bin = process.env.ORCA_CLI_COMMAND || 'orca';
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.startsWith('ORCA_')),
);
const started = Date.now();
execFile(bin, argv, { env, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
  const code = err && typeof err.code === 'number' ? err.code : err ? 1 : 0;
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  if (log) {
    appendFileSync(
      log,
      JSON.stringify({ at: new Date(started).toISOString(), ms: Date.now() - started, argv, code, stdout, stderr }) + '\n',
    );
  }
  process.exitCode = code;
});
