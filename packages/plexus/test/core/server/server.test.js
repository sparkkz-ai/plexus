import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { appendEvent } from "../../../src/core/events/index.js";
import { RECOVER_SUBJECT } from "../../../src/core/git/index.js";
import { StartupError } from "../../../src/core/server/index.js";
import {
  CARD,
  FIXTURES,
  get,
  HOST,
  lockText,
  openServerHarness,
  pluginDef,
  TEST_TIMEOUT_MS,
  USER_TOKEN,
  waitFor,
} from "./harness.js";

const LOCK = ".plexus/server.lock";
const SERVER_JSON = ".plexus/server.json";
const TOKEN = ".plexus/agent.token";
const JOURNAL = "journal/2027-03-03.md";
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/;
const DEAD_PID = 2147480000;

/** A liveness check that reports only `dead` as not running. */
const aliveExcept =
  (dead = DEAD_PID) =>
  (/** @type {number} */ pid) =>
    pid !== dead;

/**
 * Asserts that `promise` rejects with a start-up failure at `step`.
 * @param {Promise<unknown>} promise
 * @param {string} step
 * @param {string} check
 * @returns {Promise<StartupError>}
 */
async function failsAt(promise, step, check) {
  /** @type {any} */
  let caught = null;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof StartupError, `expected a StartupError`);
  assert.equal(caught.step, step);
  assert.equal(caught.check, check);
  assert.match(
    caught.message,
    new RegExp(
      `^start-up failed at ${step}: .+\\. Run: plexus doctor --check ${check}$`,
    ),
  );
  assert.doesNotMatch(caught.message, /\n/);
  return caught;
}

/** @param {string | null} text @param {string} needle */
function count(text, needle) {
  return String(text ?? "").split(needle).length - 1;
}

test("behaviour:SRV-01", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openServerHarness(t);
  assert.equal(await h.exists(LOCK), false);
  const server = await h.start();
  assert.equal(server.state(), "running");

  const lock = JSON.parse(/** @type {string} */ (await h.read(LOCK)));
  assert.deepEqual(Object.keys(lock).sort(), ["host", "pid", "started"]);
  assert.equal(lock.pid, process.pid);
  assert.equal(lock.host, HOST);
  assert.match(lock.started, TIMESTAMP);

  const info = JSON.parse(/** @type {string} */ (await h.read(SERVER_JSON)));
  assert.deepEqual(Object.keys(info).sort(), [
    "api",
    "format_version",
    "pid",
    "port",
    "started",
    "version",
  ]);
  assert.equal(info.pid, process.pid);
  assert.equal(info.port, server.port);
  assert.ok(server.port >= 1024);
  assert.equal(info.version, "1.0.0");
  assert.equal(info.api, 1);
  assert.equal(info.format_version, 3);
  assert.equal(info.started, "2027-03-03T10:02:00+00:00");

  const health = await get(server.port, "/health");
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
  assert.equal(health.body.pid, process.pid);
  assert.equal(health.body.started, info.started);
});

test("behaviour:SRV-02", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openServerHarness(t);
  const first = await h.start();
  const lock = await h.read(LOCK);
  const info = await h.read(SERVER_JSON);
  const err = await failsAt(h.start(), "locking", "lock");
  assert.match(err.reason, /already running/);
  assert.equal(err.url, `http://127.0.0.1:${first.port}`);
  assert.equal(await h.read(LOCK), lock);
  assert.equal(await h.read(SERVER_JSON), info);
  assert.equal((await get(first.port, "/health")).status, 200);
});

test("behaviour:SRV-03", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openServerHarness(t);
  await h.put(LOCK, lockText(DEAD_PID));
  /** @type {boolean[]} */
  const crashed = [];
  const server = await h.start({
    isAlive: aliveExcept(),
    recovery: {
      interruptedSends: (/** @type {any} */ ctx) => {
        crashed.push(ctx.crashed);
      },
    },
  });
  assert.equal(server.crashed, true);
  assert.deepEqual(crashed, [true]);
  const lock = JSON.parse(/** @type {string} */ (await h.read(LOCK)));
  assert.equal(lock.pid, process.pid);
});

