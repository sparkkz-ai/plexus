/**
 * The scheduler runner (behaviour/scheduler.md): ticks the planner, runs due entries with
 * no overlap and a timeout, skips entries of a plugin that is not `ready`, records each run
 * on the entry's `schedules` row and as a `schedule.run` event, and backs `schedule.list`,
 * `schedule.run`, the server's shutdown step 4 and recovery step R5 (behaviour/server.md).
 */

import { runArchive } from "../jobs/index.js";
import { CommandError } from "../registry/errors.js";
import { isoWithOffset } from "../render/time.js";
import {
  createPlanner,
  parseDuration,
  resolveEntries,
  TICK_MS,
} from "./index.js";
import { FAILING_EXITS, latestRun } from "./streak.js";

/**
 * @typedef {import("./index.js").Entry} Entry
 * @typedef {import("./index.js").EntryDeclaration} EntryDeclaration
 * @typedef {import("../server/index.js").HookContext} HookContext
 *
 * @typedef {object} JobRun What a job receives.
 * @property {Entry} entry
 * @property {AbortSignal} signal Aborted on timeout or shutdown: the job
 *   kills any child process it started.
 * @property {number} startedAt
 * @property {HookContext["writePath"]} writePath
 * @property {HookContext} ctx
 *
 * @typedef {(run: JobRun) => unknown} Job Resolves: exit `ok`; throws: `failed`.
 *
 * @typedef {object} Run
 * @property {Entry} entry
 * @property {number} startedAt
 * @property {AbortController} controller
 * @property {any} timer
 * @property {boolean} done
 * @property {Promise<void>} ended Resolves once the run has ended, whether or not
 *   its job has returned.
 * @property {() => void} end
 *
 * @typedef {{ setTimeout(fn: () => void, ms: number): any, clearTimeout(handle: any): void }} Timers
 */

/** @param {string} id */
const kindOf = (id) =>
  /** @type {"core" | "poll" | "source"} */ (id.split(":")[0]);

/** @param {unknown} err */
const errorText = (err) =>
  err instanceof Error ? err.message : String(err ?? "error");

/**
 * Records the end of a run on its row and as a `schedule.run` event. A failed
 * or timed-out run carries `failures` (the streak, this run included) and
 * `first_failed_at`; the first `ok` after a streak carries `recovered_after`.
 * @param {HookContext["writePath"]} writePath
 * @param {{ id: string, startedAt: number, exit: string, reason?: string | null, error?: string | null, command?: string, detail?: string }} r
 */
function recordEnd(writePath, r) {
  const actor = `schedule:${r.id}`;
  return writePath.run({
    command: r.command ?? "schedule.run",
    ...(r.command === "startup" ? {} : { schedule: r.id }),
    actor: r.command === "startup" ? "server" : actor,
    detail: r.detail ?? r.exit,
    rows(tx) {
      const now = tx.nowMs;
      const duration = Math.max(0, now - r.startedAt);
      tx.db
        .prepare(
          `UPDATE schedules SET running_since = NULL, last_ended_at = ?, last_exit = ?,
             last_reason = ?, last_duration_ms = ?, last_error = ? WHERE id = ?`,
        )
        .run(now, r.exit, r.reason ?? null, duration, r.error ?? null, r.id);
      /** @type {Record<string, unknown>} */
      const data = { entry: r.id, exit: r.exit, duration_ms: duration };
      const prev = latestRun(tx.db, r.id);
      if (FAILING_EXITS.has(r.exit)) {
        data.failures = (prev?.failures ?? 0) + 1;
        data.first_failed_at = prev?.firstFailedAt ?? r.startedAt;
      } else if (r.exit === "ok" && prev?.failures) {
        data.recovered_after = prev.failures;
      }
      if (r.reason) data.reason = r.reason;
      if (r.error) data.error = r.error;
      return { events: [{ type: "schedule.run", actor, data }] };
    },
  });
}

