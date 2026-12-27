import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { appendEvents } from "../../../src/core/events/index.js";
import {
  CommandError,
  loadRegistry,
} from "../../../src/core/registry/index.js";
import {
  createScheduler,
  staleSchedules,
  TICK_MS,
} from "../../../src/core/scheduler/index.js";
import { createHandlers } from "../../../src/core/server/handlers.js";
import { openStateDb } from "../../../src/core/store/state/index.js";
import {
  createClock,
  createIdGenerator,
  createTempFolders,
} from "../../helpers/index.js";
import { openServerHarness } from "../server/harness.js";

const OPTS = { timeout: 60000 };
const MIN = 60_000;
const UTC_HOURS = {
  days: ["mon", "tue", "wed", "thu", "fri"],
  start: "08:00",
  end: "18:00",
};
const SOURCE = "source:pack/feed";
const POLL = "poll:integration-github";

/** Injected timers: nothing fires until the test says so. */
function fakeTimers() {
  /** @type {{ fn: () => void, ms: number, cancelled: boolean }[]} */
  const list = [];
  return {
    list,
    /** @param {() => void} fn @param {number} ms */
    setTimeout(fn, ms) {
      const t = { fn, ms, cancelled: false };
      list.push(t);
      return t;
    },
    /** @param {any} t */
    clearTimeout(t) {
      if (t) t.cancelled = true;
    },
    /** Fires every live timer of `ms`. @param {number} ms */
    fire(ms) {
      for (const t of list.filter((x) => x.ms === ms && !x.cancelled)) {
        t.cancelled = true;
        t.fn();
      }
    },
  };
}

