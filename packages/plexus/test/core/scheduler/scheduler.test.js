import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { ConfigError, loadSettings } from "../../../src/core/config/index.js";
import {
  CORE_ENTRIES,
  createPlanner,
  DEFAULT_TIMEOUT,
  isEntryId,
  isInWorkingHours,
  nextPeriodStart,
  pollEntry,
  resolveEntries,
  resolveTimeZone,
  scheduleProblems,
  sourceEntry,
  TICK_MS,
} from "../../../src/core/scheduler/index.js";
import { parseDuration } from "../../../src/core/time/index.js";
import { createClock, createTempFolders } from "../../helpers/index.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const UTC = "UTC";
const WEEKDAYS = {
  days: ["mon", "tue", "wed", "thu", "fri"],
  start: "09:00",
  end: "18:00",
};

/**
 * Ticks the planner every TICK_MS until `untilIso` (inclusive) and collects what it reports.
 *
 * @param {ReturnType<typeof createPlanner>} planner
 * @param {ReturnType<typeof createClock>} clock
 * @param {string} untilIso
 */
function tickUntil(planner, clock, untilIso) {
  const until = Date.parse(untilIso);
  /** @type {Array<{ id: string, at: string }>} */
  const due = [];
  /** @type {Array<{ id: string, reason: string, at: string }>} */
  const skipped = [];
  let jumps = 0;
  while (clock.nowMs() <= until) {
    const r = planner.tick();
    if (r.jump) jumps++;
    for (const d of r.due)
      due.push({ id: d.id, at: new Date(d.at).toISOString() });
    for (const s of r.skipped)
      skipped.push({
        id: s.id,
        reason: s.reason,
        at: new Date(s.at).toISOString(),
      });
    clock.advance(TICK_MS);
  }
  return { due, skipped, jumps };
}

/** @param {string} iso */
const ms = (iso) => Date.parse(iso);

// --- Acceptance scenarios (timing parts) ---

test("behaviour:SCH-01 interval 15m: run started 10:00, next run starts 10:15 whatever its duration", () => {
  const clock = createClock("2026-01-05T09:59:45Z");
  const entries = resolveEntries({
    settings: { schedules: {} },
    declared: [
      { id: "poll:integration-x", owner: "integration-x", interval: "15m" },
    ],
  }).entries.filter((e) => e.id === "poll:integration-x");
  const planner = createPlanner({
    entries,
    clock,
    timezone: UTC,
    workingHours: null,
    state: {
      "poll:integration-x": { lastStartedAt: ms("2026-01-05T09:45:00Z") },
    },
  });
  const r = tickUntil(planner, clock, "2026-01-05T10:30:00Z");
  assert.deepEqual(
    r.due.map((d) => d.at),
    [
      "2026-01-05T10:00:00.000Z",
      "2026-01-05T10:15:00.000Z",
      "2026-01-05T10:30:00.000Z",
    ],
  );
  assert.equal(
    planner.nextDue("poll:integration-x"),
    ms("2026-01-05T10:45:00Z"),
  );
});

test("behaviour:SCH-03 working_hours: a 19:00 firing on a working day does not run; one outside_hours skip for the evening", () => {
  const clock = createClock("2026-01-05T18:50:00Z"); // Monday
  const { entries } = resolveEntries({
    settings: { schedules: {} },
    declared: [pollEntry("integration-github")],
  });
  const planner = createPlanner({
    entries: entries.filter((e) => e.id === "poll:integration-github"),
    clock,
    timezone: UTC,
    workingHours: WEEKDAYS,
    state: {
      "poll:integration-github": { lastStartedAt: ms("2026-01-05T18:45:00Z") },
    },
  });
  assert.equal(
    planner.nextDue("poll:integration-github"),
    ms("2026-01-05T19:00:00Z"),
  );
  const evening = tickUntil(planner, clock, "2026-01-06T08:59:45Z");
  assert.deepEqual(evening.due, []);
  assert.deepEqual(evening.skipped, [
    {
      id: "poll:integration-github",
      reason: "outside_hours",
      at: "2026-01-05T19:00:00.000Z",
    },
  ]);
  const morning = tickUntil(planner, clock, "2026-01-06T09:00:00Z");
  assert.deepEqual(morning.due, [
    { id: "poll:integration-github", at: "2026-01-06T09:00:00.000Z" },
  ]);
  assert.deepEqual(morning.skipped, []);
});

