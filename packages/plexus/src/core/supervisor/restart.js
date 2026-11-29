// Crash restart policy (plugin README section 3.5).

/** The first restart delay; each later one doubles. */
export const RESTART_BASE_MS = 1000;
/** The longest restart delay. */
export const RESTART_MAX_MS = 60000;
/** The window in which crashes are counted towards disabling. */
export const CRASH_WINDOW_MS = 10 * 60 * 1000;
/** The crash within the window that disables the plugin. */
export const CRASH_DISABLE_COUNT = 3;

/**
 * The delay before the restart that follows the `n`th crash since the count
 * was last cleared: 1 s, 2 s, 4 s, ..., at most 60 s.
 * @param {number} n 1 for the first crash
 */
export function restartDelayMs(n) {
  const doublings = Math.max(0, Math.floor(n) - 1);
  if (doublings >= 16) return RESTART_MAX_MS;
  return Math.min(RESTART_BASE_MS * 2 ** doublings, RESTART_MAX_MS);
}
