// TR-1a: the tray's main process against a fake server (ux/tray.md
// sections 1, 2, 6 and 9).

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createClock } from "../../../plexus/test/helpers/clock.js";
import { createTray, RESTART_WAIT_MS } from "../../src/main/tray.js";
import { startFakeServer } from "./fake-server.js";

const TOKEN = `pxu_${"A".repeat(43)}`;

/** @param {() => boolean} cond @param {string} what */
async function waitFor(cond, what) {
  for (let i = 0; i < 20000; i++) {
    if (cond()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${what}`);
}

/**
 * @param {import("node:test").TestContext} t
 * @param {{ token?: string | null, runStart?: () => Promise<{ code: number, stdout: string, stderr: string }> }} [o]
 */
async function setup(t, o = {}) {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), "px-"));
  const clock = createClock();
  /** @type {{ fn: () => void, at: number }[]} */
  const queue = [];
  const timers = {
    /** @param {() => void} fn @param {number} ms */
    setTimeout(fn, ms) {
      const h = { fn, at: clock.nowMs() + ms };
      queue.push(h);
      return h;
    },
    /** @param {any} h */
    clearTimeout(h) {
      const i = queue.indexOf(h);
      if (i >= 0) queue.splice(i, 1);
    },
  };
  /** Runs every pending timer, advancing the clock to each. */
  const runTimers = () => {
    const due = queue.splice(0).sort((a, b) => a.at - b.at);
    for (const h of due) {
      if (h.at > clock.nowMs()) clock.set(h.at);
      h.fn();
    }
  };
  /** @type {string[]} */
  const logs = [];
  /** @type {any[]} */
  const notifications = [];
  /** @type {any[]} */
  const rendered = [];
  /** @type {string[]} */
  const accounts = [];
  const token = o.token === undefined ? TOKEN : o.token;
  const secrets = {
    /** @param {string} account */
    async get(account) {
      accounts.push(account);
      return token;
    },
  };
  /** @type {import("./fake-server.js").FakeServer[]} */
  const servers = [];
  const tray = createTray({
    data,
    secrets,
    clock,
    timers,
    shell: {
      render: (s) => rendered.push(structuredClone(s)),
      notify: (n) => notifications.push(structuredClone(n)),
    },
    log: (line) => logs.push(line),
    runStart:
      o.runStart ??
      (async () => ({ code: 0, stdout: "Plexus running\n", stderr: "" })),
  });
  t.after(async () => {
    tray.close();
    for (const s of servers) await s.kill();
    await fs.rm(data, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  });
  /** @param {Partial<import("./fake-server.js").FakeServerOptions>} [opts] */
  const serve = async (opts = {}) => {
    const s = await startFakeServer({ data, token: TOKEN, ...opts });
    servers.push(s);
    return s;
  };
  return {
    data,
    clock,
    tray,
    serve,
    runTimers,
    pending: () => queue.length,
    logs,
    notifications,
    rendered,
    accounts,
    state: () => tray.snapshot().state,
  };
}

test("ux:UX-tray-01 Stopped without server.json, Running after Start, Crashed with one notification when /health stops answering", async (t) => {
  /** @type {import("./fake-server.js").FakeServer | null} */
  let server = null;
  const h = await setup(t, {
    runStart: async () => {
      server = await h.serve();
      return { code: 0, stdout: "Plexus running at x\n", stderr: "" };
    },
  });
  await h.tray.check();
  assert.equal(h.state(), "Stopped");
  assert.equal(h.tray.snapshot().status, "Plexus is stopped");

  const starting = h.tray.start();
  assert.equal(h.state(), "Starting");
  assert.equal(h.tray.snapshot().status, "Starting Plexus…");
  await starting;
  await waitFor(() => h.state() === "Running", "Running");
  assert.equal(h.tray.snapshot().status, "Plexus is running · v1.0.0");
  assert.equal(h.notifications.length, 0);

  await /** @type {any} */ (server).kill();
  await h.tray.check();
  assert.equal(h.state(), "Crashed");
  assert.equal(h.tray.snapshot().status, "Plexus stopped unexpectedly");
  h.runTimers();
  await h.tray.check();
  await h.tray.check();
  assert.equal(h.state(), "Crashed");
  assert.deepEqual(h.notifications, [
    { text: "Plexus stopped unexpectedly", buttons: ["Start", "Open log"] },
  ]);
});

test("ux:UX-tray-02 Not signed in without a user token in the secret store", async (t) => {
  const h = await setup(t, { token: null });
  await h.serve();
  await h.tray.check();
  assert.equal(h.state(), "Not signed in");
  assert.equal(
    h.tray.snapshot().status,
    "Plexus cannot find your sign-in. Run plexus init.",
  );
});

test("ux:UX-tray-02 Not signed in when the server answers 401", async (t) => {
  const h = await setup(t, { token: `pxu_${"B".repeat(43)}` });
  await h.serve();
  await h.tray.check();
  await waitFor(() => h.state() === "Not signed in", "Not signed in");
  assert.equal(
    h.tray.snapshot().status,
    "Plexus cannot find your sign-in. Run plexus init.",
  );
  assert.equal(h.notifications.length, 0);
});

test("ux:UX-tray-04 neither the tray's log nor anything sent towards a renderer contains the user token", async (t) => {
  const h = await setup(t, {
    runStart: async () => {
      await h.serve({ pid: 2 });
      return { code: 0, stdout: "Plexus running at x\n", stderr: "" };
    },
  });
  const server = await h.serve({
    pid: 1,
    needsYou: [{ kind: "approval", id: "a1" }],
  });
  await h.tray.check();
  await waitFor(() => h.state() === "Needs you", "Needs you");
  server.change();
  h.runTimers();
  await h.tray.restart();
  await server.kill();
  await h.tray.check();
  h.runTimers();
  await h.tray.check();
  await h.tray.start();
  await h.tray.stop();
  h.tray.close();

  const seen = JSON.stringify({
    logs: h.logs,
    notifications: h.notifications,
    rendered: h.rendered,
    snapshot: h.tray.snapshot(),
  });
  assert.ok(h.logs.length > 0, "the session wrote log lines");
  assert.ok(h.rendered.length > 0, "the session rendered states");
  assert.equal(seen.includes(TOKEN), false);
  assert.equal(seen.includes(TOKEN.slice(4)), false);
  for (const key of Object.keys(h.tray)) {
    const value = /** @type {any} */ (h.tray)[key];
    assert.equal(typeof value, "function", `tray.${key} is a function`);
  }
  assert.equal(JSON.stringify(h.tray).includes(TOKEN), false);
});

test("plan:TR-1a-1 the token comes from the secret store account user-token and every request carries it and X-Plexus-Client: tray", async (t) => {
  const h = await setup(t);
  const server = await h.serve();
  await h.tray.check();
  await waitFor(() => h.state() === "Running", "Running");
  await h.tray.stop();
  assert.deepEqual([...new Set(h.accounts)], ["user-token"]);
  const paths = server.requests.map((r) => r.url.split("?")[0]);
  assert.ok(paths.includes("/health"));
  assert.ok(paths.includes("/api/events"));
  assert.ok(paths.includes("/api/q/board.show"));
  assert.ok(paths.includes("/api/cmd/server.stop"));
  for (const r of server.requests) {
    // SCR-089: `/health` is called as the core's findServer calls it.
    const api = r.url !== "/health";
    assert.equal(
      r.headers.authorization,
      api ? `Bearer ${TOKEN}` : undefined,
      r.url,
    );
    assert.equal(r.headers["x-plexus-client"], api ? "tray" : undefined, r.url);
    assert.equal(r.headers.host, `127.0.0.1:${server.port}`, r.url);
  }
});

test("plan:TR-1a-2 needs-you items come from board.show, refetched on change frames at most once per second", async (t) => {
  const h = await setup(t);
  const server = await h.serve();
  await h.tray.check();
  await waitFor(() => h.state() === "Running", "Running");
  const boards = () =>
    server.requests.filter((r) => r.url.startsWith("/api/q/board.show")).length;
  assert.equal(boards(), 1);

  server.setNeedsYou([
    { kind: "approval", id: "a1", text: "one", command: "outbox.approve" },
    { kind: "approval", id: "a2", text: "two", command: "outbox.approve" },
    { kind: "approval", id: "a3", text: "three", command: "outbox.approve" },
  ]);
  server.change();
  server.change();
  await waitFor(() => h.pending() > 0, "a throttled refetch");
  assert.equal(boards(), 1, "no second fetch within the second");
  h.runTimers();
  await waitFor(() => h.state() === "Needs you", "Needs you");
  assert.equal(boards(), 2);
  assert.equal(h.tray.snapshot().status, "Plexus is running · 3 need you");
  assert.equal(h.tray.snapshot().needsYou.length, 3);
});

test("plan:TR-1a-3 after a tray stop the state is Stopped with no notification", async (t) => {
  /** @type {import("./fake-server.js").FakeServer} */
  let server;
  const h = await setup(t);
  server = await h.serve({
    onCommand: (name) => {
      if (name === "server.stop") void server.stop();
    },
  });
  await h.tray.check();
  await waitFor(() => h.state() === "Running", "Running");
  await h.tray.stop();
  await waitFor(() => server.openStreams() === 0, "stream closed");
  h.runTimers();
  await h.tray.check();
  assert.equal(h.state(), "Stopped");
  assert.equal(h.notifications.length, 0);
});

test("plan:TR-1a-4 during a tray restart the status line reads Restarting Plexus… and no crash is reported", async (t) => {
  const h = await setup(t);
  const first = await h.serve({ pid: 1 });
  await h.tray.check();
  await waitFor(() => h.state() === "Running", "Running");
  await h.tray.restart();
  assert.equal(h.tray.snapshot().status, "Restarting Plexus…");
  await first.stop();
  h.runTimers();
  await h.tray.check();
  assert.equal(h.tray.snapshot().status, "Restarting Plexus…");
  await h.serve({ pid: 2 });
  await h.tray.check();
  await waitFor(() => {
    h.runTimers(); // the next check, then the board read
    return h.state() === "Running";
  }, "Running again");
  assert.equal(h.tray.snapshot().status, "Plexus is running · v1.0.0");
  assert.deepEqual(h.notifications, [
    { text: "Plexus restarted · v1.0.0", buttons: [] },
  ]);
});

test("iter:TRAY-RESTART-1 a restart that is over before the next check still shows as Starting, and is confirmed once", async (t) => {
  const h = await setup(t);
  const first = await h.serve({ pid: 1 });
  await h.tray.check();
  await waitFor(() => h.state() === "Running", "Running");
  await h.tray.restart();
  await first.stop();
  await h.serve({ pid: 2 });
  await waitFor(() => h.state() === "Starting", "Starting");
  assert.equal(h.tray.snapshot().status, "Restarting Plexus…");
  assert.equal(h.notifications.length, 0);
  h.runTimers();
  await waitFor(() => h.notifications.length > 0, "the notice");
  await waitFor(() => {
    h.runTimers(); // the next check, then the board read
    return h.state() === "Running";
  }, "Running again");
  await h.tray.check();
  assert.deepEqual(h.notifications, [
    { text: "Plexus restarted · v1.0.0", buttons: [] },
  ]);
});

test("iter:TRAY-RESTART-2 a restart that does not finish in 30 seconds says so, whether the server is gone or never stopped", async (t) => {
  for (const gone of [true, false]) {
    const h = await setup(t);
    const first = await h.serve({ pid: 1 });
    await h.tray.check();
    await waitFor(() => h.state() === "Running", "Running");
    await h.tray.restart();
    if (gone) {
      await first.stop();
      await h.tray.check();
      assert.equal(h.state(), "Starting");
    }
    assert.equal(h.notifications.length, 0);
    h.clock.advance(RESTART_WAIT_MS);
    await h.tray.check();
    await h.tray.check();
    assert.equal(h.state(), gone ? "Crashed" : "Running");
    assert.deepEqual(h.notifications, [
      gone
        ? {
            text: "Plexus has not started again after the restart",
            buttons: ["Start", "Open log"],
          }
        : { text: "Plexus did not restart", buttons: ["Open log"] },
    ]);
  }
});

test("plan:TR-1a-5 a failed Start leaves the state and shows the log's last line", async (t) => {
  const h = await setup(t, {
    runStart: async () => ({
      code: 8,
      stdout: "",
      stderr:
        'plexus: unavailable: start-up failed at listen\n{"msg":"Port 7420 is in use"}\n',
    }),
  });
  await h.tray.check();
  assert.equal(h.state(), "Stopped");
  await h.tray.start();
  assert.equal(h.state(), "Stopped");
  assert.deepEqual(h.notifications, [
    {
      text: 'Plexus did not start. The log says: {"msg":"Port 7420 is in use"}',
      buttons: ["Open log"],
    },
  ]);
});

test("plan:TR-1a-6 a Start refused for a newer data folder is Upgrade needed", async (t) => {
  const h = await setup(t, {
    runStart: async () => ({
      code: 8,
      stdout: "",
      stderr:
        "plexus: unavailable: start-up failed at migrate: data is format 3; this Plexus supports 2; upgrade Plexus\n",
    }),
  });
  await h.tray.check();
  await h.tray.start();
  assert.equal(h.state(), "Upgrade needed");
  assert.equal(
    h.tray.snapshot().status,
    "Plexus needs an upgrade. See the log.",
  );
  assert.deepEqual(h.notifications, [
    {
      text: "Plexus needs an upgrade to open this data folder.",
      buttons: ["Open log"],
    },
  ]);
});

test("plan:TR-1a-7 a dropped stream while /health answers reconnects with Last-Event-ID and no notification", async (t) => {
  const h = await setup(t);
  const server = await h.serve();
  await h.tray.check();
  await waitFor(() => h.state() === "Running", "Running");
  const boards = () =>
    server.requests.filter((r) => r.url.startsWith("/api/q/board.show")).length;
  server.change();
  await waitFor(() => h.pending() > 0, "a throttled refetch");
  h.runTimers();
  await waitFor(() => boards() === 2, "the refetch");
  server.dropStreams();
  await waitFor(
    () => server.openStreams() === 0 && h.pending() > 0,
    "a reconnect timer",
  );
  h.runTimers();
  await waitFor(() => server.openStreams() === 1, "reconnected");
  const streams = server.requests.filter((r) => r.url === "/api/events");
  assert.equal(streams.length, 2);
  assert.equal(streams[1].headers["last-event-id"], "6");
  assert.equal(h.state(), "Running");
  assert.equal(h.notifications.length, 0);
});

test("plan:TR-1a-8 Start when a server is already running says so and connects", async (t) => {
  const h = await setup(t, {
    runStart: async () => ({
      code: 0,
      stdout: "already running at http://127.0.0.1:7420\n",
      stderr: "",
    }),
  });
  await h.serve({ pid: 777 });
  await h.tray.start();
  await waitFor(() => h.state() === "Running", "Running");
  assert.equal(h.tray.snapshot().status, "Plexus is already running (pid 777)");
});
