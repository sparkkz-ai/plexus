// Questions to the user (behaviour `mailbox.md` "Questions to the user"): when
// one is open, how it was resolved, the box a reply to its asker goes to, and
// the withdrawal of a worker's permission items when the worker ends.

/**
 * @typedef {import("node:sqlite").DatabaseSync} Db
 * @typedef {import("../store/state/index.js").WriteTransaction} WriteTransaction
 */

/** Session states whose `session:` box still reaches the session. */
const REACHABLE = new Set(["starting", "live", "lost"]);

/** The body of the withdrawal the server writes when a worker ends. */
export const WORKER_ENDED = "The worker session ended.";

/**
 * The SQL condition of an open question `m`: a `question` in the `user` box,
 * after the box's cursor (the one parameter), with no message replying to it.
 */
export const OPEN_SQL = `m.mailbox = 'user' AND m.kind = 'question' AND m.seq > ?
  AND NOT EXISTS (SELECT 1 FROM messages r WHERE r.reply_to = m.id)`;

/** @param {Db} db */
export function userCursor(db) {
  return Number(
    /** @type {any} */ (
      db.prepare("SELECT acked_seq FROM acks WHERE mailbox = 'user'").get()
    )?.acked_seq ?? 0,
  );
}

/**
 * The open questions, oldest first.
 * @param {Db} db
 * @returns {Record<string, any>[]}
 */
export function openQuestions(db) {
  return /** @type {any[]} */ (
    db
      .prepare(`SELECT m.* FROM messages m WHERE ${OPEN_SQL} ORDER BY m.seq`)
      .all(userCursor(db))
  );
}

/**
 * Whether the question with this id is open.
 * @param {Db} db
 * @param {string} id
 */
export function isOpen(db, id) {
  return (
    db
      .prepare(`SELECT 1 FROM messages m WHERE m.id = ? AND ${OPEN_SQL}`)
      .get(id, userCursor(db)) !== undefined
  );
}

/**
 * The `about` of a message's `data`, when it is a permission.
 * @param {Record<string, any>} row
 * @returns {Record<string, string> | null}
 */
export function permissionOf(row) {
  const about = JSON.parse(row.data ?? "{}").about;
  return about?.kind === "permission" ? about : null;
}

/**
 * How a question was resolved: by the first message replying to it.
 * @param {Db} db
 * @param {Record<string, any>} row
 * @returns {{ resolution: string | null, resolved_by: string | null }}
 */
export function resolutionOf(db, row) {
  if (row.kind !== "question") return { resolution: null, resolved_by: null };
  const reply = /** @type {any} */ (
    db
      .prepare(
        "SELECT from_actor, data FROM messages WHERE reply_to = ? ORDER BY seq LIMIT 1",
      )
      .get(row.id)
  );
  if (!reply) return { resolution: null, resolved_by: null };
  const given = JSON.parse(reply.data).resolution;
  return {
    resolution:
      given === "dismissed" || given === "withdrawn" ? given : "answered",
    resolved_by: String(reply.from_actor),
  };
}

/**
 * The box a message to a sender reaches (actions.md "Messages to the
 * drafter"): the sender's session box while that session is `starting`,
 * `live` or `lost`; else the job orchestrator's box when its lease is held;
 * else the orchestrator's box.
 * @param {Db} db
 * @param {string} actor The sender, `session:<id>` or another actor.
 * @param {string | null} job
 */
export function senderBox(db, actor, job) {
  if (actor.startsWith("session:")) {
    const s = /** @type {any} */ (
      db
        .prepare("SELECT state FROM sessions WHERE id = ?")
        .get(actor.slice("session:".length))
    );
    if (s && REACHABLE.has(s.state)) return actor;
  }
  if (job !== null) {
    const lease = db
      .prepare("SELECT 1 FROM role_leases WHERE role = ?")
      .get(`job_orchestrator:${job}`);
    if (lease) return `role:job_orchestrator:${job}`;
  }
  return "role:orchestrator";
}

/**
 * Inserts a withdrawal `notice` to the user for a question; returns its
 * `message.created` event input.
 * @param {WriteTransaction} tx
 * @param {Record<string, any>} question
 * @param {string} from The sender, set as `from`.
 * @param {string} actor The event actor.
 * @param {string} reason
 */
export function insertWithdrawal(tx, question, from, actor, reason) {
  const id = tx.nextId();
  const seq = tx.db
    .prepare(
      `INSERT INTO messages (id, mailbox, kind, from_actor, job, run, body, data, reply_to, created_at)
       VALUES (?, 'user', 'notice', ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      from,
      question.job ?? null,
      question.run ?? null,
      reason,
      JSON.stringify({ resolution: "withdrawn" }),
      question.id,
      tx.nowMs,
    ).lastInsertRowid;
  return {
    seq: Number(seq),
    event: {
      type: "message.created",
      actor,
      job: question.job ?? null,
      data: { message_id: id, mailbox: "user", kind: "notice" },
    },
  };
}

/**
 * Withdraws, as the server, the open permission items about a session that
 * ends. Returns the events to append.
 * @param {WriteTransaction} tx
 * @param {string} sessionId
 */
export function withdrawSessionPermissions(tx, sessionId) {
  return openQuestions(tx.db)
    .filter((row) => permissionOf(row)?.session === sessionId)
    .map(
      (row) =>
        insertWithdrawal(tx, row, "server", "server", WORKER_ENDED).event,
    );
}
