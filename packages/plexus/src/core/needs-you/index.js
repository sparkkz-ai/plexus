// Needs-you items (behaviour `needs-you.md`): derived from state on each
// `board.show`; nothing is stored. Also the alert-once rule (D13) the tray
// applies to the items.

import { settingsOf, timezoneOf } from "../jobs/read.js";
import { overdueBoxes, overdueMs, renoticeNote } from "../mail/overdue.js";
import { openQuestions, permissionOf } from "../mail/questions.js";
import { isoWithOffset } from "../render/time.js";
import { FAILURE_NOTICE_AFTER, latestRun } from "../scheduler/streak.js";

/**
 * @typedef {object} NeedsYou
 * @property {string} kind
 * @property {string | null} id
 * @property {string} text
 * @property {string | null} command
 *
 * @typedef {object} OpenAction An action that is `submitted` or `failed`.
 * @property {string} id
 * @property {string} integration
 * @property {string} action
 * @property {string} summary
 * @property {string} state
 * @property {string | null} awaiting
 */

const GB = 1e9;

/** @param {unknown} v */
function oneLine(v) {
  return String(v ?? "")
    .split("\n", 1)[0]
    .trim();
}

/**
 * Plugins that are enabled in the configuration (the selected host or
 * runtime, or an id in `plugins:`) and `failed` or `disabled`.
 * @param {import("../jobs/read.js").JobsDeps} deps
 * @returns {NeedsYou[]}
 */
function pluginItems(deps) {
  const plugins = deps.plugins;
  if (!plugins) return [];
  const config = /** @type {any} */ (deps).plexus?.() ?? {};
  const listed = Array.isArray(config.plugins) ? config.plugins : [];
  const chosen = [`host-${config.host}`, `runtime-${config.runtime}`];
  /** @type {NeedsYou[]} */
  const items = [];
  for (const id of plugins.ids()) {
    if (!listed.includes(id) && !chosen.includes(id)) continue;
    const state = plugins.info(id).state;
    if (state !== "failed" && state !== "disabled") continue;
    items.push({
      kind: "plugin",
      id,
      text: `Plugin ${id} is ${state}.`,
      command: state === "failed" ? "plugin.restart" : "plugin.enable",
    });
  }
  return items;
}

/**
 * Scheduler entries whose latest runs failed `FAILURE_NOTICE_AFTER` times or
 * more in a row. The item clears with the next `ok` run.
 * @param {import("../jobs/read.js").JobsDeps} deps
 * @returns {NeedsYou[]}
 */
function scheduleItems(deps) {
  const tz = timezoneOf(deps);
  /** @type {NeedsYou[]} */
  const items = [];
  const ids = deps.state.db
    .prepare("SELECT id FROM schedules WHERE enabled = 1 ORDER BY id")
    .all();
  for (const { id } of ids) {
    const run = latestRun(deps.state.db, String(id));
    if (!run || run.failures < FAILURE_NOTICE_AFTER) continue;
    const since = isoWithOffset(/** @type {number} */ (run.firstFailedAt), tz);
    const error = run.error ? oneLine(run.error).slice(0, 200) : "no message";
    items.push({
      kind: "schedule",
      id: String(id),
      text: `Schedule ${id} has failed ${run.failures} times in a row since ${since}; last error: ${error}`,
      command: "schedule.run",
    });
  }
  return items;
}

/**
 * The items, ordered by kind as `needs-you.md` lists them, then oldest first.
 * @param {import("../jobs/read.js").JobsDeps} deps
 * @param {OpenAction[]} actions Open actions, oldest first.
 * @param {{ last: string | null, warn: boolean }} backup
 * @param {{ total: number, warn: boolean }} storage
 * @returns {NeedsYou[]}
 */
export function deriveNeedsYou(deps, actions, backup, storage) {
  const db = deps.state.db;
  /** @type {NeedsYou[]} */
  const items = [];
  for (const a of actions) {
    if (a.state === "submitted" && a.awaiting === "user") {
      items.push({
        kind: "approval",
        id: a.id,
        text: `Approve ${a.integration} ${a.action}: ${a.summary}`,
        command: "outbox.approve",
      });
    }
  }
  /** @type {NeedsYou[]} */
  const permissions = [];
  for (const m of openQuestions(db)) {
    const about = permissionOf(m);
    if (about) {
      const s = /** @type {any} */ (
        db.prepare("SELECT name FROM sessions WHERE id = ?").get(about.session)
      );
      permissions.push({
        kind: "permission",
        id: String(m.id),
        text: oneLine(
          `Permission needed: ${s?.name ?? about.session}: ${about.command}`,
        ),
        command: "mail.dismiss",
      });
      continue;
    }
    items.push({
      kind: "question",
      id: String(m.id),
      text: oneLine(m.subject || m.body),
      command: "mail.send",
    });
  }
  items.push(...permissions);
  for (const o of overdueBoxes(
    db,
    deps.clock.nowMs(),
    overdueMs(settingsOf(deps)),
  )) {
    items.push({
      kind: "failed_delivery",
      id: o.box,
      text: `${o.count} unread ${o.count === 1 ? "message is" : "messages are"} overdue in ${o.box}${renoticeNote(o)}.`,
      command: null,
    });
  }
  for (const a of actions) {
    if (a.state === "failed") {
      items.push({
        kind: "failed_send",
        id: a.id,
        text: `${a.integration} ${a.action} failed: ${a.summary}`,
        command: "outbox.retry",
      });
    }
  }
  if (backup.warn) {
    items.push({
      kind: "backup",
      id: null,
      text: backup.last
        ? `The last backup was on ${backup.last.slice(0, 10)}.`
        : "No backup has been made.",
      command: "backup.create",
    });
  }
  if (storage.warn) {
    items.push({
      kind: "storage",
      id: null,
      text: `The data folder holds ${(storage.total / GB).toFixed(1)} GB.`,
      command: "storage.compactHistory",
    });
  }
  items.push(...pluginItems(deps));
  items.push(...scheduleItems(deps));
  for (const p of db
    .prepare(
      "SELECT id, name, reason FROM proposals WHERE state = 'proposed' ORDER BY created_at, id",
    )
    .all()) {
    items.push({
      kind: "proposal",
      id: String(p.id),
      text: `Review proposal ${p.name}: ${p.reason}`,
      command: "config.applyProposal",
    });
  }
  return items;
}

/**
 * What identifies an item for alerts: the kind and the id.
 * @param {NeedsYou} item
 */
export function itemKey(item) {
  return `${item.kind}:${item.id ?? ""}`;
}

/**
 * D13: an OS alert is shown once for each item key each time it appears. An
 * item absent from `items` is forgotten, so it alerts again if it returns.
 * @param {ReadonlySet<string>} shown Keys present at the last refetch.
 * @param {NeedsYou[]} items The items now.
 * @returns {{ fresh: NeedsYou[], shown: Set<string> }}
 */
export function nextAlerts(shown, items) {
  return {
    fresh: items.filter((i) => !shown.has(itemKey(i))),
    shown: new Set(items.map(itemKey)),
  };
}
