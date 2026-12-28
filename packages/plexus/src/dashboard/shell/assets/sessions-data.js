// Rules about sessions that the chat panel and the Sessions screen share, kept
// free of the DOM so they can be unit tested.

/**
 * @typedef {object} Session The fields of a `session.list` item used here.
 * @property {string} id
 * @property {string} role
 * @property {string | null} job
 * @property {string | null} run
 * @property {string} state
 * @property {string | null} lease
 * @property {string} [host]
 * @property {string} [started]
 */

/**
 * Release is offered for a live or lost worker or poll session (section 1.3).
 * @param {Session} s
 */
export function canRelease(s) {
  return (
    (s.state === "live" || s.state === "lost") &&
    ["worker", "poll", "quick"].includes(s.role)
  );
}

const UNITS = /** @type {Record<string, string>} */ ({
  s: "s",
  m: "min",
  h: "h",
  d: "d",
});

/** A config duration (`15m`) as text (`15 min`). @param {string} d */
export function durationText(d) {
  const m = /^(\d+)([smhd])$/.exec(d);
  return m ? `${m[1]} ${UNITS[m[2]]}` : d;
}

/** @param {string} overdueAfter `delivery.overdue_after` */
export function overdueText(overdueAfter) {
  return `a message is overdue (not acknowledged for ${durationText(overdueAfter)})`;
}

/**
 * Ids of disabled host plugins in a `plugin.list` result.
 * @param {{ id: string, interface: string, state: string }[]} plugins
 */
export function disabledHosts(plugins) {
  return plugins
    .filter((p) => p.interface === "host" && p.state === "disabled")
    .map((p) => p.id);
}
