// The inbox commands (`api/commands/inbox.md`): `inbox.*` and `cursor.set`.
// Item states, keys, events and de-duplication on add (behaviour
// `intake.md`; data `state.md` section 2.2).

import { resolveShortId } from "../../ids/index.js";
import { CommandError } from "../../registry/errors.js";
import { paginate } from "../../registry/paging.js";
import { isoWithOffset } from "../../render/time.js";

/**
 * @typedef {import("../../registry/handlers.js").Handler} Handler
 * @typedef {import("../../registry/handlers.js").HandlerContext} HandlerContext
 * @typedef {import("../../store/state/index.js").WriteTransaction} WriteTransaction
 * @typedef {import("../../events/index.js").EventInput} EventInput
 * @typedef {{ system: string, kind: string, id: string, role: string }} Ref
 *
 * @typedef {object} JobWrite One job change, run inside the accepting
 *   command's write: same invoke, transaction and commit.
 * @property {(ctx: any) => unknown} [check]
 * @property {(docs: any, ctx: any) => Promise<void>} [documents]
 * @property {(tx: WriteTransaction, ctx: any) => { job: unknown, events?: EventInput[] } | Promise<{ job: unknown, events?: EventInput[] }>} rows
 *   Returns the JobSummary and the job's events. Throws `not_found` or
 *   `conflict` as `job.create` would.
 *
 * @typedef {object} InboxJobs What `inbox.accept` needs from the job
 *   commands (RG-5a).
 * @property {(args: { id: string, title: string, type?: string, labels?: string[], refs: Ref[] }, actor: string) => JobWrite} create
 * @property {(job: string, refs: Ref[], actor: string) => JobWrite} track
 *   Adds `refs` to an existing job; the first becomes primary when the job
 *   has none.
 *
 * @typedef {object} InboxOptions
 * @property {(source: string) => boolean} [isSource] Whether a source id is
 *   an agent-run source of an installed package. Without it, any
 *   `<package-id>/<name>` is accepted.
 * @property {InboxJobs} [jobs]
 * @property {string} [timezone] For timestamps; default `system`.
 */

/** Stored `source` prefix of an agent-run source's scheduler entry. */
const AGENT_RUN = "source:";
const SOURCE_PATTERN = /^[^/\s]+\/[^/\s]+$/;

/** Fields `inbox.add` compares to detect a change. */
const FIELDS = /** @type {const} */ ([
  "title",
  "kind",
  "url",
  "summary",
  "body",
  "refs",
]);

/** @param {string} text */
const notFound = (text) => new CommandError("not_found", text);

/**
 * The inbox handlers, keyed by registry name.
 * @param {{ state?: { db: import("node:sqlite").DatabaseSync } } & InboxOptions} options
 * @returns {Record<string, Handler>}
 */
