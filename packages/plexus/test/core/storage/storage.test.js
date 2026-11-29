// OP-1a: retention (`core:retention`), the size report (`core:size-report`,
// `storage.report`) and its warning (behaviour `storage.md`, data `state.md`
// section 6 and `operations.md` section 3.3).

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { PLEXUS_YAML_DEFAULTS } from "../../../src/core/config/index.js";
import {
  runRetention,
  runSizeReport,
  sizeFinding,
  storageJobs,
} from "../../../src/core/storage/index.js";
import { OPTS, openJobsHarness } from "../jobs/harness.js";

const DAY_MS = 86_400_000;
const LIMITS = PLEXUS_YAML_DEFAULTS.retention;

const ULID = (/** @type {number} */ n) =>
  `01JQ9C4RXT2M8B5K7Q3W1Z6Y${String(n).padStart(2, "0")}`;

/**
 * Sets a file's modification time to `days` days before the clock.
 * @param {import("../jobs/harness.js").JobsHarness} h
 * @param {string} rel
 * @param {number} days
 */
async function age(h, rel, days) {
  const secs = (h.w.clock.nowMs() - days * DAY_MS) / 1000;
  await fs.utimes(h.w.abs(rel), secs, secs);
}

/**
 * @param {import("../jobs/harness.js").JobsHarness} h
 * @param {string} rel
 */
async function exists(h, rel) {
  return fs.stat(h.w.abs(rel)).then(
    () => true,
    () => false,
  );
}

/**
 * @param {import("../jobs/harness.js").JobsHarness} h
 * @param {{ id: string, mailbox?: string, kind?: string, days: number, resolved?: boolean }} m
 */
function insertMessage(h, m) {
  const at = h.w.clock.nowMs() - m.days * DAY_MS;
  h.w.state.db
    .prepare(
      `INSERT INTO messages (id, mailbox, kind, from_actor, body, created_at, resolved_at)
       VALUES (?, ?, ?, 'user', 'hello', ?, ?)`,
    )
    .run(
      m.id,
      m.mailbox ?? "user",
      m.kind ?? "notice",
      at,
      m.resolved ? at : null,
    );
}

/**
 * @param {import("../jobs/harness.js").JobsHarness} h
 * @param {string} id
 * @param {number} days
 * @param {0 | 1} rendered
 */
function insertEvent(h, id, days, rendered) {
  h.w.state.db
    .prepare(
      `INSERT INTO events (id, ts, type, actor, data, rendered)
       VALUES (?, ?, 'job.note', 'user', '{}', ?)`,
    )
    .run(id, h.w.clock.nowMs() - days * DAY_MS, rendered);
}

/** @param {import("../jobs/harness.js").JobsHarness} h */
async function commitAll(h) {
  await h.w.gitOut(h.w.dataDir, ["add", "-A"]);
  await h.w.gitOut(h.w.dataDir, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-q",
    "-m",
    "fixtures",
  ]);
}

/**
 * @param {import("../jobs/harness.js").JobsHarness} h
 * @param {string} sql
 * @param {...any} args
 */
const count = (h, sql, ...args) => Number(h.w.all(sql, ...args)[0].n);

test("behaviour:ST-01", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  const old = "jobs/node22/runs/1/attachments/old.log";
  const recent = "jobs/node22/runs/1/attachments/recent.log";
  const lone = "jobs/node22/runs/2/attachments/sub/lone.log";
  for (const rel of [old, recent, lone]) await h.put(rel, "x");
  await age(h, old, 91);
  await age(h, recent, 89);
  await age(h, lone, 91);

  const deleted = await runRetention(h.deps, h.w.wp, LIMITS);
  await h.w.fire();

  assert.equal(await exists(h, old), false);
  assert.equal(await exists(h, recent), true);
  // Empty folders are removed.
  assert.equal(await exists(h, "jobs/node22/runs/2/attachments/sub"), false);
  assert.equal(deleted.attachments, 2);
  const run = h.events().filter((e) => e.type === "retention.run");
  assert.equal(run.length, 1);
  assert.equal(run[0].actor, "schedule:core:retention");
  assert.equal(run[0].data.deleted.attachments, 2);
});

test("behaviour:ST-02", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  insertMessage(h, { id: ULID(1), days: 200 });

  await runRetention(h.deps, h.w.wp, LIMITS);

  assert.equal(
    count(h, "SELECT COUNT(*) AS n FROM messages WHERE id = ?", ULID(1)),
    1,
  );
});

