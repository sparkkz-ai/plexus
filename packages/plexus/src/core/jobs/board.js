// `board.show`: columns of card models, needs-you items, backup and storage
// status (api `commands/jobs.md`, ux `board.md`).

import { buildColumns, buildJobCard, buildRows } from "../cards/index.js";
import { deriveNeedsYou } from "../needs-you/index.js";
import {
  jobStats,
  loadJobs,
  settingsOf,
  timezoneOf,
  updatedOf,
} from "../records/jobs.js";
import { isoWithOffset } from "../time/index.js";

/**
 * @typedef {import("../records/jobs.js").JobsDeps} JobsDeps
 * @typedef {import("../cards/index.js").ActionView} ActionView
 * @typedef {import("../server/handlers.js").Handler} Handler
 *
 * @typedef {object} NeedsYou
 * @property {string} kind
 * @property {string | null} id
 * @property {string} text
 * @property {string | null} command
 */

const DAY_MS = 86_400_000;
const GB = 1e9;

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
export function openActions(deps) {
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
  return async (args, ctx) => {
    // The agent credential gets a lean board: no done cards (their
    // count is `done_count`) and no `rows`, unless `include_done` is true.
    const lean = ctx.caller.credential !== "user";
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
          (args.project === undefined || card.project === args.project) &&
          (args.type === undefined || card.kind === `job:${args.type}`) &&
          (text === undefined ||
            card.title.toLowerCase().includes(text) ||
            card.tile.toLowerCase().includes(text)),
      );

    const doneCount = cards.filter((card) => card.status === "done").length;
    const shown =
      lean && args.include_done !== true
        ? cards.filter((card) => card.status !== "done")
        : cards;

    const lastBackup = metaTime(meta(deps, "last_backup_at"));
    const warnDays = settings.backup?.warn_after_days ?? 7;
    const backup = {
      last: lastBackup === null ? null : isoWithOffset(lastBackup, tz),
      warn: lastBackup === null || now - lastBackup > warnDays * DAY_MS,
      dir: meta(deps, "last_backup_dir") ?? null,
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
      columns: buildColumns(shown, settings.board?.columns ?? []),
      ...(lean ? {} : { rows: buildRows(cards, settings.board?.rows) }),
      done_count: doneCount,
      needs_you: deriveNeedsYou(deps, actions, backup, storage),
      backup,
      storage,
      contributions: (await deps.contributions?.()) ?? [],
    };
  };
}
