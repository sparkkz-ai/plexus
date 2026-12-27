// Set-up for the backup and history compaction tests (OP-1b): the write path
// harness (both folders as git repositories, node22 seeded) and `invoke`
// over the real handler table with the storage commands wired.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { SETTINGS_DEFAULTS } from "../../../src/core/config/index.js";
import {
  createInvoke,
  createTestCredentialSource,
} from "../../../src/core/registry/index.js";
import { createHandlers } from "../../../src/core/server/handlers.js";
import { createMaintenance } from "../../../src/core/storage/index.js";
import { createIdGenerator } from "../../helpers/index.js";
import { fakePackages, fakeSupervisor, LOADED } from "../registry/harness.js";
import { openWriteHarness } from "../store/write/harness.js";

export const TEST_TIMEOUT_MS = 60000;
export const OPTS = { timeout: TEST_TIMEOUT_MS };
export const USER = "tok-user";
export const DAY_MS = 86_400_000;
const GIT_TIMEOUT_MS = 30000;

/**
 * @typedef {import("../store/write/harness.js").WriteHarness} WriteHarness
 * @typedef {import("../../../src/core/git/index.js").ExecGit} ExecGit
 *
 * @typedef {object} StorageHarness
 * @property {WriteHarness} w
 * @property {string} rootDir A folder outside both repositories.
 * @property {Record<string, any>} settings The effective settings; a test may change them.
 * @property {(name: string, input: unknown) => Promise<any>} call
 * @property {(name: string, input: unknown) => Promise<any>} ok
 * @property {ReturnType<typeof createMaintenance>} maintenance
 * @property {{ beforeGit?: (args: string[]) => Promise<void> | void }} hooks
 *   Called before every git command the storage module runs.
 * @property {{
 *   copyFile?: (src: string, dst: string) => Promise<void>,
 *   removeFolder?: (folder: string) => Promise<void>,
 *   platform?: string,
 *   execFile?: (file: string, args: string[]) => Promise<{ stdout: string }>,
 * }} inject
 * @property {(key: string) => string | null} meta
 * @property {(key: string, value: string) => void} setMeta
 * @property {(dir: string, args: string[]) => Promise<string>} git
 * @property {(rel: string, bytes: Buffer | string, message: string) => Promise<void>} commit
 * @property {(rel: string, message: string) => Promise<void>} remove
 */

/**
 * Deterministic bytes that git cannot compress.
 * @param {number} size
 * @param {string} seed
 */
export function noise(size, seed) {
  const parts = [];
  let block = createHash("sha256").update(seed).digest();
  for (let n = 0; n < size; n += block.length) {
    parts.push(block);
    block = createHash("sha256").update(block).digest();
  }
  return Buffer.concat(parts).subarray(0, size);
}

/**
 * Bytes under a folder, not following links.
 * @param {string} dir
 * @returns {Promise<number>}
 */
export async function folderBytes(dir) {
  let total = 0;
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) total += await folderBytes(abs);
    else if (e.isFile()) total += (await fs.lstat(abs)).size;
  }
  return total;
}

/**
 * @param {import("node:test").TestContext} t
 * @returns {Promise<StorageHarness>}
 */
export async function openStorageHarness(t) {
  const w = await openWriteHarness(t);
  const rootDir = path.dirname(w.dataDir);
  /** @type {Record<string, any>} */
  const settings = structuredClone(SETTINGS_DEFAULTS);
  settings.timezone = "UTC";
  const idGen = createIdGenerator({ clock: w.clock, seed: 7000000 });
  const credentials = createTestCredentialSource({
    tokens: new Map([[USER, { credential: "user" }]]),
  });
  const globalConfig = path.join(rootDir, "empty-gitconfig");
  /** @type {StorageHarness["hooks"]} */
  const hooks = {};
  /** @type {StorageHarness["inject"]} */
  const inject = {};
  /** @type {ExecGit} */
  const execGit = async (args, opts) => {
    await hooks.beforeGit?.(args);
    return new Promise((resolve, reject) => {
      const child = execFile(
        "git",
        args,
        {
          cwd: opts.cwd,
          env: opts.env,
          encoding: opts.buffer ? "buffer" : "utf8",
          maxBuffer: 256 * 1024 * 1024,
          timeout: GIT_TIMEOUT_MS,
          windowsHide: true,
        },
        (err, stdout, stderr) => {
          if (err) reject(new Error(String(stderr) || err.message));
          else resolve(stdout);
        },
      );
      child.stdin?.on("error", () => {});
      child.stdin?.end(opts.input ?? "");
    });
  };
  const maintenance = createMaintenance();
  maintenance.guard(w.wp);
  const jobs = {
    store: w.store,
    state: w.state,
    dataDir: w.dataDir,
    clock: w.clock,
    settings: () => settings,
  };
  const handlers = createHandlers({
    registry: LOADED,
    supervisor: fakeSupervisor({}),
    packages: fakePackages(),
    jobs,
    storage: {
      ...jobs,
      configDir: w.configDir,
      git: w.git,
      writePath: w.wp,
      maintenance,
      plexusVersion: "1.0.0",
      gitEnv: { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: globalConfig },
      execGit,
      copyFile: (/** @type {string} */ src, /** @type {string} */ dst) =>
        inject.copyFile ? inject.copyFile(src, dst) : fs.copyFile(src, dst),
      removeFolder: (/** @type {string} */ folder) =>
        inject.removeFolder
          ? inject.removeFolder(folder)
          : fs.rm(folder, { recursive: true, force: true }),
      get platform() {
        return inject.platform;
      },
      execFile: (/** @type {string} */ file, /** @type {string[]} */ args) =>
        /** @type {NonNullable<StorageHarness["inject"]["execFile"]>} */ (
          inject.execFile
        )(file, args),
    },
  });
  const invoke = createInvoke({
    registry: LOADED,
    credentials,
    handlers,
    state: w.state,
    writePath: w.wp,
    ids: () => idGen.next(),
    log: (message, error) => w.logged.push({ message, error }),
  });

  /** @type {StorageHarness} */
  const h = {
    w,
    rootDir,
    settings,
    maintenance,
    hooks,
    inject,
    call: (name, input) =>
      invoke(name, input, { transport: "http", token: USER }),
    async ok(name, input) {
      const res = await h.call(name, input);
      if (!res.ok) throw new Error(`${name} failed: ${JSON.stringify(res)}`);
      return res.result;
    },
    meta(key) {
      const row = /** @type {any} */ (
        w.state.db.prepare("SELECT value FROM meta WHERE key = ?").get(key)
      );
      return row ? row.value : null;
    },
    setMeta(key, value) {
      w.state.db
        .prepare(
          `INSERT INTO meta (key, value) VALUES (?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        )
        .run(key, value);
    },
    git: (dir, args) => w.gitOut(dir, args),
    async commit(rel, bytes, message) {
      const abs = w.abs(rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, bytes);
      await w.gitOut(w.dataDir, ["add", "--", rel]);
      await w.gitOut(w.dataDir, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-q",
        "-m",
        message,
      ]);
    },
    async remove(rel, message) {
      await w.gitOut(w.dataDir, ["rm", "-q", "--", rel]);
      await w.gitOut(w.dataDir, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-q",
        "-m",
        message,
      ]);
    },
  };
  return h;
}
