// Run on macOS: node spikes/SP-6/run-macos.mjs [--timeout-seconds N]
// Builds an unsigned unpacked .app, runs it, and records what the app logged.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { builderArgs, parseResults } from './lib.mjs';

const spikeDir = path.dirname(fileURLToPath(import.meta.url));
const resultsDir = path.join(spikeDir, 'results');

function run(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { cwd: spikeDir, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) =>
      resolve({ code: error ? 1 : 0, stdout: String(stdout), stderr: String(stderr) }),
    );
  });
}

async function main() {
  if (process.platform !== 'darwin') throw new Error('run-macos.mjs must run on macOS.');
  const flag = process.argv.indexOf('--timeout-seconds');
  const timeoutMs = flag > 0 ? Number(process.argv[flag + 1]) * 1000 : 90_000;

  const build = await run(process.execPath, builderArgs('mac-dir', spikeDir));
  if (build.code !== 0) throw new Error(`build failed:\n${build.stdout}\n${build.stderr}`);
  const outDir = path.join(spikeDir, 'dist', 'mac');
  const archDir = fs.readdirSync(outDir).find((d) => d.startsWith('mac'));
  const app = path.join(outDir, archDir, 'Plexus Tray Spike.app');
  const binary = path.join(app, 'Contents', 'MacOS', 'Plexus Tray Spike');

  const sig = await run('codesign', ['-dv', '--verbose=2', app]);
  const before = new Set(fs.existsSync(resultsDir) ? fs.readdirSync(resultsDir) : []);
  console.log('A notification with Approve and Reject should appear in about 5 seconds.');
  console.log('Click Approve (hover the banner, or open the Options menu). Left-click, then right-click the tray icon in the menu bar.');
  const child = spawn(binary, [], {
    stdio: 'ignore',
    env: { ...process.env, SP6_RESULTS_DIR: resultsDir, SP6_TIMEOUT_MS: String(timeoutMs) },
  });
  await new Promise((resolve) => child.on('exit', resolve));

  const file = fs.readdirSync(resultsDir).filter((f) => f.startsWith('darwin-') && f.endsWith('.json') && !before.has(f)).sort().at(-1);
  const events = file ? parseResults(fs.readFileSync(path.join(resultsDir, file), 'utf8')) : [];
  const summary = {
    host: os.hostname(),
    macos: os.release(),
    codesign: (sig.stderr + sig.stdout).split('\n').filter((l) => /Identifier|Signature|TeamIdentifier|Authority/.test(l)),
    resultsFile: file ? path.join('results', file) : null,
    events: events.map((e) => e.event),
  };
  console.log(JSON.stringify(summary, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
