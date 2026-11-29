// Wake-ups (behaviour `mailbox.md` "Wake-ups"; plugin `host.md` 2.2 and
// 3.1). A wake only prompts the recipient to read: its text is fixed and
// never carries a subject or body. Each attempt appends one `deliveries` row
// and never changes the message.

/**
 * @typedef {import("../registry/handlers.js").Handler} Handler
 * @typedef {import("../store/write.js").WriteCommand} WriteCommand
 * @typedef {import("node:sqlite").DatabaseSync} Db
 *
 * @typedef {object} DeliveryDeps
 * @property {{ db: Db }} state
 * @property {{ nowMs(): number }} clock
 * @property {{ call(id: string, method: string, params?: Record<string, unknown>): Promise<Record<string, any>> }} plugins
 * @property {string} [plexusVersion]
 * @property {(message: string, error?: unknown) => void} [log]
 *
 * @typedef {(spec: Omit<WriteCommand, "command" | "actor">) => Promise<unknown>} Write
 */

/** The scheduler entry. */
export const DELIVERY = "core:delivery";

const MINUTE = 60 * 1000;

/** Minutes after the message of the first four attempts; then every 30. */
const OFFSETS = [0, 1, 5, 15];

/**
 * When attempt `k` (from 1) of a message created at `createdMs` is due.
 * @param {number} createdMs
 * @param {number} k
 */
export function dueAt(createdMs, k) {
  const minutes =
    k <= OFFSETS.length ? OFFSETS[k - 1] : 15 + 30 * (k - OFFSETS.length);
  return createdMs + minutes * MINUTE;
}

/** @param {number} n */
export const wakeText = (n) =>
  `You have ${n} unread Plexus messages. Run: plexus mail read`;

/**
 * The live session that reads `box`, or null: the session itself, or a role
 * box's lease holder. The `user` box has none.
 * @param {Db} db
 * @param {string} box
 * @returns {Record<string, any> | null}
 */
function recipientOf(db, box) {
  let id = null;
  if (box.startsWith("session:")) id = box.slice("session:".length);
  else if (box.startsWith("role:")) {
    const lease = /** @type {any} */ (
      db
        .prepare("SELECT session FROM role_leases WHERE role = ?")
        .get(box.slice("role:".length))
    );
    id = lease?.session ?? null;
  }
  if (!id) return null;
  const row = /** @type {any} */ (
    db.prepare("SELECT * FROM sessions WHERE id = ?").get(id)
  );
  return row?.state === "live" ? row : null;
}

/**
 * The boxes a session reads: its own and those of the roles it holds.
 * @param {Db} db
 * @param {string} id
 */
function boxesOf(db, id) {
  const roles = db
    .prepare("SELECT role FROM role_leases WHERE session = ?")
    .all(id)
    .map((r) => `role:${r.role}`);
  return [`session:${id}`, ...roles];
}

/** @param {string[]} boxes */
const unackedWhere = (boxes) =>
  `mailbox IN (${boxes.map(() => "?").join(", ")})
   AND seq > COALESCE((SELECT acked_seq FROM acks a WHERE a.mailbox = messages.mailbox), 0)`;

/**
 * @param {DeliveryDeps} deps
 */
