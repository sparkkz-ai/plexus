// Agent-run sources (behaviour `intake.md` "Agent-run sources"; api README
// section 2.4): the `source:<package-id>/<name>` job runs a headless session
// with role `poll` under the real scheduler, credentials and restrictions.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createIntake } from "../../../src/core/intake/index.js";
import { createScheduler } from "../../../src/core/scheduler/index.js";
import { openSessionsHarness } from "../sessions/harness.js";

const OPTS = { timeout: 60000 };
const MIN = 60_000;
const SOURCE = "pack/feed";
const ENTRY = `source:${SOURCE}`;

/** Injected timers: nothing fires until the test says so. */
function fakeTimers() {
  /** @type {{ fn: () => void, ms: number, cancelled: boolean }[]} */
  const list = [];
  return {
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
    /** @param {number} ms */
    fire(ms) {
      for (const t of list.filter((x) => x.ms === ms && !x.cancelled)) {
        t.cancelled = true;
        t.fn();
      }
    },
  };
}

/**
 * Waits for `check` to return a truthy value, in real time; the child
 * process runs on its own.
 * @template T
 * @param {() => T | Promise<T>} check
 * @param {string} what
 * @returns {Promise<T>}
 */
async function until(check, what) {
  for (let i = 0; i < 500; i++) {
    const value = await check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/**
 * The sessions harness, an intake whose runtime launches `node -e <script>`,
 * and a scheduler with one agent-run source entry, started (so the entry
 * runs at once).
 * @param {import("node:test").TestContext} t
 * @param {string} script Run with the token file as `process.argv[1]`.
 * @param {{ server: string, tools: string[] }[]} [mcpRead] The schedule's `mcp_read`.
 */
async function openSource(t, script, mcpRead) {
  /** @type {ReturnType<typeof createIntake> | null} */
  let intake = null;
  const h = await openSessionsHarness(t, {
    pollSource: (id) => intake?.pollSource(id) ?? null,
  });
  const tokenFile = path.join(h.w.dataDir, ".plexus", "poll-token.txt");
  const plugins = {
    /** @param {string} id @param {string} method @param {any} params */
    async call(id, method, params = {}) {
      if (id === "runtime-fake" && method === "launch") {
        h.plugins.calls.push({ id, method, params: structuredClone(params) });
        return {
          ok: true,
          argv: [process.execPath, "-e", script, tokenFile],
          env: { FAKE_HARNESS: "1" },
        };
      }
      return h.plugins.call(id, method, params);
    },
  };
  intake = createIntake({
    plugins,
    dataDir: h.w.dataDir,
    clock: h.w.clock,
    ids: () => h.idGen.next(),
    randomBytes: h.sessions.randomBytes,
    plexus: () => ({ host: "fake", runtime: "fake" }),
    permissionsFor: /** @type {any} */ (h.sessions.permissionsFor),
    schedules: (source) =>
      source === SOURCE
        ? {
            id: "feed",
            role: "poll",
            skill: "pack-feed",
            prompt: "Check the feed.",
            ...(mcpRead ? { mcp_read: mcpRead } : {}),
          }
        : null,
    log: () => {},
  });
  const timers = fakeTimers();
  const runner = createScheduler({
    declared: [
      {
        id: ENTRY,
        owner: "pack",
        interval: "1h",
        timeout: "2m",
        working_hours: false,
      },
    ],
    jobs: intake.jobs({}),
    timers,
  });
  const ctx = /** @type {any} */ ({
    state: h.w.state,
    writePath: h.w.wp,
    clock: h.w.clock,
    settings: { timezone: "UTC", working_hours: null },
    log: () => {},
  });
  await runner.start(ctx);
  const session = () => h.rows().find((r) => r.role === "poll") ?? null;
  const schedule = () =>
    h.all("SELECT * FROM schedules WHERE id = ?", ENTRY)[0] ?? null;
  return { h, intake, runner, timers, tokenFile, session, schedule };
}

/** Writes PLEXUS_TOKEN to the token file, then waits. */
const WAITS =
  "require('fs').writeFileSync(process.argv[1], process.env.PLEXUS_TOKEN || ''); setInterval(() => {}, 1000);";

/** Writes PLEXUS_TOKEN to the token file, then exits with code 0. */
const EXITS =
  "require('fs').writeFileSync(process.argv[1], process.env.PLEXUS_TOKEN || '');";

test(
  "behaviour:IN-09 a poll session is refused job.setSection and inbox.add for another source",
  OPTS,
  async (t) => {
    const s = await openSource(t, WAITS);
    const token = await until(
      () => fs.readFile(s.tokenFile, "utf8").catch(() => ""),
      "the poll session's token",
    );
    const setSection = await s.h.call(
      "job.setSection",
      { id: "node22", section: "Where I am", text: "x" },
      token,
    );
    assert.equal(setSection.ok, false);
    assert.equal(setSection.error.code, "forbidden");
    const other = await s.h.call(
      "inbox.add",
      { source: "pack/other", key: "k1", title: "One" },
      token,
    );
    assert.equal(other.ok, false);
    assert.equal(other.error.code, "forbidden");
    s.runner.stop();
    await s.runner.interrupt();
    await until(() => s.session()?.state === "ended", "the session to end");
  },
);

test(
  "api:C13 a poll session the scheduler started: job.log 403, inbox.add for its source succeeds, for another source 403",
  OPTS,
  async (t) => {
    const s = await openSource(t, WAITS);
    const token = await until(
      () => fs.readFile(s.tokenFile, "utf8").catch(() => ""),
      "the poll session's token",
    );
    const log = await s.h.call(
      "job.log",
      { id: "node22", text: "hello" },
      token,
    );
    assert.equal(log.ok, false);
    assert.equal(log.error.code, "forbidden");
    const own = await s.h.call(
      "inbox.add",
      { source: SOURCE, key: "k1", title: "One" },
      token,
    );
    assert.equal(own.ok, true, JSON.stringify(own));
    const cursor = await s.h.call(
      "cursor.set",
      { source: SOURCE, cursor: "1709.9" },
      token,
    );
    assert.equal(cursor.ok, true, JSON.stringify(cursor));
    const other = await s.h.call(
      "inbox.add",
      { source: "pack/other", key: "k1", title: "One" },
      token,
    );
    assert.equal(other.ok, false);
    assert.equal(other.error.code, "forbidden");
    s.runner.stop();
    await s.runner.interrupt();
    await until(() => s.session()?.state === "ended", "the session to end");
  },
);

test("behaviour:IN-10", OPTS, async (t) => {
  const s = await openSource(t, WAITS);
  const token = await until(
    () => fs.readFile(s.tokenFile, "utf8").catch(() => ""),
    "the poll session's token",
  );
  const added = await s.h.call(
    "inbox.add",
    { source: SOURCE, key: "k1", title: "One" },
    token,
  );
  assert.equal(added.ok, true, JSON.stringify(added));
  s.h.w.clock.advance(2 * MIN);
  s.timers.fire(2 * MIN);
  await until(() => s.session()?.state === "ended", "the session to end");
  await s.runner.drain();
  assert.equal(s.schedule()?.last_exit, "timeout");
  const items = s.h.all("SELECT key, status FROM intake_items");
  assert.deepEqual(items, [{ key: `${ENTRY}|k1`, status: "new" }]);
  assert.equal(s.session()?.end_reason, "exited");
});

test("behaviour:IN-11", OPTS, async (t) => {
  const s = await openSource(t, EXITS);
  const token = await until(
    () => fs.readFile(s.tokenFile, "utf8").catch(() => ""),
    "the poll session's token",
  );
  await until(() => s.session()?.state === "ended", "the session to end");
  await s.runner.drain();
  const row = /** @type {any} */ (s.session());
  assert.equal(row.state, "ended");
  assert.equal(row.end_reason, "exited");
  assert.equal(s.schedule()?.last_exit, "ok");
  assert.equal(s.intake.pollSource(row.id), null);
  const refused = await s.h.call(
    "inbox.add",
    { source: SOURCE, key: "k2", title: "Two" },
    token,
  );
  assert.equal(refused.ok, false);
  const who = await s.h.call("auth.whoami", {}, token);
  assert.equal(who.ok, false, "the token is refused");
});

test(
  "plan:SC-2-4 a poll run: launch with role poll and interactive false, the poll permission files, the session row and events",
  OPTS,
  async (t) => {
    const s = await openSource(t, "process.exit(3)");
    await until(() => s.session()?.state === "ended", "the session to end");
    await s.runner.drain();
    const launch = s.h.plugins.params("launch")[0];
    assert.equal(launch.role, "poll");
    assert.equal(launch.interactive, false);
    assert.equal(launch.model, "model-cheap");
    assert.equal(launch.cwd, s.h.w.dataDir);
    assert.deepEqual(launch.permission_argv, ["--settings", "/perm/poll.json"]);
    assert.ok(launch.prompt.includes("pack-feed"), launch.prompt);
    assert.ok(launch.prompt.includes(SOURCE), launch.prompt);
    assert.ok(launch.prompt.includes("Check the feed."), launch.prompt);
    assert.deepEqual(s.h.permissionCalls, [
      { runtime: "runtime-fake", role: "poll" },
    ]);
    const row = /** @type {any} */ (s.session());
    assert.equal(row.role, "poll");
    assert.equal(row.name, "poll-pack-feed");
    assert.equal(row.credential, "agent");
    assert.equal(row.tier, "cheap");
    assert.equal(row.end_reason, "exited");
    assert.equal(s.schedule()?.last_exit, "failed");
    const types = s.h
      .events()
      .filter((e) => e.session === row.id)
      .map((e) => [e.type, e.data.to ?? e.data.role]);
    assert.deepEqual(types, [
      ["session.started", "poll"],
      ["session.state", "live"],
      ["session.state", "ended"],
    ]);
  },
);

test(
  "plan:POLL-MCP-1 a poll run passes its schedule's mcp_read to permissionsFor as allow_mcp",
  OPTS,
  async (t) => {
    const mcpRead = [{ server: "wiki", tools: ["search", "read_page"] }];
    const s = await openSource(t, "process.exit(0)", mcpRead);
    await until(() => s.session()?.state === "ended", "the session to end");
    await s.runner.drain();
    assert.deepEqual(s.h.permissionCalls, [
      { runtime: "runtime-fake", role: "poll", allow_mcp: mcpRead },
    ]);
  },
);