test("behaviour:SCH-06 a clock jump of 3 hours recomputes next-due times and each entry runs at most once", () => {
  const clock = createClock("2026-01-05T10:00:00Z");
  const { entries } = resolveEntries({
    settings: { schedules: {} },
    declared: [
      { id: "poll:a", owner: "a", interval: "15m" },
      { id: "source:pkg/digest", owner: "pkg", cron: "*/30 * * * *" },
    ],
  });
  const ids = ["poll:a", "source:pkg/digest"];
  const planner = createPlanner({
    entries: entries.filter((e) => ids.includes(e.id)),
    clock,
    timezone: UTC,
    workingHours: null,
    state: {
      "poll:a": { lastStartedAt: ms("2026-01-05T10:00:00Z") },
      "source:pkg/digest": { lastStartedAt: ms("2026-01-05T10:00:00Z") },
    },
  });
  tickUntil(planner, clock, "2026-01-05T10:05:00Z");
  clock.advance(3 * HOUR);
  const jumped = planner.tick();
  assert.equal(jumped.jump, true);
  assert.deepEqual(jumped.due.map((d) => d.id).sort(), ids);
  const now = clock.nowMs();
  assert.equal(planner.nextDue("poll:a"), now + 15 * MIN);
  assert.equal(
    planner.nextDue("source:pkg/digest"),
    ms("2026-01-05T13:30:00Z"),
  );
  clock.advance(TICK_MS);
  const after = tickUntil(planner, clock, "2026-01-05T13:20:00Z");
  assert.deepEqual(after.due, []);
  assert.equal(after.jumps, 0);
});

test("behaviour:SCH-10 an override with both interval and cron is invalid and the key is reported", async (t) => {
  const settings = {
    schedules: { "core:archive": { interval: "1h", cron: "0 3 * * *" } },
  };
  const { problems } = resolveEntries({ settings, declared: [] });
  assert.deepEqual(
    problems.map((p) => p.key),
    ["schedules.core:archive"],
  );
  assert.deepEqual(
    scheduleProblems(settings).map((p) => p.key),
    ["schedules.core:archive"],
  );

  const folders = await createTempFolders(t);
  await fs.mkdir(path.join(folders.configDir, "config"), { recursive: true });
  await fs.writeFile(
    path.join(folders.configDir, "config", "settings.yaml"),
    'schedules:\n  "core:archive":\n    interval: 1h\n    cron: "0 3 * * *"\n',
  );
  await assert.rejects(
    loadSettings({ configDir: folders.configDir, env: {} }),
    (err) => err instanceof ConfigError && err.key === "schedules.core:archive",
  );
});

// --- Entries, settings and defaults (config.md section 4) ---

test("plan:SC-1a-1 durations parse to milliseconds; malformed durations are refused", () => {
  assert.equal(parseDuration("30s"), 30_000);
  assert.equal(parseDuration("1m"), MIN);
  assert.equal(parseDuration("15m"), 15 * MIN);
  assert.equal(parseDuration("6h"), 6 * HOUR);
  assert.equal(parseDuration("1d"), 24 * HOUR);
  for (const bad of ["", "0m", "1w", "m", "1.5h", "-1m", "01m"]) {
    assert.throws(() => parseDuration(bad), RangeError, bad);
  }
});

