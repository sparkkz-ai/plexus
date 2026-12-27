// `plexus start [--foreground] [--break-lock]` (cli.md section 6). Without
// `--foreground` it starts the server as a detached process, waits up to
// 15 s for `/health` and prints the URL. With it, the server runs in this
// process, logging to the day's server log, until it stops.

import { spawn as nodeSpawn } from "node:child_process";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  createServerLog,
  logPath,
} from "../../../../core/server/commands/index.js";
import { StartupError, startServer } from "../../../../core/server/index.js";
import { errorText } from "../../../../core/util/index.js";
import { configDir, dataDir } from "../../folders.js";
import { findServer } from "../../server.js";
import { withLoginPath } from "./login-path.js";

const BIN = fileURLToPath(
  new URL("../../../../../bin/plexus.js", import.meta.url),
);
/** How long the detached start waits for `/health`. */
export const START_WAIT_MS = 15000;
const POLL_MS = 200;
const LOG_TAIL = 20;

/**
 * The CLI's dependencies plus the ones only `start` uses.
 * @typedef {import("../../index.js").Deps & {
 *   dataFlag?: string,
 *   clock?: { nowMs(): number },
 *   sleep?: (ms: number) => Promise<unknown>,
 *   spawn?: (file: string, args: string[], options: Record<string, unknown>) => { unref(): void, once(event: "exit", fn: () => void): unknown },
 *   startServer?: (options: Record<string, any>) => Promise<{ url: string, done: Promise<number> }>,
 * }} StartDeps
 */

/**
 * @param {{ foreground?: boolean, break_lock?: boolean }} input
 * @param {StartDeps} d
 * @returns {Promise<number>}
 */
export async function runStart(input, d) {
  const clock = d.clock ?? { nowMs: () => Date.now() };
  const data = await dataDir({ ...d, flag: d.dataFlag });
  return input.foreground
    ? foreground(input, d, data, clock)
    : detached(input, d, data, clock);
}

/**
 * @param {{ break_lock?: boolean }} input
 * @param {StartDeps} d
 * @param {string} data
 * @param {{ nowMs(): number }} clock
 */
async function foreground(input, d, data, clock) {
  const log = createServerLog({ dataDir: data, clock });
  const start = d.startServer ?? startServer;
  const env = await withLoginPath(d.env, process.platform);
  // The core runs git and other tools with the server's own environment.
  if (env.PATH !== undefined && env.PATH !== d.env.PATH) {
    process.env.PATH = env.PATH;
  }
  let handle;
  try {
    handle = await start({
      dataDir: data,
      configDir: configDir(d),
      env,
      breakLock: input.break_lock === true,
      handleSignals: true,
      log,
    });
  } catch (err) {
    if (err instanceof StartupError && err.url) {
      d.stdout.write(`already running at ${err.url}\n`);
      return 0;
    }
    const message = errorText(err);
    log(message, err);
    d.stderr.write(`plexus: unavailable: ${message}\n`);
    return 8;
  }
  log(`Plexus running at ${handle.url}`);
  d.stdout.write(`Plexus running at ${handle.url}\n`);
  return handle.done;
}

/**
 * @param {{ break_lock?: boolean }} input
 * @param {StartDeps} d
 * @param {string} data
 * @param {{ nowMs(): number }} clock
 */
async function detached(input, d, data, clock) {
  const running = await findServer(data);
  if (running) {
    d.stdout.write(`already running at http://127.0.0.1:${running.port}\n`);
    return 0;
  }
  const spawn = d.spawn ?? nodeSpawn;
  const sleep =
    d.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const args = [BIN, "start", "--foreground", "--data", data];
  if (input.break_lock) args.push("--break-lock");
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: d.env,
  });
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  child.unref();

  const spawnedMs = clock.nowMs();
  const deadline = clock.nowMs() + START_WAIT_MS;
  for (;;) {
    const server = await findServer(data);
    if (server) {
      d.stdout.write(`Plexus running at http://127.0.0.1:${server.port}\n`);
      return 0;
    }
    if (exited || clock.nowMs() >= deadline) break;
    await sleep(POLL_MS);
  }

  const tail = await logTail(data, clock.nowMs());
  // Log `ts` has whole seconds; a line from before this spawn is an old failure.
  const since = Math.floor(spawnedMs / 1000) * 1000;
  const failure = tail
    .map((line) => {
      try {
        const record = JSON.parse(line);
        return Date.parse(record.ts) < since ? "" : String(record.msg ?? "");
      } catch {
        return "";
      }
    })
    .findLast((msg) => msg.startsWith("start-up failed at "));
  d.stderr.write(
    `plexus: unavailable: ${failure ?? `The server did not answer /health within ${START_WAIT_MS / 1000} s.`}\n`,
  );
  for (const line of tail) d.stderr.write(`${line}\n`);
  return 8;
}

/**
 * The last lines of the day's server log.
 * @param {string} data
 * @param {number} ms
 */
async function logTail(data, ms) {
  try {
    const text = await fs.readFile(logPath(data, ms), "utf8");
    return text.split(/\r?\n/).filter(Boolean).slice(-LOG_TAIL);
  } catch {
    return [];
  }
}
