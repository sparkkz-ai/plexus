// Shared set-up for the server process tests: both folders as git
// repositories seeded from the data examples, a state database made the way
// migration `0001-initial` will make it, and `startServer` options with an
// injected clock, ids, host name, port 0 and no home folder.

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTestCredentialSource } from "../../../src/core/registry/index.js";
import { startServer } from "../../../src/core/server/index.js";
import { openStateDb } from "../../../src/core/store/state/index.js";
import {
  commitFile,
  createClock,
  createIdGenerator,
  createTempFolders,
  initGitRepo,
} from "../../helpers/index.js";
import { CARD, example } from "../store/write/harness.js";

export { CARD };
export const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));
export const TEST_TIMEOUT_MS = 60000;
export const HOST = "test-host";
export const USER_TOKEN = "pxu_test-user-token";
const HOOK_TIMEOUT_MS = 30000;
const GIT_TIMEOUT_MS = 30000;

/**
 * @typedef {object} ServerHarness
 * @property {string} rootDir
 * @property {string} dataDir
 * @property {string} configDir
 * @property {ReturnType<typeof createClock>} clock
 * @property {ReturnType<typeof createIdGenerator>} ids
 * @property {{ message: string, error: unknown }[]} logged
 * @property {any[]} handles Every started server, closed after the test.
 * @property {(extra?: Record<string, any>) => Record<string, any>} options
 * @property {(extra?: Record<string, any>) => Promise<any>} start
 * @property {(rel: string, dir?: string) => string} abs
 * @property {(rel: string, dir?: string) => Promise<string | null>} read
 * @property {(rel: string, text: string, dir?: string) => Promise<void>} put
 * @property {(rel: string) => Promise<boolean>} exists
 * @property {(dir: string, args: string[]) => Promise<string>} gitOut
 * @property {(dir?: string) => Promise<string[]>} subjects Newest first.
 * @property {(dir?: string) => Promise<string>} status
 * @property {<T>(fn: (db: import("node:sqlite").DatabaseSync) => T) => Promise<T>} db
 *   Runs `fn` on a connection opened and closed around it.
 */

/**
 * @param {import("node:test").TestContext} t
 * @returns {Promise<ServerHarness>}
 */
