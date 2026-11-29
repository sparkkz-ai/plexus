import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { logPath } from "../../../../../src/core/server/commands/index.js";
import { runCli } from "../../../../../src/front/cli/index.js";
import {
  lockText,
  openServerHarness,
  TEST_TIMEOUT_MS,
  waitFor,
} from "../../../../core/server/harness.js";
import { createClock } from "../../../../helpers/index.js";

const OPTS = { timeout: TEST_TIMEOUT_MS };
const DEAD_PID = 2147480000;
const LOCK = ".plexus/server.lock";

/**
 * Runs `plexus <argv>` against the harness folders.
 * @param {Awaited<ReturnType<typeof openServerHarness>>} h
 * @param {string[]} argv
 * @param {Record<string, any>} [deps]
 */
async function run(h, argv, deps = {}) {
  let stdout = "";
  let stderr = "";
  const code = await runCli(argv, {
    env: { PLEXUS_DATA: h.dataDir, PLEXUS_CONFIG_DIR: h.configDir },
    cwd: h.rootDir,
    homedir: path.join(h.rootDir, "home"),
    platform: "linux",
    version: "1.0.0",
    ids: () => h.ids.next(),
    stdout: {
      /** @param {string} s */ write(s) {
        stdout += s;
      },
    },
    stderr: {
      /** @param {string} s */ write(s) {
        stderr += s;
      },
    },
    ...deps,
  });
  return { code, stdout, stderr };
}

/**
 * The start dependencies for a test: a fake clock, a `sleep` that yields
 * without moving it (the test timeout bounds the wait), and `startServer`
 * starting a harness server with the CLI's options.
 * @param {Awaited<ReturnType<typeof openServerHarness>>} h
 * @param {Record<string, any>} [extra] Server options added to every start.
 */
function startDeps(h, extra = {}) {
  const clock = createClock("2027-03-03T10:02:00.000Z");
  /** @type {any[]} */
  const started = [];
  /** @type {any[]} */
  const startOptions = [];
  return {
    started,
    startOptions,
    deps: {
      clock,
      sleep: () => new Promise((resolve) => setTimeout(resolve, 10)),
      /** @param {Record<string, any>} o */
      startServer: async (o) => {
        startOptions.push(o);
        const handle = await h.start({
          ...extra,
          breakLock: o.breakLock,
          log: o.log,
        });
        started.push(handle);
        return handle;
      },
    },
  };
}

/** A child process stand-in for the detached spawn. */
function fakeChild() {
  const child = /** @type {any} */ (new EventEmitter());
  child.unrefCalled = false;
  child.unref = () => {
    child.unrefCalled = true;
  };
  return child;
}

test(
  "api:X1 plexus start when a server already runs exits 0",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    const first = await h.start();
    /** @type {any[]} */
    const spawned = [];
    const s = startDeps(h);
    const spawn = (/** @type {any[]} */ ...a) => {
      spawned.push(a);
      return fakeChild();
    };

    let r = await run(h, ["start"], { ...s.deps, spawn });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, `already running at ${first.url}\n`);
    assert.equal(spawned.length, 0);

    r = await run(h, ["start", "--foreground"], { ...s.deps, spawn });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, `already running at ${first.url}\n`);
    assert.equal(s.started.length, 0);
  },
);

test(
  "api:X2 plexus start replaces a stale lock and waits for /health",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await h.put(LOCK, lockText(DEAD_PID));
    const s = startDeps(h, {
      isAlive: (/** @type {number} */ pid) => pid !== DEAD_PID,
    });
    /** @type {any[]} */
    const spawned = [];
    const child = fakeChild();
    const spawn = (
      /** @type {string} */ file,
      /** @type {string[]} */ args,
      /** @type {any} */ options,
    ) => {
      spawned.push({ file, args, options });
      // The detached child runs `plexus start --foreground`.
      void run(h, args.slice(1), s.deps);
      return child;
    };

    const r = await run(h, ["start"], { ...s.deps, spawn });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(s.started.length, 1);
    const url = s.started[0].url;
    assert.equal(r.stdout, `Plexus running at ${url}\n`);
    assert.equal(spawned.length, 1);
    const [call] = spawned;
    assert.equal(call.file, process.execPath);
    assert.match(call.args[0], /plexus\.js$/);
    assert.deepEqual(call.args.slice(1), [
      "start",
      "--foreground",
      "--data",
      h.dataDir,
    ]);
    assert.equal(call.options.detached, true);
    assert.equal(call.options.windowsHide, true);
    assert.equal(call.options.stdio, "ignore");
    assert.equal(child.unrefCalled, true);
    const lock = JSON.parse(/** @type {string} */ (await h.read(LOCK)));
    assert.equal(lock.pid, process.pid);
    // The foreground server writes the day's JSON-lines log.
    const log = await fs.readFile(
      logPath(h.dataDir, s.deps.clock.nowMs()),
      "utf8",
    );
    for (const line of log.trim().split("\n")) JSON.parse(line);
  },
);