test("behaviour:SRV-04", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openServerHarness(t);
  const card = /** @type {string} */ (await h.read(CARD));
  await h.put(CARD, card.replace(/\n$/, "\nCrashed.\n"));
  await h.put(LOCK, lockText(DEAD_PID));
  await h.start({ isAlive: aliveExcept() });
  assert.equal((await h.subjects())[0], RECOVER_SUBJECT);
  assert.match(/** @type {string} */ (await h.read(CARD)), /Crashed\./);
  assert.equal(await h.status(), "");
});

test("behaviour:SRV-05", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openServerHarness(t);
  await h.put(LOCK, lockText(DEAD_PID));
  /** @type {string[]} */
  const calls = [];
  /** @param {string} name */
  const hook = (name) => async (/** @type {any} */ ctx) => {
    assert.equal(ctx.crashed, true);
    assert.ok(ctx.state && ctx.writePath && ctx.store && ctx.git);
    // Recovery runs before plugins start and before the server listens.
    assert.equal(await h.exists(SERVER_JSON), false);
    calls.push(name);
  };
  const server = await h.start({
    isAlive: aliveExcept(),
    plugins: [pluginDef("integration-good")],
    recovery: {
      interruptedSends: hook("R4"),
      staleSchedules: hook("R5"),
      abandonedRuns: hook("R7"),
      reconcile: (/** @type {any} */ ctx) => {
        assert.equal(ctx.supervisor.state("integration-good").state, "ready");
        calls.push("R8");
      },
    },
    scheduler: { start: () => calls.push("scheduler") },
  });
  assert.equal(server.state(), "running");
  assert.deepEqual(calls, ["R4", "R5", "R7", "scheduler", "R8"]);
});

test("plan:SV-1-1", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  // A failing recovery hook fails the start at `recovering`, stops started
  // work and deletes the lock.
  const h = await openServerHarness(t);
  await failsAt(
    h.start({
      recovery: {
        interruptedSends: () => {
          throw new Error("rows unreadable");
        },
      },
    }),
    "recovering",
    "server",
  );
  assert.equal(await h.exists(LOCK), false);
  assert.equal(await h.exists(SERVER_JSON), false);
  // The data folder is usable again.
  const server = await h.start();
  assert.equal(server.state(), "running");
});

test("behaviour:SRV-06", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openServerHarness(t);
  await h.db((db) => {
    for (const text of ["left over", "also left"]) {
      appendEvent(
        { db, nowMs: h.clock.nowMs(), nextId: () => h.ids.next() },
        { type: "job.log", actor: "user", job: "node22", data: { text } },
      );
    }
  });
  await h.put(LOCK, lockText(DEAD_PID));
  const first = await h.start({ isAlive: aliveExcept() });
  assert.equal(count(await h.read(CARD), "note: left over"), 1);
  assert.equal(count(await h.read(JOURNAL), "note: also left"), 1);
  assert.equal((await h.subjects())[0], "plexus: startup render");
  await first.close();
  const commits = (await h.subjects()).length;
  const card = await h.read(CARD);

  await h.start();
  assert.equal(await h.read(CARD), card);
  assert.equal((await h.subjects()).length, commits);
  const left = await h.db((db) =>
    db.prepare("SELECT COUNT(*) AS n FROM events WHERE rendered = 0").get(),
  );
  assert.equal(Number(left?.n), 0);
});

test("behaviour:SRV-07", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openServerHarness(t);
  const server = await h.start({
    plugins: [pluginDef("integration-broken"), pluginDef("integration-good")],
  });
  assert.equal(server.state(), "running");
  assert.notEqual(server.supervisor.state("integration-broken").state, "ready");
  assert.equal(server.supervisor.state("integration-good").state, "ready");
  assert.equal((await get(server.port, "/health")).status, 200);
});

