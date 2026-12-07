/**
 * Schedule timing (behaviour/scheduler.md; data config.md sections 3 and 4): scheduler
 * entries and their settings, interval and cron timing, working hours and next-due times
 * under an injected clock. Running entries is the runner's job; the planner here only says
 * which entries are due and which firings are skipped outside working hours.
 */

import { nextCronMatch, parseCron } from "./cron.js";
import { isInWorkingHours, nextPeriodStart, resolveTimeZone } from "./zone.js";

export { CronError, nextCronMatch, parseCron } from "./cron.js";
export {
  archiveJob,
  createScheduleCommands,
  createScheduler,
  SCHEDULE_COMMANDS,
  staleSchedules,
} from "./runner.js";
export { isInWorkingHours, nextPeriodStart, resolveTimeZone } from "./zone.js";

/** The scheduler ticks every 15 s (scheduler.md, timing rule 6). */
export const TICK_MS = 15_000;
/** A tick more than this much later than expected is a clock jump. */
export const JUMP_TOLERANCE_MS = 60_000;
export const MIN_INTERVAL = "1m";
export const DEFAULT_TIMEOUT = "10m";
export const DEFAULT_POLL_INTERVAL = "15m";

const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };
const MIN_INTERVAL_MS = 60_000;
const SLUG = "[a-z0-9][a-z0-9-]*";
const ENTRY_ID = new RegExp(
  `^(core:${SLUG}|poll:${SLUG}|source:${SLUG}/${SLUG})$`,
);

/**
 * @typedef {import("./zone.js").WorkingHours} WorkingHours
 *
 * @typedef {Object} EntryDeclaration
 * @property {string} id
 * @property {string} owner
 * @property {string} [interval]
 * @property {string} [cron]
 * @property {boolean} [working_hours]
 * @property {string} [timeout]
 * @property {boolean} [enabled]
 * @property {number} [min_interval_s]
 *
 * @typedef {Object} Entry
 * @property {string} id
 * @property {string} owner
 * @property {string} [interval]
 * @property {string} [cron]
 * @property {boolean} working_hours
 * @property {string} timeout
 * @property {boolean} enabled
 * @property {number} [min_interval_s]
 *
 * @typedef {{ key: string, message: string }} Problem
 */

/**
 * Parses a duration (`<n>s`, `<n>m`, `<n>h`, `<n>d`) to milliseconds.
 *
 * @param {string} text
 * @returns {number}
 */
export function parseDuration(text) {
  const m = /^([1-9][0-9]*)(s|m|h|d)$/.exec(String(text));
  if (!m) throw new RangeError(`not a duration: ${JSON.stringify(text)}`);
  return Number(m[1]) * UNIT_MS[/** @type {keyof UNIT_MS} */ (m[2])];
}

/** Core entries and their default timing (config.md section 4). */
export const CORE_ENTRIES = Object.freeze(
  /** @type {EntryDeclaration[]} */ (
    [
      {
        id: "core:archive",
        owner: "core",
        cron: "10 3 * * *",
        working_hours: false,
      },
      {
        id: "core:retention",
        owner: "core",
        cron: "30 3 * * *",
        working_hours: false,
      },
      {
        id: "core:backup-check",
        owner: "core",
        interval: "6h",
        working_hours: false,
      },
      {
        id: "core:size-report",
        owner: "core",
        interval: "6h",
        working_hours: false,
      },
      {
        id: "core:sessions-reconcile",
        owner: "core",
        interval: "1m",
        working_hours: false,
      },
      {
        id: "core:worktree-sweep",
        owner: "core",
        interval: "15m",
        working_hours: false,
      },
      {
        id: "core:delivery",
        owner: "core",
        interval: "1m",
        working_hours: false,
      },
      {
        id: "core:timers",
        owner: "core",
        interval: "1m",
        working_hours: false,
      },
      {
        id: "core:refs-refresh",
        owner: "core",
        interval: "30m",
        working_hours: true,
      },
    ].map((e) => Object.freeze(e))
  ),
);