test(
  "api:X3 a lock held by another host; --break-lock starts",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await h.put(LOCK, lockText(4242, "other-host"));
    const s = startDeps(h);

    let r = await run(h, ["start", "--foreground"], s.deps);
    assert.equal(r.code, 8);
    assert.match(r.stderr, /other-host/);
    assert.match(r.stderr, /start-up failed at locking/);
    const log = await fs.readFile(
      logPath(h.dataDir, s.deps.clock.nowMs()),
      "utf8",
    );
    assert.match(log, /other-host/);

    const running = run(h, ["start", "--foreground", "--break-lock"], s.deps);
    await waitFor(() => s.started.length === 1, "server start");
    assert.equal(s.startOptions.at(-1).breakLock, true);
    await s.started[0].close();
    r = await running;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, `Plexus running at ${s.started[0].url}\n`);
  },
);

test(
  "plan:SV-6-7 plexus start that fails names the step and shows the log",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    const s = startDeps(h);
    const log = logPath(h.dataDir, s.deps.clock.nowMs());
    const spawn = () => {
      const child = fakeChild();
      setImmediate(async () => {
        await fs.mkdir(path.dirname(log), { recursive: true });
        const lines = [];
        for (let i = 0; i < 25; i++) {
          lines.push(
            JSON.stringify({ ts: "t", level: "info", msg: `line ${i}` }),
          );
        }
        lines.push(
          JSON.stringify({
            ts: "t",
            level: "error",
            msg: "start-up failed at migrating: boom. Run: plexus doctor --check format_version",
          }),
        );
        await fs.writeFile(log, `${lines.join("\n")}\n`);
        child.emit("exit", 8);
      });
      return child;
    };
    const r = await run(h, ["start"], { ...s.deps, spawn });
    assert.equal(r.code, 8);
    assert.match(r.stderr, /start-up failed at migrating/);
    assert.doesNotMatch(r.stderr, /line 5"/);
    assert.match(r.stderr, /line 6"/);
    assert.match(r.stderr, /line 24"/);
    assert.equal(r.stdout, "");
  },
);

test("plan:SV-6-8 plexus start gives up after 15 seconds", OPTS, async (t) => {
  const h = await openServerHarness(t);
  const s = startDeps(h);
  const r = await run(h, ["start"], {
    ...s.deps,
    spawn: () => fakeChild(),
    sleep: async (/** @type {number} */ ms) => {
      s.deps.clock.advance(ms);
    },
  });
  assert.equal(r.code, 8);
  assert.match(r.stderr, /15 s/);
  assert.ok(
    s.deps.clock.nowMs() - Date.parse("2027-03-03T10:02:00.000Z") >= 15000,
  );
});

test(
  "plan:SV-6-9 plexus stop and restart print a dashboard link",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    const server = await h.start();
    for (const [word, name] of [
      ["stop", "server.stop"],
      ["restart", "server.restart"],
    ]) {
      const r = await run(h, [word]);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(
        r.stdout,
        `Run this in the dashboard: ${server.url}/#/cmd/${name}\n`,
      );
    }
    assert.equal(server.state(), "running");
  },
);

test(
  "plan:FU-12-3 plexus start reports only failures logged since the spawn",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    const s = startDeps(h);
    const log = logPath(h.dataDir, s.deps.clock.nowMs());
    await fs.mkdir(path.dirname(log), { recursive: true });
    await fs.writeFile(
      log,
      `${JSON.stringify({
        ts: "2027-03-03T08:00:00+00:00",
        level: "error",
        msg: "start-up failed at locking: an old failure",
      })}\n`,
    );
    const spawn = () => {
      const child = fakeChild();
      setImmediate(() => child.emit("exit", 8));
      return child;
    };
    let r = await run(h, ["start"], { ...s.deps, spawn });
    assert.equal(r.code, 8);
    assert.doesNotMatch(r.stderr, /unavailable: start-up failed/);
    assert.match(r.stderr, /unavailable: The server did not answer/);

    const spawnFailing = () => {
      const child = fakeChild();
      setImmediate(async () => {
        await fs.appendFile(
          log,
          `${JSON.stringify({
            ts: "2027-03-03T10:02:00+00:00",
            level: "error",
            msg: "start-up failed at migrating: a new failure",
          })}\n`,
        );
        child.emit("exit", 8);
      });
      return child;
    };
    r = await run(h, ["start"], { ...s.deps, spawn: spawnFailing });
    assert.equal(r.code, 8);
    assert.match(r.stderr, /unavailable: start-up failed at migrating/);
  },
);
