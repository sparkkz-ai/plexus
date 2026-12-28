// Integration polls (behaviour `intake.md` "Poll step"; plugin
// `integration.md` section 3): the `poll:<plugin-id>` scheduler job. The
// plugin's result is external data: validated, stored as rows and never
// acted on.

import { validate } from "../schemas/index.js";
import { errorText } from "../util/index.js";
import { itemEvent, setStatus, upsertItem } from "./items/upsert.js";

/**
 * @typedef {import("../scheduler/runner.js").JobRun} JobRun
 * @typedef {import("../store/state/index.js").WriteTransaction} WriteTransaction
 * @typedef {import("../events/index.js").EventInput} EventInput
 * @typedef {{ id: string, status: string, refs: Record<string, string>[] }} OpenJob
 *
 * @typedef {object} PollDeps
 * @property {{ call(id: string, method: string, params?: Record<string, unknown>): Promise<Record<string, any>>, capabilities?(id: string): Record<string, unknown> }} plugins
 * @property {(pluginId: string) => Record<string, unknown> | undefined} [configFor]
 *   The plugin's settings, `plugins.<plugin id>`.
 * @property {(system: string) => OpenJob[] | Promise<OpenJob[]>} [openJobs]
 *   Non-archived jobs with refs of `system` (PL7).
 * @property {(pluginId: string) => void | Promise<void>} [firstPollDone]
 *   Called after a poll that started from a null cursor was stored.
 * @property {(pluginId: string) => Promise<void>} [polled]
 *   Called after each poll whose results were all stored.
 * @property {(message: string, error: unknown) => void} [log]
 */

/** PL6: further polls after one that returned `more: true`. */
const MORE_LIMIT = 10;

const ITEM_SCHEMA = "integration#/$defs/pollItem";

/** `pollResult` limits. */
const MAX_ITEMS = 500;
const MAX_CURSOR = 65536;
const MAX_SET_KEYS = 2000;

/**
 * `sets` as `{name, keys}` pairs, or null when its shape or size is not
 * allowed. The plugin schema sends a map of name to keys; behaviour
 * `intake.md` writes a list of `{name, keys}`; both are read.
 * @param {unknown} sets
 * @returns {{ name: string, keys: string[] }[] | null}
 */
function setsOf(sets) {
  if (sets === undefined) return [];
  /** @type {{ name: unknown, keys: unknown }[]} */
  let pairs;
  if (Array.isArray(sets)) {
    pairs = sets.map((s) => ({ name: s?.name, keys: s?.keys }));
  } else if (sets && typeof sets === "object") {
    pairs = Object.entries(sets).map(([name, keys]) => ({ name, keys }));
  } else return null;
  const ok = pairs.every(
    (p) =>
      typeof p.name === "string" &&
      Array.isArray(p.keys) &&
      p.keys.length <= MAX_SET_KEYS &&
      p.keys.every((k) => typeof k === "string"),
  );
  return ok ? /** @type {{ name: string, keys: string[] }[]} */ (pairs) : null;
}

/**
 * Why a poll result's envelope breaks `pollResult` (plugin
 * `integration.md` section 3), or null. Items are checked one by one later.
 * @param {Record<string, any>} res
 */
function envelopeProblem(res) {
  if (!Array.isArray(res.items)) return "items is not an array";
  if (res.items.length > MAX_ITEMS) {
    return `${res.items.length} items, more than ${MAX_ITEMS}`;
  }
  if (typeof res.cursor !== "string") return "cursor is not a string";
  if (res.cursor.length > MAX_CURSOR) {
    return `cursor longer than ${MAX_CURSOR} characters`;
  }
  if (res.more !== undefined && typeof res.more !== "boolean") {
    return "more is not a boolean";
  }
  if (setsOf(res.sets) === null) {
    return `sets must map names to at most ${MAX_SET_KEYS} string keys`;
  }
  return null;
}

/**
 * Applies the complete membership of each reported set to the source's
 * items: `left_set` when an item is in no reported set any more, `returned`
 * when it is back in one. A set not reported keeps its membership. A
 * dismissed item that enters a set it was not in is new again: it was
 * dismissed for what it was then, such as an issue nobody had been given.
 * @param {WriteTransaction} tx
 * @param {string} source
 * @param {{ name: string, keys: string[] }[]} sets
 * @param {string} actor
 * @returns {{ events: EventInput[], back: string[] }} `back`: the items that
 *   came back into the inbox as new.
 */
function applySets(tx, source, sets, actor) {
  /** @type {EventInput[]} */
  const events = [];
  /** @type {string[]} */
  const back = [];
  if (sets.length === 0) return { events, back };
  const prefix = `${source}|`;
  const rows = /** @type {any[]} */ (
    tx.db
      .prepare(
        "SELECT id, key, title, status, in_set, sets FROM intake_items WHERE source = ? ORDER BY rowid",
      )
      .all(source)
  );
  for (const row of rows) {
    const key = String(row.key).slice(prefix.length);
    /** @type {string[]} */
    const before = JSON.parse(row.sets);
    const now = new Set(before);
    for (const s of sets) {
      if (s.keys.includes(key)) now.add(s.name);
      else now.delete(s.name);
    }
    const after = [...now].sort();
    const inSet = Number(row.in_set);
    // An item that was never in a set stays in the inbox.
    let nextInSet = inSet;
    if (after.length > 0) nextInSet = 1;
    else if (before.length > 0) nextInSet = 0;
    const setsChanged = JSON.stringify(after) !== JSON.stringify(before);
    if (!setsChanged && nextInSet === inSet) continue;
    const again =
      row.status === "dismissed" && after.some((s) => !before.includes(s));
    if (again || (row.status === "new" && nextInSet > inSet)) {
      back.push(String(row.id));
    }
    if (again) events.push(setStatus(tx, row, "new", actor));
    if (nextInSet === inSet) {
      tx.db
        .prepare("UPDATE intake_items SET sets = ? WHERE id = ?")
        .run(JSON.stringify(after), row.id);
      continue;
    }
    const change = nextInSet ? "returned" : "left_set";
    tx.updateRowWithRev("intake_items", String(row.id), {
      sets: JSON.stringify(after),
      in_set: nextInSet,
      changed_at: tx.nowMs,
    });
    itemEvent(tx, String(row.id), change, actor);
    events.push({
      type: "inbox.item",
      actor,
      data: { item_id: row.id, change, title: row.title },
    });
  }
  return { events, back };
}