/**
 * Whether `id` is a scheduler entry id: `core:<name>`, `poll:<plugin-id>` or
 * `source:<package-id>/<name>`.
 *
 * @param {string} id
 */
export function isEntryId(id) {
  return typeof id === "string" && ENTRY_ID.test(id);
}

/**
 * The `poll:<plugin-id>` entry of an integration, from its capabilities
 * (plugin integration.md: `poll_interval`, `poll_min_interval_s`).
 *
 * @param {string} pluginId
 * @param {{ poll_interval?: string, poll_min_interval_s?: number }} [capabilities]
 * @returns {EntryDeclaration}
 */
export function pollEntry(pluginId, capabilities = {}) {
  /** @type {EntryDeclaration} */
  const entry = {
    id: `poll:${pluginId}`,
    owner: pluginId,
    interval: capabilities.poll_interval ?? DEFAULT_POLL_INTERVAL,
    working_hours: true,
  };
  if (capabilities.poll_min_interval_s !== undefined) {
    entry.min_interval_s = capabilities.poll_min_interval_s;
  }
  return entry;
}

/**
 * The `source:<package-id>/<name>` entry of a manifest `schedules[]` item.
 *
 * @param {string} packageId
 * @param {{ id: string, interval?: string, cron?: string, working_hours?: boolean }} schedule
 * @returns {EntryDeclaration}
 */
export function sourceEntry(packageId, schedule) {
  /** @type {EntryDeclaration} */
  const entry = {
    id: `source:${packageId}/${schedule.id}`,
    owner: packageId,
    working_hours: schedule.working_hours ?? true,
  };
  if (schedule.interval !== undefined) entry.interval = schedule.interval;
  if (schedule.cron !== undefined) entry.cron = schedule.cron;
  return entry;
}

/**
 * Checks an interval or a cron. Returns the field at fault and why, or null.
 *
 * @param {{ interval?: unknown, cron?: unknown }} timing
 * @param {boolean} required
 * @returns {{ field: "" | "interval" | "cron", message: string } | null}
 */
function timingProblem(timing, required) {
  const hasInterval = timing.interval !== undefined;
  const hasCron = timing.cron !== undefined;
  if (hasInterval && hasCron) {
    return { field: "", message: "interval and cron are exclusive" };
  }
  if (required && !hasInterval && !hasCron) {
    return { field: "", message: "needs an interval or a cron" };
  }
  if (hasInterval) {
    let ms;
    try {
      ms = parseDuration(/** @type {string} */ (timing.interval));
    } catch (err) {
      return { field: "interval", message: /** @type {Error} */ (err).message };
    }
    if (ms < MIN_INTERVAL_MS) {
      return { field: "interval", message: `must be at least ${MIN_INTERVAL}` };
    }
  }
  if (hasCron) {
    try {
      parseCron(/** @type {string} */ (timing.cron));
    } catch (err) {
      return { field: "cron", message: /** @type {Error} */ (err).message };
    }
  }
  return null;
}

/**
 * Problems in the `schedules.<entry-id>` settings, keyed as doctor `config` reports them.
 *
 * @param {{ schedules?: Record<string, any> }} settings
 * @returns {Problem[]}
 */
export function scheduleProblems(settings) {
  /** @type {Problem[]} */
  const problems = [];
  for (const [id, override] of Object.entries(settings?.schedules ?? {})) {
    const p = timingProblem(override ?? {}, false);
    if (p) {
      problems.push({
        key: p.field ? `schedules.${id}.${p.field}` : `schedules.${id}`,
        message: p.message,
      });
    }
  }
  return problems;
}

