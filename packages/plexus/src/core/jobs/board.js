// `board.show`: columns of card models, needs-you items, backup and storage
// status (api `commands/jobs.md`, ux `board.md`).

import { buildColumns, buildJobCard } from "../cards/index.js";
import { overdueBoxes, overdueMs } from "../mail/overdue.js";
import { isoWithOffset } from "../render/time.js";
import {
  jobStats,
  loadJobs,
  settingsOf,
  timezoneOf,
  updatedOf,
} from "./read.js";

/**
 * @typedef {import("./read.js").JobsDeps} JobsDeps
 * @typedef {import("../cards/index.js").ActionView} ActionView
 * @typedef {import("../registry/handlers.js").Handler} Handler
 *
 * @typedef {object} NeedsYou
 * @property {string} kind
 * @property {string | null} id
 * @property {string} text
 * @property {string | null} command
 */

const DAY_MS = 86_400_000;
const GB = 1e9;

/** @param {unknown} v */
function oneLine(v) {
  return String(v ?? "")
    .split("\n", 1)[0]
    .trim();
}

/**
 * A `meta` time: epoch milliseconds or an ISO 8601 string.
 * @param {string | undefined} value
 * @returns {number | null}
 */
function metaTime(value) {
  if (value === undefined) return null;
  const ms = /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Open actions as registry `Action` views (the fields card models use).
 * @param {JobsDeps} deps
 * @returns {ActionView[]}
 */
function openActions(deps) {
  const tz = timezoneOf(deps);
  return deps.state.db
    .prepare(
      "SELECT id, job, integration, action, summary, state, awaiting, created_at, updated_at FROM actions WHERE state IN ('submitted', 'failed') ORDER BY created_at, id",
    )
    .all()
    .map((/** @type {any} */ r) => ({
      id: r.id,
      job: r.job,
      integration: r.integration,
      action: r.action,
      summary: r.summary,
      state: r.state,
      awaiting: r.awaiting,
      created: isoWithOffset(r.created_at, tz),
      updated: isoWithOffset(r.updated_at, tz),
    }));
}

/**
 * Needs-you items derived from state on each call. `plugin` comes from the
 * plugin lane and is not derived yet.
 * @param {JobsDeps} deps
 * @param {ReturnType<typeof openActions>} actions
 * @param {{ last: string | null, warn: boolean }} backup
 * @param {{ total: number, warn: boolean }} storage
 * @returns {NeedsYou[]}
 */
function needsYou(deps, actions, backup, storage) {
  const db = deps.state.db;
  /** @type {NeedsYou[]} */
  const items = [];
  for (const a of actions) {
    if (a.state === "submitted" && a.awaiting === "user") {
      items.push({
        kind: "approval",
        id: a.id,
        text: `${a.integration} ${a.action}: ${a.summary}`,
        command: "outbox.approve",
      });
    }
  }
  const acked = /** @type {any} */ (
    db.prepare("SELECT acked_seq FROM acks WHERE mailbox = 'user'").get()
  );
  for (const m of db
    .prepare(
      "SELECT id, subject, body FROM messages WHERE mailbox = 'user' AND seq > ? ORDER BY seq",
    )
    .all(Number(acked?.acked_seq ?? 0))) {
    items.push({
      kind: "question",
      id: String(m.id),
      text: oneLine(m.subject || m.body),
      command: "mail.ack",
    });
  }
  for (const o of overdueBoxes(
    db,
    deps.clock.nowMs(),
    overdueMs(settingsOf(deps)),
  )) {
    items.push({
      kind: "failed_delivery",
      id: o.box,
      text: `${o.count} overdue unread messages in ${o.box}`,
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
      command: "storage.report",
    });
  }
  for (const p of db
    .prepare(
      "SELECT id, name, reason FROM proposals WHERE state = 'proposed' ORDER BY created_at, id",
    )
    .all()) {
    items.push({
      kind: "proposal",
      id: String(p.id),
      text: `proposal ${p.name}: ${p.reason}`,
      command: "config.applyProposal",
    });
  }
  return items;
}

/**
 * @param {JobsDeps} deps
 * @param {string} key
 * @returns {string | undefined}
 */
function meta(deps, key) {
  const row = /** @type {any} */ (
    deps.state.db.prepare("SELECT value FROM meta WHERE key = ?").get(key)
  );
  return row ? String(row.value) : undefined;
}

/**
 * @param {JobsDeps & { contributions?: () => Promise<Record<string, any>[]> }} deps
 *   `contributions` lists the installed packages' dashboard contributions
 *   (SCR-091); none when absent.
 * @returns {Handler}
 */
export function boardShow(deps) {
  return async (args) => {
    const settings = settingsOf(deps);
    const tz = timezoneOf(deps);
    const now = deps.clock.nowMs();
    const actions = openActions(deps);
    const { pending, lastEvent } = jobStats(deps);
    const text = args.text?.toLowerCase();
    const cards = (await loadJobs(deps))
      .map((job) =>
        buildJobCard(
          {
            id: job.id,
            document: job.doc,
            rev: job.rev,
            updated: updatedOf(deps, job, lastEvent.get(job.id)),
            pending: pending.get(job.id) ?? 0,
          },
          { actions },
        ),
      )
      .filter(
        (card) =>
          (args.label === undefined || card.labels.includes(args.label)) &&
          (args.type === undefined || card.kind === `job:${args.type}`) &&
          (text === undefined ||
            card.title.toLowerCase().includes(text) ||
            card.tile.toLowerCase().includes(text)),
      );

    const lastBackup = metaTime(meta(deps, "last_backup_at"));
    const warnDays = settings.backup?.warn_after_days ?? 7;
    const backup = {
      last: lastBackup === null ? null : isoWithOffset(lastBackup, tz),
      warn: lastBackup === null || now - lastBackup > warnDays * DAY_MS,
    };
    let total = 0;
    try {
      total = Number(JSON.parse(meta(deps, "last_size_report") ?? "{}").total);
    } catch {
      total = 0;
    }
    if (!Number.isFinite(total)) total = 0;
    const storage = {
      total,
      warn: total > (settings.storage?.warn_size_gb ?? 2) * GB,
    };

    return {
      rev: deps.state.storeRev(),
      columns: buildColumns(cards, settings.board?.columns ?? []),
      needs_you: needsYou(deps, actions, backup, storage),
      backup,
      storage,
      contributions: (await deps.contributions?.()) ?? [],
    };
  };
}
