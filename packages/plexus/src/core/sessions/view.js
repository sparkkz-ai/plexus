// The `Session` view of a `sessions` row (registry `$defs/Session`).

import { isoWithOffset } from "../render/time.js";

/** `delivery.overdue_after` default (data config.md section 3). */
export const OVERDUE_AFTER_MS = 15 * 60 * 1000;

/**
 * @typedef {object} ViewOptions
 * @property {string} [timezone] For timestamps; default `UTC`.
 * @property {number} [nowMs] For `delivery_overdue`; never overdue without it.
 * @property {number} [overdueMs] `delivery.overdue_after` in milliseconds.
 */

/**
 * @param {number | null | undefined} ms
 * @param {string} timezone
 */
function stamp(ms, timezone) {
  return ms === null || ms === undefined ? null : isoWithOffset(ms, timezone);
}

/**
 * The role lease a session holds, or null.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {string} id
 * @returns {string | null}
 */
export function leaseOf(db, id) {
  const row = /** @type {any} */ (
    db
      .prepare("SELECT role FROM role_leases WHERE session = ? ORDER BY role")
      .get(id)
  );
  return row ? row.role : null;
}

/**
 * The `SessionState` shown for a row: a live coordinator another session
 * took the lease from is `superseded` (it stays live in its host until the
 * user closes it); otherwise the row's state.
 * @param {Record<string, any>} row
 * @returns {string}
 */
export function viewState(row) {
  return row.state === "live" && row.end_reason === "superseded"
    ? "superseded"
    : row.state;
}

/**
 * A row as a `Session`.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {Record<string, any>} row
 * @param {ViewOptions} [options]
 */
export function toSession(db, row, options = {}) {
  const timezone = options.timezone ?? "UTC";
  const lease = leaseOf(db, row.id);
  const boxes = [`session:${row.id}`, ...(lease ? [`role:${lease}`] : [])];
  let unacked = 0;
  let overdue = false;
  const due = (options.nowMs ?? 0) - (options.overdueMs ?? OVERDUE_AFTER_MS);
  for (const box of boxes) {
    const m = /** @type {any} */ (
      db
        .prepare(
          `SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM messages
           WHERE mailbox = ? AND seq > COALESCE((SELECT acked_seq FROM acks WHERE mailbox = ?), 0)`,
        )
        .get(box, box)
    );
    unacked += Number(m.n);
    const ended = row.state === "ended" && box === `session:${row.id}`;
    if (
      !ended &&
      options.nowMs !== undefined &&
      m.oldest !== null &&
      m.oldest <= due
    ) {
      overdue = true;
    }
  }
  return {
    id: row.id,
    role: row.role,
    job: row.job ?? null,
    run: row.run ?? null,
    name: row.name,
    host: row.host,
    host_ref: row.host_ref ? JSON.parse(row.host_ref) : {},
    cwd: row.cwd ?? null,
    model: row.model ?? null,
    tier: row.tier ?? null,
    state: viewState(row),
    parent: row.parent ?? null,
    report_to: row.report_to,
    done_at: stamp(row.done_at, timezone),
    started: stamp(row.started_at ?? row.created_at, timezone),
    ended: stamp(row.ended_at, timezone),
    runtime: row.runtime ?? null,
    keep_open: row.keep_open === 1,
    action: row.action_id ?? null,
    lease,
    unacked,
    delivery_overdue: overdue,
  };
}

/**
 * The `Session` with this id, or null.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {string} id
 * @param {ViewOptions} [options]
 */
export function sessionView(db, id, options = {}) {
  const row = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
  return row ? toSession(db, /** @type {any} */ (row), options) : null;
}
