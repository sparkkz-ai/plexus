// TR-4a: the Electron entry wired to the tray's tested modules, against a
// fake of Electron's calls (no Electron binary, no network, no real time).

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { run, userDataDir } from "../../src/app.js";
import { createFakeElectron } from "./fake-electron.js";

const LINK = "http://127.0.0.1:1/pair?code=abc";
const ORIGIN = "http://127.0.0.1:1";

/** @param {string} kind @param {string} id @param {string} text */
const needs = (kind, id, text) => ({ kind, id, text, command: null });

/**
 * @param {{ platform: string, dark?: boolean, lock?: boolean, proc?: EventEmitter, exitLog?: string[] }} o
 */
async function start(o) {
  const fake = createFakeElectron({
    lock: o.lock,
    mac: o.platform === "darwin",
    dark: o.dark,
  });
  /** @type {any} */
  const seen = {
    shell: null,
    needs: null,
    closed: 0,
    watched: 0,
    calls: [],
    snap: { state: "Running", status: "Plexus is running", needsYou: [] },
  };
  const tray = {
    snapshot: () => seen.snap,
    /** @param {Function} fn */
    onNeedsYou: (fn) => {
      seen.needs = fn;
    },
    /** @param {string} name */
    call: async (name) => {
      seen.calls.push(name);
      return { status: 200, json: { ok: true, result: { url: LINK } } };
    },
    origin: () => ORIGIN,
    authHeaders: () => null,
    notSignedIn() {},
    start: async () => {
      seen.calls.push("start");
    },
    stop: async () => {},
    restart: async () => {},
    watch: () => {
      seen.watched++;
    },
    close: () => {
      seen.closed++;
    },
  };
  /** @type {Function[]} */
  const timeouts = [];
  const result = await run({
    electron: fake.electron,
    platform: o.platform,
    packageName: "@sparkkz-ai/plexus-tray",
    createTrayMain: /** @type {any} */ (
      async (/** @type {any} */ a) => {
        seen.shell = a.shell;
        return { tray, data: "/data" };
      }
    ),
    clock: { nowMs: () => 1000 },
    proc: o.proc,
    appendExitLog: (/** @type {string} */ _file, /** @type {string} */ line) =>
      o.exitLog?.push(line),
    timers: {
      /** @param {Function} fn */
      setTimeout: (fn) => timeouts.push(fn),
      clearTimeout() {},
    },
    log: () => {},
  });
  return { fake, seen, result, timeouts, tray };
}

/** @param {any} menu @param {string} label */
function find(menu, label) {
  for (const item of menu.template) {
    if (item.label === label) return item;
    for (const sub of item.submenu ?? []) if (sub.label === label) return sub;
  }
  throw new Error(`no menu item ${label}`);
}

