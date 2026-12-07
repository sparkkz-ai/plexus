// Overdue mail (behaviour `mailbox.md` "Overdue"): an unacknowledged message
// in a session or role box older than `delivery.overdue_after`, except in the
// box of an ended session. Computed on read, never stored.

import { parseDuration } from "../scheduler/index.js";

/** @typedef {import("node:sqlite").DatabaseSync} Db */

/** `delivery.overdue_after` default (data config.md section 3). */
export const OVERDUE_AFTER = "15m";

/**
 * `delivery.overdue_after` in milliseconds.
 * @param {Record<string, any> | undefined} settings
 */
export function overdueMs(settings) {
  return parseDuration(settings?.delivery?.overdue_after ?? OVERDUE_AFTER);
}

/** Wakes later than this after their message are repeats (re-notices). */
const REPEATS_AFTER_MS = 15 * 60 * 1000;

/**
 * " (re-sent 3 times, last 2026-12-06 12:34Z)" for an overdue box, or "".
 * @param {{ renotices: number, last_renotice_at: number | null }} b
 */
export function renoticeNote(b) {
  if (!b.renotices || b.last_renotice_at === null) return "";
  const at = new Date(b.last_renotice_at)
    .toISOString()
    .slice(0, 16)
    .replace("T", " ");
  return ` (re-sent ${b.renotices} time${b.renotices === 1 ? "" : "s"}, last ${at}Z)`;
}

/** Unacknowledged messages outside the `user` box and ended sessions' boxes. */
const UNACKED = `FROM messages m
  WHERE m.mailbox <> 'user'
    AND NOT EXISTS (SELECT 1 FROM sessions s
      WHERE s.state = 'ended' AND m.mailbox = 'session:' || s.id)
    AND m.seq > COALESCE((SELECT acked_seq FROM acks a WHERE a.mailbox = m.mailbox), 0)`;

/**
 * The boxes with an overdue message, oldest first, with how many messages
 * in each are overdue.
 * @param {Db} db
 * @param {number} nowMs
 * @param {number} afterMs
 * @returns {{ box: string, count: number, renotices: number, last_renotice_at: number | null }[]}
 */
export function overdueBoxes(db, nowMs, afterMs) {
  return db
    .prepare(
      `SELECT m.mailbox AS box, COUNT(*) AS count,
         (SELECT COUNT(DISTINCT d.at) FROM deliveries d JOIN messages x ON x.id = d.message_id
           WHERE x.mailbox = m.mailbox AND d.at > x.created_at + ${REPEATS_AFTER_MS} AND x.seq > COALESCE((SELECT acked_seq FROM acks a WHERE a.mailbox = m.mailbox), 0)) AS renotices,
         (SELECT MAX(d.at) FROM deliveries d JOIN messages x ON x.id = d.message_id
           WHERE x.mailbox = m.mailbox AND d.at > x.created_at + ${REPEATS_AFTER_MS} AND x.seq > COALESCE((SELECT acked_seq FROM acks a WHERE a.mailbox = m.mailbox), 0)) AS last
       ${UNACKED} AND m.created_at <= ?
       GROUP BY m.mailbox ORDER BY MIN(m.created_at), m.mailbox`,
    )
    .all(nowMs - afterMs)
    .map((r) => ({
      box: String(r.box),
      count: Number(r.count),
      renotices: Number(r.renotices),
      last_renotice_at: r.last === null ? null : Number(r.last),
    }));
}

/**
 * The `/health` `deliveries` counts: unacknowledged messages, those whose
 * last wake failed, and those overdue.
 * @param {Db} db
 * @param {number} nowMs
 * @param {number} afterMs
 * @returns {{ failed: number, unacked: number, overdue: number }}
 */
export function deliveryCounts(db, nowMs, afterMs) {
  const row = /** @type {any} */ (
    db
      .prepare(
        `SELECT COUNT(*) AS unacked,
           COALESCE(SUM(m.created_at <= ?), 0) AS overdue,
           COALESCE(SUM((SELECT d.outcome FROM deliveries d WHERE d.message_id = m.id
             ORDER BY d.attempt DESC LIMIT 1) = 'failed'), 0) AS failed
         ${UNACKED}`,
      )
      .get(nowMs - afterMs)
  );
  return {
    failed: Number(row.failed),
    unacked: Number(row.unacked),
    overdue: Number(row.overdue),
  };
}
