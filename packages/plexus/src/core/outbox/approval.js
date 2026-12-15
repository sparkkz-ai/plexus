// The approval rules of behaviour `actions.md` and API README 2.5: the
// effective mode, who may decide, the approval record, and the notice to
// the drafter box.

import { senderBox } from "../mail/questions.js";
import { CommandError } from "../registry/errors.js";
import { holderOf } from "../sessions/leases/index.js";

/**
 * @typedef {import("./view.js").ActionRow} ActionRow
 * @typedef {import("../registry/credentials.js").Caller} Caller
 * @typedef {import("../store/state/index.js").WriteTransaction} WriteTransaction
 */

/** The reason on a draft the server discards. */
const NEVER_SUBMITTED = "Never submitted";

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

/** The longest `words` chat approval accepts (actions.md "Chat approval"). */
export const CHAT_WORDS_MAX = 500;

/**
 * Step 2 for `outbox.approveFromChat` (actions.md "Chat approval"): the
 * caller's session holds the orchestrator lease or the job orchestrator
 * lease for the action's job, or is the live worker of an interactive run of
 * that job (`workerRunMode` is the mode of the run the caller's session
 * works); the outlet has `chat_approval` on now, the effective mode is ask,
 * and `words` is 1 to 500 characters.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {ActionRow} row
 * @param {Caller} caller
 * @param {{ chatApproval: boolean, mode: string, words: string, workerRunMode?: string | null }} now
 */
export function checkChatApprover(db, row, caller, now) {
  const session = caller.credential === "agent" ? caller.session : undefined;
  const holds =
    session !== undefined &&
    (holderOf(db, "orchestrator") === session ||
      (row.job !== null &&
        holderOf(db, `job_orchestrator:${row.job}`) === session));
  if (!holds && !interactiveWorker(db, row, session, now.workerRunMode)) {
    throw new CommandError(
      "forbidden",
      "Only a session holding the orchestrator lease, or the job orchestrator lease for the action's job, or the live worker of an interactive run of that job, may approve from chat.",
    );
  }
  if (!now.chatApproval) {
    throw new CommandError(
      "forbidden",
      `Outlet ${row.integration} does not allow chat approval; the user approves action ${row.id} in the dashboard or tray.`,
    );
  }
  if (now.mode !== "ask") {
    throw new CommandError(
      "conflict",
      `Action ${row.id} is under mode ${now.mode}; chat approval needs ask.`,
    );
  }
  const n = [...now.words].length;
  if (n < 1 || n > CHAT_WORDS_MAX) {
    throw new CommandError(
      "forbidden",
      `The user's words must be 1 to ${CHAT_WORDS_MAX} characters.`,
    );
  }
}

/**
 * Whether `session` is a live worker of an interactive run of the action's
 * job. Standard and yolo runs never qualify.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {ActionRow} row
 * @param {string | undefined} session
 * @param {string | null | undefined} runMode
 * @returns {boolean}
 */
function interactiveWorker(db, row, session, runMode) {
  if (session === undefined || row.job === null || runMode !== "interactive") {
    return false;
  }
  const s = /** @type {any} */ (
    db
      .prepare("SELECT role, job, state FROM sessions WHERE id = ?")
      .get(session)
  );
  return s?.role === "worker" && s.job === row.job && s.state === "live";
}

/**
 * The approval record of a chat approval.
 * @param {ActionRow} row
 * @param {Caller} caller
 * @param {number} at
 * @param {string} words
 */
export function chatApprovalOf(row, caller, at, words) {
  return {
    by: "user",
    via: "chat",
    session: caller.session,
    words,
    at,
    content_sha256: row.content_sha256,
  };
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
  return senderBox(db, row.drafted_by, row.job);
}