test("behaviour:ST-03", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  insertEvent(h, ULID(1), 100, 0);

  await runRetention(h.deps, h.w.wp, LIMITS);

  assert.equal(
    count(h, "SELECT COUNT(*) AS n FROM events WHERE id = ?", ULID(1)),
    1,
  );
});

test("behaviour:ST-04", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  const report = "jobs/node22/runs/1/report.md";
  await h.put(report, "# Report\n\nDone.\n");
  await h.put("jobs/node22/runs/1/run.json", "{}\n");
  await commitAll(h);
  await age(h, report, 400);
  await age(h, "jobs/node22/runs/1/run.json", 400);
  await age(h, "jobs/node22/job.md", 400);

  await runRetention(h.deps, h.w.wp, LIMITS);
  await h.w.fire();

  assert.equal(await h.w.read(report), "# Report\n\nDone.\n");
  assert.equal(await exists(h, "jobs/node22/runs/1/run.json"), true);
  assert.equal(await exists(h, "jobs/node22/job.md"), true);
  assert.equal(await h.w.status(), "");
});

test("behaviour:ST-05", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  // 2.1 GiB, sparse where the file system allows it.
  const big = h.w.abs("jobs/node22/runs/1/attachments/big.bin");
  await fs.mkdir(path.dirname(big), { recursive: true });
  const fh = await fs.open(big, "w");
  try {
    await fh.truncate(Math.round(2.1 * 2 ** 30));
  } finally {
    await fh.close();
  }
  t.after(() => fs.rm(big, { force: true }));
  await h.put(".plexus/logs/server-2027-03-03.log", "log line\n");

  const report = await runSizeReport(h.deps);

  assert.ok(report.total > 2 * 2 ** 30);
  assert.ok(report.bytes.attachments >= 2.1 * 2 ** 30 - 1);
  assert.ok(report.bytes.git > 0);
  assert.ok(report.bytes.database > 0);
  assert.ok(report.bytes.logs > 0);
  const stored = JSON.parse(
    h.w.all("SELECT value FROM meta WHERE key = 'last_size_report'")[0].value,
  );
  assert.equal(stored.total, report.total);
  assert.deepEqual(Object.keys(stored.bytes).sort(), [
    "attachments",
    "database",
    "git",
    "logs",
    "other",
  ]);

  const board = await h.ok("board.show", {});
  const item = board.needs_you.find(
    (/** @type {any} */ n) => n.kind === "storage",
  );
  assert.ok(item, JSON.stringify(board.needs_you));

  const finding = sizeFinding(report, h.settings);
  assert.ok(finding);
  assert.equal(finding.check, "size");
  assert.equal(finding.severity, "warn");
  assert.equal(
    finding.fix,
    "Lower retention, or compact history from the dashboard",
  );
  for (const area of ["git", "attachments", "database", "logs", "other"]) {
    assert.match(finding.message, new RegExp(`\\b${area}\\b`));
  }
});