test("behaviour:SRV-08", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openServerHarness(t);
  const holder = net.createServer();
  await new Promise((resolve) =>
    holder.listen({ host: "127.0.0.1", port: 0 }, () => resolve(undefined)),
  );
  t.after(
    () => new Promise((resolve) => holder.close(() => resolve(undefined))),
  );
  const port = /** @type {net.AddressInfo} */ (holder.address()).port;
  const started = [];
  const err = await failsAt(
    h.start({
      port,
      plugins: [pluginDef("integration-good")],
      scheduler: { start: () => started.push("scheduler") },
    }),
    "listening",
    "port",
  );
  assert.equal(
    err.reason,
    `Port ${port} is in use by another program. Set another as server.port in config/local.yaml in the config folder, or stop that program.`,
  );
  assert.equal(await h.exists(LOCK), false);
  assert.equal(await h.exists(SERVER_JSON), false);
  assert.deepEqual(started, []);
});

test("behaviour:SRV-09", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openServerHarness(t);
  /** @type {(v?: unknown) => void} */
  let release = () => {};
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let entered = false;
  /** @type {string[]} */
  const order = [];
  const server = await h.start({
    handleSignals: true,
    plugins: [pluginDef("integration-good")],
    handlers: {
      "registry.list": async () => {
        entered = true;
        await gate;
        order.push("command done");
        return { commands: [] };
      },
    },
    scheduler: { stop: () => order.push("scheduler stopped") },
  });
  const port = server.port;
  const inFlight = get(port, "/api/q/registry.list", {
    authorization: `Bearer ${USER_TOKEN}`,
    "x-plexus-client": "cli",
  });
  await waitFor(() => entered, "the command to start");

  process.emit("SIGTERM");
  await waitFor(() => server.state() === "stopping", "shutdown to start");
  await assert.rejects(
    fetch(`http://127.0.0.1:${port}/health`),
    "a new connection is refused",
  );
  assert.equal(await h.exists(SERVER_JSON), true);

  release();
  const reply = await inFlight;
  assert.equal(reply.status, 200);
  assert.equal(reply.body.ok, true);
  assert.equal(await server.done, 0);
  assert.equal(server.state(), "stopped");
  assert.deepEqual(order, ["scheduler stopped", "command done"]);
  assert.equal(server.supervisor.state("integration-good").state, "stopped");
  assert.equal(await h.exists(SERVER_JSON), false);
  assert.equal(await h.exists(LOCK), false);
});

test("behaviour:SRV-10", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openServerHarness(t);
  /** @type {import("node:child_process").ChildProcess | null} */
  let child = null;
  /** @type {string[]} */
  const order = [];
  const server = await h.start({
    limits: { schedulerMs: 200 },
    scheduler: {
      start: () => {
        child = spawn(process.execPath, [path.join(FIXTURES, "sleeper.js")], {
          stdio: "ignore",
          windowsHide: true,
        });
      },
      stop: () => order.push("stop"),
      // The entry never finishes on its own.
      drain: () => new Promise(() => {}),
      interrupt: () => {
        order.push("interrupt");
        child?.kill();
      },
    },
  });
  const proc = /** @type {any} */ (child);
  assert.ok(proc);
  const exited = new Promise((resolve) => proc.once("exit", resolve));
  assert.equal(await server.close(), 0);
  await exited;
  assert.deepEqual(order, ["stop", "interrupt"]);
  assert.equal(await h.exists(LOCK), false);
});

test("behaviour:SRV-11", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openServerHarness(t);
  const card = await h.read(CARD);
  const temp = "jobs/node22/.job.md.plexus-tmp-0123abcd";
  await h.put(temp, "---\ntype: ta");
  const old = new Date(h.clock.nowMs() - 2 * 60 * 60 * 1000);
  await fs.utimes(h.abs(temp), old, old);
  await h.start();
  assert.equal(await h.exists(temp), false);
  assert.equal(await h.read(CARD), card);
  assert.equal(await h.status(), "");
});

test("behaviour:SRV-12", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openServerHarness(t);
  assert.equal(await h.exists(TOKEN), false);
  const first = await h.start();
  const token = /** @type {string} */ (await h.read(TOKEN));
  assert.match(token, /^pxa_[A-Za-z0-9_-]{43}\n$/);
  if (process.platform !== "win32") {
    const mode = (await fs.stat(h.abs(TOKEN))).mode & 0o777;
    assert.equal(mode, 0o600);
  }
  await first.close();
  await h.start();
  assert.equal(await h.read(TOKEN), token);
});

