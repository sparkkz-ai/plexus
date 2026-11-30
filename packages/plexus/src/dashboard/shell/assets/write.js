// The in-flight rule of ux/README.md section 6: a control that calls a
// command sends no second call while the first is in flight.

/**
 * Wraps `fn` so that a call while an earlier one is pending does nothing
 * and resolves with undefined.
 * @template {unknown[]} A
 * @template R
 * @param {(...args: A) => Promise<R>} fn
 * @returns {((...args: A) => Promise<R | undefined>) & { busy: () => boolean }}
 */
export function inFlight(fn) {
  let busy = false;
  const guarded = async (/** @type {A} */ ...args) => {
    if (busy) return undefined;
    busy = true;
    try {
      return await fn(...args);
    } finally {
      busy = false;
    }
  };
  return Object.assign(guarded, { busy: () => busy });
}
