// Shared set-up for the supervisor tests: an injected clock with manual timers,
// temporary folders, an in-memory secret store, and polling for real process
// output (plugin processes are real; only the supervisor's timers are fake).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSupervisor } from "../../../src/core/supervisor/index.js";
import {
  createClock,
  createMemorySecretStore,
  createTempFolders,
} from "../../helpers/index.js";

export const FAKES = fileURLToPath(
  new URL("../../../../plugin-testkit/fakes/", import.meta.url),
);
export const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));
export const PLEXUS_VERSION = "0.1.0";

/** @param {"host" | "runtime" | "integration"} iface @param {Record<string, any>} [extra] */
export function fakeDef(iface, extra = {}) {
  return {
    id: `${iface}-fake`,
    interface: iface,
    dir: path.join(FAKES, `${iface}-fake`),
    entry: { node: "plugin.js" },
    ...(iface === "integration" ? { secrets: ["token"] } : {}),
    ...extra,
  };
}

/** @param {Record<string, any>} [extra] */
export function scriptedDef(extra = {}) {
  return {
    id: "integration-scripted",
    interface: "integration",
    dir: FIXTURES,
    entry: { node: "scripted-plugin.js" },
    ...extra,
  };
}

/**
 * Manual timers driven by the injected clock.
 * @param {ReturnType<typeof createClock>} clock
 */
export function createFakeTimers(clock) {
  /** @type {Map<number, {at: number, fn: () => void}>} */
  const due = new Map();
  let next = 1;
  return {
    /** @param {() => void} fn @param {number} ms */
    setTimeout(fn, ms) {
      const id = next++;
      due.set(id, { at: clock.nowMs() + ms, fn });
      return id;
    },
    /** @param {any} id */
    clearTimeout(id) {
      due.delete(id);
    },
    pending() {
      return due.size;
    },
    /** @param {number} ms */
    advance(ms) {
      const end = clock.nowMs() + ms;
      for (;;) {
        /** @type {[number, {at: number, fn: () => void}] | null} */
        let best = null;
        for (const [id, t] of due) {
          if (t.at <= end && (best === null || t.at < best[1].at))
            best = [id, t];
        }
        if (best === null) break;
        due.delete(best[0]);
        if (best[1].at > clock.nowMs()) clock.set(best[1].at);
        best[1].fn();
      }
      clock.set(end);
    },
  };
}

// `drive` advances fake time by DRIVE_FAKE_MS after each DRIVE_REAL_MS of real time.
const DRIVE_REAL_MS = 50;
const DRIVE_FAKE_MS = 250;

/** @param {number} ms */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Polls `cond` until it is truthy (real time; for real process output).
 * @template T
 * @param {() => T} cond @param {string} what @param {number} [ms]
 * @returns {Promise<T>}
 */
export async function waitFor(cond, what, ms = 15000) {
  const step = 10;
  for (let waited = 0; waited < ms; waited += step) {
    const v = cond();
    if (v) return v;
    await sleep(step);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** @param {string} file @returns {any[]} */
export function readJsonLines(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

/** @param {string} file */
export function readText(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
}

/** A copy of this process's environment. */
export function baseEnv() {
  /** @type {Record<string, string | undefined>} */
  const env = {};
  for (const [k, v] of Object.entries(process.env)) env[k] = v;
  return env;
}

/**
 * @param {any} t node:test context
 * @param {{
 *   plugins: any[],
 *   env?: Record<string, string | undefined>,
 *   secrets?: Record<string, string>,
 *   configs?: Record<string, any>,
 *   validateConfig?: (id: string, config: any) => string | null,
 * }} options
 */
export async function setup(t, options) {
  const folders = await createTempFolders(t);
  const clock = createClock("2026-01-01T00:00:00.000Z");
  const timers = createFakeTimers(clock);
  const store = createMemorySecretStore(options.secrets ?? {});
  const cacheDir = path.join(folders.rootDir, "cache");
  /** @type {any[]} */
  const states = [];
  /** @type {any[]} */
  const crashes = [];
  /** @type {any[]} */
  const late = [];
  /** @type {any[]} */
  const events = [];
  const supervisor = createSupervisor({
    plugins: options.plugins,
    env: options.env ?? baseEnv(),
    platform: process.platform,
    cacheDir,
    dataDir: folders.dataDir,
    plexusVersion: PLEXUS_VERSION,
    logLevel: "info",
    clock,
    timers,
    resolveSecret: (name) => store.get(name),
    configFor: (id) => options.configs?.[id] ?? {},
    validateConfig: options.validateConfig,
    onState: (e) => states.push(e),
    onCrash: (e) => crashes.push(e),
    onLateResponse: (e) => late.push(e),
    emit: (e) => events.push(e),
  });
  const pluginDir = (/** @type {string} */ id) =>
    path.join(cacheDir, "plexus", "plugins", id);
  const logFile = (/** @type {string} */ id) =>
    path.join(folders.dataDir, ".plexus", "logs", "plugins", `${id}.log`);
  /**
   * Runs `promise` to completion, advancing the fake timers meanwhile. Fake
   * time runs at most five times faster than real time, so a real plugin
   * process on a loaded machine answers before a fake timeout passes (a 10 s
   * `describe` timeout takes about 2 s of real time).
   * @template T @param {Promise<T>} promise @returns {Promise<T>}
   */
  const drive = async (promise) => {
    let done = false;
    const out = promise.finally(() => {
      done = true;
    });
    while (!done) {
      await sleep(DRIVE_REAL_MS);
      if (!done) timers.advance(DRIVE_FAKE_MS);
    }
    return out;
  };
  t.after(async () => {
    await drive(supervisor.shutdown());
  });
  return {
    ...folders,
    clock,
    timers,
    store,
    cacheDir,
    states,
    crashes,
    late,
    events,
    supervisor,
    pluginDir,
    logFile,
    drive,
    calls: (/** @type {string} */ id) =>
      readJsonLines(path.join(pluginDir(id), "calls.jsonl")),
  };
}
