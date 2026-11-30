// Integration polls (behaviour `intake.md` "Poll step"; plugin
// `integration.md` section 3): the `poll:<plugin-id>` scheduler job. The
// plugin's result is external data: validated, stored as rows and never
// acted on.

import { validate } from "../schemas/index.js";
import { itemEvent, upsertItem } from "./items/upsert.js";

/**
 * @typedef {import("../scheduler/runner.js").JobRun} JobRun
 * @typedef {import("../store/state/index.js").WriteTransaction} WriteTransaction
 * @typedef {import("../events/index.js").EventInput} EventInput
 * @typedef {{ id: string, status: string, refs: Record<string, string>[] }} OpenJob
 *
 * @typedef {object} PollDeps
 * @property {{ call(id: string, method: string, params?: Record<string, unknown>): Promise<Record<string, any>> }} plugins
 * @property {(pluginId: string) => Record<string, unknown> | undefined} [configFor]
 *   The plugin's settings, `plugins.<plugin id>`.
 * @property {(system: string) => OpenJob[] | Promise<OpenJob[]>} [openJobs]
 *   Non-archived jobs with refs of `system` (PL7).
 * @property {(message: string, error: unknown) => void} [log]
 */

/** PL6: further polls after one that returned `more: true`. */
const MORE_LIMIT = 10;

const ITEM_SCHEMA = "integration#/$defs/pollItem";

/**
 * `sets` as `{name, keys}` pairs. The plugin schema sends a map of name to
 * keys; behaviour `intake.md` writes a list of `{name, keys}`; both are read.
 * @param {unknown} sets
 * @returns {{ name: string, keys: string[] }[]}
 */
function setsOf(sets) {
  if (Array.isArray(sets)) {
    return sets.filter(
      (s) => typeof s?.name === "string" && Array.isArray(s.keys),
    );
  }
  if (sets && typeof sets === "object") {
    return Object.entries(sets)
      .filter(([, keys]) => Array.isArray(keys))
      .map(([name, keys]) => ({ name, keys }));
  }
  return [];
}

/**
 * Applies the complete membership of each reported set to the source's
 * items: `left_set` when an item is in no reported set any more, `returned`
 * when it is back in one. A set not reported keeps its membership.
 * @param {WriteTransaction} tx
 * @param {string} source
 * @param {{ name: string, keys: string[] }[]} sets
 * @param {string} actor
 * @returns {EventInput[]}
 */
function applySets(tx, source, sets, actor) {
  /** @type {EventInput[]} */
  const events = [];
  if (sets.length === 0) return events;
  const prefix = `${source}|`;
  const rows = /** @type {any[]} */ (
    tx.db
      .prepare(
        "SELECT id, key, title, in_set, sets FROM intake_items WHERE source = ? ORDER BY rowid",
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
  return events;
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
      throw new Error(
        `${pluginId} poll failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (res?.ok !== true) {
      throw new Error(
        `${pluginId} poll failed: ${res?.code ?? "invalid"}: ${res?.reason ?? ""}`.trim(),
      );
    }
    if (!Array.isArray(res.items) || typeof res.cursor !== "string") {
      throw new Error(`${pluginId} poll returned no items or cursor`);
    }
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
    const sets = setsOf(res.sets);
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
        events.push(...applySets(tx, source, sets, actor));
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
    return res.more === true;
  }

  return async (run) => {
    for (let n = 0; n <= MORE_LIMIT; n++) {
      if (run.signal?.aborted) return;
      if (!(await once(run))) return;
    }
  };
}
