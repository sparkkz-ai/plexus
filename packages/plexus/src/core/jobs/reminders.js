// `reminder.add`, `reminder.list` and `reminder.done` (api
// `commands/jobs.md`; data `state.md`, table `reminders`).

import { resolveShortId } from "../ids/index.js";
import { findJob, timezoneOf } from "../records/jobs.js";
import { CommandError } from "../registry/errors.js";
import { paginate } from "../registry/paging.js";
import { isoWithOffset } from "../time/index.js";

/**
 * @typedef {import("../records/jobs.js").JobsDeps} JobsDeps
 * @typedef {import("../server/handlers.js").Handler} Handler
 *
 * @typedef {object} ReminderRow
 * @property {string} id
 * @property {string | null} job
 * @property {number} due_at
 * @property {string} text
 * @property {number | null} done_at
 */

/**
 * Registry `Reminder`.
 * @param {JobsDeps} deps
 * @param {ReminderRow} row
 */
function reminderView(deps, row) {
  const tz = timezoneOf(deps);
  return {
    id: row.id,
    at: isoWithOffset(Number(row.due_at), tz),
    text: row.text,
    job: row.job ?? null,
    done_at:
      row.done_at === null ? null : isoWithOffset(Number(row.done_at), tz),
  };
}

/**
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {string} id
 * @returns {ReminderRow}
 */
function row(db, id) {
  return /** @type {ReminderRow} */ (
    /** @type {unknown} */ (
      db.prepare("SELECT * FROM reminders WHERE id = ?").get(id)
    )
  );
}

/**
 * @param {JobsDeps} deps
 * @returns {Handler}
 */
function reminderAdd(deps) {
  return (args, ctx) =>
    ctx.write({
      job: args.job,
      detail: args.text,
      async check() {
        if (
          args.job !== undefined &&
          !(await findJob(deps.dataDir, args.job))
        ) {
          throw new CommandError(
            "not_found",
            `Job ${args.job} does not exist.`,
          );
        }
      },
      rows(tx) {
        const id = tx.nextId();
        const actor = /** @type {string} */ (ctx.actor);
        tx.db
          .prepare(
            "INSERT INTO reminders (id, job, due_at, text, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .run(
            id,
            args.job ?? null,
            Date.parse(args.at),
            args.text,
            tx.nowMs,
            actor,
          );
        return {
          result: reminderView(deps, row(tx.db, id)),
          events: [
            {
              type: "reminder.state",
              actor,
              job: args.job ?? null,
              data: { reminder_id: id, to: "created", text: args.text },
            },
          ],
        };
      },
    });
}

/**
 * @param {JobsDeps} deps
 * @returns {Handler}
 */
function reminderList(deps) {
  return (args, ctx) => {
    const rows = /** @type {ReminderRow[]} */ (
      /** @type {unknown} */ (
        deps.state.db
          .prepare(
            `SELECT * FROM reminders
             WHERE (? IS NULL OR job = ?) AND (? = 1 OR done_at IS NULL)
             ORDER BY due_at, id`,
          )
          .all(
            args.job ?? null,
            args.job ?? null,
            args.include_done === true ? 1 : 0,
          )
      )
    );
    const page = paginate(
      "reminder.list",
      /** @type {import("../registry/paging.js").Page} */ (ctx.page),
      rows,
      (r) => [Number(r.due_at), r.id],
    );
    return {
      items: page.items.map((r) => reminderView(deps, r)),
      next_cursor: page.next_cursor,
    };
  };
}

/**
 * @param {JobsDeps} deps
 * @returns {Handler}
 */
function reminderDone(deps) {
  return async (args, ctx) => {
    const find = (/** @type {import("node:sqlite").DatabaseSync} */ db) => {
      const ids = db
        .prepare("SELECT id FROM reminders")
        .all()
        .map((r) => String(r.id));
      const id = resolveShortId(args.id, ids);
      if (!id) {
        throw new CommandError(
          "not_found",
          `Reminder ${args.id} does not exist.`,
        );
      }
      return row(db, id);
    };
    const current = find(deps.state.db);
    if (current.done_at !== null) return reminderView(deps, current);
    return ctx.write({
      job: current.job ?? undefined,
      detail: current.text,
      check: (c) => find(c.db),
      rows(tx, c) {
        /** @type {ReminderRow} */
        const r = c.plan;
        if (r.done_at !== null) return { result: reminderView(deps, r) };
        tx.db
          .prepare(
            "UPDATE reminders SET done_at = ?, rev = rev + 1 WHERE id = ?",
          )
          .run(tx.nowMs, r.id);
        return {
          result: reminderView(deps, row(tx.db, r.id)),
          events: [
            {
              type: "reminder.state",
              actor: /** @type {string} */ (ctx.actor),
              job: r.job,
              data: { reminder_id: r.id, to: "done", text: r.text },
            },
          ],
        };
      },
    });
  };
}

/**
 * @param {JobsDeps} deps
 * @returns {Record<string, Handler>}
 */
export function createReminderCommands(deps) {
  return {
    "reminder.add": reminderAdd(deps),
    "reminder.list": reminderList(deps),
    "reminder.done": reminderDone(deps),
  };
}