test("plan:SC-1a-2 core entries and their defaults match config.md section 4", () => {
  assert.deepEqual(
    CORE_ENTRIES.map((e) => [
      e.id,
      e.interval ?? null,
      e.cron ?? null,
      e.working_hours,
    ]),
    [
      ["core:archive", null, "10 3 * * *", false],
      ["core:retention", null, "30 3 * * *", false],
      ["core:backup-check", "6h", null, false],
      ["core:size-report", "6h", null, false],
      ["core:sessions-reconcile", "1m", null, false],
      ["core:worktree-sweep", "15m", null, false],
      ["core:delivery", "1m", null, false],
      ["core:refs-refresh", "30m", null, true],
    ],
  );
  for (const e of CORE_ENTRIES) assert.equal(e.owner, "core");
});

test("plan:SC-1a-3 resolved entries carry defaults: enabled, timeout 10m, owner", () => {
  assert.equal(DEFAULT_TIMEOUT, "10m");
  const { entries, problems } = resolveEntries({
    settings: { schedules: {} },
    declared: [],
  });
  assert.deepEqual(problems, []);
  assert.deepEqual(
    entries.map((e) => e.id),
    CORE_ENTRIES.map((e) => e.id),
  );
  const archive = entries.find((e) => e.id === "core:archive");
  assert.deepEqual(archive, {
    id: "core:archive",
    owner: "core",
    cron: "10 3 * * *",
    working_hours: false,
    timeout: "10m",
    enabled: true,
  });
});

test("plan:SC-1a-4 poll entries default to 15m in working hours, or the plugin's poll_interval", () => {
  assert.deepEqual(pollEntry("integration-github"), {
    id: "poll:integration-github",
    owner: "integration-github",
    interval: "15m",
    working_hours: true,
  });
  assert.deepEqual(
    pollEntry("integration-jira", {
      poll_interval: "5m",
      poll_min_interval_s: 120,
    }),
    {
      id: "poll:integration-jira",
      owner: "integration-jira",
      interval: "5m",
      working_hours: true,
      min_interval_s: 120,
    },
  );
});

test("plan:SC-1a-5 source entries take the manifest schedule; working_hours defaults to true", () => {
  assert.deepEqual(
    sourceEntry("acme-pack", { id: "digest", cron: "0 8 * * mon-fri" }),
    {
      id: "source:acme-pack/digest",
      owner: "acme-pack",
      cron: "0 8 * * mon-fri",
      working_hours: true,
    },
  );
  assert.deepEqual(
    sourceEntry("acme-pack", {
      id: "sweep",
      interval: "2h",
      working_hours: false,
    }),
    {
      id: "source:acme-pack/sweep",
      owner: "acme-pack",
      interval: "2h",
      working_hours: false,
    },
  );
});

test("plan:SC-1a-6 entry ids: core:, poll: and source: forms only", () => {
  for (const id of [
    "core:archive",
    "poll:integration-github",
    "source:acme-pack/digest",
  ]) {
    assert.equal(isEntryId(id), true, id);
  }
  for (const id of [
    "archive",
    "core:",
    "poll:",
    "source:acme-pack",
    "source:/x",
    "job:x",
    "Core:archive",
  ]) {
    assert.equal(isEntryId(id), false, id);
  }
});

test("plan:SC-1a-7 overrides: interval or cron replaces the default of either kind; enabled and working_hours apply", () => {
  const { entries, problems } = resolveEntries({
    settings: {
      schedules: {
        "core:archive": { interval: "1h", working_hours: true },
        "core:backup-check": { cron: "0 */2 * * *" },
        "poll:integration-github": { enabled: false },
        "poll:integration-jira": { working_hours: false },
      },
    },
    declared: [pollEntry("integration-github"), pollEntry("integration-jira")],
  });
  assert.deepEqual(problems, []);
  const by = Object.fromEntries(entries.map((e) => [e.id, e]));
  assert.equal(by["core:archive"].interval, "1h");
  assert.equal(by["core:archive"].cron, undefined);
  assert.equal(by["core:archive"].working_hours, true);
  assert.equal(by["core:backup-check"].cron, "0 */2 * * *");
  assert.equal(by["core:backup-check"].interval, undefined);
  assert.equal(by["poll:integration-github"].enabled, false);
  assert.equal(by["poll:integration-jira"].working_hours, false);
  assert.equal(by["poll:integration-jira"].interval, "15m");
});