/** A promise with its resolve and reject. */
function deferred() {
  /** @type {(v?: unknown) => void} */
  let resolve = () => {};
  /** @type {(e: unknown) => void} */
  let reject = () => {};
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * A state database, a write path that runs `rows` and appends its events,
 * and a scheduler over them. Started unless `start: false`.
 * @param {import("node:test").TestContext} t
 * @param {object} o
 * @param {string} o.now
 * @param {any[]} [o.declared]
 * @param {Record<string, any>} [o.jobs]
 * @param {Record<string, any>} [o.settings]
 * @param {any} [o.supervisor]
 * @param {Array<Record<string, any>>} [o.rows] Rows put before start.
 */
async function openRunner(t, o) {
  const { dataDir, cleanup } = await createTempFolders();
  const clock = createClock(o.now);
  const state = openStateDb({
    dbPath: path.join(dataDir, ".plexus", "state.db"),
    clock,
    idGenerator: createIdGenerator({ clock }),
  });
  t.after(async () => {
    try {
      if (!state.closed) await state.close();
    } finally {
      await cleanup();
    }
  });
  for (const row of o.rows ?? []) {
    const cols = Object.keys(row);
    state.db
      .prepare(
        `INSERT INTO schedules (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`,
      )
      .run(...Object.values(row));
  }
  /** @type {any[]} */
  const commands = [];
  const writePath = {
    /** @param {any} cmd */
    async run(cmd) {
      commands.push(cmd);
      return state.writeTransaction(async (tx) => {
        const r = (await cmd.rows?.(tx)) ?? {};
        appendEvents(tx, r.events ?? []);
        return { ok: true, result: r.result, rev: 0 };
      });
    },
  };
  const timers = fakeTimers();
  const runner = createScheduler({
    declared: o.declared ?? [],
    jobs: o.jobs ?? {},
    timers,
  });
  /** @type {{ message: string }[]} */
  const logged = [];
  const ctx = /** @type {any} */ ({
    state,
    writePath,
    clock,
    settings: { timezone: "UTC", working_hours: null, ...o.settings },
    supervisor: o.supervisor,
    log: (/** @type {string} */ message) => logged.push({ message }),
  });
  await runner.start(ctx);
  t.after(async () => {
    await runner.stop();
    await runner.interrupt();
  });
  /** @param {string} id */
  const row = (id) =>
    /** @type {any} */ (
      state.db.prepare("SELECT * FROM schedules WHERE id = ?").get(id)
    );
  const events = () =>
    state.db
      .prepare(
        "SELECT type, actor, data FROM events WHERE type = ? ORDER BY seq",
      )
      .all("schedule.run")
      .map((/** @type {any} */ e) => ({
        ...e,
        data: JSON.parse(String(e.data)),
      }));
  /** Ticks every TICK_MS up to `iso` (inclusive), settling runs each time. */
  const tickUntil = async (/** @type {string} */ iso) => {
    const until = Date.parse(iso);
    while (clock.nowMs() + TICK_MS <= until) {
      clock.advance(TICK_MS);
      runner.tick();
      await runner.drain();
    }
  };
  return {
    state,
    clock,
    timers,
    runner,
    row,
    events,
    tickUntil,
    commands,
    logged,
    ctx,
  };
}

/** A job that counts its calls and ends at once. */
function counter() {
  const starts = /** @type {number[]} */ ([]);
  return {
    starts,
    job: (/** @type {any} */ run) => {
      starts.push(run.startedAt);
    },
  };
}

test(
  "behaviour:SCH-02 a firing while running is skipped with overlap",
  OPTS,
  async (t) => {
    const d = deferred();
    let calls = 0;
    const h = await openRunner(t, {
      now: "2027-03-03T10:00:00Z",
      declared: [
        { id: SOURCE, owner: "pack", interval: "1m", working_hours: false },
      ],
      jobs: {
        [SOURCE]: () => {
          calls += 1;
          return d.promise;
        },
      },
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1);
    assert.notEqual(h.row(SOURCE).running_since, null);
    h.clock.advance(MIN);
    h.runner.tick();
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1, "no second run starts");
    const skipped = h.row(SOURCE);
    assert.equal(skipped.last_exit, "skipped");
    assert.equal(skipped.last_reason, "overlap");
    assert.equal(h.events().length, 0, "a skip records no event");
    d.resolve();
    await h.runner.drain();
    const done = h.row(SOURCE);
    assert.equal(done.last_exit, "ok");
    assert.equal(done.running_since, null);
  },
);

test(
  "behaviour:SCH-04 after a stop from 08:00 to 12:00 an interval entry runs once",
  OPTS,
  async (t) => {
    const c = counter();
    const h = await openRunner(t, {
      now: "2027-03-03T12:00:00Z",
      declared: [
        { id: SOURCE, owner: "pack", interval: "15m", working_hours: true },
      ],
      settings: { working_hours: UTC_HOURS },
      jobs: { [SOURCE]: c.job },
      rows: [
        {
          id: SOURCE,
          owner: "pack",
          kind: "source",
          interval_s: 900,
          working_hours: 1,
          last_started_at: Date.parse("2027-03-03T07:45:00Z"),
          last_exit: "ok",
        },
      ],
    });
    await h.runner.drain();
    await h.tickUntil("2027-03-03T12:14:45Z");
    assert.deepEqual(c.starts, [Date.parse("2027-03-03T12:00:00Z")]);
    await h.tickUntil("2027-03-03T12:15:00Z");
    assert.equal(c.starts.length, 2, "the interval goes on from the 12:00 run");
    const events = h.events();
    assert.equal(events.length, 2);
    assert.deepEqual(events[0].data, {
      entry: SOURCE,
      exit: "ok",
      duration_ms: 0,
    });
    assert.equal(events[0].actor, `schedule:${SOURCE}`);
  },
);

test(
  "behaviour:SCH-05 a cron firing missed while down runs once at start",
  OPTS,
  async (t) => {
    const c = counter();
    const h = await openRunner(t, {
      now: "2027-03-03T10:00:00Z",
      declared: [
        { id: SOURCE, owner: "pack", cron: "0 9 * * *", working_hours: false },
      ],
      jobs: { [SOURCE]: c.job },
      rows: [
        {
          id: SOURCE,
          owner: "pack",
          kind: "source",
          cron: "0 9 * * *",
          last_started_at: Date.parse("2027-03-02T09:00:00Z"),
          last_exit: "ok",
        },
      ],
    });
    await h.runner.drain();
    await h.tickUntil("2027-03-03T11:00:00Z");
    assert.deepEqual(c.starts, [Date.parse("2027-03-03T10:00:00Z")]);
    assert.equal(
      h.row(SOURCE).last_started_at,
      Date.parse("2027-03-03T10:00:00Z"),
    );
  },
);

test(
  "behaviour:SCH-07 a run past its timeout is killed and exits timeout",
  OPTS,
  async (t) => {
    /** @type {import("node:child_process").ChildProcess | null} */
    let child = null;
    const h = await openRunner(t, {
      now: "2027-03-03T10:00:00Z",
      declared: [
        {
          id: SOURCE,
          owner: "pack",
          interval: "1h",
          timeout: "2m",
          working_hours: false,
        },
      ],
      jobs: {
        [SOURCE]: (/** @type {any} */ run) =>
          new Promise((resolve, reject) => {
            const c = spawn(
              process.execPath,
              ["-e", "setInterval(() => {}, 1000)"],
              {
                signal: run.signal,
                stdio: "ignore",
                windowsHide: true,
              },
            );
            child = c;
            c.on("error", reject);
            c.on("exit", resolve);
          }),
      },
    });
    for (let i = 0; i < 50 && !child; i++)
      await new Promise((r) => setImmediate(r));
    assert.ok(child, "the job started its child");
    const c = /** @type {import("node:child_process").ChildProcess} */ (child);
    const exited = new Promise((resolve) => {
      if (c.exitCode !== null || c.signalCode !== null) resolve(undefined);
      else c.once("exit", () => resolve(undefined));
    });
    h.clock.advance(2 * MIN);
    h.timers.fire(2 * MIN);
    await exited;
    assert.ok(c.killed || c.signalCode !== null, "the child is killed");
    await h.runner.drain();
    const row = h.row(SOURCE);
    assert.equal(row.last_exit, "timeout");
    assert.equal(row.running_since, null);
    assert.equal(row.last_duration_ms, 2 * MIN);
    assert.equal(h.events().at(-1)?.data.exit, "timeout");
  },
);

test(
  "behaviour:SCH-08 an entry of a disabled plugin does not run",
  OPTS,
  async (t) => {
    const c = counter();
    const h = await openRunner(t, {
      now: "2027-03-03T10:00:00Z",
      declared: [
        {
          id: POLL,
          owner: "integration-github",
          interval: "15m",
          working_hours: false,
        },
      ],
      jobs: { [POLL]: c.job },
      supervisor: {
        has: (/** @type {string} */ id) => id === "integration-github",
        state: () => ({ state: "disabled" }),
      },
    });
    await h.runner.drain();
    await h.tickUntil("2027-03-03T10:30:00Z");
    assert.equal(c.starts.length, 0);
    assert.equal(h.row(POLL).last_started_at, null);
    assert.equal(h.events().length, 0);
  },
);

test(
  "behaviour:SCH-09 a lock left by a killed server is cleared and recorded interrupted",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    const since = Date.parse("2027-03-03T09:58:00Z");
    await h.db((db) =>
      db
        .prepare(
          "INSERT INTO schedules (id, owner, kind, interval_s, running_since, last_started_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run("core:size-report", "core", "core", 21600, since, since),
    );
    const handle = await h.start({ recovery: { staleSchedules } });
    await handle.close();
    const row = await h.db(
      (db) =>
        /** @type {any} */ (
          db
            .prepare("SELECT * FROM schedules WHERE id = ?")
            .get("core:size-report")
        ),
    );
    assert.equal(row.running_since, null);
    assert.equal(row.last_exit, "failed");
    assert.equal(row.last_reason, "interrupted");
    const events = await h.db((db) =>
      db
        .prepare(
          "SELECT actor, data FROM events WHERE type = 'schedule.run' AND json_extract(data, '$.entry') = 'core:size-report'",
        )
        .all(),
    );
    assert.equal(events.length, 1);
    assert.deepEqual(JSON.parse(String(events[0].data)), {
      entry: "core:size-report",
      exit: "failed",
      reason: "interrupted",
      duration_ms: 4 * MIN,
      failures: 1,
      first_failed_at: since,
    });
  },
);

test(
  "behaviour:SCH-13 a run of failures carries its count and the first ok carries recovered_after",
  OPTS,
  async (t) => {
    let fail = true;
    const h = await openRunner(t, {
      now: "2027-03-03T10:00:00Z",
      declared: [
        { id: SOURCE, owner: "pack", interval: "1h", working_hours: false },
      ],
      jobs: {
        [SOURCE]: () => {
          if (fail) throw new Error("boom");
        },
      },
    });
    await h.runner.drain();
    const first = Date.parse("2027-03-03T10:00:00Z");
    assert.equal(h.events().length, 1, "the start-up tick ran the entry");
    for (let i = 0; i < 4; i += 1) {
      h.clock.advance(MIN);
      h.runner.run({ id: SOURCE });
      await h.runner.drain();
    }
    fail = false;
    h.clock.advance(MIN);
    h.runner.run({ id: SOURCE });
    await h.runner.drain();
    const data = h.events().map((e) => e.data);
    assert.deepEqual(
      data.map((d) => [d.exit, d.failures, d.recovered_after]),
      [
        ["failed", 1, undefined],
        ["failed", 2, undefined],
        ["failed", 3, undefined],
        ["failed", 4, undefined],
        ["failed", 5, undefined],
        ["ok", undefined, 5],
      ],
    );
    assert.ok(data.slice(0, 5).every((d) => d.first_failed_at >= first));
    assert.equal(
      new Set(data.slice(0, 5).map((d) => d.first_failed_at)).size,
      1,
    );
  },
);

test(
  "behaviour:SCH-11 schedule.run on a running entry is refused conflict",
  OPTS,
  async (t) => {
    const d = deferred();
    const h = await openRunner(t, {
      now: "2027-03-03T10:00:00Z",
      declared: [
        { id: SOURCE, owner: "pack", interval: "1h", working_hours: false },
      ],
      jobs: { [SOURCE]: () => d.promise },
    });
    const handlers = createHandlers({
      registry: loadRegistry(),
      supervisor: /** @type {any} */ ({}),
      packages: {},
      scheduler: h.runner,
    });
    await assert.rejects(
      async () =>
        handlers["schedule.run"]({ id: SOURCE }, /** @type {any} */ ({})),
      (err) => err instanceof CommandError && err.code === "conflict",
    );
    d.resolve();
    await h.runner.drain();
  },
);

test(
  "behaviour:SCH-12 schedule.list shows an entry running until its exit is recorded",
  OPTS,
  async (t) => {
    const d = deferred();
    const h = await openRunner(t, {
      now: "2027-03-03T10:00:00Z",
      declared: [
        { id: SOURCE, owner: "pack", interval: "1h", working_hours: false },
      ],
      jobs: { [SOURCE]: () => d.promise },
    });
    const row = () =>
      h.runner.list().schedules.find((/** @type {any} */ s) => s.id === SOURCE);
    assert.equal(row().running, true);
    d.resolve();
    while (row().running) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(row().last_exit, "ok", JSON.stringify(row()));
    await h.runner.drain();
  },
);

test(
  "plan:SC-1b-1 R5 commits as plexus: startup schedules, once",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    const since = Date.parse("2027-03-03T09:58:00Z");
    await h.db((db) =>
      db
        .prepare(
          "INSERT INTO schedules (id, owner, kind, interval_s, running_since) VALUES (?, ?, ?, ?, ?)",
        )
        .run("core:size-report", "core", "core", 21600, since),
    );
    await (await h.start({ recovery: { staleSchedules } })).close();
    const first = await h.subjects();
    assert.equal(
      first.filter((s) => s === "plexus: startup schedules").length,
      1,
    );
    await (await h.start({ recovery: { staleSchedules } })).close();
    const second = await h.subjects();
    assert.equal(
      second.filter((s) => s === "plexus: startup schedules").length,
      1,
      "a start with no stale lock records nothing",
    );
  },
);

