// The Sessions screen in a browser: the orchestrator, the groups of sessions,
// and what a row opens. Run by `npm run test:ux`.

import assert from "node:assert/strict";
import test from "node:test";
import { waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

const ORCH = "01JQ7Y00000000000000000000";
const JOBO = "01JQ8A00000000000000000000";
const WORKER = "01JQ8M4RXT2M8B5K7Q3W1Z6Y0D";
const BOX = `session:${WORKER}`;

/**
 * A full `Session` as `session.list` returns it.
 * @param {Record<string, unknown>} fields
 */
function session(fields) {
  return {
    id: WORKER,
    role: "worker",
    job: null,
    run: null,
    name: "s",
    host: "host-fake",
    host_ref: {},
    cwd: null,
    model: null,
    tier: null,
    state: "live",
    parent: null,
    report_to: "user",
    done_at: null,
    started: "2026-01-01T08:02:00Z",
    ended: null,
    runtime: null,
    keep_open: false,
    action: null,
    lease: null,
    unacked: 0,
    delivery_overdue: false,
    ...fields,
  };
}

/**
 * A `session.list` handler: lease holders for `{lease: true}`, else `rows`.
 * @param {any[]} rows
 * @param {any[]} leases
 */
function sessionList(rows, leases) {
  return async (/** @type {any} */ args) => ({
    items: args.lease ? leases : rows,
    next_cursor: null,
  });
}

/** @param {string} job @param {string} run @param {Record<string, unknown>} [over] */
const run = (job, run, over = {}) => ({
  job,
  run,
  status: "running",
  tier: "default",
  mode: "standard",
  session: null,
  parent: null,
  created: "2026-01-01T08:00:00Z",
  started: "2026-01-01T08:02:00Z",
  ended: null,
  ...over,
});

/** @param {any[]} items */
const runList = (items) => async () => ({ items, next_cursor: null });

/**
 * The screen with these command answers.
 * @param {import("node:test").TestContext} t
 * @param {Record<string, (args: any) => Promise<any>>} [handlers]
 * @param {string} [hash]
 */
async function open(t, handlers = {}, hash = "#/sessions") {
  const ux = await openPairedPage(t, { server: { handlers } });
  if (!ux) return null;
  await ux.page.goto(`${ux.baseUrl}/${hash}`);
  const screen = ux.page.getByTestId("screen");
  await screen.getByRole("region", { name: "Orchestrator" }).waitFor();
  return {
    page: ux.page,
    screen,
    group: (/** @type {string} */ name) =>
      screen.getByRole("region", { name, exact: true }),
  };
}

const orch = session({
  id: ORCH,
  role: "orchestrator",
  name: "plexus",
  lease: "orchestrator",
});

test("ux:UX-sessions-chat-01 with nothing running the screen says so and offers Start orchestrator", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await open(t);
  if (!ux) return;
  await ux.screen.getByText("No orchestrator is running").waitFor();
  await ux.screen.getByRole("button", { name: "Start orchestrator" }).waitFor();
  await ux.group("Working").getByText("No agents are working.").waitFor();
  assert.equal(await ux.group("Needs you").count(), 0);
  assert.equal(await ux.group("Finished").count(), 0);
});

test("ux:UX-sessions-chat-02 an orchestrator the host lost shows as stopped; a live one says how much it has not read", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  let holder = { ...orch, state: "lost" };
  const ux = await open(t, {
    "session.list": async (args) => ({
      items: args.lease || holder.state === "live" ? [holder] : [],
      next_cursor: null,
    }),
  });
  if (!ux) return;
  await ux.screen.getByText("The orchestrator has stopped").waitFor();
  await ux.screen.getByRole("button", { name: "Start orchestrator" }).waitFor();

  holder = { ...orch, unacked: 2 };
  await ux.page.reload();
  await ux.screen.getByText(/^Running for .*\. 2 unread messages\.$/).waitFor();
  await ux.screen.getByRole("button", { name: "Replace" }).waitFor();
  assert.equal(
    await ux.screen.getByRole("button", { name: "Start orchestrator" }).count(),
    0,
  );
  // It has its own panel, and no row as well.
  assert.equal(await ux.screen.getByTestId("session-row").count(), 0);
});

