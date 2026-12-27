// Small helpers any module may use. This module imports no other module.

/** @param {unknown} err */
export const errorText = (err) =>
  err instanceof Error ? err.message : String(err);

/** A mapping: not null, not a list. @param {unknown} v @returns {v is Record<string, any>} */
export const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** What Windows answers while a scanner or another program holds a file. */
const BUSY = new Set(["EPERM", "EBUSY", "EACCES"]);
const TRIES = 6;
const FIRST_DELAY_MS = 25;

/** @param {unknown} err @param {number} attempt */
const again = (err, attempt) =>
  attempt < TRIES && BUSY.has(/** @type {any} */ (err)?.code);

/** @param {number} attempt */
const delayMs = (attempt) => FIRST_DELAY_MS * 2 ** (attempt - 1);

/** @param {number} ms */
const nodeSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs a rename, delete or write, again when the file is held for a moment.
 * @template T
 * @param {() => Promise<T>} fn
 * @param {(ms: number) => Promise<unknown>} [sleep]
 * @returns {Promise<T>}
 */
export async function retryBusy(fn, sleep = nodeSleep) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!again(err, attempt)) throw err;
      await sleep(delayMs(attempt));
    }
  }
}

/**
 * `retryBusy` for synchronous code; blocks while it waits.
 * @template T
 * @param {() => T} fn
 * @returns {T}
 */
export function retryBusySync(fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (err) {
      if (!again(err, attempt)) throw err;
      const cell = new Int32Array(new SharedArrayBuffer(4));
      Atomics.wait(cell, 0, 0, delayMs(attempt));
    }
  }
}
