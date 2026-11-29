// Timing rules of the live feed (ux/README.md section 9).

/**
 * @typedef {object} Timers
 * @property {(fn: () => void, ms: number) => any} setTimeout
 * @property {(handle: any) => void} clearTimeout
 */

/**
 * The wait before reconnect attempt `attempt` (1-based): 1 s, 2 s, 4 s,
 * 8 s, then every 15 s.
 * @param {number} attempt
 */
export function reconnectDelay(attempt) {
  return attempt <= 4 ? 1000 * 2 ** (attempt - 1) : 15000;
}

/**
 * Runs `fn` at once, then at most once per `ms`: calls during the wait
 * become one call when it ends.
 * @param {() => void} fn
 * @param {number} ms
 * @param {Timers} [timers]
 * @returns {() => void}
 */
export function throttle(fn, ms, timers = globalThis) {
  let timer = /** @type {any} */ (null);
  let pending = false;
  const cool = () => {
    timer = timers.setTimeout(() => {
      timer = null;
      if (pending) {
        pending = false;
        fn();
        cool();
      }
    }, ms);
  };
  return () => {
    if (timer !== null) {
      pending = true;
      return;
    }
    fn();
    cool();
  };
}