test("ux:UX-sessions-chat-16 a session with an overdue message needs you: Read lists the messages as text, and Mark read calls mail.ack", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const worker = session({
    job: "node22",
    run: "4",
    unacked: 1,
    delivery_overdue: true,
  });
  /** @type {unknown[]} */
  const acks = [];
  const ux = await open(t, {
    "session.list": sessionList([worker], [orch]),
    "mail.read": async () => ({
      items: [
        {
          id: "01JQ9M00000000000000000001",
          box: BOX,
          seq: 7,
          from: "server",
          kind: "notice",
          subject: "A notice",
          body: "<img src=x onerror=alert(1)> text",
          job: null,
          run: null,
          created: "2026-01-01T08:02:00Z",
          acked: false,
        },
      ],
      next_cursor: null,
    }),
    "mail.ack": async (/** @type {unknown} */ args) => {
      acks.push(args);
      return { box: BOX, cursor: 7 };
    },
  });
  if (!ux) return;
  const needs = ux.group("Needs you");
  await needs
    .getByText("a message is overdue (not acknowledged for 15 min)")
    .waitFor();
  await needs.getByRole("link", { name: "Read" }).click();
  const popup = ux.page.getByTestId("popup");
  await popup.getByText("A notice").waitFor();
  assert.equal(await popup.locator("img").count(), 0);
  await popup.getByText("<img src=x onerror=alert(1)> text").waitFor();
  await popup.getByRole("button", { name: "Close" }).click();

  await needs.getByRole("button", { name: "Mark read" }).click();
  await waitFor(() => acks.length === 1, "mail.ack to be called");
  assert.deepEqual(acks, [{ box: BOX, upto: 7 }]);
});

test("ux:UX-sessions-chat-03 End session on a worker asks once, says the worktree is kept and calls session.release; a job orchestrator has none", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const jobo = session({
    id: JOBO,
    role: "job_orchestrator",
    job: "node22",
    lease: "job_orchestrator:node22",
  });
  const worker = session({ job: "node22", run: "4", parent: JOBO });
  /** @type {any[]} */
  const released = [];
  const ux = await open(t, {
    "session.list": async (args) => ({
      items: args.lease
        ? [orch, jobo]
        : [worker, jobo, orch].filter((s) => s !== worker || !released.length),
      next_cursor: null,
    }),
    "run.list": runList([run("node22", "4")]),
    "session.release": async (/** @type {any} */ args) => {
      released.push(args);
      return { ...worker, state: "ended", ended: "2026-01-01T11:00:00Z" };
    },
  });
  if (!ux) return;
  const rows = ux.group("Working").getByTestId("session-row");
  await rows.nth(1).waitFor();
  assert.deepEqual(
    await rows.evaluateAll((els) =>
      els.map((el) => [
        el.getAttribute("data-session"),
        el.hasAttribute("data-kid"),
      ]),
    ),
    [
      [JOBO, false],
      [WORKER, true],
    ],
  );
  for (const row of [rows.first(), rows.nth(1)]) {
    await row.locator(".ps-what").click();
    await row.getByRole("link", { name: "Open the card" }).waitFor();
  }
  const ends = (/** @type {number} */ n) =>
    rows.nth(n).getByRole("button", { name: "End session" });
  assert.equal(await ends(0).count(), 0);
  await ends(1).click();
  await rows
    .nth(1)
    .getByText(
      "Its worktree is kept. Its run has no report yet, so it will count as abandoned.",
    )
    .waitFor();
  assert.equal(released.length, 0);
  await rows.nth(1).getByRole("button", { name: "Yes, end it" }).click();
  await waitFor(() => released.length === 1, "session.release to be called");
  assert.deepEqual(released[0], { session: WORKER, children: "keep" });
  await rows.nth(1).waitFor({ state: "detached" });
});

test("ux:UX-sessions-chat-04 a disabled host plugin is named above the sessions", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await open(t, {
    "plugin.list": async () => ({
      plugins: [
        {
          id: "host-fake",
          interface: "host",
          package: "fake",
          version: "1.0.0",
          protocol: 1,
          state: "disabled",
          crashes_10m: 0,
          last_error: null,
        },
      ],
    }),
  });
  if (!ux) return;
  await ux.screen
    .getByText("Host plugin host-fake is disabled. See Settings > Plugins.")
    .waitFor();
});

test("ux:UX-sessions-chat-22 a worker the user talks to is marked, and a standard one is not", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const at = (/** @type {string} */ id, /** @type {string} */ runId) =>
    session({
      id: `01JQ8M4RXT2M8B5K7Q3W1Z6Y0${id}`,
      job: "node22",
      run: runId,
    });
  const ux = await open(t, {
    "session.list": sessionList([at("A", "4"), at("B", "5")], [orch]),
    "run.list": runList([
      run("node22", "4", { mode: "interactive" }),
      run("node22", "5"),
    ]),
  });
  if (!ux) return;
  const kinds = ux.group("Working").locator(".ps-kind");
  await kinds.nth(1).waitFor();
  assert.deepEqual(await kinds.allTextContents(), [
    "Worker, with you",
    "Worker",
  ]);
});

