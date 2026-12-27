// The Sessions view's acceptance scenarios (ux/sessions-chat.md section 3,
// UX-sessions-chat-01 to 04, plan DB-6a), run by `npm run test:ux` through
// the DB-0 harness.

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

/**
 * True when the element's text colour is the token's colour.
 * @param {import("@playwright/test").Locator} el
 * @param {string} token
 */
function hasColour(el, token) {
  return el.evaluate((node, name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const want = getComputedStyle(probe).color;
    probe.remove();
    return getComputedStyle(node).color === want;
  }, token);
}

test("ux:UX-sessions-chat-01 with no live sessions the view says none are running", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/sessions`);
  await page
    .getByTestId("screen")
    .getByText(
      "No agent sessions are running. Start the orchestrator in your agent host.",
    )
    .waitFor();
});

test("ux:UX-sessions-chat-02 a role with no live holder is in --px-warn; an overdue session in --px-danger", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const lost = session({
    id: JOBO,
    role: "job_orchestrator",
    job: "node22",
    lease: "job_orchestrator:node22",
    state: "lost",
  });
  const worker = session({
    job: "node22",
    run: "4",
    unacked: 1,
    delivery_overdue: true,
  });
  const ux = await openPairedPage(t, {
    server: { handlers: { "session.list": sessionList([worker], [lost]) } },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/sessions`);
  const screen = page.getByTestId("screen");

  const role = screen
    .getByTestId("role-row")
    .filter({ hasText: "job_orchestrator:node22" });
  const holder = role.getByText("no live holder");
  await holder.waitFor();
  assert.equal(await hasColour(holder, "--px-warn"), true);
  // The orchestrator has no holder at all.
  await screen
    .getByTestId("role-row")
    .filter({ hasText: "orchestrator" })
    .first()
    .getByText("no live holder")
    .waitFor();

  const overdue = screen.getByText(
    "a message is overdue (not acknowledged for 15 min)",
  );
  await overdue.waitFor();
  assert.equal(await hasColour(overdue, "--px-danger"), true);
});

test("ux:UX-sessions-chat-16 an overdue session line has Read, which lists the unread messages as text, and Mark read, which calls mail.ack", {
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
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "session.list": sessionList([worker], []),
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
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/sessions`);
  const screen = page.getByTestId("screen");
  await screen.getByRole("link", { name: "Read" }).click();
  const popup = page.getByTestId("popup");
  await popup.getByText("A notice").waitFor();
  assert.equal(await popup.locator("img").count(), 0);
  await popup.getByText("<img src=x onerror=alert(1)> text").waitFor();
  await popup.getByRole("button", { name: "Close" }).click();

  await screen.getByRole("button", { name: "Mark read" }).click();
  await waitFor(() => acks.length === 1, "mail.ack to be called");
  assert.deepEqual(acks, [{ box: BOX, upto: 7 }]);
});

test("ux:UX-sessions-chat-03 Release on a live worker confirms the worktree is kept and calls session.release; coordinators have none", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const orch = session({
    id: ORCH,
    role: "orchestrator",
    lease: "orchestrator",
  });
  const jobo = session({
    id: JOBO,
    role: "job_orchestrator",
    job: "node22",
    lease: "job_orchestrator:node22",
  });
  const worker = session({ job: "node22", run: "4" });
  /** @type {any[]} */
  const released = [];
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "session.list": sessionList([worker, jobo, orch], [orch, jobo]),
        "session.release": async (/** @type {any} */ args) => {
          released.push(args);
          return { ...worker, state: "ended", ended: "2026-01-01T11:00:00Z" };
        },
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/sessions`);
  const rows = page.getByTestId("session-row");
  await rows.first().waitFor();
  assert.equal(await rows.count(), 3);

  for (const id of [ORCH, JOBO]) {
    const row = rows.filter({ has: page.locator(`[title="${id}"]`) });
    assert.equal(await row.count(), 1);
    assert.equal(await row.getByRole("button", { name: "Release" }).count(), 0);
  }

  const row = rows.filter({ has: page.locator(`[title="${WORKER}"]`) });
  await row.getByRole("button", { name: "Release" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByText(
      `End session ${WORKER.slice(-8)} (worker, node22 run 4)? Its worktree is kept.`,
    )
    .waitFor();
  assert.equal(released.length, 0);
  await dialog.getByRole("button", { name: "End session" }).click();
  await waitFor(() => released.length === 1, "session.release to be called");
  assert.equal(released[0].session, WORKER);
  assert.equal(released[0].children ?? "keep", "keep");
});

test("ux:UX-sessions-chat-04 a disabled host plugin is named above the table", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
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
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/sessions`);
  await page
    .getByTestId("screen")
    .getByText("Host plugin host-fake is disabled. See Settings > Plugins.")
    .waitFor();
});

test("ux:UX-sessions-chat-13 the orchestrator role row offers Start orchestrator while it has no live holder", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/sessions`);
  const row = page.getByTestId("role-row").first();
  await row.getByRole("button", { name: "Start orchestrator" }).waitFor();
  assert.match(
    (await row.textContent()) ?? "",
    /^orchestrator\s+no live holder/,
  );
});

test("ux:UX-sessions-chat-22 the Run cell names an interactive or yolo run and leaves a standard run alone", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const run = (/** @type {string} */ id, /** @type {string} */ mode) => ({
    job: "node22",
    run: id,
    status: "running",
    tier: "default",
    mode,
    session: null,
    parent: null,
    created: "2026-01-01T08:00:00Z",
    started: "2026-01-01T08:02:00Z",
    ended: null,
  });
  const at = (/** @type {string} */ id, /** @type {string} */ runId) =>
    session({
      id: `01JQ8M4RXT2M8B5K7Q3W1Z6Y0${id}`,
      job: "node22",
      run: runId,
    });
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "session.list": sessionList(
          [at("A", "4"), at("B", "5"), at("C", "6")],
          [],
        ),
        "run.list": async () => ({
          items: [
            run("4", "interactive"),
            run("5", "yolo"),
            run("6", "standard"),
          ],
          next_cursor: null,
        }),
      },
    },
  });
  if (!ux) return;
  await ux.page.goto(`${ux.baseUrl}/#/sessions`);
  const rows = ux.page.getByTestId("session-row");
  await rows.first().waitFor();
  const cells = await rows.evaluateAll((els) =>
    els.map((el) => el.querySelectorAll("td")[3]?.textContent?.trim()),
  );
  assert.deepEqual(cells, ["4 · interactive", "5 · yolo", "6"]);
});

test("iter:HOST-OPEN-5 Open on a live session goes to the host; with nothing to bring forward it shows the command to copy", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const live = session({ job: "node22", run: "4", state: "live" });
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
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "session.list": sessionList([live, lost], []),
        "session.focus": async (/** @type {any} */ args) => {
          calls.push(args);
          return answer;
        },
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/sessions`);
  const screen = page.getByTestId("screen");
  await screen.getByTestId("session-row").first().waitFor();
  const open = screen.getByRole("button", { name: "Open", exact: true });
  assert.equal(await open.count(), 1);
  await open.click();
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
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Open in Claude Code" });
  await dialog.getByText("claude attach 5092f015").waitFor();
  await dialog.getByRole("button", { name: "Copy command" }).click();
  await dialog.waitFor({ state: "detached" });
});