/**
 * The job of `poll:<plugin-id>`.
 * @param {PollDeps} deps
 * @param {string} pluginId
 * @returns {(run: JobRun) => Promise<void>}
 */
export function pollJob(deps, pluginId) {
  const source = `poll:${pluginId}`;
  const integration = pluginId.slice(pluginId.indexOf("-") + 1);
  const actor = `schedule:${source}`;
  const log = deps.log ?? (() => {});

  /** @param {JobRun} run */
  async function once(run) {
    const stored = /** @type {any} */ (
      run.ctx.state.db
        .prepare("SELECT cursor FROM cursors WHERE source = ?")
        .get(source)
    );
    const cursor = stored?.cursor ?? null;
    let res;
    try {
      res = await deps.plugins.call(pluginId, "poll", {
        config: deps.configFor?.(pluginId) ?? {},
        cursor,
        jobs: (await deps.openJobs?.(integration)) ?? [],
      });
    } catch (err) {
      throw new Error(`${pluginId} poll failed: ${errorText(err)}`);
    }
    if (res?.ok !== true) {
      throw new Error(
        `${pluginId} poll failed: ${res?.code ?? "invalid"}: ${res?.reason ?? ""}`.trim(),
      );
    }
    const problem = envelopeProblem(res);
    if (problem) throw new Error(`${pluginId} poll result invalid: ${problem}`);
    /** @type {any[]} */
    const items = [];
    for (const item of res.items) {
      const check = validate(ITEM_SCHEMA, item);
      if (check.ok) items.push(item);
      else {
        const key = typeof item?.key === "string" ? item.key : "(no key)";
        log(
          `${source}: skipped invalid item ${key}: ${check.errors.map((e) => `${e.pointer} ${e.message}`).join("; ")}`,
          null,
        );
      }
    }
    const sets = /** @type {{ name: string, keys: string[] }[]} */ (
      setsOf(res.sets)
    );
    await run.writePath.run({
      command: "schedule.run",
      schedule: source,
      actor,
      detail: "poll",
      rows(tx) {
        /** @type {EventInput[]} */
        const events = [];
        /** @type {string[]} */
        const added = [];
        for (const item of items) {
          const up = upsertItem(tx, {
            source,
            integration,
            key: item.key,
            incoming: {
              title: item.title,
              kind: item.kind,
              url: item.url ?? null,
              summary: item.summary ?? null,
              body: item.body ?? "",
              refs: JSON.stringify(item.refs ?? []),
            },
            actor,
            sets: sets
              .filter((s) => s.keys.includes(item.key))
              .map((s) => s.name)
              .sort(),
            data: item.event ? { event: item.event } : {},
          });
          if (up.event) events.push(up.event);
          if (up.change === "seen") added.push(up.id);
        }
        const applied = applySets(tx, source, sets, actor);
        events.push(...applied.events);
        added.push(...applied.back);
        tx.db
          .prepare(
            `INSERT INTO cursors (source, cursor, updated_at) VALUES (?, ?, ?)
             ON CONFLICT (source) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at`,
          )
          .run(source, res.cursor, tx.nowMs);
        if (added.length > 0) {
          const id = tx.nextId();
          const mailbox = "role:orchestrator";
          tx.db
            .prepare(
              `INSERT INTO messages (id, mailbox, kind, from_actor, body, data, created_at)
               VALUES (?, ?, 'notice', 'server', ?, ?, ?)`,
            )
            .run(
              id,
              mailbox,
              `${added.length} new inbox item${added.length === 1 ? "" : "s"} from ${integration}.`,
              JSON.stringify({ items: added }),
              tx.nowMs,
            );
          events.push({
            type: "message.created",
            actor,
            data: { message_id: id, mailbox, kind: "notice" },
          });
        }
        return { events };
      },
    });
    if (cursor === null) {
      try {
        await deps.firstPollDone?.(pluginId);
      } catch (err) {
        log(`${source}: after the first poll: ${String(err)}`, err);
      }
    }
    return res.more === true;
  }

  return async (run) => {
    // The entry exists for every integration, because a plugin enabled or
    // recovered after the scheduler started is described too late to add it.
    // A plugin that declares no poll is not called: the run ends `ok`.
    if (deps.plugins.capabilities?.(pluginId).poll === false) return;
    for (let n = 0; n <= MORE_LIMIT; n++) {
      if (run.signal?.aborted) return;
      if (!(await once(run))) break;
    }
    try {
      await deps.polled?.(pluginId);
    } catch (err) {
      log(`${source}: after the poll: ${errorText(err)}`, err);
    }
  };
}