/** @param {() => boolean} cond */
async function until(cond) {
  for (let i = 0; i < 1000 && !cond(); i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(cond(), "timed out");
}

test("plan:TR-4a-7 a second instance quits at once and builds nothing", async () => {
  const { fake, seen, result } = await start({
    platform: "win32",
    lock: false,
  });
  assert.equal(result, null);
  assert.deepEqual(
    fake.calls.filter((c) => c[0] === "quit"),
    [["quit"]],
  );
  assert.equal(fake.trays.length, 0);
  assert.equal(seen.shell, null);
});

test("plan:TR-4a-8 the app sets its AppUserModelID and opens no window at start", async () => {
  const { fake, seen } = await start({ platform: "win32" });
  assert.deepEqual(
    fake.calls.find((c) => c[0] === "setAppUserModelId"),
    ["setAppUserModelId", "sparkkz-ai.plexus-tray"],
  );
  assert.equal(fake.windows.length, 0);
  assert.equal(fake.trays.length, 1);
  assert.equal(seen.watched, 1);
  assert.equal(fake.listeners("window-all-closed").length, 1);
});

test("plan:TR-4a-9 the status line is the tooltip and the menu is native, built from the template", async () => {
  const { fake, seen } = await start({ platform: "darwin" });
  const [tray] = fake.trays;
  assert.deepEqual(
    fake.calls.filter((c) => c[0] === "dock.hide"),
    [["dock.hide"]],
  );
  assert.equal(tray.events.click, undefined);
  seen.shell.render({
    state: "running",
    status: "Plexus is running",
    needsYou: [],
  });
  assert.equal(tray.tooltip, "Plexus is running");
  const copy = find(tray.menu, "Copy sign-in link");
  assert.equal(copy.accessibilityLabel, "Copy sign-in link");
  assert.equal(typeof copy.click, "function");
  assert.equal(find(tray.menu, "Plexus is running").enabled, false);
  copy.click();
  await until(() => fake.calls.some((c) => c[0] === "writeText"));
  assert.deepEqual(
    fake.calls.find((c) => c[0] === "writeText"),
    ["writeText", LINK],
  );
});

test("plan:TR-4a-10 on Windows a left click opens the dashboard", async () => {
  const { fake } = await start({ platform: "win32" });
  const [tray] = fake.trays;
  assert.equal(typeof tray.events.click, "function");
  tray.events.click();
  await until(() => fake.calls.some((c) => c[0] === "openExternal"));
  assert.deepEqual(
    fake.calls.find((c) => c[0] === "openExternal"),
    ["openExternal", LINK],
  );
});

test("plan:TR-4a-11 a Review button opens the approval window; no button approves", async () => {
  const { fake, seen, timeouts } = await start({ platform: "darwin" });
  seen.needs([needs("approval", "act_1", "Slack post: hello")]);
  assert.equal(timeouts.length, 1);
  timeouts[0]();
  const [n] = fake.notifications;
  assert.equal(n.options.title, "Approval needed");
  assert.deepEqual(
    n.options.actions.map((/** @type {any} */ a) => a.text),
    ["Review"],
  );
  n.events.action({}, 0);
  await until(() => fake.windows.length === 1);
  assert.equal(
    fake.windows[0].urls[0],
    `${ORIGIN}/#/approvals/action:act_1?window=1`,
  );
});

test("plan:TR-4a-12 the crash notice's Start and Open log buttons run the menu's actions", async () => {
  const { fake, seen } = await start({ platform: "darwin" });
  seen.shell.notify({
    text: "Plexus stopped unexpectedly",
    buttons: ["Start", "Open log"],
  });
  const [n] = fake.notifications;
  assert.equal(n.options.title, "Plexus stopped unexpectedly");
  assert.deepEqual(
    n.options.actions.map((/** @type {any} */ a) => a.text),
    ["Start", "Open log"],
  );
  n.events.action({}, 0);
  await until(() => seen.calls.includes("start"));
});

test("plan:TR-4a-13 Quit closes the windows, the tray and the icon; a second launch opens the dashboard", async () => {
  const { fake, seen } = await start({ platform: "win32" });
  const [tray] = fake.trays;
  find(tray.menu, "Quit tray app").click();
  assert.deepEqual(
    fake.calls.filter((c) => c[0] === "quit"),
    [["quit"]],
  );
  fake.emit("second-instance");
  await until(() => fake.calls.some((c) => c[0] === "openExternal"));
  fake.emit("before-quit");
  assert.equal(seen.closed, 1);
  assert.equal(tray.destroyed, true);
});

test("ux:UX-tray-13 the tray keeps Electron's files in the OS cache folder, never the config folder, and sets it before the single-instance lock", async () => {
  assert.equal(
    userDataDir("darwin", {}, "/Users/u"),
    "/Users/u/Library/Caches/plexus/tray",
  );
  assert.equal(
    userDataDir("win32", { LOCALAPPDATA: "C:\\L" }, "C:\\Users\\u"),
    "C:\\L\\plexus\\tray",
  );
  assert.equal(
    userDataDir("linux", { XDG_CACHE_HOME: "/c" }, "/home/u"),
    "/c/plexus/tray",
  );
  const { fake } = await start({ platform: "darwin" });
  const names = fake.calls.map((c) => c[0]);
  assert.ok(names.indexOf("setPath") >= 0);
  assert.ok(names.indexOf("setPath") < names.indexOf("setAppUserModelId"));
  const set = fake.calls.find((c) => c[0] === "setPath");
  assert.equal(set[1], "userData");
  assert.ok(!set[2].includes("Application Support"));
});

test("ux:UX-tray-14 the tray records why it quits: menu Quit, a signal, Electron's before-quit and exit code", async () => {
  const proc = new EventEmitter();
  /** @type {string[]} */
  const exitLog = [];
  const { fake } = await start({ platform: "darwin", proc, exitLog });
  assert.ok(exitLog.some((l) => /started/.test(l)));
  proc.emit("SIGTERM", "SIGTERM");
  assert.ok(exitLog.some((l) => /signal SIGTERM/.test(l)));
  proc.emit("SIGHUP", "SIGHUP");
  assert.ok(exitLog.some((l) => /signal SIGHUP/.test(l)));
  find(fake.trays[0].menu, "Quit tray app").click();
  assert.ok(exitLog.some((l) => /menu: Quit/.test(l)));
  fake.emit("before-quit");
  assert.ok(exitLog.some((l) => /before-quit/.test(l)));
  fake.emit("quit", {}, 0);
  assert.ok(exitLog.some((l) => /quit .*exit code 0/.test(l)));
  assert.ok(
    exitLog.every((l) => /^1970-01-01T00:00:01\.000Z pid \d+ /.test(l)),
  );
  proc.emit("exit", 0);
  assert.ok(exitLog.some((l) => /process exit 0/.test(l)));
});

test("ux:UX-tray-15 a quit request that did not come from the menu is logged and exits non-zero so launchd restarts the tray; menu Quit and a system shutdown exit 0", async () => {
  /** @type {string[]} */
  const exitLog = [];
  const { fake, seen } = await start({
    platform: "darwin",
    proc: new EventEmitter(),
    exitLog,
  });
  const exits = () => fake.calls.filter((c) => c[0] === "exit");
  let prevented = 0;
  fake.emit("before-quit", { preventDefault: () => prevented++ });
  assert.equal(prevented, 0);
  assert.deepEqual(exits(), [["exit", 75]]);
  assert.equal(seen.closed, 1);
  assert.ok(exitLog.some((l) => /before-quit not from the menu.*75/.test(l)));
});

test("ux:UX-tray-15 the menu Quit and a system shutdown leave the quit alone, so the tray exits 0", async () => {
  const { fake } = await start({
    platform: "darwin",
    proc: new EventEmitter(),
  });
  const exits = () => fake.calls.filter((c) => c[0] === "exit");
  find(fake.trays[0].menu, "Quit tray app").click();
  assert.deepEqual(
    fake.calls.filter((c) => c[0] === "quit"),
    [["quit"]],
  );
  fake.emit("before-quit", {});
  assert.deepEqual(exits(), []);

  const again = await start({ platform: "darwin", proc: new EventEmitter() });
  again.fake.emitPower("shutdown");
  again.fake.emit("before-quit", {});
  assert.deepEqual(
    again.fake.calls.filter((c) => c[0] === "exit"),
    [],
  );
});

test("ux:UX-tray-17 the tray icon follows the server state, needs-you and the theme", async () => {
  const { fake, seen } = await start({ platform: "darwin" });
  const tray = fake.trays[0];
  /** @param {any} img */
  const sig = (img) => img.reps.map((r) => r.buffer.toString("base64")).join();
  assert.deepEqual(
    tray.image.reps.map((/** @type {any} */ r) => r.scaleFactor),
    [1, 2, 3],
  );
  const seenIcons = new Set([sig(tray.image)]);
  /** @type {[string, number][]} */
  const steps = [
    ["Needs you", 2],
    ["Starting", 0],
    ["Stopped", 0],
    ["Crashed", 0],
  ];
  for (const [state, n] of steps) {
    seen.snap = {
      state,
      status: "x",
      needsYou: Array.from({ length: n }, () => ({})),
    };
    seen.shell.render(seen.snap);
    seenIcons.add(sig(tray.image));
  }
  assert.equal(seenIcons.size, 5);
  const before = tray.image;
  seen.shell.render(seen.snap);
  assert.equal(tray.image, before, "an unchanged state keeps the image");
  const dark = fake.listeners("theme:updated");
  assert.equal(dark.length, 1);
  fake.electron.nativeTheme.shouldUseDarkColors = true;
  dark[0]();
  assert.equal(
    sig(tray.image),
    sig(before),
    "the macOS menu bar is always dark: the theme does not change the icon",
  );
});

test("ux:UX-tray-17 on Windows the icon follows the system theme", async () => {
  const { fake } = await start({ platform: "win32" });
  const tray = fake.trays[0];
  /** @param {any} img */
  const sig = (img) => img.reps.map((r) => r.buffer.toString("base64")).join();
  const before = sig(tray.image);
  fake.electron.nativeTheme.shouldUseDarkColors = !(
    fake.electron.nativeTheme.shouldUseDarkColors ?? true
  );
  fake.listeners("theme:updated")[0]();
  assert.notEqual(sig(tray.image), before);
});