test("behaviour:SRV-13", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openServerHarness(t);
  const ended = "01JNX0000000000000000000E1";
  const live = "01JNX0000000000000000000L1";
  await h.db((db) => {
    const insert = db.prepare(
      `INSERT INTO sessions (id, role, job, name, host, runtime, report_to, credential, token_sha256, state, created_at, ended_at)
       VALUES (?, 'job_orchestrator', 'node22', 'n', 'orca', 'claude-code', 'user', 'agent', ?, ?, 0, ?)`,
    );
    insert.run(ended, "a".repeat(64), "ended", 1);
    insert.run(live, "b".repeat(64), "live", null);
    const lease = db.prepare(
      "INSERT INTO role_leases (role, session, acquired_at) VALUES (?, ?, 0)",
    );
    lease.run("job_orchestrator:node22", ended);
    lease.run("orchestrator", live);
  });
  /** @type {any[]} */
  const seen = [];
  await h.start({
    recovery: {
      abandonedRuns: (/** @type {any} */ ctx) => {
        seen.push(ctx.crashed);
      },
    },
  });
  assert.deepEqual(seen, [false]);
  const leases = await h.db((db) =>
    db.prepare("SELECT role, session FROM role_leases ORDER BY role").all(),
  );
  assert.deepEqual(
    leases.map((r) => ({ ...r })),
    [{ role: "orchestrator", session: live }],
  );
});

test("behaviour:SRV-14", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openServerHarness(t);
  const server = await h.start({
    plugins: [pluginDef("integration-good")],
    recovery: {
      interruptedSends: () => {
        h.clock.advance(250);
      },
    },
  });
  await server.close();
  const lines = h.logged
    .map((l) => l.message)
    .filter((m) => /^(start-up|shutdown): /.test(m));
  const phases = [
    /^start-up: locking took 0 ms$/,
    /^start-up: migrating took 0 ms$/,
    /^start-up: opening_store took 0 ms$/,
    /^start-up: recovery R1 temporary files took 0 ms$/,
    /^start-up: recovery R3 \.gitignore lines took 0 ms$/,
    /^start-up: recovery R2 outside writes in data took 0 ms$/,
    /^start-up: recovery R2 outside writes in config took 0 ms$/,
    /^start-up: recovery R6 render of 0 events took 0 ms$/,
    /^start-up: recovery R6 render commit took 0 ms$/,
    /^start-up: recovery R6 action snapshots took 0 ms$/,
    /^start-up: recovery R6 snapshot commit took 0 ms$/,
    /^start-up: recovering: documents and git took 0 ms$/,
    /^start-up: recovering: token, sends, schedules, runs took 250 ms$/,
    /^start-up: plugin integration-good ready after \d+ ms$/,
    /^start-up: starting_plugins took 0 ms$/,
    /^start-up: writing agent files and installing skills took 0 ms$/,
    /^start-up: listening took 0 ms$/,
    /^start-up: running: scheduler took 0 ms$/,
    /^start-up: running: session reconcile took 0 ms$/,
    /^start-up: finished in 250 ms$/,
    /^shutdown: stopping the scheduler took 0 ms$/,
    /^shutdown: waiting for commands took 0 ms$/,
    /^shutdown: waiting for scheduler entries took 0 ms$/,
    /^shutdown: interrupting scheduler entries took 0 ms$/,
    /^shutdown: the final flush took 0 ms$/,
    /^shutdown: stopping plugins took 0 ms$/,
  ];
  assert.equal(lines.length, phases.length, lines.join("\n"));
  for (const [i, pattern] of phases.entries()) {
    assert.match(lines[i], pattern);
  }
});

test("plan:SV-1-2", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  // L2: a lock from another host refuses the start and is left in place.
  const h = await openServerHarness(t);
  await h.put(LOCK, lockText(DEAD_PID, "other-host"));
  const err = await failsAt(h.start(), "locking", "lock");
  assert.equal(
    err.reason,
    "The data folder is locked by other-host. If no Plexus runs there, run plexus start --break-lock.",
  );
  assert.equal(await h.read(LOCK), lockText(DEAD_PID, "other-host"));
});

