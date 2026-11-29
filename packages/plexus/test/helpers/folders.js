import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const WINDOWS_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * @typedef {Object} RetryOptions
 * @property {number} [maxTries=6]
 * @property {number} [initialDelayMs=25]
 * @property {number} [backoffMultiplier=2]
 * @property {string[] | Set<string>} [retryCodes]
 */

/**
 * Retries an asynchronous or synchronous file operation when encountering transient Windows errors.
 *
 * @template T
 * @param {() => Promise<T> | T} fn
 * @param {RetryOptions} [options={}]
 * @returns {Promise<T>}
 */
export async function withWindowsRetry(fn, options = {}) {
  const maxTries = options.maxTries ?? 6;
  const initialDelayMs = options.initialDelayMs ?? 25;
  const backoffMultiplier = options.backoffMultiplier ?? 2;
  const retryCodes = options.retryCodes
    ? new Set(options.retryCodes)
    : WINDOWS_RETRY_CODES;

  let currentDelay = initialDelayMs;
  let attempt = 0;

  while (true) {
    attempt++;
    try {
      return await fn();
    } catch (err) {
      const code = /** @type {any} */ (err)?.code;
      if (attempt >= maxTries || !retryCodes.has(code)) {
        throw err;
      }
      await sleep(currentDelay);
      currentDelay *= backoffMultiplier;
    }
  }
}

/**
 * @typedef {Object} TempFolders
 * @property {string} rootDir
 * @property {string} dataDir
 * @property {string} configDir
 * @property {() => Promise<void>} cleanup
 */

/**
 * Creates temporary isolated rootDir, dataDir, and configDir folders.
 * Registers t.after cleanup hook if test context t is provided.
 *
 * @param {any} [tOrOptions]
 * @returns {Promise<TempFolders>}
 */
export async function createTempFolders(tOrOptions) {
  let t;
  let prefix = "px-";

  if (tOrOptions) {
    if (typeof tOrOptions.after === "function") {
      t = tOrOptions;
    } else if (typeof tOrOptions === "object") {
      if (tOrOptions.t && typeof tOrOptions.t.after === "function") {
        t = tOrOptions.t;
      }
      if (typeof tOrOptions.prefix === "string") {
        prefix = tOrOptions.prefix;
      }
    }
  }

  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const dataDir = path.join(rootDir, "data");
  const configDir = path.join(rootDir, "config");

  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(configDir, { recursive: true });

  let cleaned = false;
  async function cleanup() {
    if (cleaned) {
      return;
    }
    cleaned = true;
    await withWindowsRetry(async () => {
      await fs.rm(rootDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    });
  }

  if (t && typeof t.after === "function") {
    t.after(async () => {
      await cleanup();
    });
  }

  return {
    rootDir,
    dataDir,
    configDir,
    cleanup,
  };
}
