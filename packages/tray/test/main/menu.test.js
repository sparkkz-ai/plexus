// TR-1b: the tray menu against a fake server (ux/tray.md sections 3
// and 6) and start at login through the core (section 9, constraint 6).

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createClock } from "../../../plexus/test/helpers/clock.js";
import { createLoginItem } from "../../src/main/index.js";
import { createMenu } from "../../src/main/menu.js";
import { createTray } from "../../src/main/tray.js";
import { startFakeServer } from "./fake-server.js";

const TOKEN = `pxu_${"B".repeat(43)}`;
const LINK = "http://127.0.0.1:1/pair?code=abc";

/** @param {() => boolean} cond @param {string} what */
async function waitFor(cond, what) {
  for (let i = 0; i < 20000; i++) {
    if (cond()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${what}`);
}

/** @param {string} kind @param {string | null} id @param {string} text */
const item = (kind, id, text) => ({ kind, id, text, command: null });

/**
 * @param {import("node:test").TestContext} t
 * @param {{ token?: string | null, confirm?: boolean, windows?: any, runStart?: () => Promise<any> }} [o]
 */
async function setup(t, o = {}) {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), "px-"));
  const clock = createClock();
  const timers = {
    /** @param {() => void} _fn @param {number} _ms */
    setTimeout: (_fn, _ms) => ({}),
    clearTimeout: () => {},
  };
  /** @type {any[]} */
  const notifications = [];
  /** @type {string[]} */
  const logs = [];
  /** @type {string[]} */
  const opened = [];
  /** @type {string[]} */
  const copied = [];
  /** @type {string[]} */
  const confirms = [];
  /** @type {string[]} */
  const paths = [];
  /** @type {string[]} */
  const commands = [];
  let quits = 0;
  let starts = 0;
  const token = o.token === undefined ? TOKEN : o.token;
  /** @type {import("./fake-server.js").FakeServer[]} */
  const servers = [];
  const tray = createTray({
    data,
    secrets: { get: async () => token },
    clock,
    timers,
    shell: {
      render: () => {},
      notify: (n) => notifications.push(structuredClone(n)),
    },
    log: (line) => logs.push(line),
    runStart:
      o.runStart ??
      (async () => {
        starts += 1;
        return { code: 1, stdout: "", stderr: "no\n" };
      }),
  });
  const menu = createMenu({
    tray,
    data,
    open: async (url) => {
      opened.push(url);
    },
    copy: (text) => {
      copied.push(text);
    },
    confirm: async (text) => {
      confirms.push(text);
      return o.confirm ?? true;
    },
    openPath: async (file) => {
      paths.push(file);
    },
    quit: () => {
      quits += 1;
    },
    notify: (n) => notifications.push(structuredClone(n)),
    log: (line) => logs.push(line),
    windows: o.windows,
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
    const s = await startFakeServer({
      data,
      token: TOKEN,
      results: { "auth.pairingLink": { url: LINK, expires_at: "x" } },
      onCommand: (name) => commands.push(name),
      ...opts,
    });
    servers.push(s);
    return s;
  };
  /** @param {string} label */
  const find = (label) => {
    const found = menu
      .template()
      .find((i) => i.label === label || i.id === label);
    assert.ok(found, `menu item ${label}`);
    return found;
  };
  return {
    data,
    tray,
    menu,
    serve,
    find,
    notifications,
    logs,
    opened,
    copied,
    confirms,
    paths,
    commands,
    quits: () => quits,
    starts: () => starts,
    state: () => tray.snapshot().state,
  };
}

/** @param {Awaited<ReturnType<typeof setup>>} h @param {string} state */
async function connect(h, state) {
  await h.tray.check();
  await waitFor(() => h.state() === state, state);
}

test("ux:UX-tray-03 3 needs-you items: the status line reads Plexus is running · 3 need you and the Needs you submenu lists 3 entries", async (t) => {
  const h = await setup(t);
  await h.serve({
    needsYou: [
      item("approval", "act_1", "Approve: Open the PR for the Node 22 upgrade"),
      item("proposal", "prop_1", "Config proposal: Add a release-notes skill"),
      item("question", "msg_1", "Question from worker on node22"),
    ],
  });
  await connect(h, "Needs you");
  const status = h.menu.template()[0];
  assert.equal(status.label, "Plexus is running · 3 need you");
  assert.equal(status.enabled, false);
  const needs = h.find("Needs you");
  assert.equal(needs.type, "submenu");
  assert.equal(needs.enabled, true);
  assert.equal(needs.submenu?.length, 3);
  assert.deepEqual(
    needs.submenu?.map((e) => e.label),
    [
      "⚑ Approve: Open the PR for the Node 22 upgrade",
      "⚑ Config proposal: Add a release-notes skill",
      "⚑ Question from worker on node22",
    ],
  );
});

test("plan:TR-1b-1 items are enabled as ux/tray.md section 3 says, in Stopped and in Running", async (t) => {
  const h = await setup(t);
  await h.tray.check();
  assert.equal(h.state(), "Stopped");
  /** @param {string} label */
  const on = (label) => h.find(label).enabled;
  assert.equal(h.menu.template()[0].label, "Plexus is stopped");
  assert.equal(h.menu.template()[0].enabled, false);
  assert.equal(on("Needs you"), false);
  assert.equal(on("Open dashboard"), false);
  assert.equal(on("Copy sign-in link"), false);
  assert.equal(on("Start Plexus"), true);
  assert.equal(on("Restart Plexus"), false);
  assert.equal(on("Open log"), true);
  assert.equal(on("Quit tray app"), true);
  assert.equal(h.find("Open dashboard").accelerator, "CmdOrCtrl+D");

  await h.serve();
  await connect(h, "Running");
  assert.equal(h.menu.template()[0].label, "Plexus is running · v1.0.0");
  assert.equal(on("Needs you"), false);
  assert.equal(on("Open dashboard"), true);
  assert.equal(on("Copy sign-in link"), true);
  assert.equal(on("Stop Plexus"), true);
  assert.equal(
    h.menu.template().some((i) => i.label === "Start Plexus"),
    false,
  );
  assert.equal(on("Restart Plexus"), true);
});

test("plan:TR-1b-2 Open dashboard and Copy sign-in link call auth.pairingLink; the link is opened or copied, never logged", async (t) => {
  const h = await setup(t);
  await h.serve();
  await connect(h, "Running");
  await h.menu.run(h.find("Open dashboard").id ?? "");
  assert.deepEqual(h.opened, [LINK]);
  await h.menu.run(h.find("Copy sign-in link").id ?? "");
  assert.deepEqual(h.copied, [LINK]);
  assert.deepEqual(h.commands, ["auth.pairingLink", "auth.pairingLink"]);
  assert.deepEqual(h.notifications, [
    {
      text: "Sign-in link copied. It works once, for 60 seconds.",
      buttons: [],
    },
  ]);
  assert.ok(!h.logs.join("\n").includes("code=abc"));
});

test("plan:TR-1b-3 Stop asks first and calls server.stop; Restart calls server.restart; Start runs plexus start", async (t) => {
  const h = await setup(t, { confirm: false });
  await h.serve();
  await connect(h, "Running");
  await h.menu.run(h.find("Stop Plexus").id ?? "");
  assert.deepEqual(h.confirms, [
    "Stop Plexus? Agent sessions cannot reach it while it is stopped.",
  ]);
  assert.deepEqual(h.commands, []);

  await h.menu.run(h.find("Restart Plexus").id ?? "");
  assert.deepEqual(h.commands, ["server.restart"]);

  const h2 = await setup(t, { confirm: true });
  const s2 = await h2.serve();
  await connect(h2, "Running");
  await h2.menu.run(h2.find("Stop Plexus").id ?? "");
  assert.deepEqual(h2.commands, ["server.stop"]);
  await s2.stop();
  await h2.tray.check();
  assert.equal(h2.state(), "Stopped");
  await h2.menu.run(h2.find("Start Plexus").id ?? "");
  assert.equal(h2.starts(), 1);
});

test("plan:TR-1b-4 Needs you entries: at most 10 then All in dashboard…; approvals and proposals go to their windows, others and All in dashboard… open the Needs-you page; without windows approvals and proposals open their routes", async (t) => {
  /** @type {string[]} */
  const windows = [];
  const h = await setup(t, {
    windows: {
      approval: (/** @type {string} */ id) => windows.push(`approval ${id}`),
      proposal: (/** @type {string} */ id) => windows.push(`proposal ${id}`),
    },
  });
  const items = [
    item("backup", null, "No backup yet"),
    item("failed_send", "act_9", "Send failed: push feature/node22"),
    item("plugin", "integration-github", "Plugin failed"),
    item("proposal", "prop_2", "Config proposal: x"),
  ];
  for (let i = 0; i < 8; i++) {
    items.push(item("approval", `act_${i}`, `Approve: ${i}`));
  }
  await h.serve({ needsYou: items });
  await connect(h, "Needs you");
  const sub = h.find("Needs you").submenu ?? [];
  assert.equal(sub.length, 11);
  assert.equal(sub[10].label, "All in dashboard…");
  // Drawer order (ux/README.md section 3.1).
  assert.equal(sub[0].label, "⚑ Approve: 0");
  const label = (/** @type {string} */ text) => {
    const e = sub.find((s) => s.label?.endsWith(text));
    assert.ok(e, text);
    return e.id ?? "";
  };
  assert.equal(
    sub.find((s) => s.label?.endsWith("Send failed: push feature/node22"))
      ?.label,
    "✕ Send failed: push feature/node22",
  );
  assert.equal(
    sub.some((s) => s.label === "⚠ No backup yet"),
    false,
    "items after the tenth are behind All in dashboard…",
  );

  await h.menu.run(label("Approve: 0"));
  await h.menu.run(label("Send failed: push feature/node22"));
  await h.menu.run(label("Config proposal: x"));
  assert.deepEqual(windows, [
    "approval act_0",
    "approval act_9",
    "proposal prop_2",
  ]);
  await h.menu.run(sub[10].id ?? "");
  assert.deepEqual(h.opened, [`${LINK}#/needs-you`]);

  const h2 = await setup(t);
  await h2.serve({
    needsYou: [
      item("plugin", "integration-github", "Plugin failed"),
      item("approval", "act_1", "Approve: 1"),
    ],
  });
  await connect(h2, "Needs you");
  const sub2 = h2.find("Needs you").submenu ?? [];
  assert.equal(sub2[1].label, "✕ Plugin failed");
  await h2.menu.run(sub2[1].id ?? "");
  await h2.menu.run(sub2[0].id ?? "");
  assert.deepEqual(h2.opened, [
    `${LINK}#/needs-you`,
    `${LINK}#/approvals/action:act_1`,
  ]);
});

test("plan:TR-1b-5 /health is called with no credential and no request carries Bearer null", async (t) => {
  /** @type {import("./fake-server.js").FakeServer | null} */
  let server = null;
  const h = await setup(t, {
    token: null,
    runStart: async () => {
      server = await h.serve();
      return { code: 0, stdout: "Plexus running\n", stderr: "" };
    },
  });
  await h.tray.start();
  const s = /** @type {import("./fake-server.js").FakeServer} */ (
    /** @type {unknown} */ (server)
  );
  assert.ok(s.requests.some((r) => r.url === "/health"));
  for (const r of s.requests) {
    assert.equal(r.headers.authorization, undefined, r.url);
  }
  assert.equal(h.state(), "Not signed in");
});

test("plan:TR-1b-6 Open log opens the latest file in .plexus/logs/; Quit tray app leaves the server running", async (t) => {
  const h = await setup(t);
  await h.serve();
  await connect(h, "Running");
  const logs = path.join(h.data, ".plexus", "logs");
  await fs.mkdir(logs, { recursive: true });
  const older = path.join(logs, "server-2026-01-01.log");
  const newer = path.join(logs, "server-2026-01-02.log");
  await fs.writeFile(older, "a\n");
  await fs.writeFile(newer, "b\n");
  await fs.utimes(older, 1000, 1000);
  await fs.utimes(newer, 2000, 2000);
  await h.menu.run(h.find("Open log").id ?? "");
  assert.deepEqual(h.paths, [newer]);
  await h.menu.run(h.find("Quit tray app").id ?? "");
  assert.equal(h.quits(), 1);
  assert.deepEqual(h.commands, []);
});

test("plan:TR-1b-7 start at login is the core's login item (cli.md section 6.2), not one of the tray's own", async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "px-home-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  /** @type {string[][]} */
  const runs = [];
  const login = createLoginItem({
    platform: "darwin",
    homedir: home,
    env: {},
    uid: 501,
    run: async (file, args) => {
      runs.push([file, ...args]);
    },
  });
  const data = path.join(home, "plexus-data");
  await login.install({ data, config: path.join(home, ".plexus") });
  const plist = path.join(
    home,
    "Library",
    "LaunchAgents",
    "plexus.server.plist",
  );
  assert.equal(await login.exists({ data, config: "" }), true);
  assert.match(
    await fs.readFile(plist, "utf8"),
    /<string>--foreground<\/string>/,
  );
  assert.deepEqual(runs, [["launchctl", "bootstrap", "gui/501", plist]]);
});
