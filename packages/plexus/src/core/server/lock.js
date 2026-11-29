// `.plexus/server.lock` and `.plexus/server.json` (API `http.md` section 6).

import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { atomicWrite } from "../store/documents/index.js";

/** L4: `/health` must answer within this time. */
export const HEALTH_TIMEOUT_MS = 2000;

/**
 * @typedef {object} LockFile
 * @property {number} pid
 * @property {string} host
 * @property {string} started
 *
 * @typedef {object} LockOptions
 * @property {string} dataDir
 * @property {LockFile} lock What this server writes.
 * @property {boolean} [breakLock] L5: delete any lock without checks.
 * @property {(pid: number) => boolean} isAlive
 * @property {(port: number) => Promise<number | null>} probeHealth The pid
 *   `/health` answers with, or null.
 *
 * @typedef {{ ok: true, crashed: boolean }
 *   | { ok: false, reason: string, url?: string }} LockResult
 */

/** @param {string} dataDir */
export const lockPath = (dataDir) =>
  path.join(dataDir, ".plexus", "server.lock");
/** @param {string} dataDir */
export const serverJsonPath = (dataDir) =>
  path.join(dataDir, ".plexus", "server.json");

/**
 * True when a process with this pid exists. `EPERM` means it exists but
 * belongs to another user.
 * @param {number} pid
 */
export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return /** @type {any} */ (err)?.code === "EPERM";
  }
}

/**
 * `GET /health` on 127.0.0.1; the `pid` it answers with, or null.
 * @param {number} port
 * @returns {Promise<number | null>}
 */
export function probeHealth(port) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: "127.0.0.1", port, path: "/health", timeout: HEALTH_TIMEOUT_MS },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          try {
            const pid = JSON.parse(body)?.pid;
            resolve(Number.isInteger(pid) ? pid : null);
          } catch {
            resolve(null);
          }
        });
        res.on("error", () => resolve(null));
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
  });
}

/**
 * @param {string} file
 * @returns {Promise<any>} The parsed JSON, or null when missing or unreadable.
 */
async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * L1: exclusive create. False when the file exists.
 * @param {string} file
 * @param {LockFile} lock
 */
async function create(file, lock) {
  let handle;
  try {
    handle = await fs.open(file, "wx");
  } catch (err) {
    if (/** @type {any} */ (err)?.code === "EEXIST") return false;
    throw err;
  }
  try {
    await handle.writeFile(`${JSON.stringify(lock)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  return true;
}

/**
 * Takes the lock by rules L1 to L5. `crashed` is true when a stale lock was
 * replaced.
 * @param {LockOptions} o
 * @returns {Promise<LockResult>}
 */
export async function acquireLock(o) {
  const file = lockPath(o.dataDir);
  await fs.mkdir(path.dirname(file), { recursive: true });
  if (o.breakLock) {
    const existed = await removeFile(file);
    if (await create(file, o.lock)) return { ok: true, crashed: existed };
  } else if (await create(file, o.lock)) {
    return { ok: true, crashed: false };
  }
  const held = await readJson(file);
  if (held && typeof held.host === "string" && held.host !== o.lock.host) {
    return {
      ok: false,
      reason: `The data folder is locked by ${held.host}. If no Plexus runs there, run plexus start --break-lock.`,
    };
  }
  if (held && Number.isInteger(held.pid) && o.isAlive(held.pid)) {
    const info = await readJson(serverJsonPath(o.dataDir));
    const port = Number.isInteger(info?.port) ? info.port : null;
    if (port !== null && (await o.probeHealth(port)) === held.pid) {
      const url = `http://127.0.0.1:${port}`;
      return { ok: false, reason: `Plexus is already running at ${url}`, url };
    }
  }
  // L3: stale; delete it and retry L1 once.
  await removeFile(file);
  if (await create(file, o.lock)) return { ok: true, crashed: true };
  return {
    ok: false,
    reason: "Another process took the lock while this one was starting.",
  };
}

/**
 * Deletes a file; false when it was missing.
 * @param {string} file
 */
export async function removeFile(file) {
  try {
    await fs.rm(file, { maxRetries: 5, retryDelay: 25 });
    return true;
  } catch (err) {
    if (/** @type {any} */ (err)?.code === "ENOENT") return false;
    throw err;
  }
}

/**
 * Writes `server.json` atomically (6.2).
 * @param {string} dataDir
 * @param {{ pid: number, port: number, version: string, api: number, format_version: number, started: string }} info
 */
export async function writeServerJson(dataDir, info) {
  await atomicWrite(serverJsonPath(dataDir), `${JSON.stringify(info)}\n`);
}