export async function openServerHarness(t) {
  // Not given `t`: every server and database closes before the folder goes.
  const { rootDir, dataDir, configDir, cleanup } = await createTempFolders();
  const clock = createClock("2027-03-03T10:02:00.000Z");
  const ids = createIdGenerator({ clock });
  /** @type {ServerHarness} */
  const h = /** @type {any} */ ({
    rootDir,
    dataDir,
    configDir,
    clock,
    ids,
    logged: [],
    handles: [],
  });
  t.after(
    async () => {
      try {
        for (const handle of h.handles) await handle.close();
      } finally {
        await cleanup();
      }
    },
    { timeout: HOOK_TIMEOUT_MS },
  );

  for (const dir of [dataDir, configDir]) await initGitRepo(dir);
  const seed = [
    [dataDir, ".gitignore", "gitignore.txt"],
    [dataDir, CARD, CARD],
    [dataDir, "jobs/node22/history.md", "jobs/node22/history.md"],
    [configDir, ".gitignore", "config-gitignore.txt"],
  ];
  for (const [dir, rel, src] of seed) {
    await commitFile(dir, rel, await example(src), `seed ${rel}`);
  }
  await commitFile(
    configDir,
    "plexus.yaml",
    "format_version: 5\nmigrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache, 0004-quick-sessions, 0005-one-home]\ngit_commits: true\n",
    "seed",
  );
  await commitFile(
    configDir,
    "config/settings.yaml",
    "timezone: UTC\n",
    "seed settings",
  );
  const dbPath = path.join(dataDir, ".plexus", "state.db");
  await openStateDb({ dbPath, clock, idGenerator: ids }).close();

  const globalConfig = path.join(rootDir, "empty-gitconfig");
  await fs.writeFile(globalConfig, "");
  const gitEnv = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: globalConfig };
  /** @type {NodeJS.ProcessEnv} */
  const readEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^GIT_|^PLEXUS_/i.test(key)) readEnv[key] = value;
  }
  Object.assign(readEnv, gitEnv, { GIT_TERMINAL_PROMPT: "0" });
  // A plugin that runs a real agent CLI must not reach the user's own
  // settings. CLAUDE_CONFIG_DIR would not do: plugins never receive it.
  const home = path.join(rootDir, "home");
  await fs.mkdir(home, { recursive: true });
  for (const key of Object.keys(readEnv)) {
    if (/^(HOME|USERPROFILE)$/i.test(key)) delete readEnv[key];
  }
  Object.assign(readEnv, { HOME: home, USERPROFILE: home });

  let bytes = 0;
  h.options = (extra = {}) => ({
    dataDir,
    configDir,
    env: readEnv,
    clock,
    ids,
    host: HOST,
    port: 0,
    version: "1.0.0",
    cacheDir: path.join(rootDir, "cache"),
    gitEnv,
    credentials: createTestCredentialSource({
      tokens: new Map([[USER_TOKEN, { credential: "user" }]]),
    }),
    randomBytes: (/** @type {number} */ n) => {
      bytes += 1;
      return Buffer.alloc(n, bytes % 256);
    },
    log: (/** @type {string} */ message, /** @type {unknown} */ error) =>
      h.logged.push({ message, error }),
    ...extra,
  });
  h.start = async (extra = {}) => {
    const handle = await startServer(/** @type {any} */ (h.options(extra)));
    h.handles.push(handle);
    return handle;
  };
  h.abs = (rel, dir = dataDir) => path.join(dir, ...rel.split("/"));
  h.read = async (rel, dir = dataDir) => {
    try {
      return await fs.readFile(h.abs(rel, dir), "utf8");
    } catch (err) {
      if (/** @type {any} */ (err)?.code === "ENOENT") return null;
      throw err;
    }
  };
  h.put = async (rel, text, dir = dataDir) => {
    await fs.mkdir(path.dirname(h.abs(rel, dir)), { recursive: true });
    await fs.writeFile(h.abs(rel, dir), text);
  };
  h.exists = async (rel) => (await h.read(rel)) !== null;
  h.gitOut = (dir, args) =>
    new Promise((resolve, reject) => {
      const child = execFile(
        "git",
        ["-c", "core.autocrlf=false", ...args],
        { cwd: dir, env: readEnv, timeout: GIT_TIMEOUT_MS, windowsHide: true },
        (err, stdout, stderr) => {
          if (err) reject(new Error(String(stderr) || err.message));
          else resolve(String(stdout));
        },
      );
      child.stdin?.end();
    });
  h.subjects = async (dir = dataDir) =>
    (await h.gitOut(dir, ["log", "--format=%s"])).split("\n").filter(Boolean);
  h.status = (dir = dataDir) =>
    h.gitOut(dir, ["status", "--porcelain", "--untracked-files=all"]);
  h.db = async (fn) => {
    const state = openStateDb({ dbPath, clock, idGenerator: ids });
    try {
      return fn(state.db);
    } finally {
      await state.close();
    }
  };
  return h;
}

/**
 * `GET` on the server; resolves with status and parsed JSON body.
 * @param {number} port
 * @param {string} pathname
 * @param {Record<string, string>} [headers]
 */
export async function get(port, pathname, headers = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    headers,
  });
  return { status: res.status, body: await res.json() };
}

/** @param {number} ms */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Polls `cond` until it is truthy.
 * @template T
 * @param {() => T | Promise<T>} cond
 * @param {string} what
 * @param {number} [ms]
 * @returns {Promise<T>}
 */
export async function waitFor(cond, what, ms = 15000) {
  for (let waited = 0; waited < ms; waited += 10) {
    const v = await cond();
    if (v) return v;
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/**
 * A lock as another process would have left it.
 * @param {number} pid
 * @param {string} [host]
 */
export function lockText(pid, host = HOST) {
  return `${JSON.stringify({ pid, host, started: "2027-03-03T09:00:00+00:00" })}\n`;
}

/** @param {string} pluginId */
export function pluginDef(pluginId) {
  return {
    id: pluginId,
    interface: "integration",
    dir: FIXTURES,
    entry: { node: "plugin.js" },
  };
}
