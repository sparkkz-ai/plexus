// The Sessions view's rules (ux/sessions-chat.md section 1), kept free of
// the DOM so they can be unit tested.

import { shortId } from "./dom.js";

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

/** @param {Session} s */
export function releaseText(s) {
  let what = s.role;
  if (s.job) what += `, ${s.job}${s.run ? ` run ${s.run}` : ""}`;
  return `End session ${shortId(s.id)} (${what})? Its worktree is kept.`;
}

/**
 * The Roles rows: one per lease, the orchestrator first and always shown.
 * `holder` is the live session holding it, else null ("no live holder").
 * @param {Session[]} leaseHolders `session.list {lease: true}`
 * @returns {{ lease: string, holder: Session | null }[]}
 */
export function roleRows(leaseHolders) {
  /** @type {Map<string, Session | null>} */
  const rows = new Map([["orchestrator", null]]);
  for (const s of leaseHolders) {
    if (!s.lease) continue;
    const live = s.state === "live" ? s : null;
    rows.set(s.lease, rows.get(s.lease) ?? live);
  }
  return [...rows].map(([lease, holder]) => ({ lease, holder }));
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