/**
 * The effective scheduler entries: core entries plus the declared plugin and package
 * entries, with `schedules.<entry-id>` overrides applied. An override's `interval` or
 * `cron` replaces the default of either kind. A declaration with a bad id or timing is left
 * out; an override with bad timing keeps the default timing. Both are reported.
 *
 * @param {{ settings: { schedules?: Record<string, any> }, declared?: EntryDeclaration[] }} opts
 * @returns {{ entries: Entry[], problems: Problem[] }}
 */
export function resolveEntries({ settings, declared = [] }) {
  /** @type {Problem[]} */
  const problems = [];
  /** @type {Entry[]} */
  const entries = [];
  const overrides = settings?.schedules ?? {};
  const seen = new Set();
  for (const decl of [...CORE_ENTRIES, ...declared]) {
    if (seen.has(decl.id)) continue;
    seen.add(decl.id);
    if (!isEntryId(decl.id)) {
      problems.push({ key: decl.id, message: "not a scheduler entry id" });
      continue;
    }
    const bad = timingProblem(decl, true);
    if (bad) {
      problems.push({ key: decl.id, message: bad.message });
      continue;
    }
    const override = overrides[decl.id] ?? {};
    const timing = timingProblem(override, false) ? decl : override;
    const useOverride =
      timing === override &&
      (override.interval !== undefined || override.cron !== undefined);
    const source = useOverride ? override : decl;
    /** @type {Entry} */
    const entry = {
      id: decl.id,
      owner: decl.owner,
      working_hours: override.working_hours ?? decl.working_hours ?? false,
      timeout: decl.timeout ?? DEFAULT_TIMEOUT,
      enabled: override.enabled ?? decl.enabled ?? true,
    };
    if (source.interval !== undefined) entry.interval = source.interval;
    if (source.cron !== undefined) entry.cron = source.cron;
    if (decl.min_interval_s !== undefined) {
      entry.min_interval_s = decl.min_interval_s;
    }
    entries.push(entry);
  }
  problems.push(...scheduleProblems(settings));
  return { entries, problems };
}

/**
 * @typedef {Object} Slot
 * @property {Entry} entry
 * @property {number | null} intervalMs
 * @property {import("./cron.js").Cron | null} cron
 * @property {number} minMs
 * @property {number | null} lastStartedAt
 * @property {number | null} lastDueAt
 * @property {number | null} nextDue
 * @property {number | null} skipPeriod Start of the period after the closed period already skipped.
 */

/**
 * @typedef {Object} TickResult
 * @property {boolean} jump
 * @property {Array<{ id: string, at: number }>} due
 * @property {Array<{ id: string, exit: "skipped", reason: "outside_hours", at: number }>} skipped
 */

/**
 * Plans next-due times for enabled entries under an injected clock. Call `tick()` every
 * TICK_MS; each due entry is treated as started at the tick time.
 *
 * @param {{
 *   entries: Entry[],
 *   clock: { nowMs: () => number },
 *   timezone?: string,
 *   workingHours?: WorkingHours | null,
 *   state?: Record<string, { lastStartedAt?: number | null, lastDueAt?: number | null }>,
 * }} opts
 */