test("plan:SC-1a-8 overrides below 1m or with a bad cron are reported by key", () => {
  const { problems, entries } = resolveEntries({
    settings: {
      schedules: {
        "core:delivery": { interval: "30s" },
        "core:archive": { cron: "61 3 * * *" },
      },
    },
    declared: [],
  });
  assert.deepEqual(problems.map((p) => p.key).sort(), [
    "schedules.core:archive.cron",
    "schedules.core:delivery.interval",
  ]);
  const by = Object.fromEntries(entries.map((e) => [e.id, e]));
  // An invalid override leaves the entry on its default timing.
  assert.equal(by["core:delivery"].interval, "1m");
  assert.equal(by["core:archive"].cron, "10 3 * * *");
});

test("plan:SC-1a-9 declared entries with bad timing are reported by entry id", () => {
  const { problems, entries } = resolveEntries({
    settings: { schedules: {} },
    declared: [
      { id: "poll:a", owner: "a", interval: "15m", cron: "* * * * *" },
      { id: "poll:b", owner: "b" },
      { id: "nope", owner: "c", interval: "1h" },
    ],
  });
  assert.deepEqual(problems.map((p) => p.key).sort(), [
    "nope",
    "poll:a",
    "poll:b",
  ]);
  assert.equal(
    entries.some((e) => ["poll:a", "poll:b", "nope"].includes(e.id)),
    false,
  );
});

// --- Working hours ---

test("plan:SC-1a-10 working hours: inside, outside, boundaries and weekends", () => {
  const at = (iso) => isInWorkingHours(ms(iso), WEEKDAYS, UTC);
  assert.equal(at("2026-01-05T10:00:00Z"), true); // Monday
  assert.equal(at("2026-01-05T09:00:00Z"), true); // start is inside
  assert.equal(at("2026-01-05T08:59:59Z"), false);
  assert.equal(at("2026-01-05T18:00:00Z"), false); // end is outside
  assert.equal(at("2026-01-05T17:59:59Z"), true);
  assert.equal(at("2026-01-05T19:00:00Z"), false);
  assert.equal(at("2026-01-10T10:00:00Z"), false); // Saturday
  assert.equal(at("2026-01-11T10:00:00Z"), false); // Sunday
});

test("plan:SC-1a-11 working hours with end before start span midnight from each listed day", () => {
  const night = { days: ["fri"], start: "22:00", end: "06:00" };
  const at = (iso) => isInWorkingHours(ms(iso), night, UTC);
  assert.equal(at("2026-01-09T23:00:00Z"), true); // Friday night
  assert.equal(at("2026-01-10T03:00:00Z"), true); // early Saturday
  assert.equal(at("2026-01-10T06:00:00Z"), false);
  assert.equal(at("2026-01-10T23:00:00Z"), false); // Saturday night
  assert.equal(at("2026-01-09T03:00:00Z"), false); // early Friday (Thursday not listed)
  assert.equal(
    nextPeriodStart(ms("2026-01-10T07:00:00Z"), night, UTC),
    ms("2026-01-16T22:00:00Z"),
  );
});

test("plan:SC-1a-12 null working hours mean always inside; next period start finds the next working day", () => {
  assert.equal(isInWorkingHours(ms("2026-01-10T03:00:00Z"), null, UTC), true);
  assert.equal(
    nextPeriodStart(ms("2026-01-09T19:00:00Z"), WEEKDAYS, UTC),
    ms("2026-01-12T09:00:00Z"),
  );
  assert.equal(
    nextPeriodStart(ms("2026-01-05T07:00:00Z"), WEEKDAYS, UTC),
    ms("2026-01-05T09:00:00Z"),
  );
});

