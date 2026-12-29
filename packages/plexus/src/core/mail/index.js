// Mailboxes (SE-3a): `mail.send`, `mail.read`, `mail.ack`, and the closing of
// questions to the user, `mail.dismiss` and `mail.withdraw` (api
// `commands/mail.md`; behaviour `mailbox.md`; data `state.md` messages and
// acks). Deliveries and wake-ups are SE-3b's.

import { resolveShortId } from "../ids/index.js";
import { findJob } from "../records/jobs.js";
import {
  canReadBox,
  holderOf,
  isStarter,
  leaseKey,
} from "../records/leases.js";
import {
  insertWithdrawal,
  isOpen,
  permissionOf,
  resolutionOf,
  senderBox,
} from "../records/questions.js";
import { CommandError } from "../registry/errors.js";
import { encodeCursor } from "../registry/paging.js";
import { isoWithOffset } from "../time/index.js";

/**
 * @typedef {import("../records/jobs.js").JobsDeps} MailDeps
 * @typedef {import("../server/handlers.js").Handler} Handler
 * @typedef {import("../registry/credentials.js").Caller} Caller
 * @typedef {import("node:sqlite").DatabaseSync} Db
 */

/** The commands `createMailCommands` answers. */
export const MAIL_COMMANDS = Object.freeze([
  "mail.send",
  "mail.read",
  "mail.ack",
  "mail.dismiss",
  "mail.withdraw",
]);

/** Kinds only the user sends. */
const USER_KINDS = new Set(["chat", "request"]);

/** Session states a `session:` box accepts messages in. */
const OPEN = new Set(["starting", "live"]);

/** @param {MailDeps} deps */
const tz = (deps) => deps.settings?.().timezone ?? "system";

/** @param {Db} db @param {string} box */
const ackedSeq = (db, box) =>
  Number(
    /** @type {any} */ (
      db.prepare("SELECT acked_seq FROM acks WHERE mailbox = ?").get(box)
    )?.acked_seq ?? 0,
  );

/** @param {unknown} v */
function oneLine(v) {
  return String(v ?? "")
    .split("\n", 1)[0]
    .trim();
}

/**
 * A session's text with every tag that could close an envelope, or pass for
 * the starter's, broken.
 * @param {string} text
 */
const defuse = (text) =>
  text.replace(/<(?=\s*(?:\/\s*external|\/?\s*starter))/gi, "<\\");

/**
 * Wraps a message body in its envelope: `starter` for a worker's starter,
 * whose messages may change its task, else `external`.
 * @param {"starter" | "external"} tag
 * @param {string} id
 * @param {string} text
 */
const wrap = (tag, id, text) =>
  `<${tag} source="mail" id="${id}">${defuse(text)}</${tag}>`;

/**
 * The registry `Message` of a row.
 * @param {Db} db
 * @param {Record<string, any>} row
 * @param {{ acked: number, timezone: string, wrapped: boolean }} o
 */
function toMessage(db, row, o) {
  const from = String(row.from_actor);
  const wrapped = o.wrapped && from !== "user" && from !== "server";
  const data = JSON.parse(row.data);
  return {
    id: row.id,
    box: row.mailbox,
    seq: Number(row.seq),
    from,
    kind: row.kind,
    subject:
      wrapped && row.subject ? defuse(row.subject) : (row.subject ?? null),
    body: wrapped
      ? wrap(data.starter ? "starter" : "external", row.id, row.body)
      : row.body,
    data,
    job: row.job ?? null,
    run: row.run ?? null,
    action: row.action_id ?? null,
    session: row.session ?? null,
    reply_to: row.reply_to ?? null,
    created: isoWithOffset(Number(row.created_at), o.timezone),
    acked: Number(row.seq) <= o.acked,
    resolved_at:
      row.resolved_at === null || row.resolved_at === undefined
        ? null
        : isoWithOffset(Number(row.resolved_at), o.timezone),
    ...resolutionOf(db, row),
  };
}

/**
 * The box a read or ack names, after the box rule: an agent may
 * use its own session box or a role box whose lease it holds; the user any.
 * @param {Db} db
 * @param {Caller} caller
 * @param {string | undefined} box
 */
