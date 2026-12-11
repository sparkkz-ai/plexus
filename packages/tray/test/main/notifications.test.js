// TR-3: tray notifications (spec/ux/tray.md section 7) against a fake
// notification host: which needs-you items notify, the text and click target
// of each, once per item for 7 days, one notification per 10 seconds with
// grouping, and the Sent and Applied notifications after a window action.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createClock } from "../../../plexus/test/helpers/clock.js";
import { createMenu } from "../../src/main/menu.js";
import { createNotifications } from "../../src/main/notifications.js";
import { createTray } from "../../src/main/tray.js";
import { createWindows } from "../../src/windows/index.js";
import { createFakeHost } from "../windows/fake-host.js";
import { startFakeServer } from "./fake-server.js";

const SECOND = 1000;
const DAY = 24 * 60 * 60 * SECOND;
const TOKEN = `pxu_${"N".repeat(43)}`;

/** @param {string} kind @param {string | null} id @param {string} [text] */
const item = (kind, id, text = `${kind} ${id}`) => ({
  kind,
  id,
  text,
  command: null,
});

/** @param {() => boolean} cond @param {string} what */
async function waitFor(cond, what) {
  for (let i = 0; i < 20000; i++) {
    if (cond()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${what}`);
}

/**
 * A deterministic clock with timers that run only when it reaches them.
 */
function fakeTime() {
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
  return {
    clock,
    timers,
    /** Moves the clock forward, running each timer that falls due. @param {number} ms */
    advance(ms) {
      const end = clock.nowMs() + ms;
      for (;;) {
        queue.sort((a, b) => a.at - b.at);
        const next = queue[0];
        if (!next || next.at > end) break;
        queue.shift();
        if (next.at > clock.nowMs()) clock.set(next.at);
        next.fn();
      }
      clock.set(end);
    },
  };
}

/**
 * Notifications on a fake host and a fake tray that you push items into.
 * @param {{ results?: Record<string, (input: any) => any> }} [o]
 */
function setup(o = {}) {
  const time = fakeTime();
  /** @type {{ at: number, title: string, body?: string, button?: string, onClick?: () => void }[]} */
  const shown = [];
  /** @type {any[]} */
  const opened = [];
  let needsYouMenus = 0;
  /** @type {[string, any][]} */
  const calls = [];
  /** @type {((items: any[]) => void) | null} */
  let listener = null;
  const tray = {
    /** @param {(items: any[]) => void} fn */
    onNeedsYou(fn) {
      listener = fn;
    },
    /** @param {string} name @param {any} input */
    async call(name, input) {
      calls.push([name, input]);
      const result = o.results?.[name]?.(input);
      return { status: 200, json: { ok: true, result } };
    },
  };
  const n = createNotifications({
    tray,
    host: {
      notify: (m) => shown.push({ at: time.clock.nowMs(), ...m }),
    },
    open: {
      item: (it) => {
        opened.push(it);
      },
      needsYou: () => {
        needsYouMenus += 1;
      },
    },
    clock: time.clock,
    timers: time.timers,
    log: () => {},
  });
  return {
    ...time,
    n,
    shown,
    opened,
    calls,
    needsYouMenus: () => needsYouMenus,
    /** @param {any[]} items */
    push: (items) => /** @type {any} */ (listener)(items),
  };
}

test("plan:TR-3-1 an item notifies once, keyed kind and id, and is remembered for 7 days", () => {
  const h = setup();
  const a = item("approval", "a1");
  h.push([a]);
  h.advance(10 * SECOND);
  assert.equal(h.shown.length, 1);

  // Refetches with the same item do not notify again.
  h.push([a]);
  h.advance(30 * SECOND);
  assert.equal(h.shown.length, 1);

  // It leaves and comes back within 7 days: still once.
  h.push([]);
  h.advance(DAY);
  h.push([a]);
  h.advance(20 * SECOND);
  assert.equal(h.shown.length, 1);

  // The key is kind and id: the same id as a failed send is another item.
  h.push([a, item("failed_send", "a1")]);
  h.advance(10 * SECOND);
  assert.equal(h.shown.length, 2);
  assert.equal(h.shown[1].title, "Send failed");

  // After 7 days it is shown again.
  h.push([]);
  h.advance(7 * DAY);
  h.push([a]);
  h.advance(10 * SECOND);
  assert.equal(h.shown.length, 3);
  assert.equal(h.shown[2].title, "Approval needed");
});

test("plan:TR-3-2 at most one notification per 10 seconds; items arriving faster are grouped and the group opens the Needs you submenu", () => {
  const h = setup();
  h.push([item("approval", "a1")]);
  h.advance(3 * SECOND);
  h.push([item("approval", "a1"), item("approval", "a2")]);
  h.advance(3 * SECOND);
  h.push([item("approval", "a1"), item("approval", "a2"), item("plugin", "p")]);
  h.advance(10 * SECOND);
  assert.equal(h.shown.length, 1);
  assert.equal(h.shown[0].title, "3 items need you");
  h.shown[0].onClick?.();
  assert.equal(h.needsYouMenus(), 1);
  assert.deepEqual(h.opened, []);

  // A later item waits for its own window; two notifications are never
  // less than 10 seconds apart.
  h.push([item("failed_send", "f1")]);
  h.advance(2 * SECOND);
  h.push([item("failed_send", "f1"), item("failed_send", "f2")]);
  h.advance(60 * SECOND);
  assert.equal(h.shown.length, 2);
  assert.ok(h.shown[1].at - h.shown[0].at >= 10 * SECOND);
  assert.equal(h.shown[1].title, "2 items need you");
});

test("plan:TR-3-3 an item that is resolved before its notification is due is not announced", () => {
  const h = setup();
  h.push([item("approval", "a1"), item("approval", "a2")]);
  h.advance(4 * SECOND);
  h.push([item("approval", "a2")]);
  h.advance(10 * SECOND);
  assert.equal(h.shown.length, 1);
  assert.equal(h.shown[0].title, "Approval needed");
  assert.equal(h.shown[0].body, "approval a2");
});

const TABLE = [
  ["approval", "Approval needed", "Review", "approval a1"],
  ["failed_send", "Send failed", "Review", "failed_send a1"],
  ["proposal", "Config proposal", "Review", "proposal a1"],
  ["question", "Question", "Open", "q".repeat(120)],
  ["permission", "Permission needed", "Open", "q".repeat(120)],
  [
    "failed_delivery",
    "A message was not delivered",
    "Open",
    "failed_delivery a1",
  ],
  ["plugin", "Plugin failed", "Open", "plugin a1"],
];

for (const [kind, title, button, body] of TABLE) {
  test(`plan:TR-3-4 a ${kind} item notifies with its title, body and ${button} button, and a click opens the item`, () => {
    const h = setup();
    const long =
      kind === "question" || kind === "permission" ? "q".repeat(300) : body;
    const it = item(kind, "a1", long);
    h.push([it]);
    h.advance(10 * SECOND);
    assert.equal(h.shown.length, 1);
    assert.equal(h.shown[0].title, title);
    assert.equal(h.shown[0].body, body);
    assert.equal(h.shown[0].button, button);
    h.shown[0].onClick?.();
    assert.deepEqual(h.opened, [it]);
  });
}

test("plan:TR-3-5 backup and storage items are never notified", () => {
  const h = setup();
  h.push([item("backup", null), item("storage", null)]);
  h.advance(60 * SECOND);
  assert.equal(h.shown.length, 0);
  h.push([item("backup", null), item("storage", null), item("approval", "a1")]);
  h.advance(60 * SECOND);
  assert.equal(h.shown.length, 1);
  assert.equal(h.shown[0].title, "Approval needed");
});

test("ux:UX-tray-08 4 approvals within 10 seconds give one notification '4 approvals needed' and no notification has an Approve or Apply button", async (t) => {
  const h = setup();
  const approvals = ["a1", "a2", "a3", "a4"].map((id) => item("approval", id));
  for (let i = 1; i <= 4; i++) {
    h.push(approvals.slice(0, i));
    h.advance(2 * SECOND);
  }
  h.advance(10 * SECOND);
  assert.equal(h.shown.length, 1);
  assert.equal(h.shown[0].title, "4 approvals needed");

  // Every kind: the only buttons are Review and Open.
  const all = setup();
  const kinds = TABLE.map(([kind]) => item(kind, "x"));
  for (const it of kinds) {
    all.push([it]);
    all.advance(10 * SECOND);
  }
  all.push(kinds);
  all.advance(60 * SECOND);
  for (const m of [...h.shown, ...all.shown]) {
    assert.ok(
      m.button === undefined || ["Review", "Open"].includes(m.button),
      `button ${m.button}`,
    );
    assert.doesNotMatch(`${m.button ?? ""}`, /approve|apply/i);
  }

  // The same through the tray: one board fetch with four approvals.
  const data = await fs.mkdtemp(path.join(os.tmpdir(), "px-"));
  const time = fakeTime();
  /** @type {any[]} */
  const real = [];
  const tray = createTray({
    data,
    secrets: { get: async () => TOKEN },
    clock: time.clock,
    timers: time.timers,
    shell: { render: () => {}, notify: () => {} },
    log: () => {},
    runStart: async () => ({ code: 1, stdout: "", stderr: "" }),
  });
  const server = await startFakeServer({
    data,
    token: TOKEN,
    needsYou: approvals,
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
  createNotifications({
    tray,
    host: { notify: (m) => real.push(m) },
    open: { item: () => {}, needsYou: () => {} },
    clock: time.clock,
    timers: time.timers,
    log: () => {},
  });
  await tray.check();
  await waitFor(() => tray.snapshot().state === "Needs you", "Needs you");
  time.advance(10 * SECOND);
  assert.equal(real.length, 1);
  assert.equal(real[0].title, "4 approvals needed");
});

test("plan:TR-3-6 a notification's click opens the item: windows for approvals and proposals, the dashboard route for the rest", async () => {
  /** @type {string[]} */
  const calls = [];
  /** @type {string[]} */
  const opened = [];
  const tray = /** @type {any} */ ({
    snapshot: () => ({ state: "Running", status: "", needsYou: [] }),
    call: async () => ({
      status: 200,
      json: { ok: true, result: { url: "http://127.0.0.1:1/pair?code=c" } },
    }),
  });
  const menu = createMenu({
    tray,
    data: "x",
    open: async (url) => {
      opened.push(url);
    },
    copy: () => {},
    confirm: async () => true,
    openPath: async () => {},
    quit: () => {},
    notify: () => {},
    log: () => {},
    windows: {
      approval: (id) => calls.push(`approval:${id}`),
      proposal: (id) => calls.push(`proposal:${id}`),
    },
  });
  await menu.openItem(item("approval", "A1"));
  await menu.openItem(item("failed_send", "A2"));
  await menu.openItem(item("proposal", "P1"));
  assert.deepEqual(calls, ["approval:A1", "approval:A2", "proposal:P1"]);
  await menu.openItem(item("question", "m1"));
  await menu.openItem(item("failed_delivery", "box"));
  await menu.openItem(item("plugin", "gh"));
  assert.deepEqual(opened, [
    "http://127.0.0.1:1/pair?code=c#/needs-you",
    "http://127.0.0.1:1/pair?code=c#/needs-you",
    "http://127.0.0.1:1/pair?code=c#/needs-you",
  ]);
});

/**
 * Windows on a fake host whose actions feed the notifications.
 * @param {Record<string, (input: any) => any>} results
 */
function withWindows(results) {
  const h = setup({ results });
  const host = createFakeHost();
  const origin = "http://127.0.0.1:4000";
  const tray = {
    origin: () => origin,
    authHeaders: () => ({}),
    notSignedIn: () => {},
  };
  const windows = createWindows({
    tray,
    host,
    log: () => {},
    onAction: (a) => h.n.windowAction(a),
  });
  /**
   * Plays a response to a command from a window's page.
   * @param {any} win
   * @param {string} name
   * @param {{ status?: number, method?: string }} [o]
   */
  const respond = async (win, name, o = {}) => {
    const session = [...host.sessions.values()][0];
    await host.receive(session, {
      url: `${origin}/api/cmd/${name}`,
      method: o.method ?? "POST",
      statusCode: o.status ?? 200,
      webContentsId: win.webContents.id,
    });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { ...h, windows, respond };
}

const ACTION = {
  id: "A1",
  summary: "Open the PR for the Node 22 upgrade",
  state: "sent",
  error: null,
};

test("plan:TR-3-7 after Approve in the approval window a 'Sent: <summary>' notification follows when the send finishes, with no button", async () => {
  const h = withWindows({ "outbox.show": () => ({ ...ACTION }) });
  const win = h.windows.approval("A1");
  await h.respond(win, "outbox.approve");
  assert.deepEqual(h.calls, [["outbox.show", { id: "A1" }]]);
  assert.equal(h.shown.length, 1);
  assert.equal(h.shown[0].title, `Sent: ${ACTION.summary}`);
  assert.equal(h.shown[0].button, undefined);
});

test("plan:TR-3-8 a send that fails notifies 'Send failed: <reason>'; a send still in progress notifies when the next change shows it finished", async () => {
  let state = "failed";
  const h = withWindows({
    "outbox.show": () => ({
      ...ACTION,
      state,
      error: { code: "timeout", reason: "no answer within 30 s" },
    }),
  });
  await h.respond(h.windows.approval("A1"), "outbox.approve");
  assert.equal(h.shown[0].title, "Send failed: no answer within 30 s");

  state = "sending";
  await h.respond(h.windows.approval("A2"), "outbox.approve");
  assert.equal(h.shown.length, 1);
  state = "sent";
  h.push([]);
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.shown.length, 2);
  assert.equal(h.shown[1].title, `Sent: ${ACTION.summary}`);
  h.push([]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.shown.length, 2, "told once");
});

test("plan:TR-3-9 Apply and Reject in the proposal window notify 'Applied: <summary>' and 'Rejected: <summary>'", async () => {
  /** @type {any} */
  let proposal = {
    id: "P1",
    name: "github-auto",
    reason: "Set github to auto",
  };
  const h = withWindows({
    "config.listProposals": () => ({ items: [proposal], next_cursor: null }),
  });
  proposal = { ...proposal, state: "applied" };
  await h.respond(h.windows.proposal("P1"), "config.applyProposal");
  assert.equal(h.shown[0].title, "Applied: Set github to auto");
  assert.equal(h.shown[0].button, undefined);
  proposal = { ...proposal, state: "rejected" };
  await h.respond(h.windows.proposal("P2"), "config.rejectProposal");
  assert.equal(h.shown[1].title, "Rejected: Set github to auto");
});

test("plan:TR-3-10 no Sent notification for a rejected action, a failed request, the app window or a read", async () => {
  const h = withWindows({ "outbox.show": () => ({ ...ACTION }) });
  const approval = h.windows.approval("A1");
  await h.respond(approval, "outbox.reject");
  await h.respond(approval, "outbox.approve", { status: 409 });
  await h.respond(approval, "outbox.show", { method: "GET" });
  await h.respond(h.windows.app(), "outbox.approve");
  assert.equal(h.shown.length, 0);
  assert.deepEqual(h.calls, []);
});