test("iter:HOST-OPEN-5 Open on a live session goes to the host; with nothing to bring forward it shows the command to copy; a lost one offers Start again", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const live = session({ job: "node22", run: "4" });
  const lost = session({
    id: "01JQ8M2Z7V5K3N2R8T6W4Y1A9D",
    job: "node22",
    state: "lost",
  });
  /** @type {any[]} */
  const calls = [];
  /** @type {any} */
  let answer = {
    session: live.id,
    host: "Orca",
    focused: "workspace",
    hint: 'Open the tab "node22-1".',
    command: null,
  };
  const ux = await open(t, {
    "session.list": sessionList([live, lost], [orch]),
    "session.focus": async (/** @type {any} */ args) => {
      calls.push(args);
      return answer;
    },
  });
  if (!ux) return;
  const { page } = ux;
  const button = ux.group("Working").getByTestId("go-to-session");
  await button.click();
  await page
    .locator("[data-toast-text]")
    .filter({ hasText: 'Open the tab "node22-1".' })
    .waitFor();
  assert.deepEqual(calls, [{ session: live.id }]);

  answer = {
    session: live.id,
    host: "Claude Code",
    focused: "none",
    hint: "Run this in a terminal to open the session.",
    command: "claude attach 5092f015",
  };
  await button.click();
  const dialog = page.getByRole("dialog", { name: "Open in Claude Code" });
  await dialog.getByText("claude attach 5092f015").waitFor();
  await dialog.getByRole("button", { name: "Copy command" }).click();
  await dialog.waitFor({ state: "detached" });

  const needs = ux.group("Needs you");
  await needs.getByText("Stopped without a report").waitFor();
  assert.equal(await needs.getByTestId("go-to-session").count(), 0);
  await needs.getByRole("button", { name: "Start again" }).click();
  const box = page.getByRole("textbox", { name: "Message the orchestrator" });
  await box.waitFor();
  assert.match(await box.inputValue(), /node22 stopped without a report/);
});

test("iter:SESSIONS-UI-7 Finished is closed until it is opened, reads the reports then, and stays open after a reload", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {any[]} */
  const reads = [];
  const ended = run("node22", "3", {
    status: "partial",
    ended: "2026-01-01T09:00:00Z",
  });
  const ux = await open(t, {
    "run.list": runList([ended]),
    "run.show": async (args) => {
      reads.push(args);
      return {
        ...ended,
        brief: "## Goal\n\nUpgrade the build.",
        report: {
          result: "partial",
          context: { used: "40%", fresh_recommended: false },
          body: "# Report\n\nBuilds, but **two** tests fail.\n\nMore.",
        },
        attachments: [],
        work: [],
      };
    },
  });
  if (!ux) return;
  const done = ux.group("Finished");
  const toggle = done.getByRole("button", { name: /^Finished/ });
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.equal(reads.length, 0);
  // Anywhere on the bar opens it.
  await done.locator(".ps-head").click({ position: { x: 300, y: 20 } });
  await done.getByText("Builds, but two tests fail.").waitFor();
  await done.getByText("Partial", { exact: true }).waitFor();
  assert.deepEqual(reads, [{ job: "node22", run: "3" }]);

  await done.getByRole("button", { name: "Read report" }).click();
  const dialog = ux.page.getByRole("dialog", {
    name: "Upgrade the build to Node 22: report",
  });
  await dialog.getByText("More.").waitFor();
  await ux.page.keyboard.press("Escape");

  await ux.page.reload();
  await done.getByText("Builds, but two tests fail.").waitFor();
});

test("iter:SESSIONS-UI-8 open questions show what was asked, and End all ends each of them", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const asked = ["A", "B"].map((x) =>
    session({
      id: `01JQ8M4RXT2M8B5K7Q3W1Z6Y0${x}`,
      role: "quick",
      job: "node22",
    }),
  );
  /** @type {string[]} */
  const released = [];
  const ux = await open(t, {
    "session.list": async (args) => ({
      items: args.lease
        ? [orch]
        : asked.filter((s) => !released.includes(s.id)),
      next_cursor: null,
    }),
    "session.release": async (args) => {
      released.push(args.session);
      return { ...asked[0], id: args.session, state: "ended" };
    },
    "job.conversation": async () => ({
      targets: [],
      items: asked.map((s, n) => ({
        id: `q${n}`,
        question: null,
        to: "quick",
        session: s.id,
        body: `Question ${n}?`,
        created: "2026-01-01T08:00:00Z",
        state: "answered",
      })),
    }),
  });
  if (!ux) return;
  const group = ux.group("Open questions");
  await group.getByText("“Question 1?”").waitFor();
  await group.getByRole("button", { name: "End all" }).click();
  await group.waitFor({ state: "detached" });
  assert.deepEqual([...released].sort(), asked.map((s) => s.id).sort());
});

test("iter:SESSIONS-UI-9 ?job= shows one job's sessions until Show all", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const all = [
    session({ job: "node22", run: "4" }),
    session({ id: JOBO, job: "other", run: "1" }),
  ];
  const ux = await open(
    t,
    {
      "session.list": async (args) => ({
        items: args.lease
          ? [orch]
          : all.filter((s) => !args.job || s.job === args.job),
        next_cursor: null,
      }),
    },
    "#/sessions?job=node22",
  );
  if (!ux) return;
  const rows = ux.group("Working").getByTestId("session-row");
  await rows.first().waitFor();
  assert.equal(await rows.count(), 1);
  await ux.screen.getByRole("button", { name: "Show all" }).click();
  await rows.nth(1).waitFor();
  assert.match(ux.page.url(), /#\/sessions$/);
});