export function createDelivery(deps) {
  const db = () => deps.state.db;
  const log = deps.log ?? (() => {});

  /** @param {string} host */
  async function capabilities(host) {
    const res = await deps.plugins.call(host, "describe", {
      protocol: 1,
      plexus_version: deps.plexusVersion ?? "0.0.0",
    });
    return /** @type {Record<string, any>} */ (
      res?.ok === true ? (res.capabilities ?? {}) : {}
    );
  }

  /**
   * One wake of `session` for every unacknowledged message it has,
   * recorded against message `messageId`.
   * @param {Record<string, any>} session
   * @param {string} messageId
   * @param {Write} write
   * @param {string} actor
   */
  async function attempt(session, messageId, write, actor) {
    if ((await capabilities(session.host)).wake !== "live") return;
    const boxes = boxesOf(db(), session.id);
    const n = Number(
      /** @type {any} */ (
        db()
          .prepare(
            `SELECT COUNT(*) AS n FROM messages WHERE ${unackedWhere(boxes)}`,
          )
          .get(...boxes)
      ).n,
    );
    if (n === 0) return;
    /** @type {string | null} */
    let error = null;
    try {
      const res = await deps.plugins.call(session.host, "send", {
        ref: JSON.parse(session.host_ref ?? "{}"),
        text: wakeText(n),
      });
      if (res?.ok !== true) error = String(res?.code ?? "failed");
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    await write({
      rows(tx) {
        const msg = /** @type {any} */ (
          tx.db
            .prepare(
              `SELECT m.mailbox, m.kind, m.created_at,
                 (SELECT COUNT(*) FROM deliveries d WHERE d.message_id = m.id) AS done
               FROM messages m WHERE m.id = ?`,
            )
            .get(messageId)
        );
        if (!msg) return {};
        const k = Number(msg.done) + 1;
        tx.db
          .prepare(
            `INSERT INTO deliveries (message_id, attempt, channel, at, outcome, error, next_at)
             VALUES (?, ?, 'host_send', ?, ?, ?, ?)`,
          )
          .run(
            messageId,
            k,
            tx.nowMs,
            error === null ? "ok" : "failed",
            error,
            dueAt(Number(msg.created_at), k + 1),
          );
        if (error === null) return {};
        return {
          events: [
            {
              type: "delivery.failed",
              actor,
              data: {
                message_id: messageId,
                mailbox: msg.mailbox,
                kind: msg.kind,
                attempt: k,
                error,
              },
            },
          ],
        };
      },
    });
  }

  /**
   * The wake at once after a message is inserted (rule 3).
   * @param {string} box
   * @param {string} messageId
   * @param {Write} write
   */
  async function wakeNow(box, messageId, write) {
    try {
      const session = recipientOf(db(), box);
      if (session) await attempt(session, messageId, write, "server");
    } catch (err) {
      log(
        `waking ${box} failed: ${err instanceof Error ? err.message : err}`,
        err,
      );
    }
  }

  /**
   * A command context's write, as the server.
   * @param {import("../registry/handlers.js").HandlerContext} ctx
   * @returns {Write}
   */
  const serverWrite = (ctx) => (spec) =>
    ctx.write({ ...spec, actor: "server" });

  return {
    /**
     * `core:delivery`: wakes each live session whose oldest unacknowledged
     * message has a wake due (rule 1).
     * @param {{ writePath: { run: (cmd: WriteCommand) => Promise<unknown> } }} run
     */
    async job(run) {
      const actor = `schedule:${DELIVERY}`;
      /** @type {Write} */
      const write = (spec) =>
        run.writePath.run({
          ...spec,
          command: DELIVERY,
          schedule: DELIVERY,
          actor,
        });
      const now = deps.clock.nowMs();
      const live = /** @type {any[]} */ (
        db()
          .prepare("SELECT * FROM sessions WHERE state = 'live' ORDER BY id")
          .all()
      );
      for (const session of live) {
        const boxes = boxesOf(db(), session.id);
        const oldest = /** @type {any} */ (
          db()
            .prepare(
              `SELECT id, created_at,
                 (SELECT COUNT(*) FROM deliveries d WHERE d.message_id = messages.id) AS done
               FROM messages WHERE ${unackedWhere(boxes)}
               ORDER BY created_at, seq LIMIT 1`,
            )
            .get(...boxes)
        );
        if (!oldest) continue;
        if (now < dueAt(Number(oldest.created_at), Number(oldest.done) + 1)) {
          continue;
        }
        try {
          await attempt(session, String(oldest.id), write, actor);
        } catch (err) {
          log(
            `waking session ${session.id} failed: ${err instanceof Error ? err.message : err}`,
            err,
          );
        }
      }
    },

    /**
     * `mail.send` and `session.done` that wake the recipient at once; the
     * latter only when the host has no `completion_push` (host.md 3.1).
     * @param {Record<string, Handler>} table
     * @returns {Record<string, Handler>}
     */
    wrap(table) {
      const send = table["mail.send"];
      const done = table["session.done"];
      return {
        async "mail.send"(args, ctx) {
          const msg = /** @type {any} */ (await send(args, ctx));
          await wakeNow(msg.box, msg.id, serverWrite(ctx));
          return msg;
        },
        async "session.done"(args, ctx) {
          const view = /** @type {any} */ (await done(args, ctx));
          try {
            if ((await capabilities(view.host)).completion_push === true) {
              return view;
            }
            const msg = /** @type {any} */ (
              db()
                .prepare(
                  "SELECT id FROM messages WHERE session = ? AND mailbox = ? ORDER BY seq DESC LIMIT 1",
                )
                .get(view.id, view.report_to)
            );
            if (msg) await wakeNow(view.report_to, msg.id, serverWrite(ctx));
          } catch (err) {
            log(
              `waking after session.done failed: ${err instanceof Error ? err.message : err}`,
              err,
            );
          }
          return view;
        },
      };
    },
  };
}
