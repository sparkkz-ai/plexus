// The approval rules of behaviour `actions.md` and API README 2.5: the
// effective mode, who may decide, the approval record, and the notice to
// the drafter box.

import { CommandError } from "../registry/errors.js";

/**
 * @typedef {import("./view.js").ActionRow} ActionRow
 * @typedef {import("../registry/credentials.js").Caller} Caller
 * @typedef {import("../store/state/index.js").WriteTransaction} WriteTransaction
 */

/** Modes from strictest to loosest. */
const STRICTNESS = ["ask", "review", "auto"];

/**
 * The stricter of the mode fixed at submit and the current mode.
 * @param {string | null} atSubmit
 * @param {string} now
 * @returns {string}
 */
export function effectiveMode(atSubmit, now) {
  const rank = (/** @type {string | null} */ m) =>
    Math.max(0, STRICTNESS.indexOf(m ?? "ask"));
  return STRICTNESS[Math.min(rank(atSubmit), rank(now))];
}

/**
 * Step 2 for `outbox.approve` and `outbox.reject`: the user credential may
 * decide in any mode; the reviewer credential only under API README 2.5.
 * @param {ActionRow} row
 * @param {Caller} caller
 * @param {string} mode The effective mode.
 */
export function checkDecider(row, caller, mode) {
  if (caller.credential === "user") return;
  if (
    caller.credential === "reviewer" &&
    mode === "review" &&
    row.review_session === caller.session &&
    row.drafted_by !== `session:${caller.session}`
  ) {
    return;
  }
  throw new CommandError(
    "forbidden",
    `This credential may not decide action ${row.id}.`,
  );
}

/**
 * The approval record of a user or reviewer decision. Keys with no value are
 * left out, as the snapshot schema requires; the API view adds them as null.
 * @param {ActionRow} row
 * @param {Caller & { browser?: string }} caller
 * @param {number} at
 * @param {string} [note]
 */
export function approvalOf(row, caller, at, note) {
  /** @type {Record<string, unknown>} */
  const approval =
    caller.credential === "reviewer"
      ? {
          by: "reviewer",
          reviewer: row.reviewer,
          via: "review",
          session: caller.session,
        }
      : {
          by: "user",
          via: caller.browser === undefined ? "tray" : "dashboard",
        };
  approval.at = at;
  approval.content_sha256 = row.content_sha256;
  if (note !== undefined) approval.note = note;
  return approval;
}

/**
 * The drafter box (actions.md "Messages to the drafter").
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {ActionRow} row
 */
function drafterBox(db, row) {
  if (row.drafted_by.startsWith("session:")) {
    const s = /** @type {any} */ (
      db
        .prepare("SELECT state FROM sessions WHERE id = ?")
        .get(row.drafted_by.slice("session:".length))
    );
    if (s && ["starting", "live", "lost"].includes(s.state)) {
      return row.drafted_by;
    }
  }
  if (row.job !== null) {
    const lease = db
      .prepare("SELECT 1 FROM role_leases WHERE role = ?")
      .get(`job_orchestrator:${row.job}`);
    if (lease) return `role:job_orchestrator:${row.job}`;
  }
  return "role:orchestrator";
}

/**
 * Adds a `notice` about the action to the drafter box.
 * @param {WriteTransaction} tx
 * @param {ActionRow} row
 * @param {Caller} caller
 * @param {string} actor The event actor.
 * @param {Record<string, unknown>} data
 * @param {string} body
 */
export function noticeDrafter(tx, row, caller, actor, data, body) {
  const id = tx.nextId();
  const mailbox = drafterBox(tx.db, row);
  tx.db
    .prepare(
      `INSERT INTO messages (id, mailbox, kind, from_actor, job, action_id, body, data, created_at)
       VALUES (?, ?, 'notice', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      mailbox,
      caller.credential === "user" ? "user" : `session:${caller.session}`,
      row.job,
      row.id,
      body,
      JSON.stringify(data),
      tx.nowMs,
    );
  return {
    type: "message.created",
    actor,
    job: row.job,
    data: { message_id: id, mailbox, kind: "notice" },
  };
}