/**
 * Recovery step R5: each entry with `running_since` set is cleared and recorded `failed`
 * with reason `interrupted`, in one `plexus: startup schedules` command per entry.
 * @param {HookContext} ctx
 */
export async function staleSchedules(ctx) {
  const rows = /** @type {Array<{ id: string, running_since: number }>} */ (
    ctx.state.db
      .prepare(
        "SELECT id, running_since FROM schedules WHERE running_since IS NOT NULL ORDER BY id",
      )
      .all()
  );
  for (const row of rows) {
    await recordEnd(ctx.writePath, {
      id: row.id,
      startedAt: row.running_since,
      exit: "failed",
      reason: "interrupted",
      command: "startup",
      detail: "schedules",
    });
  }
}

/**
 * The scheduler. Pass it as the server's `options.scheduler` and as `createHandlers`'
 * `scheduler`. Entries without a job are listed but never fired by the tick; `schedule.run`
 * of one records an `ok` run.
 *
 * @param {object} [options]
 * @param {Record<string, Job>} [options.jobs] By entry id; `core:archive` is typically
 *   `archiveJob(jobsDeps)`.
 * @param {EntryDeclaration[] | ((ctx: HookContext) => EntryDeclaration[])} [options.declared]
 *   Plugin and package entries.
 * @param {Timers} [options.timers]
 * @param {() => boolean} [options.paused] While true, ticks start nothing; due
 *   entries run at the first tick after (history compaction, storage.md).
 */