test(
  "plan:OP-1a-1 retention deletes the expired rows state.md names and keeps the rest",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    const db = h.w.state.db;
    const now = h.w.clock.nowMs();
    // Messages: acknowledged and old (deleted), acknowledged but an unresolved
    // request (kept), acknowledged and recent (kept).
    insertMessage(h, { id: ULID(1), days: 100 });
    insertMessage(h, { id: ULID(2), kind: "request", days: 100 });
    insertMessage(h, {
      id: ULID(3),
      kind: "request",
      days: 100,
      resolved: true,
    });
    insertMessage(h, { id: ULID(4), days: 10 });
    db.prepare(
      "INSERT INTO acks (mailbox, acked_seq, acked_at) VALUES ('user', 1000, ?)",
    ).run(now);
    db.prepare(
      "INSERT INTO deliveries (message_id, attempt, channel, at, outcome) VALUES (?, 1, 'dashboard', ?, 'ok')",
    ).run(ULID(1), now - 100 * DAY_MS);
    // Events: rendered and old (deleted), rendered and recent (kept).
    insertEvent(h, ULID(11), 100, 1);
    insertEvent(h, ULID(12), 10, 1);
    // Reminders: done long ago (deleted), not done (kept).
    const reminder = db.prepare(
      "INSERT INTO reminders (id, due_at, text, created_at, created_by, done_at) VALUES (?, ?, 'r', ?, 'user', ?)",
    );
    reminder.run(ULID(21), now, now - 200 * DAY_MS, now - 100 * DAY_MS);
    reminder.run(ULID(22), now - 200 * DAY_MS, now - 200 * DAY_MS, null);
    // Browser sessions: expired (deleted), current (kept).
    const browser = db.prepare(
      "INSERT INTO browser_sessions (id_sha256, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?)",
    );
    browser.run("a".repeat(64), now - DAY_MS, now - DAY_MS, now - 1);
    browser.run("b".repeat(64), now, now, now + DAY_MS);
    // Logs and cache files.
    await h.put(".plexus/logs/server-old.log", "x");
    await h.put(".plexus/logs/server-new.log", "x");
    await h.put(".plexus/cache/old.tmp", "x");
    await age(h, ".plexus/logs/server-old.log", 91);
    await age(h, ".plexus/logs/server-new.log", 1);
    await age(h, ".plexus/cache/old.tmp", 31);

    const deleted = await runRetention(h.deps, h.w.wp, LIMITS);

    const ids = (/** @type {string} */ table, /** @type {string} */ col) =>
      h.w
        .all(`SELECT ${col} AS id FROM ${table} ORDER BY ${col}`)
        .map((r) => r.id);
    assert.deepEqual(ids("messages", "id"), [ULID(2), ULID(4)]);
    assert.equal(count(h, "SELECT COUNT(*) AS n FROM deliveries"), 0);
    assert.ok(!ids("events", "id").includes(ULID(11)));
    assert.ok(ids("events", "id").includes(ULID(12)));
    assert.deepEqual(ids("reminders", "id"), [ULID(22)]);
    assert.deepEqual(ids("browser_sessions", "id_sha256"), ["b".repeat(64)]);
    assert.equal(await exists(h, ".plexus/logs/server-old.log"), false);
    assert.equal(await exists(h, ".plexus/logs/server-new.log"), true);
    assert.equal(await exists(h, ".plexus/cache/old.tmp"), false);
    assert.equal(deleted.messages, 2);
    assert.equal(deleted.events, 1);
    assert.equal(deleted.reminders, 1);
    assert.equal(deleted.browser_sessions, 1);
    assert.equal(deleted.logs, 1);
    assert.equal(deleted.cache, 1);
  },
);

test(
  "plan:OP-1a-2 storage.report returns the areas and reuses a report under 10 minutes old",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    const first = await h.ok("storage.report", {});
    assert.deepEqual(Object.keys(first.areas).sort(), [
      "attachments",
      "database",
      "git",
      "logs",
    ]);
    assert.equal(first.warn, false);
    assert.equal(first.threshold, 2 * 1e9);
    assert.ok(first.total >= first.areas.git + first.areas.database);

    await h.put("jobs/node22/runs/1/attachments/a.bin", "x".repeat(5000));
    h.w.clock.advance(9 * 60_000);
    assert.deepEqual(await h.ok("storage.report", {}), first);
    h.w.clock.advance(2 * 60_000);
    const later = await h.ok("storage.report", {});
    assert.equal(later.areas.attachments, first.areas.attachments + 5000);
  },
);

test(
  "plan:OP-1a-3 the core:retention job reads the limits from plexus.yaml",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    await h.w.put(
      "plexus.yaml",
      "git_commits: true\nretention:\n  attachments_days: 10\n",
      h.w.configDir,
    );
    const file = "jobs/node22/runs/1/attachments/a.log";
    await h.put(file, "x");
    await age(h, file, 11);
    const jobs = storageJobs(h.deps);
    assert.deepEqual(Object.keys(jobs).sort(), [
      "core:retention",
      "core:size-report",
    ]);

    await jobs["core:retention"](
      /** @type {any} */ ({
        writePath: h.w.wp,
        ctx: { configDir: h.w.configDir },
      }),
    );
    await jobs["core:size-report"](
      /** @type {any} */ ({ writePath: h.w.wp, ctx: {} }),
    );

    assert.equal(await exists(h, file), false);
    assert.equal(
      count(h, "SELECT COUNT(*) AS n FROM meta WHERE key = 'last_size_report'"),
      1,
    );
  },
);
