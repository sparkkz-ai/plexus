// Per-method call timeouts (plugin README section 3.6).

/** Milliseconds. `default` applies to every method not listed. */
export const DEFAULT_TIMEOUTS = Object.freeze({
  default: 30000,
  describe: 10000,
  ping: 5000,
  shutdown: 5000,
});

/** After stdin closes, the wait for exit before SIGTERM (README 3.9). */
export const EXIT_WAIT_MS = 5000;
/** After SIGTERM, the wait before the process tree is killed (README 3.9). */
export const KILL_GRACE_MS = 2000;
/** After `exit`, the wait for the pipes to close before the process is treated as gone. */
export const EXIT_DRAIN_MS = 2000;

const DECLARED_MIN_MS = 1000;
const DECLARED_MAX_MS = 600000;
// Fixed by the spec whatever the plugin declares: describe runs before the
// declaration is known, ping is the 5 s health check (3.5), shutdown is 3.9.
const FIXED = new Set(["describe", "ping", "shutdown"]);

/**
 * The timeout for one call: the caller's override (an action's `timeout_ms`),
 * else the plugin's declared `timeouts` from `describe` (1 s to 600 s), else
 * the default.
 *
 * @param {string} method
 * @param {Record<string, unknown> | undefined} declared
 * @param {number} [overrideMs]
 * @returns {number}
 */
export function timeoutFor(method, declared, overrideMs) {
  if (FIXED.has(method)) {
    return DEFAULT_TIMEOUTS[/** @type {"describe"} */ (method)];
  }
  if (Number.isInteger(overrideMs) && /** @type {number} */ (overrideMs) > 0) {
    return /** @type {number} */ (overrideMs);
  }
  const value = declared?.[method];
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= DECLARED_MIN_MS &&
    value <= DECLARED_MAX_MS
  ) {
    return value;
  }
  return DEFAULT_TIMEOUTS.default;
}
