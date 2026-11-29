// The credential for a tool call (mcp.md M2; cli.md section 2): PLEXUS_TOKEN,
// else a matching session token cache entry, else `.plexus/agent.token`.

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { atomicWrite } from "../../core/store/documents/store.js";

/**
 * @typedef {Record<string, string | undefined>} Env
 *
 * @typedef {object} CacheEntry
 * @property {string} data
 * @property {string} host
 * @property {string} host_ref_id
 * @property {Record<string, string>} env
 * @property {number | null} pid
 * @property {string} token
 *
 * @typedef {object} Credential
 * @property {string | undefined} token
 * @property {"env" | "cache" | "file" | "none"} source
 * @property {string} [file] The cache entry, when `source` is `cache`.
 */

/**
 * The OS cache folder.
 * @param {{ env: Env, platform: string, home: string }} opts
 */
export function osCacheDir({ env, platform, home }) {
  const p = platform === "win32" ? path.win32 : path.posix;
  if (platform === "darwin") return p.join(home, "Library", "Caches");
  if (platform === "win32") {
    return env.LOCALAPPDATA || p.join(home, "AppData", "Local");
  }
  return env.XDG_CACHE_HOME || p.join(home, ".cache");
}

/** @param {string} cacheDir */
export function sessionsDir(cacheDir) {
  return path.join(cacheDir, "plexus", "sessions");
}

/**
 * The cache file key: 16 hex characters of SHA-256 of
 * `<data>\n<host plugin id>\n<host session id>`.
 * @param {string} data
 * @param {string} host
 * @param {string} hostRefId
 */
export function cacheKey(data, host, hostRefId) {
  return createHash("sha256")
    .update(`${data}\n${host}\n${hostRefId}`)
    .digest("hex")
    .slice(0, 16);
}

/**
 * The newest cache entry that matches the caller.
 * @param {{ cacheDir: string, dataDir: string, env: Env, ancestors: number[] }} opts
 * @returns {Promise<{ file: string, entry: CacheEntry } | undefined>}
 */
async function findCacheEntry({ cacheDir, dataDir, env, ancestors }) {
  const dir = sessionsDir(cacheDir);
  /** @type {string[]} */
  let names;
  try {
    names = await fs.readdir(dir);
  } catch {
    return undefined;
  }
  /** @type {{ file: string, entry: CacheEntry, mtime: number } | undefined} */
  let best;
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const file = path.join(dir, name);
    try {
      /** @type {CacheEntry} */
      const entry = JSON.parse(await fs.readFile(file, "utf8"));
      const matches =
        entry.data === dataDir &&
        typeof entry.token === "string" &&
        Object.entries(entry.env ?? {}).every(([k, v]) => env[k] === v) &&
        (entry.pid === null || ancestors.includes(entry.pid));
      if (!matches) continue;
      const mtime = (await fs.stat(file)).mtimeMs;
      if (!best || mtime > best.mtime) best = { file, entry, mtime };
    } catch {
      // An unreadable entry is skipped.
    }
  }
  return best && { file: best.file, entry: best.entry };
}

/**
 * @param {{ env: Env, dataDir: string, cacheDir: string, ancestors: number[] }} opts
 * @returns {Promise<Credential>}
 */
export async function resolveCredential(opts) {
  if (opts.env.PLEXUS_TOKEN) {
    return { token: opts.env.PLEXUS_TOKEN, source: "env" };
  }
  const cached = await findCacheEntry(opts);
  if (cached) {
    return { token: cached.entry.token, source: "cache", file: cached.file };
  }
  try {
    const text = await fs.readFile(
      path.join(opts.dataDir, ".plexus", "agent.token"),
      "utf8",
    );
    return { token: text.trim(), source: "file" };
  } catch {
    return { token: undefined, source: "none" };
  }
}

/**
 * Writes an owner-only cache entry after `session.register`.
 * @param {string} cacheDir
 * @param {CacheEntry} entry
 */
export async function writeCacheEntry(cacheDir, entry) {
  const dir = sessionsDir(cacheDir);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(
    dir,
    `${cacheKey(entry.data, entry.host, entry.host_ref_id)}.json`,
  );
  await atomicWrite(file, `${JSON.stringify(entry)}\n`);
  await fs.chmod(file, 0o600);
  return file;
}

/** @param {string} file */
export async function removeCacheEntry(file) {
  await fs.rm(file, { force: true, maxRetries: 5, retryDelay: 50 });
}