/**
 * Adds a `notice` about the action to the drafter box.
 * @param {WriteTransaction} tx
 * @param {ActionRow} row
 * @param {Caller | null} caller Null for a notice from the server.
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
      caller === null
        ? "server"
        : caller.credential === "user"
          ? "user"
          : `session:${caller.session}`,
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

/**
 * Applies one state change to an action: the row, one `actions_log` row and
 * the `action.state` event to append.
 * @param {WriteTransaction} tx
 * @param {ActionRow} row
 * @param {string} to
 * @param {string} actor
 * @param {Record<string, string | number | null>} sets Further columns.
 * @param {Record<string, unknown>} data The log row's data.
 * @param {Record<string, unknown>} [eventData] Further event data.
 */
export function transition(tx, row, to, actor, sets, data, eventData = {}) {
  const cols = { ...sets, state: to, updated_at: tx.nowMs };
  tx.db
    .prepare(
      `UPDATE actions SET ${Object.keys(cols)
        .map((k) => `${k} = ?`)
        .join(", ")}, rev = rev + 1 WHERE id = ?`,
    )
    .run(...Object.values(cols), row.id);
  tx.db
    .prepare(
      "INSERT INTO actions_log (action_id, at, from_state, to_state, actor, data) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(row.id, tx.nowMs, row.state, to, actor, JSON.stringify(data));
  return stateEvent(row, row.state, to, actor, eventData);
}

/**
 * @param {{ id: string, job: string | null, integration: string, action: string }} row
 * @param {string | null} from
 * @param {string} to
 * @param {string} actor
 * @param {Record<string, unknown>} [extra]
 */
export function stateEvent(row, from, to, actor, extra = {}) {
  return {
    type: "action.state",
    actor,
    job: row.job,
    data: {
      action_id: row.id,
      integration: row.integration,
      action: row.action,
      from,
      to,
      ...extra,
    },
  };
}

/**
 * Discards drafts nobody submitted (actions.md "Draft clean-up"): actor
 * `server`, reason "Never submitted", and a `notice` to the drafter box for
 * each. Returns the events to append.
 * @param {WriteTransaction} tx
 * @param {ActionRow[]} rows Actions in `draft`.
 */
export function discardDrafts(tx, rows) {
  /** @type {import("../events/index.js").EventInput[]} */
  const events = [];
  for (const row of rows) {
    events.push(
      transition(
        tx,
        row,
        "discarded",
        "server",
        { awaiting: null, review_session: null, review_deadline_at: null },
        { note: NEVER_SUBMITTED },
      ),
      noticeDrafter(
        tx,
        row,
        null,
        "server",
        { state: "discarded", note: NEVER_SUBMITTED },
        NEVER_SUBMITTED,
      ),
    );
  }
  return events;
}

/**
 * The drafts of one session, to discard when it ends.
 * @param {WriteTransaction} tx
 * @param {string} sessionId
 */
export function discardSessionDrafts(tx, sessionId) {
  return discardDrafts(
    tx,
    /** @type {ActionRow[]} */ (
      /** @type {unknown} */ (
        tx.db
          .prepare(
            "SELECT * FROM actions WHERE state = 'draft' AND drafted_by = ?",
          )
          .all(`session:${sessionId}`)
      )
    ),
  );
}

/**
 * Drafts older than `cutoff` (ms) whose drafting session is not live: a
 * session that is `starting`, `live` or `lost` may still submit.
 * @param {WriteTransaction} tx
 * @param {number} cutoff
 */
export function discardStaleDrafts(tx, cutoff) {
  return discardDrafts(
    tx,
    /** @type {ActionRow[]} */ (
      /** @type {unknown} */ (
        tx.db
          .prepare(
            `SELECT a.* FROM actions a WHERE a.state = 'draft' AND a.updated_at < ?
               AND NOT EXISTS (
                 SELECT 1 FROM sessions s
                 WHERE a.drafted_by = 'session:' || s.id
                   AND s.state IN ('starting', 'live', 'lost'))`,
          )
          .all(cutoff)
      )
    ),
  );
}