function readableBox(db, caller, box) {
  if (caller.credential === "user") return box ?? "user";
  const target = box ?? `session:${caller.session}`;
  if (caller.session === undefined || !canReadBox(db, caller.session, target)) {
    throw new CommandError(
      "forbidden",
      `This session may not read mailbox ${target}.`,
    );
  }
  return target;
}

/**
 * The full id of a row of `table` named by a full or short id, or null.
 * @param {Db} db
 * @param {"messages" | "actions"} table
 * @param {string} input
 */
function findId(db, table, input) {
  const ids = db
    .prepare(`SELECT id FROM ${table} WHERE upper(id) LIKE ?`)
    .all(`%${input.slice(-8).toUpperCase()}`)
    .map((r) => String(r.id));
  return resolveShortId(input, ids);
}

/**
 * @param {MailDeps} deps
 * @param {string} job
 */
async function needJob(deps, job) {
  if (!(await findJob(deps.dataDir, job))) {
    throw new CommandError("not_found", `Job ${job} does not exist.`);
  }
}

/**
 * @param {MailDeps} deps
 * @returns {Handler}
 */
function mailSend(deps) {
  return async (args, ctx) => {
    if (args.kind === "worker_done") {
      throw new CommandError("forbidden", "Only the server sends worker_done.");
    }
    if (USER_KINDS.has(args.kind) && ctx.caller.credential !== "user") {
      throw new CommandError(
        "forbidden",
        `Only the user sends ${args.kind} messages.`,
      );
    }
    if (args.kind === "answer" && !args.reply_to) {
      throw new CommandError("invalid", "An answer needs reply_to.", {
        errors: [{ path: "/reply_to", message: "required for an answer" }],
      });
    }
    const to = String(args.to);
    if (args.about && (args.kind !== "question" || to !== "user")) {
      throw new CommandError(
        "invalid",
        "about is allowed only on a question to user.",
        { errors: [{ path: "/about", message: "only on a question to user" }] },
      );
    }
    const roleJob = "role:job_orchestrator:";
    if (to.startsWith(roleJob)) await needJob(deps, to.slice(roleJob.length));
    if (args.job) await needJob(deps, args.job);
    const from = /** @type {string} */ (ctx.actor);
    const timezone = tz(deps);
    return ctx.write({
      job: args.job,
      rows(tx) {
        const db = tx.db;
        /** @type {Record<string, unknown>} */
        const data = args.about ? { about: args.about } : {};
        if (to.startsWith("session:")) {
          const id = to.slice("session:".length);
          const s = /** @type {any} */ (
            db
              .prepare("SELECT state, role, parent FROM sessions WHERE id = ?")
              .get(id)
          );
          if (!s) {
            throw new CommandError(
              "not_found",
              `Session ${id} does not exist.`,
            );
          }
          if (!OPEN.has(s.state)) {
            throw new CommandError(
              "conflict",
              `Session ${id} is ${s.state}; it no longer receives messages.`,
              { state: s.state },
            );
          }
          // Decided when it is sent: a later takeover does not change it.
          if (ctx.caller.session && isStarter(db, ctx.caller.session, s))
            data.starter = true;
        }
        /** @type {string | null} */
        let replyTo = null;
        if (args.reply_to) {
          replyTo = findId(db, "messages", args.reply_to);
          if (!replyTo) {
            throw new CommandError(
              "not_found",
              `Message ${args.reply_to} does not exist.`,
            );
          }
        }
        const action = args.action
          ? (findId(db, "actions", args.action) ?? args.action)
          : null;
        if (
          args.about &&
          !db
            .prepare("SELECT 1 FROM sessions WHERE id = ?")
            .get(args.about.session)
        ) {
          throw new CommandError(
            "not_found",
            `Session ${args.about.session} does not exist.`,
          );
        }
        const id = tx.nextId();
        const seq = db
          .prepare(
            `INSERT INTO messages (id, mailbox, kind, from_actor, job, run, action_id, subject, body, data, reply_to, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            to,
            args.kind,
            from,
            args.job ?? null,
            args.run ?? null,
            action,
            args.subject ?? null,
            args.body,
            JSON.stringify(data),
            replyTo,
            tx.nowMs,
          ).lastInsertRowid;
        if (args.kind === "answer") {
          db.prepare(
            `UPDATE messages SET resolved_at = ?
             WHERE id = ? AND kind = 'request' AND resolved_at IS NULL`,
          ).run(tx.nowMs, replyTo);
        }
        const row = /** @type {any} */ (
          db.prepare("SELECT * FROM messages WHERE seq = ?").get(seq)
        );
        return {
          result: toMessage(db, row, {
            acked: ackedSeq(db, to),
            timezone,
            wrapped: false,
          }),
          events: [
            {
              type: "message.created",
              actor: from,
              job: args.job ?? null,
              data: { message_id: id, mailbox: to, kind: args.kind },
            },
          ],
        };
      },
    });
  };
}

/**
 * @param {MailDeps} deps
 * @returns {Handler}
 */
function mailRead(deps) {
  return (args, ctx) => {
    const db = deps.state.db;
    const box = readableBox(db, ctx.caller, args.box);
    const acked = ackedSeq(db, box);
    const page = ctx.page ?? { limit: 50, after: null };
    const after = Math.max(
      Number(page.after?.[0] ?? 0),
      args.include_acked ? 0 : acked,
    );
    const rows = /** @type {any[]} */ (
      db
        .prepare(
          "SELECT * FROM messages WHERE mailbox = ? AND seq > ? ORDER BY seq LIMIT ?",
        )
        .all(box, after, page.limit + 1)
    );
    const items = rows.slice(0, page.limit).map((row) =>
      toMessage(db, row, {
        acked,
        timezone: tz(deps),
        wrapped: ctx.caller.credential !== "user",
      }),
    );
    const last = items.at(-1);
    return {
      items,
      next_cursor:
        rows.length > page.limit && last
          ? encodeCursor("mail.read", [last.seq])
          : null,
    };
  };
}

/**
 * @param {MailDeps} deps
 * @returns {Handler}
 */
function mailAck(deps) {
  return async (args, ctx) => {
    const db = deps.state.db;
    const box = readableBox(db, ctx.caller, args.box);
    const top = Number(
      /** @type {any} */ (
        db
          .prepare("SELECT MAX(seq) AS n FROM messages WHERE mailbox = ?")
          .get(box)
      )?.n ?? 0,
    );
    if (args.upto > top) {
      throw new CommandError(
        "invalid",
        `Mailbox ${box} has no message ${args.upto}; its last is ${top}.`,
        { errors: [{ path: "/upto", message: `must be at most ${top}` }] },
      );
    }
    const current = ackedSeq(db, box);
    if (args.upto <= current) return { box, acked_seq: current };
    const actor = /** @type {string} */ (ctx.actor);
    return ctx.write({
      rows(tx) {
        tx.db
          .prepare(
            `INSERT INTO acks (mailbox, acked_seq, acked_at, acked_by) VALUES (?, ?, ?, ?)
             ON CONFLICT (mailbox) DO UPDATE SET acked_seq = MAX(acked_seq, excluded.acked_seq),
               acked_at = excluded.acked_at, acked_by = excluded.acked_by`,
          )
          .run(box, args.upto, tx.nowMs, actor);
        const acked = ackedSeq(tx.db, box);
        return {
          result: { box, acked_seq: acked },
          events: [
            {
              type: "message.acked",
              actor,
              data: { mailbox: box, acked_seq: acked },
            },
          ],
        };
      },
    });
  };
}

/**
 * The open question a dismissal or withdrawal names, or the error.
 * @param {Db} db
 * @param {string} input
 */
function openQuestion(db, input) {
  const id = findId(db, "messages", input);
  const row = /** @type {any} */ (
    id ? db.prepare("SELECT * FROM messages WHERE id = ?").get(id) : undefined
  );
  if (!row)
    throw new CommandError("not_found", `Message ${input} does not exist.`);
  if (row.kind !== "question" || row.mailbox !== "user") {
    throw new CommandError(
      "invalid",
      `Message ${row.id} is not a question to the user.`,
      { errors: [{ path: "/id", message: "must be a question to user" }] },
    );
  }
  if (!isOpen(db, row.id)) {
    throw new CommandError(
      "conflict",
      `Question ${row.id} is already closed.`,
      resolutionOf(db, row),
    );
  }
  return row;
}

/** The deny body (mailbox.md "Questions to the user"). */
const DENIED =
  "The user denied the permission prompt. Relay it to the worker through the host.";

/**
 * @param {MailDeps} deps
 * @returns {Handler}
 */
function mailDismiss(deps) {
  return (args, ctx) => {
    const timezone = tz(deps);
    return ctx.write({
      rows(tx) {
        const db = tx.db;
        const q = openQuestion(db, args.id);
        const about = permissionOf(q);
        if (args.decision === "deny" && !about) {
          throw new CommandError(
            "invalid",
            `Question ${q.id} is not a permission; only a permission can be denied.`,
            {
              errors: [{ path: "/decision", message: "only on a permission" }],
            },
          );
        }
        const note = args.note ? ` Note: ${args.note}` : "";
        const subject = q.subject ?? oneLine(q.body);
        const body =
          args.decision === "deny"
            ? `${DENIED}${note}`
            : `The user dismissed your question "${subject}" without answering.${note}`;
        /** @type {Record<string, unknown>} */
        const data = { resolution: "dismissed" };
        if (args.decision === "deny")
          Object.assign(data, { decision: "deny", about });
        const to = senderBox(db, String(q.from_actor), q.job ?? null);
        const id = tx.nextId();
        const seq = db
          .prepare(
            `INSERT INTO messages (id, mailbox, kind, from_actor, job, run, subject, body, data, reply_to, created_at)
             VALUES (?, ?, 'answer', 'user', ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            to,
            q.job ?? null,
            q.run ?? null,
            q.subject ? `Re: ${q.subject}`.slice(0, 200) : null,
            body,
            JSON.stringify(data),
            q.id,
            tx.nowMs,
          ).lastInsertRowid;
        const row = /** @type {any} */ (
          db.prepare("SELECT * FROM messages WHERE seq = ?").get(seq)
        );
        return {
          result: toMessage(db, row, {
            acked: ackedSeq(db, to),
            timezone,
            wrapped: false,
          }),
          events: [
            {
              type: "message.created",
              actor: /** @type {string} */ (ctx.actor),
              job: q.job ?? null,
              data: { message_id: id, mailbox: to, kind: "answer" },
            },
          ],
        };
      },
    });
  };
}

/**
 * @param {MailDeps} deps
 * @returns {Handler}
 */
function mailWithdraw(deps) {
  return (args, ctx) => {
    const caller = ctx.caller.session;
    const timezone = tz(deps);
    return ctx.write({
      rows(tx) {
        const db = tx.db;
        const q = openQuestion(db, args.id);
        const from = String(q.from_actor);
        const asker = from.startsWith("session:")
          ? /** @type {any} */ (
              db
                .prepare("SELECT role, job FROM sessions WHERE id = ?")
                .get(from.slice("session:".length))
            )
          : undefined;
        const key = asker ? leaseKey(asker.role, asker.job) : null;
        const allowed =
          caller !== undefined &&
          (from === `session:${caller}` ||
            (key !== null && holderOf(db, key) === caller));
        if (!allowed) {
          throw new CommandError(
            "forbidden",
            `Only the session that asked question ${q.id}, or the holder of its role lease, may withdraw it.`,
          );
        }
        const actor = /** @type {string} */ (ctx.actor);
        const made = insertWithdrawal(
          tx,
          q,
          `session:${caller}`,
          actor,
          args.reason,
        );
        const row = /** @type {any} */ (
          db.prepare("SELECT * FROM messages WHERE seq = ?").get(made.seq)
        );
        return {
          result: toMessage(db, row, {
            acked: ackedSeq(db, "user"),
            timezone,
            wrapped: false,
          }),
          events: [made.event],
        };
      },
    });
  };
}

/**
 * The handlers of `mail.send`, `mail.read`, `mail.ack`, `mail.dismiss` and
 * `mail.withdraw`.
 * @param {MailDeps} deps
 * @returns {Record<string, Handler>}
 */
export function createMailCommands(deps) {
  return {
    "mail.send": mailSend(deps),
    "mail.read": mailRead(deps),
    "mail.ack": mailAck(deps),
    "mail.dismiss": mailDismiss(deps),
    "mail.withdraw": mailWithdraw(deps),
  };
}