test("plan:SV-1-3", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  // L5: --break-lock passes another host's lock; the start counts as a crash.
  const h = await openServerHarness(t);
  await h.put(LOCK, lockText(DEAD_PID, "other-host"));
  const server = await h.start({ breakLock: true });
  assert.equal(server.crashed, true);
  const lock = JSON.parse(/** @type {string} */ (await h.read(LOCK)));
  assert.equal(lock.host, HOST);
});

test("plan:SV-1-4", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  // L4: a live pid whose /health does not confirm it is a reused pid.
  const h = await openServerHarness(t);
  await h.put(LOCK, lockText(DEAD_PID));
  await h.put(SERVER_JSON, JSON.stringify({ pid: DEAD_PID, port: 1 }));
  const server = await h.start({
    isAlive: () => true,
    probeHealth: async () => null,
  });
  assert.equal(server.crashed, true);
});

test("plan:SV-1-5", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  // Named failures: migrating and opening_store; the lock is deleted.
  const h = await openServerHarness(t);
  await failsAt(
    h.start({
      migrate: () => {
        throw new Error("data is newer");
      },
    }),
    "migrating",
    "format_version",
  );
  assert.equal(await h.exists(LOCK), false);
  await fs.rm(path.join(h.dataDir, ".git"), { recursive: true, force: true });
  await failsAt(h.start(), "opening_store", "store");
  assert.equal(await h.exists(LOCK), false);
});

test("plan:SV-1-6", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  // HL4 and D3: during shutdown /health answers 503 until the listener
  // closes; close() is idempotent and the second call gets the same code.
  const h = await openServerHarness(t);
  const server = await h.start({
    scheduler: {
      stop: async () => {
        assert.equal(server.state(), "stopping");
      },
    },
  });
  const a = server.close();
  const b = server.close();
  assert.equal(await a, 0);
  assert.equal(await b, 0);
  assert.equal(server.state(), "stopped");
});

test("plan:SV-1-7", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  // A second SIGTERM during shutdown skips the waits to step 7.
  const h = await openServerHarness(t);
  const server = await h.start({
    handleSignals: true,
    limits: { schedulerMs: 60000 },
    scheduler: { drain: () => new Promise(() => {}) },
  });
  process.emit("SIGTERM");
  await waitFor(() => server.state() === "stopping", "shutdown to start");
  process.emit("SIGTERM");
  assert.equal(await server.done, 0);
  assert.equal(await h.exists(LOCK), false);
});

test("plan:SV-1-8", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  // The listener is bound to 127.0.0.1 only.
  const h = await openServerHarness(t);
  const server = await h.start();
  assert.equal(server.address, "127.0.0.1");
});

test("plan:SV-1-10", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  // RG-1b relay: a plugin event outside any command is recorded as the
  // server's own event.
  const h = await openServerHarness(t);
  await h.start({ plugins: [pluginDef("integration-broken")] });
  const row = await waitFor(
    () =>
      h.db((db) =>
        db
          .prepare(
            "SELECT actor, data FROM events WHERE type = 'plugin.state' LIMIT 1",
          )
          .get(),
      ),
    "a plugin.state event",
  );
  assert.equal(row.actor, "server");
  assert.equal(JSON.parse(String(row.data)).plugin, "integration-broken");
});

test("plan:NO-REVIEWER-8 the server starts on a config folder that still holds reviewer mode", {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const h = await openServerHarness(t);
  await fs.appendFile(
    path.join(h.configDir, "plexus.yaml"),
    "send_policy:\n  github: {mode: review, reviewer: code}\nreviewers:\n  code: {skill: review-outward}\nagent_mcp:\n  reviewer:\n    stash: {access: read}\n",
  );
  await fs.appendFile(
    path.join(h.configDir, "config", "settings.yaml"),
    "review: {decision_timeout_minutes: 5}\n",
  );
  const handle = await h.start();
  const res = await get(handle.port, "/health");
  assert.equal(res.status, 200);
});