test("plan:SC-1a-13 working hours are evaluated in the configured timezone", () => {
  // 2026-01-05T20:30Z is Tuesday 09:30 in Auckland (NZDT, +13).
  assert.equal(
    isInWorkingHours(ms("2026-01-05T20:30:00Z"), WEEKDAYS, "Pacific/Auckland"),
    true,
  );
  assert.equal(
    isInWorkingHours(ms("2026-01-05T20:30:00Z"), WEEKDAYS, UTC),
    false,
  );
  assert.equal(
    nextPeriodStart(ms("2026-01-05T06:00:00Z"), WEEKDAYS, "Pacific/Auckland"),
    ms("2026-01-05T20:00:00Z"),
  );
});

test("plan:SC-1a-14 timezone: system resolves to an IANA name; unknown zones are refused", () => {
  assert.equal(typeof resolveTimeZone("system"), "string");
  assert.equal(resolveTimeZone("Pacific/Auckland"), "Pacific/Auckland");
  assert.throws(() => resolveTimeZone("Not/AZone"), RangeError);
});

// --- Planner ---

test("plan:SC-1a-15 worked example: Fri 17:50 run, 18:05 skipped, sleep to Mon 08:40, next run Mon 09:00 once", () => {
  const clock = createClock("2026-01-09T17:50:00Z"); // Friday
  const id = "poll:integration-github";
  const planner = createPlanner({
    entries: resolveEntries({
      settings: { schedules: {} },
      declared: [pollEntry("integration-github")],
    }).entries.filter((e) => e.id === id),
    clock,
    timezone: UTC,
    workingHours: WEEKDAYS,
    state: { [id]: { lastStartedAt: ms("2026-01-09T17:35:00Z") } },
  });
  const friday = tickUntil(planner, clock, "2026-01-09T18:30:00Z");
  assert.deepEqual(friday.due, [{ id, at: "2026-01-09T17:50:00.000Z" }]);
  assert.deepEqual(friday.skipped, [
    { id, reason: "outside_hours", at: "2026-01-09T18:05:00.000Z" },
  ]);
  assert.equal(planner.nextDue(id), ms("2026-01-12T09:00:00Z"));

  clock.set("2026-01-12T08:40:00Z");
  const monday = tickUntil(planner, clock, "2026-01-12T09:14:45Z");
  assert.equal(monday.jumps, 1);
  assert.deepEqual(monday.skipped, []);
  assert.deepEqual(monday.due, [{ id, at: "2026-01-12T09:00:00.000Z" }]);
});

test("plan:SC-1a-16 cron in working hours: one skip per closed period, runs at the first match in the next period", () => {
  const clock = createClock("2026-01-05T17:30:00Z");
  const planner = createPlanner({
    entries: [
      {
        id: "core:x",
        owner: "core",
        cron: "0 * * * *",
        working_hours: true,
        timeout: "10m",
        enabled: true,
      },
    ],
    clock,
    timezone: UTC,
    workingHours: WEEKDAYS,
    state: {},
  });
  const r = tickUntil(planner, clock, "2026-01-06T10:00:00Z");
  assert.deepEqual(
    r.due.map((d) => d.at),
    ["2026-01-06T09:00:00.000Z", "2026-01-06T10:00:00.000Z"],
  );
  assert.deepEqual(
    r.skipped.map((s) => s.at),
    ["2026-01-05T18:00:00.000Z"],
  );
});