export function createInboxCommands(options) {
  const timezone = options.timezone ?? "system";
  const isSource =
    options.isSource ?? ((/** @type {string} */ s) => SOURCE_PATTERN.test(s));

  function db() {
    if (!options.state) throw new Error("the inbox commands have no state");
    return options.state.db;
  }

  /** @param {number} ms */
  const iso = (ms) => isoWithOffset(ms, timezone);

  /** @param {string} source */
  function checkSource(source) {
    if (!isSource(source)) {
      throw new CommandError(
        "invalid",
        `${source} is not an agent-run source of an installed package.`,
      );
    }
  }

  /**
   * @param {import("node:sqlite").DatabaseSync} d
   * @param {string} input An `IdIn`.
   * @returns {any} The row.
   */
  function findItem(d, input) {
    const like = `%${input.slice(-8).toUpperCase()}`;
    const ids = d
      .prepare("SELECT id FROM intake_items WHERE upper(id) LIKE ?")
      .all(like)
      .map((r) => String(r.id));
    const id = resolveShortId(input, ids);
    if (!id) throw notFound(`Inbox item ${input} does not exist.`);
    return d.prepare("SELECT * FROM intake_items WHERE id = ?").get(id);
  }

  /**
   * @param {any} row
   * @returns {string}
   */
  function apiSource(row) {
    if (row.integration) return row.integration;
    const s = String(row.source);
    return s.startsWith(AGENT_RUN) ? s.slice(AGENT_RUN.length) : s;
  }

  /** @param {any} e */
  function eventLine(e) {
    const data = JSON.parse(e.data);
    switch (e.type) {
      case "left_set":
        return "left the set";
      case "returned":
        return "returned to the set";
      case "accepted":
        return `accepted into job ${data.job}`;
      case "dismissed":
        return data.reason ? `dismissed: ${data.reason}` : "dismissed";
      default:
        return String(e.type);
    }
  }

  /**
   * The InboxItem view of a row.
   * @param {import("node:sqlite").DatabaseSync} d
   * @param {any} row
   */
  function view(d, row) {
    const ext = JSON.parse(row.ext);
    const events = d
      .prepare(
        "SELECT at, type, data FROM intake_events WHERE item_id = ? ORDER BY seq",
      )
      .all(row.id)
      .map((e) => ({ at: iso(Number(e.at)), text: eventLine(e) }));
    const key = String(row.key);
    return {
      id: row.id,
      source: apiSource(row),
      key: key.slice(key.indexOf("|") + 1),
      kind: row.kind === "" ? null : row.kind,
      title: row.title,
      url: row.url ?? null,
      summary: ext.summary ?? null,
      body: row.body === "" ? null : row.body,
      status: row.status,
      job: row.job ?? null,
      refs: JSON.parse(row.refs),
      received: iso(Number(row.first_seen_at)),
      updated: iso(updatedMs(row)),
      events,
    };
  }

  /** @param {any} row */
  const updatedMs = (row) =>
    Math.max(Number(row.changed_at), Number(row.status_at));

  /**
   * @param {WriteTransaction} tx
   * @param {string} item
   * @param {string} type
   * @param {string} actor
   * @param {Record<string, unknown>} [data]
   */
  function itemEvent(tx, item, type, actor, data = {}) {
    tx.db
      .prepare(
        "INSERT INTO intake_events (item_id, at, type, actor, data) VALUES (?, ?, ?, ?, ?)",
      )
      .run(item, tx.nowMs, type, actor, JSON.stringify(data));
  }

  /** @param {HandlerContext} ctx */
  function actorOf(ctx) {
    if (!ctx.actor) throw new Error(`${ctx.entry.name} has no event actor`);
    return ctx.actor;
  }

  /**
   * A status change: dismiss, restore or accept.
   * @param {WriteTransaction} tx
   * @param {any} row
   * @param {"new" | "accepted" | "dismissed"} to
   * @param {string} actor
   * @param {{ job?: string, reason?: string }} [extra]
   * @returns {EventInput}
   */
  function setStatus(tx, row, to, actor, extra = {}) {
    /** @type {Record<string, import("node:sqlite").SQLInputValue>} */
    const updates = { status: to, status_at: tx.nowMs };
    if (extra.job) updates.job = extra.job;
    tx.updateRowWithRev("intake_items", row.id, updates);
    const type =
      to === "accepted"
        ? "accepted"
        : to === "dismissed"
          ? "dismissed"
          : "restored";
    itemEvent(tx, row.id, type, actor, {
      ...(extra.job ? { job: extra.job } : {}),
      ...(extra.reason ? { reason: extra.reason } : {}),
    });
    return {
      type: "inbox.status",
      actor,
      job: extra.job ?? null,
      data: {
        item_id: row.id,
        from: row.status,
        to,
        ...(extra.job ? { job: extra.job } : {}),
      },
    };
  }

  /**
   * `inbox.dismiss` and `inbox.restore`.
   * @param {"new" | "dismissed"} from
   * @param {"new" | "dismissed"} to
   * @returns {Handler}
   */
  function transition(from, to) {
    return async (args, ctx) => {
      const actor = actorOf(ctx);
      return ctx.write({
        rows(tx) {
          const row = findItem(tx.db, args.id);
          if (row.status === "accepted") {
            throw new CommandError(
              "conflict",
              `Inbox item ${row.id} is accepted.`,
            );
          }
          if (row.status !== from) return { result: view(tx.db, row) };
          const event = setStatus(tx, row, to, actor, { reason: args.reason });
          return {
            result: view(tx.db, findItem(tx.db, row.id)),
            events: [event],
          };
        },
      });
    };
  }

  /** @type {Record<string, Handler>} */
  const table = {
    "inbox.list"(args, ctx) {
      const d = db();
      const statuses = args.status ?? ["new"];
      const params = [...statuses];
      let sql = `SELECT rowid AS rid, * FROM intake_items WHERE status IN (${statuses.map(() => "?").join(", ")}) AND (status <> 'new' OR in_set = 1)`;
      if (args.source !== undefined) {
        sql += " AND (source = ? OR integration = ?)";
        params.push(`${AGENT_RUN}${args.source}`, args.source);
      }
      const rows = d.prepare(sql).all(...params);
      /** @param {any} r */
      const keyOf = (r) => [-updatedMs(r), -Number(r.rid)];
      rows.sort((a, b) => {
        const [x, y] = [keyOf(a), keyOf(b)];
        return x[0] - y[0] || x[1] - y[1];
      });
      const page = paginate(
        "inbox.list",
        /** @type {any} */ (ctx.page),
        rows,
        keyOf,
      );
      return {
        items: page.items.map((r) => view(d, r)),
        next_cursor: page.next_cursor,
      };
    },

    "inbox.show"(args) {
      const d = db();
      return view(d, findItem(d, args.id));
    },

    async "inbox.add"(args, ctx) {
      checkSource(args.source);
      const actor = actorOf(ctx);
      const incoming = {
        title: args.title,
        kind: args.kind ?? "",
        url: args.url ?? null,
        summary: args.summary ?? null,
        body: args.body ?? "",
        refs: JSON.stringify(args.refs ?? []),
      };
      const source = `${AGENT_RUN}${args.source}`;
      const key = `${source}|${args.key}`;
      return ctx.write({
        rows(tx) {
          const row = /** @type {any} */ (
            tx.db.prepare("SELECT * FROM intake_items WHERE key = ?").get(key)
          );
          const ext = JSON.stringify(
            incoming.summary === null ? {} : { summary: incoming.summary },
          );
          if (!row) {
            const id = tx.nextId();
            tx.db
              .prepare(
                `INSERT INTO intake_items (id, key, source, kind, title, url, body, refs, ext,
                   first_seen_at, last_seen_at, changed_at, status_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              )
              .run(
                id,
                key,
                source,
                incoming.kind,
                incoming.title,
                incoming.url,
                incoming.body,
                incoming.refs,
                ext,
                tx.nowMs,
                tx.nowMs,
                tx.nowMs,
                tx.nowMs,
              );
            itemEvent(tx, id, "seen", actor);
            return {
              result: { item: view(tx.db, findItem(tx.db, id)), created: true },
              events: [
                {
                  type: "inbox.item",
                  actor,
                  data: { item_id: id, change: "seen", title: incoming.title },
                },
              ],
            };
          }
          const stored = {
            ...row,
            summary: JSON.parse(row.ext).summary ?? null,
          };
          const same = FIELDS.every(
            (f) => (stored[f] ?? null) === (incoming[f] ?? null),
          );
          if (same)
            return { result: { item: view(tx.db, row), created: false } };
          const { summary: _s, ...columns } = incoming;
          const rowExt = { ...JSON.parse(row.ext) };
          if (incoming.summary === null) delete rowExt.summary;
          else rowExt.summary = incoming.summary;
          tx.updateRowWithRev("intake_items", row.id, {
            ...columns,
            ext: JSON.stringify(rowExt),
            last_seen_at: tx.nowMs,
            changed_at: tx.nowMs,
          });
          itemEvent(tx, row.id, "changed", actor);
          return {
            result: {
              item: view(tx.db, findItem(tx.db, row.id)),
              created: false,
            },
            events: [
              {
                type: "inbox.item",
                actor,
                data: {
                  item_id: row.id,
                  change: "changed",
                  title: incoming.title,
                },
              },
            ],
          };
        },
      });
    },

    async "cursor.set"(args, ctx) {
      checkSource(args.source);
      const actor = actorOf(ctx);
      const source = `${AGENT_RUN}${args.source}`;
      return ctx.write({
        rows(tx) {
          tx.db
            .prepare(
              `INSERT INTO cursors (source, cursor, updated_at) VALUES (?, ?, ?)
               ON CONFLICT (source) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at`,
            )
            .run(source, args.cursor, tx.nowMs);
          /** @type {string[]} */
          const left = [];
          /** @type {EventInput[]} */
          const events = [];
          if (args.set) {
            const members = new Set(args.set.map((k) => `${source}|${k}`));
            const rows = tx.db
              .prepare(
                "SELECT id, key, title, in_set FROM intake_items WHERE source = ? ORDER BY rowid",
              )
              .all(source);
            for (const row of rows) {
              const now = members.has(String(row.key)) ? 1 : 0;
              if (now === Number(row.in_set)) continue;
              const change = now ? "returned" : "left_set";
              tx.updateRowWithRev("intake_items", String(row.id), {
                in_set: now,
                changed_at: tx.nowMs,
              });
              itemEvent(tx, String(row.id), change, actor);
              if (!now) left.push(String(row.id));
              events.push({
                type: "inbox.item",
                actor,
                data: { item_id: row.id, change, title: row.title },
              });
            }
          }
          return {
            result: { source: args.source, cursor: args.cursor, left },
            events,
          };
        },
      });
    },

    async "inbox.accept"(args, ctx) {
      if ((args.job === undefined) === (args.create === undefined)) {
        throw new CommandError("usage", "Give exactly one of job and create.");
      }
      const actor = actorOf(ctx);
      const jobs = options.jobs;
      if (!jobs) throw new Error("inbox.accept has no job commands");
      const d = db();
      const row = findItem(d, args.id);
      if (row.status !== "new") {
        throw new CommandError("conflict", `Inbox item ${row.id} is not new.`);
      }
      /** @type {Ref[]} */
      const refs = JSON.parse(row.refs);
      /** @type {string} */
      const jobId = args.job ?? args.create.id;
      const jobWrite = args.create
        ? jobs.create(
            {
              ...args.create,
              title: args.create.title ?? row.title,
              refs: refs.map((r, i) => ({
                ...r,
                role: i === 0 ? "primary" : "tracked",
              })),
            },
            actor,
          )
        : jobs.track(
            jobId,
            refs.map((r) => ({ ...r, role: "tracked" })),
            actor,
          );
      return ctx.write({
        job: jobId,
        check: jobWrite.check,
        documents: jobWrite.documents,
        async rows(tx, wctx) {
          const current = findItem(tx.db, row.id);
          if (current.status !== "new") {
            throw new CommandError(
              "conflict",
              `Inbox item ${row.id} is not new.`,
            );
          }
          const made = await jobWrite.rows(tx, wctx);
          const event = setStatus(tx, current, "accepted", actor, {
            job: jobId,
          });
          return {
            result: {
              item: view(tx.db, findItem(tx.db, row.id)),
              job: made.job,
            },
            events: [...(made.events ?? []), event],
          };
        },
      });
    },

    "inbox.dismiss": transition("new", "dismissed"),
    "inbox.restore": transition("dismissed", "new"),
  };
  return table;
}