test(
  "plan:SC-1b-2 shutdown interrupts a running entry and kills its run",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    /** @type {AbortSignal | null} */
    let signal = null;
    const runner = createScheduler({
      timers: fakeTimers(),
      jobs: {
        "core:backup-check": (/** @type {any} */ run) => {
          signal = run.signal;
          return new Promise(() => {});
        },
      },
    });
    const handle = await h.start({
      scheduler: runner,
      limits: { schedulerMs: 20 },
    });
    for (let i = 0; i < 50 && !signal; i++)
      await new Promise((r) => setImmediate(r));
    assert.ok(signal, "the entry started at running");
    await handle.close();
    assert.equal(
      /** @type {any} */ (signal).aborted,
      true,
      "its run is killed",
    );
    const row = await h.db(
      (db) =>
        /** @type {any} */ (
          db
            .prepare("SELECT * FROM schedules WHERE id = ?")
            .get("core:backup-check")
        ),
    );
    assert.equal(row.running_since, null);
    assert.equal(row.last_exit, "failed");
    assert.equal(row.last_reason, "interrupted");
  },
);

test(
  "plan:SC-1b-3 after stop no entry starts; drain waits for running entries",
  OPTS,
  async (t) => {
    const d = deferred();
    let calls = 0;
    const h = await openRunner(t, {
      now: "2027-03-03T10:00:00Z",
      declared: [
        { id: SOURCE, owner: "pack", interval: "1m", working_hours: false },
      ],
      jobs: {
        [SOURCE]: () => {
          calls += 1;
          return d.promise;
        },
      },
    });
    await new Promise((r) => setImmediate(r));
    await h.runner.stop();
    let drained = false;
    const drain = Promise.resolve(h.runner.drain()).then(() => {
      drained = true;
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(drained, false);
    d.resolve();
    await drain;
    assert.equal(h.row(SOURCE).last_exit, "ok");
    h.clock.advance(5 * MIN);
    h.runner.tick();
    await h.runner.drain();
    assert.equal(calls, 1);
    assert.equal(
      h.timers.list.filter((x) => x.ms === TICK_MS && !x.cancelled).length,
      0,
      "the tick timer is cleared",
    );
  },
);

test(
  "plan:SC-1b-4 schedule.list shows each entry with last run and next run",
  OPTS,
  async (t) => {
    const c = counter();
    const h = await openRunner(t, {
      now: "2027-03-03T10:00:00Z",
      declared: [
        { id: SOURCE, owner: "pack", interval: "15m", working_hours: true },
      ],
      jobs: { [SOURCE]: c.job },
    });
    await h.runner.drain();
    const handlers = createHandlers({
      registry: loadRegistry(),
      supervisor: /** @type {any} */ ({}),
      packages: {},
      scheduler: h.runner,
    });
    const { schedules } = /** @type {any} */ (
      await handlers["schedule.list"]({}, /** @type {any} */ ({}))
    );
    const ids = schedules.map((/** @type {any} */ s) => s.id);
    assert.ok(ids.includes("core:archive"));
    const s = schedules.find((/** @type {any} */ x) => x.id === SOURCE);
    assert.deepEqual(s, {
      id: SOURCE,
      every: "15m",
      cron: null,
      working_hours: true,
      running: false,
      last_run: "2027-03-03T10:00:00+00:00",
      last_exit: "ok",
      last_reason: null,
      last_error: null,
      last_duration_ms: 0,
      next_run: "2027-03-03T10:15:00+00:00",
    });
    const archive = schedules.find(
      (/** @type {any} */ x) => x.id === "core:archive",
    );
    assert.equal(archive.cron, "10 3 * * *");
    assert.equal(archive.every, null);
  },
);

test(
  "plan:SC-1b-5 schedule.run starts a run now, even outside hours",
  OPTS,
  async (t) => {
    const c = counter();
    const h = await openRunner(t, {
      now: "2027-03-03T20:00:00Z",
      declared: [
        { id: SOURCE, owner: "pack", interval: "15m", working_hours: true },
      ],
      settings: { working_hours: UTC_HOURS },
      jobs: { [SOURCE]: c.job },
    });
    await h.runner.drain();
    assert.equal(c.starts.length, 0, "outside hours it does not fire");
    const handlers = createHandlers({
      registry: loadRegistry(),
      supervisor: /** @type {any} */ ({}),
      packages: {},
      scheduler: h.runner,
    });
    const reply = await handlers["schedule.run"](
      { id: SOURCE },
      /** @type {any} */ ({}),
    );
    assert.deepEqual(reply, {
      id: SOURCE,
      started: "2027-03-03T20:00:00+00:00",
    });
    await h.runner.drain();
    assert.equal(c.starts.length, 1);
    await assert.rejects(
      async () =>
        handlers["schedule.run"]({ id: "core:nope" }, /** @type {any} */ ({})),
      (err) => err instanceof CommandError && err.code === "not_found",
    );
  },
);

test(
  "plan:SC-1b-6 a failing job records failed with its error",
  OPTS,
  async (t) => {
    const h = await openRunner(t, {
      now: "2027-03-03T10:00:00Z",
      declared: [
        { id: SOURCE, owner: "pack", interval: "1h", working_hours: false },
      ],
      jobs: {
        [SOURCE]: () => {
          throw new Error("feed down");
        },
      },
    });
    await h.runner.drain();
    const row = h.row(SOURCE);
    assert.equal(row.last_exit, "failed");
    assert.equal(row.last_error, "feed down");
    assert.deepEqual(h.events()[0].data, {
      entry: SOURCE,
      exit: "failed",
      duration_ms: 0,
      error: "feed down",
      failures: 1,
      first_failed_at: Date.parse("2027-03-03T10:00:00Z"),
    });
    assert.equal(h.commands[0].schedule, SOURCE);
  },
);