test("plan:SC-1a-17 start-up: a missed interval entry runs once at once, or at the next period start without a skip", () => {
  const clock = createClock("2026-01-05T12:00:00Z");
  const entries = [
    {
      id: "core:a",
      owner: "core",
      interval: "15m",
      working_hours: true,
      timeout: "10m",
      enabled: true,
    },
    {
      id: "core:b",
      owner: "core",
      interval: "15m",
      working_hours: false,
      timeout: "10m",
      enabled: true,
    },
  ];
  const state = {
    "core:a": { lastStartedAt: ms("2026-01-05T08:00:00Z") },
    "core:b": { lastStartedAt: ms("2026-01-05T08:00:00Z") },
  };
  const inside = createPlanner({
    entries,
    clock,
    timezone: UTC,
    workingHours: WEEKDAYS,
    state,
  });
  const r = tickUntil(inside, clock, "2026-01-05T12:14:45Z");
  assert.deepEqual(
    r.due.map((d) => [d.id, d.at]),
    [
      ["core:a", "2026-01-05T12:00:00.000Z"],
      ["core:b", "2026-01-05T12:00:00.000Z"],
    ],
  );

  clock.set("2026-01-05T20:00:00Z");
  const outside = createPlanner({
    entries,
    clock,
    timezone: UTC,
    workingHours: WEEKDAYS,
    state,
  });
  assert.equal(outside.nextDue("core:a"), ms("2026-01-06T09:00:00Z"));
  assert.equal(outside.nextDue("core:b"), ms("2026-01-05T20:00:00Z"));
  const o = tickUntil(outside, clock, "2026-01-05T20:01:00Z");
  assert.deepEqual(o.skipped, []);
});

test("plan:SC-1a-18 start-up: a cron entry that missed firings is due once at once; without history it waits for the next match", () => {
  const clock = createClock("2026-01-05T10:00:00Z");
  const entries = [
    {
      id: "core:daily",
      owner: "core",
      cron: "0 9 * * *",
      working_hours: false,
      timeout: "10m",
      enabled: true,
    },
  ];
  const missed = createPlanner({
    entries,
    clock,
    timezone: UTC,
    workingHours: null,
    state: { "core:daily": { lastStartedAt: ms("2026-01-03T09:00:00Z") } },
  });
  assert.equal(missed.nextDue("core:daily"), ms("2026-01-05T10:00:00Z"));
  const r = tickUntil(missed, clock, "2026-01-05T10:05:00Z");
  assert.deepEqual(
    r.due.map((d) => d.at),
    ["2026-01-05T10:00:00.000Z"],
  );
  assert.equal(missed.nextDue("core:daily"), ms("2026-01-06T09:00:00Z"));

  clock.set("2026-01-05T10:00:00Z");
  const fresh = createPlanner({
    entries,
    clock,
    timezone: UTC,
    workingHours: null,
    state: {},
  });
  assert.equal(fresh.nextDue("core:daily"), ms("2026-01-06T09:00:00Z"));
});

test("plan:SC-1a-19 disabled entries are never due", () => {
  const clock = createClock("2026-01-05T10:00:00Z");
  const planner = createPlanner({
    entries: [
      {
        id: "core:a",
        owner: "core",
        interval: "1m",
        working_hours: false,
        timeout: "10m",
        enabled: false,
      },
    ],
    clock,
    timezone: UTC,
    workingHours: null,
    state: {},
  });
  assert.equal(planner.nextDue("core:a"), null);
  assert.deepEqual(tickUntil(planner, clock, "2026-01-05T10:10:00Z").due, []);
});

test("plan:SC-1a-20 a recorded start (schedule.run) resets an interval entry's next due", () => {
  const clock = createClock("2026-01-05T10:00:00Z");
  const planner = createPlanner({
    entries: [
      {
        id: "core:a",
        owner: "core",
        interval: "1h",
        working_hours: false,
        timeout: "10m",
        enabled: true,
      },
    ],
    clock,
    timezone: UTC,
    workingHours: null,
    state: { "core:a": { lastStartedAt: ms("2026-01-05T09:30:00Z") } },
  });
  assert.equal(planner.nextDue("core:a"), ms("2026-01-05T10:30:00Z"));
  planner.recordStart("core:a", ms("2026-01-05T10:05:00Z"));
  assert.equal(planner.nextDue("core:a"), ms("2026-01-05T11:05:00Z"));
});