export function createScheduler(options = {}) {
  const jobs = options.jobs ?? {};
  const timers = options.timers ?? {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h),
  };
  /** @type {HookContext | null} */
  let ctx = null;
  /** @type {Entry[]} */
  let entries = [];
  /** @type {ReturnType<typeof createPlanner> | null} */
  let planner = null;
  let timezone = "system";
  let stopped = false;
  /** @type {any} */
  let tickTimer = null;
  /** @type {Map<string, Run>} */
  const running = new Map();
  /** @type {Set<Promise<void>>} */
  const pending = new Set();

  /** @param {Promise<unknown>} p */
  function track(p) {
    const done = p.then(
      () => {},
      (err) => ctx?.log(`scheduler: ${errorText(err)}`, err),
    );
    pending.add(done);
    void done.finally(() => pending.delete(done));
    return done;
  }

  /** @param {Entry} entry */
  function ownerReady(entry) {
    const sup = /** @type {any} */ (ctx?.supervisor);
    if (entry.owner === "core" || !sup?.has?.(entry.owner)) return true;
    return sup.state(entry.owner).state === "ready";
  }

  /**
   * @param {string} id
   * @param {Record<string, import("node:sqlite").SQLInputValue>} fields
   */
  function updateRow(id, fields) {
    const c = /** @type {HookContext} */ (ctx);
    const cols = Object.keys(fields);
    return c.state.writeTransaction((tx) => {
      tx.db
        .prepare(
          `UPDATE schedules SET ${cols.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`,
        )
        .run(...Object.values(fields), id);
    });
  }

  /** @param {string} id */
  const nextDue = (id) => planner?.nextDue(id) ?? null;

  /**
   * @param {Run} run
   * @param {string} exit
   * @param {{ reason?: string, error?: string }} [extra]
   */
  function finish(run, exit, extra = {}) {
    if (run.done) return Promise.resolve();
    run.done = true;
    timers.clearTimeout(run.timer);
    const c = /** @type {HookContext} */ (ctx);
    // The entry leaves `running` only once its exit is on the row, so
    // `schedule.list` never shows an idle entry carrying the previous run's exit.
    const recorded = recordEnd(c.writePath, {
      id: run.entry.id,
      startedAt: run.startedAt,
      exit,
      ...extra,
    }).finally(() => {
      if (running.get(run.entry.id) === run) running.delete(run.entry.id);
      run.end();
    });
    return track(recorded);
  }

  /**
   * @param {Entry} entry
   * @param {number} now
   */
  function startRun(entry, now) {
    const c = /** @type {HookContext} */ (ctx);
    const controller = new AbortController();
    /** @type {() => void} */
    let end = () => {};
    /** @type {Run} */
    const run = {
      entry,
      startedAt: now,
      controller,
      timer: null,
      done: false,
      ended: new Promise((resolve) => {
        end = () => resolve(undefined);
      }),
      end: () => end(),
    };
    running.set(entry.id, run);
    run.timer = timers.setTimeout(() => {
      controller.abort(new Error("timeout"));
      void finish(run, "timeout", {
        error: `timed out after ${entry.timeout}`,
      });
    }, parseDuration(entry.timeout));
    const job = jobs[entry.id];
    void updateRow(entry.id, {
      running_since: now,
      last_started_at: now,
      next_due_at: nextDue(entry.id),
    })
      .then(() =>
        job?.({
          entry,
          signal: controller.signal,
          startedAt: now,
          writePath: c.writePath,
          ctx: c,
        }),
      )
      .then(
        () => finish(run, "ok"),
        (err) => finish(run, "failed", { error: errorText(err) }),
      );
    return run;
  }

  /**
   * @param {string} id
   * @param {string} reason
   */
  function recordSkip(id, reason) {
    track(
      updateRow(id, {
        last_exit: "skipped",
        last_reason: reason,
        last_error: null,
        next_due_at: nextDue(id),
      }),
    );
  }

  function tick() {
    if (stopped || !planner || !ctx || options.paused?.()) return;
    const now = ctx.clock.nowMs();
    const result = planner.tick();
    for (const s of result.skipped) recordSkip(s.id, s.reason);
    for (const due of result.due) {
      const entry = entries.find((e) => e.id === due.id);
      if (!entry || !jobs[entry.id] || !ownerReady(entry)) continue;
      if (running.has(entry.id)) recordSkip(entry.id, "overlap");
      else startRun(entry, now);
    }
  }

  function loop() {
    tickTimer = timers.setTimeout(() => {
      tickTimer = null;
      if (stopped) return;
      try {
        tick();
      } catch (err) {
        ctx?.log(`scheduler tick failed: ${errorText(err)}`, err);
      }
      loop();
    }, TICK_MS);
  }

  /** @param {number | null} ms */
  const iso = (ms) => (ms === null ? null : isoWithOffset(ms, timezone));

  return {
    /**
     * At `running`: resolves entries, writes their rows, plans, then ticks now and every
     * 15 s.
     * @param {HookContext} context
     */
    async start(context) {
      ctx = context;
      stopped = false;
      const settings = context.settings ?? {};
      timezone = settings.timezone ?? "system";
      const declared =
        typeof options.declared === "function"
          ? options.declared(context)
          : (options.declared ?? []);
      const resolved = resolveEntries({ settings, declared });
      entries = resolved.entries;
      for (const p of resolved.problems) {
        context.log(`scheduler entry ${p.key}: ${p.message}`, null);
      }
      /** @type {Record<string, { lastStartedAt: number | null }>} */
      const state = {};
      await context.state.writeTransaction((tx) => {
        const upsert = tx.db.prepare(
          `INSERT INTO schedules (id, owner, kind, interval_s, cron, working_hours, enabled)
             VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET owner = excluded.owner, kind = excluded.kind,
             interval_s = excluded.interval_s, cron = excluded.cron,
             working_hours = excluded.working_hours, enabled = excluded.enabled`,
        );
        const read = tx.db.prepare(
          "SELECT last_started_at FROM schedules WHERE id = ?",
        );
        for (const e of entries) {
          upsert.run(
            e.id,
            e.owner,
            kindOf(e.id),
            e.interval ? parseDuration(e.interval) / 1000 : null,
            e.cron ?? null,
            e.working_hours ? 1 : 0,
            e.enabled ? 1 : 0,
          );
          const row = /** @type {any} */ (read.get(e.id));
          state[e.id] = { lastStartedAt: row?.last_started_at ?? null };
        }
      });
      planner = createPlanner({
        entries,
        clock: context.clock,
        timezone,
        workingHours: settings.working_hours ?? null,
        state,
      });
      await context.state.writeTransaction((tx) => {
        const set = tx.db.prepare(
          "UPDATE schedules SET next_due_at = ? WHERE id = ?",
        );
        for (const e of entries) set.run(nextDue(e.id), e.id);
      });
      tick();
      if (!stopped) loop();
    },

    tick,

    /** Shutdown step 2: start no more entries. */
    stop() {
      stopped = true;
      if (tickTimer !== null) timers.clearTimeout(tickTimer);
      tickTimer = null;
    },

    /** Resolves when running entries have ended and been recorded. */
    async drain() {
      while (running.size > 0 || pending.size > 0) {
        await Promise.all([
          ...[...running.values()].map((r) => r.ended),
          ...pending,
        ]);
      }
    },

    /**
     * Shutdown step 4, after `drain` or its limit: records entries still running `failed`
     * with reason `interrupted` and aborts their runs.
     */
    async interrupt() {
      const left = [...running.values()];
      for (const run of left) run.controller.abort(new Error("interrupted"));
      await Promise.all(
        left.map((run) => finish(run, "failed", { reason: "interrupted" })),
      );
    },

    /** `schedule.list`. */
    list() {
      if (!ctx) return { schedules: [] };
      const read = ctx.state.db.prepare("SELECT * FROM schedules WHERE id = ?");
      return {
        schedules: entries.map((e) => {
          const row = /** @type {any} */ (read.get(e.id) ?? {});
          return {
            id: e.id,
            every: e.interval ?? null,
            cron: e.cron ?? null,
            working_hours: e.working_hours,
            running: running.has(e.id),
            last_run: iso(row.last_started_at ?? null),
            last_exit: row.last_exit ?? null,
            last_reason: row.last_reason ?? null,
            last_error: row.last_error ?? null,
            last_duration_ms: row.last_duration_ms ?? null,
            next_run: iso(nextDue(e.id)),
          };
        }),
      };
    },

    /**
     * `schedule.run {id}`: starts a run now, outside working hours if need be.
     * @param {{ id: string }} args
     */
    run({ id }) {
      const entry = entries.find((e) => e.id === id);
      if (!ctx || !entry) {
        throw new CommandError("not_found", `No scheduler entry ${id}.`);
      }
      if (running.has(id)) {
        throw new CommandError("conflict", `Scheduler entry ${id} is running.`);
      }
      if (stopped) {
        throw new CommandError("unavailable", "The server is stopping.");
      }
      const now = ctx.clock.nowMs();
      planner?.recordStart(id, now);
      startRun(entry, now);
      return { id, started: /** @type {string} */ (iso(now)) };
    },
  };
}

/** The commands the scheduler answers. */
export const SCHEDULE_COMMANDS = Object.freeze([
  "schedule.list",
  "schedule.run",
]);

/**
 * The `schedule.*` handlers over a scheduler.
 * @param {{ list(): unknown, run(args: { id: string }): unknown }} scheduler
 */
export function createScheduleCommands(scheduler) {
  return {
    "schedule.list": () => scheduler.list(),
    "schedule.run": (/** @type {{ id: string }} */ args) => scheduler.run(args),
  };
}

/**
 * The `core:archive` job over RG-5b's `runArchive`.
 * @param {import("../jobs/index.js").JobsDeps} jobsDeps
 * @returns {Job}
 */
export function archiveJob(jobsDeps) {
  return async (run) => {
    await runArchive(jobsDeps, run.writePath);
  };
}