export function createPlanner({
  entries,
  clock,
  timezone = "system",
  workingHours = null,
  state = {},
}) {
  const tz = resolveTimeZone(timezone);
  /** @type {Map<string, Slot>} */
  const slots = new Map();
  for (const entry of entries) {
    if (!entry.enabled) continue;
    slots.set(entry.id, {
      entry,
      intervalMs: entry.interval ? parseDuration(entry.interval) : null,
      cron: entry.cron ? parseCron(entry.cron) : null,
      minMs: (entry.min_interval_s ?? 0) * 1000,
      lastStartedAt: state[entry.id]?.lastStartedAt ?? null,
      lastDueAt: state[entry.id]?.lastDueAt ?? null,
      nextDue: null,
      skipPeriod: null,
    });
  }

  /** @type {number | null} */
  let lastTick = null;

  /** @param {Slot} slot @param {number} now */
  const inHours = (slot, now) =>
    !slot.entry.working_hours || isInWorkingHours(now, workingHours, tz);

  /** @param {Slot} slot @param {number | null} due */
  const withMin = (slot, due) =>
    due !== null && slot.lastStartedAt !== null
      ? Math.max(due, slot.lastStartedAt + slot.minMs)
      : due;

  /**
   * Start-up and clock jumps (timing rules 5 and 6): a missed firing runs once, at once
   * inside working hours, else at the next period start.
   *
   * @param {Slot} slot
   * @param {number} now
   */
  function recompute(slot, now) {
    // History later than now (a backward jump, or persisted state ahead of the clock)
    // would push next-due times into the future by up to the jump.
    if (slot.lastStartedAt !== null && slot.lastStartedAt > now)
      slot.lastStartedAt = now;
    if (slot.lastDueAt !== null && slot.lastDueAt > now) slot.lastDueAt = now;
    /** @type {number | null} */
    let due;
    if (slot.intervalMs !== null) {
      due =
        slot.lastStartedAt !== null
          ? slot.lastStartedAt + slot.intervalMs
          : now;
    } else {
      const prev = slot.lastDueAt ?? slot.lastStartedAt;
      due = nextCronMatch(
        /** @type {import("./cron.js").Cron} */ (slot.cron),
        prev ?? now - 1,
        tz,
      );
    }
    if (due !== null && due <= now) {
      due = inHours(slot, now)
        ? now
        : nextPeriodStart(now, workingHours ?? null, tz);
    }
    slot.nextDue = withMin(slot, due);
  }

  /** @param {Slot} slot @param {number} after */
  const nextCron = (slot, after) =>
    nextCronMatch(
      /** @type {import("./cron.js").Cron} */ (slot.cron),
      after,
      tz,
    );

  for (const slot of slots.values()) recompute(slot, clock.nowMs());

  return {
    /** @returns {TickResult} */
    tick() {
      const now = clock.nowMs();
      const jump =
        lastTick !== null &&
        (now < lastTick || now - lastTick > TICK_MS + JUMP_TOLERANCE_MS);
      lastTick = now;
      if (jump) for (const slot of slots.values()) recompute(slot, now);

      /** @type {TickResult} */
      const result = { jump, due: [], skipped: [] };
      for (const [id, slot] of slots) {
        if (slot.nextDue === null || slot.nextDue > now) continue;
        const dueAt = slot.nextDue;
        if (inHours(slot, now)) {
          result.due.push({ id, at: now });
          slot.lastStartedAt = now;
          if (slot.intervalMs !== null) {
            slot.nextDue = withMin(slot, now + slot.intervalMs);
          } else {
            slot.lastDueAt = dueAt;
            slot.nextDue = withMin(slot, nextCron(slot, Math.max(dueAt, now)));
          }
          continue;
        }
        const period = nextPeriodStart(now, workingHours ?? null, tz);
        if (slot.skipPeriod !== period) {
          slot.skipPeriod = period;
          result.skipped.push({
            id,
            exit: "skipped",
            reason: "outside_hours",
            at: now,
          });
        }
        slot.nextDue =
          slot.intervalMs !== null
            ? withMin(slot, period)
            : withMin(slot, nextCron(slot, Math.max(dueAt, now)));
      }
      return result;
    },

    /**
     * Next due time of an entry, or null when it is disabled or unknown.
     *
     * @param {string} id
     * @returns {number | null}
     */
    nextDue(id) {
      return slots.get(id)?.nextDue ?? null;
    },

    /**
     * Records a run started outside `tick()`, such as `schedule.run`.
     *
     * @param {string} id
     * @param {number} startedAt
     */
    recordStart(id, startedAt) {
      const slot = slots.get(id);
      if (!slot) return;
      slot.lastStartedAt = startedAt;
      if (slot.intervalMs !== null) {
        slot.nextDue = withMin(slot, startedAt + slot.intervalMs);
      }
    },
  };
}