test("plan:SC-1a-21 a poll entry never runs more often than poll_min_interval_s", () => {
  const clock = createClock("2026-01-05T10:00:00Z");
  const { entries } = resolveEntries({
    settings: { schedules: { "poll:integration-jira": { interval: "1m" } } },
    declared: [pollEntry("integration-jira", { poll_min_interval_s: 300 })],
  });
  const planner = createPlanner({
    entries: entries.filter((e) => e.id === "poll:integration-jira"),
    clock,
    timezone: UTC,
    workingHours: null,
    state: {
      "poll:integration-jira": { lastStartedAt: ms("2026-01-05T10:00:00Z") },
    },
  });
  assert.equal(
    planner.nextDue("poll:integration-jira"),
    ms("2026-01-05T10:05:00Z"),
  );
});

test("plan:SC-1a-22 a tick earlier than the previous tick is a clock jump", () => {
  const clock = createClock("2026-01-05T10:00:00Z");
  const planner = createPlanner({
    entries: [
      {
        id: "core:a",
        owner: "core",
        interval: "15m",
        working_hours: false,
        timeout: "10m",
        enabled: true,
      },
    ],
    clock,
    timezone: UTC,
    workingHours: null,
    state: { "core:a": { lastStartedAt: ms("2026-01-05T10:00:00Z") } },
  });
  assert.equal(planner.tick().jump, false);
  clock.advance(TICK_MS + 60_000);
  assert.equal(planner.tick().jump, false);
  clock.advance(-HOUR);
  assert.equal(planner.tick().jump, true);
  clock.advance(TICK_MS + 60_001);
  assert.equal(planner.tick().jump, true);
});

test("plan:SC-1a-23 after a backward clock jump next-due times are recomputed from now", () => {
  /** @param {string} id @param {{ interval?: string, cron?: string }} timing */
  const entry = (id, timing) => ({
    id,
    owner: "core",
    ...timing,
    working_hours: false,
    timeout: "10m",
    enabled: true,
  });
  const entries = [
    entry("core:every", { interval: "15m" }),
    entry("core:cron", { cron: "*/15 * * * *" }),
  ];
  for (const back of [HOUR, 24 * HOUR]) {
    const clock = createClock("2026-01-05T10:00:00Z");
    const ran = ms("2026-01-05T10:00:00Z");
    const planner = createPlanner({
      entries,
      clock,
      timezone: UTC,
      workingHours: null,
      state: {
        "core:every": { lastStartedAt: ran },
        "core:cron": { lastStartedAt: ran, lastDueAt: ran },
      },
    });
    assert.equal(planner.tick().jump, false);
    clock.advance(-back);
    assert.equal(planner.tick().jump, true);
    const now = clock.nowMs();
    const every = planner.nextDue("core:every");
    assert.ok(
      every !== null && every <= now + 15 * MIN,
      `interval after -${back}`,
    );
    assert.equal(planner.nextDue("core:cron"), now + 15 * MIN);
  }

  const clock = createClock("2026-01-05T10:00:00Z");
  const later = ms("2026-01-06T10:00:00Z");
  const planner = createPlanner({
    entries,
    clock,
    timezone: UTC,
    workingHours: null,
    state: {
      "core:every": { lastStartedAt: later },
      "core:cron": { lastStartedAt: later, lastDueAt: later },
    },
  });
  const now = clock.nowMs();
  const every = planner.nextDue("core:every");
  assert.ok(every !== null && every <= now + 15 * MIN);
  assert.equal(planner.nextDue("core:cron"), ms("2026-01-05T10:15:00Z"));
});
