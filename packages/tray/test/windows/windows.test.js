// TR-2: the tray's windows (ux/tray.md sections 3 to 5 and 9) against
// a fake Electron host and a fake server: how each window is created, the
// headers the main process adds, the Content-Security-Policy, navigation and
// window.open, and the menu items that open them. The renderer half runs in
// windows.ux.js.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createClock } from "../../../plexus/test/helpers/clock.js";
import { createMenu } from "../../src/main/menu.js";
import { createTray } from "../../src/main/tray.js";
import { CSP, createWindows, PARTITION } from "../../src/windows/index.js";
import { startFakeServer } from "../main/fake-server.js";
import { createFakeHost } from "./fake-host.js";

const TOKEN = `pxu_${"W".repeat(43)}`;
const ACTION = "01JQ9D00000000000000000001";
const PROPOSAL = "01JQ9D00000000000000000002";

/** @param {() => boolean} cond @param {string} what */
async function waitFor(cond, what) {
  for (let i = 0; i < 20000; i++) {
    if (cond()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${what}`);
}

/**
 * A tray connected to a fake server, its windows on a fake host.
 * @param {import("node:test").TestContext} t
 * @param {{ connect?: boolean, needsYou?: unknown[] }} [o]
 */
async function setup(t, o = {}) {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), "px-"));
  /** @type {string[]} */
  const logs = [];
  const tray = createTray({
    data,
    secrets: { get: async () => TOKEN },
    clock: createClock(),
    timers: { setTimeout: () => ({}), clearTimeout: () => {} },
    shell: { render: () => {}, notify: () => {} },
    log: (line) => logs.push(line),
    runStart: async () => ({ code: 1, stdout: "", stderr: "" }),
  });
  const server = await startFakeServer({
    data,
    token: TOKEN,
    needsYou: o.needsYou ?? [],
  });
  t.after(async () => {
    tray.close();
    await server.kill();
    await fs.rm(data, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  });
  const host = createFakeHost();
  const windows = createWindows({
    tray,
    host,
    log: (line) => logs.push(line),
  });
  if (o.connect !== false) {
    await tray.check();
    await waitFor(
      () => ["Running", "Needs you"].includes(tray.snapshot().state),
      "Running",
    );
  }
  const origin = `http://127.0.0.1:${server.port}`;
  return { data, tray, server, host, windows, origin, logs };
}

/** @param {Record<string, string> | undefined} headers @param {string} name */
function header(headers, name) {
  const keys = Object.keys(headers ?? {}).filter(
    (k) => k.toLowerCase() === name.toLowerCase(),
  );
  assert.ok(keys.length <= 1, `one ${name} header, got ${keys.join(", ")}`);
  return keys.length ? headers?.[keys[0]] : undefined;
}

test("plan:TR-2-1 every window is sandboxed with context isolation, no Node integration, no preload and no webview, at the section 4 and 5 sizes", async (t) => {
  const h = await setup(t);
  // The proposal first: while the app window is open it shows proposals itself (UX-tray-18).
  h.windows.approval(ACTION);
  h.windows.proposal(PROPOSAL);
  h.windows.app();
  assert.equal(h.host.windows.length, 3);
  for (const win of h.host.windows) {
    const web = win.options.webPreferences;
    assert.equal(web.sandbox, true);
    assert.equal(web.contextIsolation, true);
    assert.equal(web.nodeIntegration, false);
    assert.equal(web.nodeIntegrationInWorker, false);
    assert.equal(web.nodeIntegrationInSubFrames, false);
    assert.equal(web.webviewTag, false);
    assert.equal(web.webSecurity, true);
    assert.equal(web.allowRunningInsecureContent, false);
    assert.equal(web.preload, undefined, "no preload: nothing is exposed");
    assert.equal(web.partition, PARTITION);
    assert.ok(!PARTITION.startsWith("persist:"), "an in-memory session");
  }
  const [approval, proposal] = h.host.windows;
  assert.deepEqual(
    [
      approval.options.width,
      approval.options.height,
      approval.options.minWidth,
      approval.options.minHeight,
      approval.options.resizable,
    ],
    [560, 640, 420, 480, true],
  );
  assert.equal(approval.options.title, "Approve outward action");
  assert.deepEqual(
    [
      proposal.options.width,
      proposal.options.height,
      proposal.options.minWidth,
      proposal.options.minHeight,
      proposal.options.resizable,
    ],
    [640, 640, 480, 480, true],
  );
  assert.equal(proposal.options.title, "Config proposal");
});

test("plan:TR-2-2 the bearer and X-Plexus-Client: tray go only on /api requests to the discovered server's loopback origin", async (t) => {
  const h = await setup(t);
  const win = h.windows.app();
  assert.ok(win);
  const session = h.host.sessions.get(PARTITION);
  assert.ok(session);

  const api = await h.host.send(session, {
    url: `${h.origin}/api/q/board.show`,
    requestHeaders: { "X-Plexus-Client": "dashboard", Accept: "*/*" },
  });
  assert.equal(header(api.requestHeaders, "authorization"), `Bearer ${TOKEN}`);
  assert.equal(header(api.requestHeaders, "x-plexus-client"), "tray");
  assert.equal(header(api.requestHeaders, "accept"), "*/*");

  const lower = await h.host.send(session, {
    method: "POST",
    url: `${h.origin}/api/cmd/outbox.approve`,
    requestHeaders: { "x-plexus-client": "dashboard" },
  });
  assert.equal(header(lower.requestHeaders, "x-plexus-client"), "tray");
  assert.equal(
    header(lower.requestHeaders, "authorization"),
    `Bearer ${TOKEN}`,
  );

  const events = await h.host.send(session, {
    url: `${h.origin}/api/events`,
  });
  assert.equal(
    header(events.requestHeaders, "authorization"),
    `Bearer ${TOKEN}`,
  );

  const port = h.server.port === 65535 ? 65534 : h.server.port + 1;
  for (const url of [
    `${h.origin}/`,
    `${h.origin}/assets/shell.js`,
    `${h.origin}/health`,
    `${h.origin}/pair?code=x`,
    `http://127.0.0.1:${port}/api/q/board.show`,
    `http://localhost:${h.server.port}/api/q/board.show`,
    `https://127.0.0.1:${h.server.port}/api/q/board.show`,
    `https://example.com/api/q/board.show`,
    `http://example.com/${h.origin}/api/q/board.show`,
  ]) {
    const r = await h.host.send(session, { url, requestHeaders: {} });
    assert.equal(r.cancel ?? false, false, url);
    assert.equal(header(r.requestHeaders, "authorization"), undefined, url);
    assert.ok(!JSON.stringify(r).includes(TOKEN), url);
  }

  // Once the server is gone, nothing carries the token.
  await h.server.stop();
  await h.tray.check();
  const after = await h.host.send(session, {
    url: `${h.origin}/api/q/board.show`,
    requestHeaders: {},
  });
  assert.equal(header(after.requestHeaders, "authorization"), undefined);
});

test("plan:TR-2-3 every response in the windows' session gets the tray's Content-Security-Policy, replacing the page's own", async (t) => {
  const h = await setup(t);
  h.windows.approval(ACTION);
  const session = h.host.sessions.get(PARTITION);
  assert.ok(session);
  for (const url of [
    `${h.origin}/`,
    `${h.origin}/assets/shell.js`,
    `${h.origin}/api/q/board.show`,
    "https://example.com/",
  ]) {
    const r = await h.host.receive(session, {
      url,
      responseHeaders: {
        "Content-Type": ["text/html"],
        "content-security-policy": ["default-src *"],
      },
    });
    const keys = Object.keys(r.responseHeaders ?? {}).filter(
      (k) => k.toLowerCase() === "content-security-policy",
    );
    assert.equal(keys.length, 1, url);
    assert.deepEqual(r.responseHeaders?.[keys[0]], [CSP], url);
    assert.deepEqual(r.responseHeaders?.["Content-Type"], ["text/html"]);
  }
  const directives = Object.fromEntries(
    CSP.split(";").map((d) => {
      const [name, ...values] = d.trim().split(/\s+/);
      return [name, values];
    }),
  );
  assert.deepEqual(directives["default-src"], ["'self'"]);
  assert.deepEqual(directives["script-src"], ["'self'"]);
  assert.deepEqual(directives["connect-src"], ["'self'"]);
  assert.deepEqual(directives["object-src"], ["'none'"]);
  assert.deepEqual(directives["base-uri"], ["'none'"]);
  assert.deepEqual(directives["frame-ancestors"], ["'none'"]);
  assert.ok(!CSP.includes("unsafe-eval"));
});

test("plan:TR-2-4 navigation stays on the server's origin and window.open opens no window; other http(s) links go to the default browser", async (t) => {
  const h = await setup(t);
  for (const open of [
    () => h.windows.app(),
    () => h.windows.approval(ACTION),
    () => h.windows.proposal(PROPOSAL),
  ]) {
    const win = /** @type {any} */ (open());
    assert.ok(win);
    h.host.external.length = 0;
    for (const event of /** @type {const} */ ([
      "will-navigate",
      "will-redirect",
    ])) {
      assert.equal(win.navigate(`${h.origin}/#/board`, event), false);
      assert.equal(win.navigate(`${h.origin}/signin`, event), false);
      assert.equal(win.navigate("https://github.com/x/y", event), true);
      assert.equal(win.navigate("http://localhost:1/", event), true);
      assert.equal(win.navigate("file:///etc/passwd", event), true);
      assert.equal(win.navigate("javascript:alert(1)", event), true);
    }
    await waitFor(() => h.host.external.length === 4, "external opens");
    assert.deepEqual(h.host.external, [
      "https://github.com/x/y",
      "http://localhost:1/",
      "https://github.com/x/y",
      "http://localhost:1/",
    ]);

    h.host.external.length = 0;
    assert.deepEqual(win.open("https://github.com/x/y"), { action: "deny" });
    assert.deepEqual(win.open("file:///etc/passwd"), { action: "deny" });
    assert.deepEqual(win.open("javascript:alert(1)"), { action: "deny" });
    await waitFor(() => h.host.external.length === 1, "external open");
    assert.deepEqual(h.host.external, ["https://github.com/x/y"]);
  }
  const before = h.host.windows.length;
  const approval = h.host.windows[1];
  assert.deepEqual(approval.open(`${h.origin}/#/board`), { action: "deny" });
  assert.equal(h.host.windows.length, before, "no new window");
  assert.equal(h.host.windows[0].loaded.at(-1), `${h.origin}/#/board`);
});

test("plan:TR-2-5 Open in app window opens one window on the dashboard root and brings it to the front when chosen again", async (t) => {
  const h = await setup(t);
  const first = h.windows.app();
  const again = h.windows.app();
  assert.equal(h.host.windows.length, 1);
  assert.equal(first, again);
  const win = h.host.windows[0];
  assert.deepEqual(win.loaded, [`${h.origin}/`]);
  assert.ok(win.focused >= 1);
  assert.ok(!win.loaded[0].includes("/pair"), "no pairing link");
  win.close();
  h.windows.app();
  assert.equal(h.host.windows.length, 2);
  assert.deepEqual(h.host.windows[1].loaded, [`${h.origin}/`]);
});

test("plan:TR-2-5 no window opens while the server is not running", async (t) => {
  const h = await setup(t, { connect: false });
  assert.equal(h.windows.app(), null);
  assert.equal(h.windows.approval(ACTION), null);
  assert.equal(h.windows.proposal(PROPOSAL), null);
  assert.equal(h.host.windows.length, 0);
});

test("plan:TR-2-6 a 401 from the server in a window shows Not signed in", async (t) => {
  const h = await setup(t);
  h.windows.app();
  const session = h.host.sessions.get(PARTITION);
  assert.ok(session);
  await h.host.receive(session, {
    url: "https://example.com/api/q/board.show",
    statusCode: 401,
  });
  assert.notEqual(h.tray.snapshot().state, "Not signed in");
  await h.host.receive(session, {
    url: `${h.origin}/api/q/board.show`,
    statusCode: 401,
  });
  assert.equal(h.tray.snapshot().state, "Not signed in");
  const r = await h.host.send(session, {
    url: `${h.origin}/api/q/board.show`,
    requestHeaders: {},
  });
  assert.equal(header(r.requestHeaders, "authorization"), undefined);
});

test("plan:TR-2-7 the approval and proposal windows load the dashboard's action and proposal routes, one window per item", async (t) => {
  const h = await setup(t);
  const a = h.windows.approval(ACTION);
  const p = h.windows.proposal(PROPOSAL);
  assert.equal(h.windows.approval(ACTION), a);
  assert.equal(h.windows.proposal(PROPOSAL), p);
  h.windows.approval("a/b#c");
  assert.deepEqual(
    h.host.windows.map((w) => w.loaded),
    [
      [`${h.origin}/#/approvals/action:${ACTION}?window=1`],
      [`${h.origin}/#/approvals/proposal:${PROPOSAL}?window=1`],
      [`${h.origin}/#/approvals/action:a%2Fb%23c?window=1`],
    ],
  );
  assert.ok(h.host.windows[0].focused >= 1);
  h.windows.closeAll();
  assert.ok(h.host.windows.every((w) => w.isDestroyed()));
  h.windows.approval(ACTION);
  assert.equal(h.host.windows.length, 4);
});

test("plan:TR-2-8 the menu's Open in app window and Needs you entries open the tray windows", async (t) => {
  const h = await setup(t, {
    needsYou: [
      { kind: "approval", id: ACTION, text: "Approve: PR", command: null },
      { kind: "proposal", id: PROPOSAL, text: "Config: skill", command: null },
    ],
  });
  await waitFor(() => h.tray.snapshot().state === "Needs you", "Needs you");
  const menu = createMenu({
    tray: h.tray,
    data: h.data,
    open: async () => {},
    copy: () => {},
    confirm: async () => true,
    openPath: async () => {},
    quit: () => {},
    notify: () => {},
    log: () => {},
    windows: h.windows,
  });
  const item = menu.template().find((i) => i.label === "Open in app window");
  assert.ok(item?.id);
  assert.equal(item.enabled, true);
  await menu.run(item.id);
  assert.deepEqual(h.host.windows[0].loaded, [`${h.origin}/`]);
  const needs = menu.template().find((i) => i.label === "Needs you");
  for (const entry of needs?.submenu ?? []) {
    assert.ok(entry.id);
    await menu.run(entry.id);
  }
  // The approval gets its window; the proposal opens in the open app window (UX-tray-18).
  assert.deepEqual(
    h.host.windows.slice(1).map((w) => w.loaded[0]),
    [`${h.origin}/#/approvals/action:${ACTION}?window=1`],
  );
  assert.equal(
    h.host.windows[0].loaded.at(-1),
    `${h.origin}/#/approvals/proposal:${PROPOSAL}`,
  );

  await h.server.stop();
  await h.tray.check();
  const stopped = menu.template().find((i) => i.label === "Open in app window");
  assert.equal(stopped?.enabled, false);
});

test("plan:TR-2-9 permission requests from a window are refused", async (t) => {
  const h = await setup(t);
  h.windows.app();
  const session = h.host.sessions.get(PARTITION);
  assert.ok(session);
  for (const p of ["notifications", "media", "geolocation", "clipboard-read"]) {
    assert.equal(await h.host.permission(session, p), false, p);
  }
});

test("plan:FU-31-1 a permission check from a window is refused", async (t) => {
  const h = await setup(t);
  h.windows.app();
  const session = h.host.sessions.get(PARTITION);
  assert.ok(session);
  for (const p of ["notifications", "media", "clipboard-read"]) {
    assert.equal(h.host.check(session, p), false, p);
  }
});

test("plan:FU-31-2 the window title stays the spec title after the page sets its own", async (t) => {
  const h = await setup(t);
  const win = h.windows.approval(ACTION);
  assert.ok(win);
  const fake = h.host.windows[0];
  fake.pageTitle("Plexus dashboard");
  assert.equal(fake.title, "Approve outward action");
});

test("plan:TR-2-10 nothing the main process hands a window holds the token", async (t) => {
  const h = await setup(t);
  h.windows.app();
  h.windows.approval(ACTION);
  h.windows.proposal(PROPOSAL);
  const session = h.host.sessions.get(PARTITION);
  assert.ok(session);
  const response = await h.host.receive(session, {
    url: `${h.origin}/api/q/board.show`,
    responseHeaders: { "Content-Type": ["application/json"] },
  });
  const handed = JSON.stringify({
    options: h.host.windows.map((w) => w.options),
    loaded: h.host.windows.map((w) => w.loaded),
    external: h.host.external,
    response,
  });
  assert.ok(!handed.includes(TOKEN));
  assert.ok(!h.logs.join("\n").includes(TOKEN));
});

test("ux:UX-tray-18 a proposal opens as a popup in the open app window; Open in dashboard navigates the app window; new windows open on the pointer's display", async (t) => {
  const h = await setup(t);
  // No app window: the proposal window, centred on the pointer's display.
  h.host.area = { x: 1920, y: 0, width: 2560, height: 1400 };
  const p = /** @type {any} */ (h.windows.proposal(PROPOSAL));
  assert.deepEqual(
    [p.options.x, p.options.y, p.options.width, p.options.height],
    [1920 + (2560 - 640) / 2, (1400 - 640) / 2, 640, 640],
  );
  assert.deepEqual(p.loaded, [
    `${h.origin}/#/approvals/proposal:${PROPOSAL}?window=1`,
  ]);

  // Open in dashboard opens the app window at the route and closes the proposal window.
  assert.deepEqual(p.open(`${h.origin}/#/approvals/proposal:${PROPOSAL}`), {
    action: "deny",
  });
  await waitFor(() => p.isDestroyed(), "proposal window closed");
  const app = h.host.windows[1];
  assert.deepEqual(app.loaded, [
    `${h.origin}/#/approvals/proposal:${PROPOSAL}`,
  ]);

  // With the app window open, a proposal is a popup in it: no new window.
  const before = h.host.windows.length;
  const focused = app.focused;
  assert.equal(h.windows.proposal("01JQ9D0000000000000000000Z"), app);
  assert.equal(h.host.windows.length, before);
  assert.equal(
    app.loaded.at(-1),
    `${h.origin}/#/approvals/proposal:01JQ9D0000000000000000000Z`,
  );
  assert.ok(app.focused > focused);

  // Open in dashboard from an approval window navigates the same app window.
  const a = /** @type {any} */ (h.windows.approval(ACTION));
  a.open(`${h.origin}/#/approvals/action:${ACTION}`);
  await waitFor(() => a.isDestroyed(), "approval window closed");
  assert.equal(h.host.windows.length, before + 1);
  assert.equal(app.loaded.at(-1), `${h.origin}/#/approvals/action:${ACTION}`);

  // A display that cannot be read leaves the position to the OS.
  h.host.area = null;
  const b = /** @type {any} */ (
    h.windows.approval("01JQ9D0000000000000000000Y")
  );
  assert.equal(b.options.x, undefined);
  assert.equal(b.options.width, 560);
});
