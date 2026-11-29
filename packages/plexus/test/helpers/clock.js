/**
 * @typedef {Object} Clock
 * @property {() => Date} now Returns a Date instance representing current clock time.
 * @property {() => number} nowMs Returns current epoch milliseconds.
 * @property {() => string} toISOString Returns current time as an ISO 8601 string.
 * @property {(ms: number) => number} advance Advances clock by ms milliseconds and returns new epoch ms.
 * @property {(isoOrMs: string | number) => number} set Sets clock to specified ISO string or epoch ms and returns new epoch ms.
 */

/**
 * Creates a purely deterministic clock initialized to a specified ISO string or epoch ms.
 * Never calls Date.now() or new Date() without an argument.
 *
 * @param {string | number} [initialIso='2026-01-01T00:00:00.000Z']
 * @returns {Clock}
 */
export function createClock(initialIso = "2026-01-01T00:00:00.000Z") {
  let currentMs =
    typeof initialIso === "number" ? initialIso : Date.parse(initialIso);

  if (Number.isNaN(currentMs)) {
    throw new TypeError(`Invalid initial clock time: ${initialIso}`);
  }

  return {
    now() {
      return new Date(currentMs);
    },
    nowMs() {
      return currentMs;
    },
    toISOString() {
      return new Date(currentMs).toISOString();
    },
    advance(ms) {
      if (typeof ms !== "number" || Number.isNaN(ms)) {
        throw new TypeError(`Expected number for ms, got: ${ms}`);
      }
      currentMs += ms;
      return currentMs;
    },
    set(isoOrMs) {
      const nextMs =
        typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
      if (Number.isNaN(nextMs)) {
        throw new TypeError(`Invalid clock time: ${isoOrMs}`);
      }
      currentMs = nextMs;
      return currentMs;
    },
  };
}
