// The board's acceptance scenarios, first part (ux/board.md section 4, plan
// DB-2a): columns and their order, work columns, filters in the hash, the
// project filter and the New job form. Run by `npm run test:ux`.

import assert from "node:assert/strict";
import test from "node:test";
import { sleep, waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

/**
 * Calls a command and fails the test unless it succeeds.
 * @param {import("../harness/index.js").PairedPage} ux
 * @param {string} name
 * @param {Record<string, any>} [args]
 */
async function ok(ux, name, args = {}) {
  const { status, body } = await ux.call(name, args);
  assert.equal(body?.ok, true, `${name}: ${status} ${JSON.stringify(body)}`);
  return body.result;
}

/**
 * The column headers, as "<title> <count>".
 * @param {import("@playwright/test").Page} page
 */
const headers = (page) =>
  page
    .locator(".px-column h2")
    .evaluateAll((els) =>
      els.map((el) => String(el.textContent).replace(/\s+/g, " ").trim()),
    );

/**
 * The columns that show a card.
 * @param {import("@playwright/test").Page} page
 * @param {string} cardId
 */
const columnsOf = (page, cardId) =>
  page
    .locator(`[data-card="${cardId}"]`)
    .evaluateAll((els) =>
      els.map((el) => el.closest("[data-column]")?.getAttribute("data-column")),
    );

/**
 * The card ids shown on the board, in order.
 * @param {import("@playwright/test").Page} page
 */
const cards = (page) =>
  page
    .locator("[data-column] [data-card]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-card")));

test("ux:UX-board-01 rows are For your attention (Outbox, Needs you), Incoming (To triage, FYI, Alerts, Reviews), In progress (Tickets, Tasks), To do (To do, Pending), each section header with its card count, and the bar at the bottom counts the finished and parked jobs", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  // node22 (seeded) is waiting with project:build.
  await ok(ux, "job.create", { id: "todo-one", title: "Todo one" });
  await ok(ux, "job.create", { id: "todo-two", title: "Todo two" });
  for (const type of ["fyi", "alert", "review", "ticket"]) {
    await ok(ux, "job.create", {
      id: `a-${type}`,
      title: `A ${type}`,
      type,
      status: type === "ticket" ? "active" : "todo",
    });
  }
  await ok(ux, "job.create", { id: "act", title: "Act", status: "active" });
  await ok(ux, "job.create", { id: "park", title: "Park", status: "parked" });
  await ok(ux, "job.create", { id: "fin", title: "Fin", status: "active" });
  await ok(ux, "job.move", { id: "fin", status: "done", outcome: "completed" });
  await ok(ux, "reminder.add", {
    at: "2027-03-03T12:00:00Z",
    text: "Check the runner image",
  });
  await ok(ux, "reminder.add", {
    at: "2027-03-09T12:00:00Z",
    text: "Not due yet",
  });

  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  await page.locator('[data-card^="reminder:"]').waitFor();
  // A fresh server has no backup, so the Needs you section holds that item.
  assert.deepEqual(await headers(page), [
    "Outbox 0",
    "Needs you 1",
    "To triage 1",
    "FYI 1",
    "Alerts 1",
    "Reviews 1",
    "Tickets 1",
    "Tasks 1",
    "To do 2",
    "Pending 1",
  ]);
  assert.deepEqual(
    await page
      .locator("[data-column]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-column"))),
    [
      "outbox",
      "needs-you",
      "inbox",
      "fyi",
      "alerts",
      "reviews",
      "tickets",
      "tasks",
      "todo",
      "pending",
      "end:completed",
      "end:cancelled",
      "end:dismissed",
      "end:parked",
    ],
  );
  assert.deepEqual(
    await page
      .locator("[data-group]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-group"))),
    ["attention", "incoming", "progress", "todo"],
  );
  assert.deepEqual(await page.locator(".px-end").allTextContents(), [
    "Completed1",
    "Cancelled0",
    "Dismissed0",
    "Parked1",
  ]);
  assert.equal(
    await page.locator('[data-column="inbox"] [data-card]').count(),
    1,
  );
  assert.match(
    String(
      await page.locator('[data-column="inbox"] [data-card]').textContent(),
    ),
    /Check the runner image/,
  );
  assert.deepEqual(await columnsOf(page, "job:a-fyi"), ["fyi"]);
  assert.deepEqual(await columnsOf(page, "job:node22"), ["pending"]);
});

test("ux:UX-board-02 a job shows only in the first matching section of board.rows, and moves on when the rule stops matching", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ok(ux, "config.set", {
    key: "board.rows",
    value: [
      {
        id: "work",
        title: "Work",
        sections: [
          {
            id: "build",
            title: "Build work",
            match: { status: ["active"], labels_all: ["project:build"] },
          },
          { id: "doing", title: "Doing", match: { status: ["active"] } },
          { id: "waits", title: "Waits", match: { status: ["waiting"] } },
        ],
      },
    ],
  });
  const rev = (await ok(ux, "job.show", { id: "node22" })).rev;
  await ok(ux, "job.move", { id: "node22", status: "active", expect_rev: rev });

  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  await page.locator('[data-card="job:node22"]').waitFor();
  assert.deepEqual(await columnsOf(page, "job:node22"), ["build"]);
  assert.ok((await headers(page)).includes("Build work 1"));

  await ok(ux, "job.move", {
    id: "node22",
    status: "waiting",
    waiting_on: "CI runner image",
  });
  await waitFor(
    async () =>
      JSON.stringify(await columnsOf(page, "job:node22")) ===
      JSON.stringify(["waits"]),
    "node22 to show only in Waits",
  );
  assert.ok((await headers(page)).includes("Build work 0"));
  assert.ok((await headers(page)).includes("Waits 1"));
});

test("ux:UX-board-08 filters in the hash survive a reload: project goes to board.show, Needs you is applied by the page", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {Record<string, any>[]} */
  const calls = [];
  const all = [
    { id: "a", project: "build", attention: "Approve: open the PR" },
    { id: "b", project: "build", attention: null },
    { id: "c", project: "ci", attention: "Approve: other" },
  ];
  const handlers = {
    "board.show": async (/** @type {Record<string, any>} */ args) => {
      calls.push(args);
      const shown = all.filter(
        (c) => args.project === undefined || c.project === args.project,
      );
      return {
        rev: 1,
        columns: ["todo", "active", "waiting", "parked", "done"].map((s) => ({
          id: s,
          title: {
            todo: "To do",
            active: "Active",
            waiting: "Waiting",
            parked: "Parked",
            done: "Done",
          }[s],
          kind: "status",
          cards:
            s === "todo"
              ? shown.map((c) => ({
                  kind: "job:task",
                  id: `job:${c.id}`,
                  title: `Job ${c.id}`,
                  tile: "",
                  status: "todo",
                  outcome: null,
                  waiting_on: null,
                  labels: [],
                  project: c.project,
                  refs: [],
                  pending: false,
                  attention: c.attention,
                  rank: null,
                  ext: {},
                  updated: "2027-03-03T10:00:00Z",
                }))
              : [],
        })),
        needs_you: [],
        backup: { last: null, warn: false },
        storage: { total: 0, warn: false },
        contributions: [],
      };
    },
  };
  const ux = await openPairedPage(t, { server: { handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;

  const check = async () => {
    await page.locator('[data-card="job:a"]').waitFor();
    await waitFor(
      async () => JSON.stringify(await cards(page)) === '["job:a"]',
      "only job a on the board",
    );
    assert.ok(
      calls.some((c) => c.project === "build"),
      `board.show got the project: ${JSON.stringify(calls)}`,
    );
    // They are behind a button in the page header, which says how many are on.
    await page.getByRole("button", { name: "Filter cards, 2 on" }).click();
    assert.equal(
      await page.getByRole("combobox", { name: "Project" }).inputValue(),
      "build",
    );
    assert.equal(
      await page.getByRole("checkbox", { name: "Needs you" }).isChecked(),
      true,
    );
  };

  await page.goto(`${baseUrl}/#/board?project=build&needs=1`);
  await check();
  calls.length = 0;
  await page.reload();
  await check();

  // Turning Needs you off writes the hash; a reload keeps the project.
  await page.getByRole("checkbox", { name: "Needs you" }).uncheck();
  await waitFor(
    async () => JSON.stringify(await cards(page)) === '["job:a","job:b"]',
    "jobs a and b",
  );
  assert.equal(new URL(page.url()).hash, "#/board?project=build");
  await page.reload();
  await waitFor(
    async () => JSON.stringify(await cards(page)) === '["job:a","job:b"]',
    "jobs a and b after the reload",
  );

  // The key `/` opens the filters at the text box; Esc closes them and keeps
  // the text; Show everything clears them all.
  await page.keyboard.press("/");
  const text = page.getByRole("searchbox", { name: "Text" });
  await text.waitFor();
  await text.fill("zzz");
  await waitFor(
    async () => new URL(page.url()).hash.includes("q=zzz"),
    "q in the hash",
  );
  await text.press("Escape");
  await text.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Filter cards, 2 on" }).click();
  assert.equal(await text.inputValue(), "zzz");
  await page.getByRole("button", { name: "Show everything" }).click();
  await waitFor(
    async () => new URL(page.url()).hash === "#/board",
    "the filters gone from the hash",
  );
});

test("ux:UX-board-09 a project: label is a plain label added without a confirm; the popup shows the project key", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  const rev = (await ok(ux, "job.show", { id: "node22" })).rev;
  /** @type {any[]} */
  const sent = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/cmd/job.setFields")) {
      sent.push(JSON.parse(String(req.postData())));
    }
  });

  await page.goto(`${baseUrl}/#/card/job:node22`);
  const popup = page.getByTestId("popup");
  const input = popup.getByRole("combobox", { name: "Add label" });
  await input.waitFor();
  assert.doesNotMatch(String(await popup.textContent()), /Project:/);

  await input.fill("project:ci");
  await input.press("Enter");
  await waitFor(() => sent.length === 1, "job.setFields");
  assert.deepEqual(sent[0], {
    id: "node22",
    add_labels: ["project:ci"],
    expect_rev: rev,
  });
  await waitFor(
    async () =>
      (await ok(ux, "job.show", { id: "node22" })).labels.length === 2,
    "the label to be saved",
  );
  assert.deepEqual((await ok(ux, "job.show", { id: "node22" })).labels, [
    "project:build",
    "project:ci",
  ]);
  await sleep(200);
  assert.equal(sent.length, 1, "one job.setFields");

  // An invalid label shows the message.
  await input.fill("ci");
  await input.press("Enter");
  await waitFor(() => sent.length === 2, "the second job.setFields");
  assert.deepEqual(sent[1].add_labels, ["ci"]);
  // The popup redraws when the second call returns, so retry until the
  // message shows rather than racing that redraw.
  const message = popup.locator("[data-label-error]");
  await waitFor(async () => {
    await input.fill("Bad Label");
    await input.press("Enter");
    return String(await message.textContent()).trim() !== "";
  }, "the invalid label message");
});

test("ux:UX-board-10 New job: the id follows the title until edited, a taken id shows conflict under the field, Create opens the popup", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  /** @type {any[]} */
  const sent = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/cmd/job.create")) {
      sent.push(JSON.parse(String(req.postData())));
    }
  });

  await page.goto(`${baseUrl}/#/board`);
  await page
    .locator('[data-column="todo"]')
    .getByRole("button", { name: "New job" })
    .click();
  const form = page.getByRole("dialog", { name: "New job" });
  const title = form.getByRole("textbox", { name: "Title" });
  const id = form.getByRole("textbox", { name: "Id" });
  const type = form.getByRole("combobox", { name: "Type" });
  await title.fill("Upgrade the build to Node 22");
  assert.equal(await id.inputValue(), "upgrade-the-build-to-node-22");
  await waitFor(
    async () =>
      (await type.locator("option").allTextContents()).includes("task"),
    "the job types",
  );
  assert.equal(await type.inputValue(), "task");

  // Edited: the id no longer follows the title.
  await id.fill("node22");
  await title.fill("Upgrade the build to Node 22 again");
  assert.equal(await id.inputValue(), "node22");

  await form.getByRole("button", { name: "Create" }).click();
  const error = form.locator("[data-field-error='id']");
  await error.waitFor();
  assert.notEqual(String(await error.textContent()).trim(), "");
  assert.equal(sent.length, 1);
  assert.equal(new URL(page.url()).hash, "#/board");

  await id.fill("node22-again");
  await form.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(`${baseUrl}/#/card/job:node22-again`);
  await page.getByTestId("popup").waitFor();
  await form.waitFor({ state: "detached" });
  assert.deepEqual(sent[1], {
    id: "node22-again",
    title: "Upgrade the build to Node 22 again",
    type: "task",
    labels: [],
    refs: [],
    status: "todo",
  });
  const job = await ok(ux, "job.show", { id: "node22-again" });
  assert.equal(job.status, "todo");
});

test("ux:UX-board-groups-01 sections are drawn in collapsible rows with card counts; a closed row is its bar with a pill per section and the choice survives a reload", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ok(ux, "job.create", { id: "act", title: "Act", status: "active" });
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  await page.locator('[data-card="job:act"]').waitFor();

  const toggle = (/** @type {string} */ id) =>
    page.locator(`[data-group="${id}"] .px-group-toggle`);
  assert.equal(await toggle("progress").getAttribute("aria-expanded"), "true");
  assert.match(
    String(await toggle("progress").textContent()),
    /In progress\s*1 card\b/,
  );

  const closed = page.locator('[data-group="progress"] .px-column-closed');
  await toggle("progress").click();
  assert.equal(await page.locator('[data-card="job:act"]').isVisible(), false);
  assert.deepEqual(await closed.allTextContents(), ["Tickets 0", "Tasks 1"]);
  assert.deepEqual(
    await closed.evaluateAll((els) =>
      els.map((el) => [
        el.classList.contains("px-filled"),
        el.closest(".px-group-head") !== null,
      ]),
    ),
    [
      [false, true],
      [true, true],
    ],
    "pills are on the bar, and one with cards stands out",
  );
  assert.equal(
    (await toggle("progress").textContent())?.trim(),
    "In progress",
    "no card total",
  );

  await page.reload();
  await closed.first().waitFor();
  assert.equal(await toggle("progress").getAttribute("aria-expanded"), "false");
  // Anywhere on the row's bar opens it again.
  await page
    .locator('[data-group="progress"] .px-group-head')
    .click({ position: { x: 600, y: 20 } });
  await page.locator('[data-card="job:act"]').waitFor();
});

test("ux:UX-board-ends-01 a click on the bar at the bottom lists what finished that way, and Bring back returns a job to To do", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ok(ux, "job.create", { id: "fin", title: "Fin", status: "active" });
  await ok(ux, "job.move", { id: "fin", status: "done", outcome: "completed" });
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  const completed = page.getByRole("button", { name: /^Completed/ });
  await completed.click();
  const list = page.getByRole("region", { name: "Completed" });
  await list.getByRole("link", { name: "Fin" }).waitFor();
  await list.getByRole("button", { name: "Bring back" }).click();
  await waitFor(
    async () => (await columnsOf(page, "job:fin")).join() === "todo",
    "fin in To do",
  );
  await page.keyboard.press("Escape");
  await list.waitFor({ state: "detached" });
});

test("iter:INBOX-TRAY-2 a dismissed item is in the Dismissed list with what it refers to, newest first; Bring back returns it to To triage", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  let now = 0;
  let status = "new";
  const item = () => ({
    id: "01JQ9D0000000000000000000A",
    source: "github",
    key: "example-org/app#7",
    kind: "pr",
    title: "Bump a library",
    url: null,
    summary: null,
    body: null,
    status,
    job: null,
    refs: [
      {
        system: "github",
        kind: "pr",
        id: "example-org/app#7",
        role: "primary",
      },
    ],
    received: new Date(now).toISOString(),
    updated: new Date(now + 60_000).toISOString(),
    events: [],
  });
  const change = (/** @type {string} */ to) => async () => {
    status = to;
    return item();
  };
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "inbox.list": async (/** @type {any} */ input) => ({
          items: input.status.includes(status) ? [item()] : [],
          next_cursor: null,
        }),
        "inbox.dismiss": change("dismissed"),
        "inbox.restore": change("new"),
      },
    },
  });
  if (!ux) return;
  now = ux.h.clock.nowMs();
  const { page, baseUrl } = ux;
  await ok(ux, "job.create", { id: "old", title: "Old job" });
  await ok(ux, "job.move", { id: "old", status: "done", outcome: "dismissed" });
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  const inTriage = page.locator(
    `[data-column="inbox"] [data-card="inbox:${item().id}"]`,
  );
  await inTriage.getByRole("button", { name: "Dismiss" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Dismiss" })
    .click();
  await inTriage.waitFor({ state: "detached" });

  const zone = page.getByRole("button", { name: /^Dismissed\s*2$/ });
  await zone.click();
  const list = page.getByRole("region", { name: "Dismissed" });
  await list.getByRole("link", { name: "Bump a library" }).waitFor();
  assert.deepEqual(await list.locator(".px-ended-title").allTextContents(), [
    "Bump a library",
    "Old job",
  ]);
  const row = list.locator(`[data-card="inbox:${item().id}"]`);
  assert.equal(await row.locator(".px-ref").textContent(), "PR app#7");
  await row.getByRole("button", { name: "Bring back" }).click();
  await inTriage.waitFor();
  await page
    .locator("[data-toast-text]", {
      hasText: "Bump a library is in To triage",
    })
    .waitFor();
  await row.waitFor({ state: "detached" });
});

test("iter:INBOX-TRAY-3 the list over the bar is as high as its cards need, then scrolls; its border sets the height by drag and by key, a reload keeps it, and a double-click resets it", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const card = (/** @type {number} */ n) => ({
    id: `01JQ9D00000000000000000${String(n).padStart(3, "0")}`,
    source: "github",
    key: `k${n}`,
    kind: "pr",
    title: `Item ${n}`,
    url: null,
    summary: null,
    body: null,
    status: "dismissed",
    job: null,
    refs: [],
    received: new Date(now).toISOString(),
    updated: new Date(now).toISOString(),
    events: [],
  });
  let now = 0;
  let count = 2;
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "inbox.list": async (/** @type {any} */ input) => ({
          items: input.status?.includes("dismissed")
            ? Array.from({ length: count }, (_, n) => card(n))
            : [],
          next_cursor: null,
        }),
      },
    },
  });
  if (!ux) return;
  now = ux.h.clock.nowMs();
  const { page, baseUrl } = ux;
  await page.setViewportSize({ width: 1200, height: 800 });
  const list = page.getByRole("region", { name: "Dismissed" });
  const height = async () =>
    Math.round((await list.boundingBox())?.height ?? 0);
  const is = (/** @type {number} */ n) =>
    waitFor(async () => (await height()) === n, `a height of ${n}`);
  const open = async () => {
    await page.goto(`${baseUrl}/#/board`);
    await page.reload();
    await page.getByRole("button", { name: /^Dismissed/ }).click();
    await list.waitFor();
  };
  await open();
  assert.ok((await height()) < 120, "two cards need little room");

  count = 60;
  await open();
  await is(320);
  const inner = list.locator(".px-ended-list");
  assert.ok(await inner.evaluate((el) => el.scrollHeight > el.clientHeight));

  const border = list.getByRole("separator", { name: "List height" });
  const drag = async (/** @type {number} */ by) => {
    const at = await border.boundingBox();
    assert.ok(at);
    const y = at.y + at.height / 2;
    await page.mouse.move(600, y);
    await page.mouse.down();
    await page.mouse.move(600, y + by / 2);
    await page.mouse.move(600, y + by);
    await page.mouse.up();
  };
  await drag(-100);
  await is(420);
  await border.focus();
  await page.keyboard.press("ArrowDown");
  await is(400);
  await open();
  await is(400);
  // Some of the board stays in view, and some of the list.
  await drag(-390);
  await is(600);
  await drag(580);
  await is(120);
  await border.dblclick();
  await is(320);
});

test("ux:UX-board-groups-02 a job with a live job orchestrator is tagged, and the Incoming bar shows each integration's last poll", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "session.list": async () => ({
          items: [
            { role: "job_orchestrator", state: "live", job: "act" },
            { role: "job_orchestrator", state: "ended", job: "idle" },
            { role: "worker", state: "live", job: "idle" },
          ],
          next_cursor: null,
        }),
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ok(ux, "job.create", { id: "act", title: "Act", status: "active" });
  await ok(ux, "job.create", { id: "idle", title: "Idle", status: "active" });
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  await page.locator('[data-card="job:idle"]').waitFor();
  assert.equal(
    await page.locator('[data-card="job:act"][data-orchestrated]').count(),
    1,
  );
  assert.equal(
    await page.locator('[data-card="job:idle"][data-orchestrated]').count(),
    0,
  );
  assert.match(
    String(await page.locator(".px-health").textContent()),
    /^Fake (checked \d\d:\d\d|not checked yet)$/,
  );
});

test("ux:UX-board-groups-03 a job with a live interactive or yolo worker is tagged Interactive or Yolo, Yolo in --px-warn", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const run = (/** @type {string} */ job, /** @type {string} */ mode) => ({
    job,
    run: "1",
    status: "running",
    tier: "default",
    mode,
    session: null,
    parent: null,
    created: "2026-01-01T08:00:00Z",
    started: "2026-01-01T08:02:00Z",
    ended: null,
  });
  const worker = (/** @type {string} */ job) => ({
    role: "worker",
    state: "live",
    job,
    run: "1",
  });
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "session.list": async () => ({
          items: [worker("inter"), worker("risky"), worker("plain")],
          next_cursor: null,
        }),
        "run.list": async () => ({
          items: [
            run("inter", "interactive"),
            run("risky", "yolo"),
            run("plain", "standard"),
          ],
          next_cursor: null,
        }),
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  for (const id of ["inter", "risky", "plain"]) {
    await ok(ux, "job.create", { id, title: id, status: "active" });
  }
  await page.setViewportSize({ width: 2200, height: 900 });
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  await page.locator('[data-card="job:plain"]').waitFor();
  const tag = (/** @type {string} */ id) =>
    page.locator(`[data-card="job:${id}"] [data-testid="mode-tag"]`);
  await tag("inter").waitFor();
  assert.equal(await tag("inter").textContent(), "Interactive");
  assert.equal(await tag("risky").textContent(), "Yolo");
  assert.equal(await tag("plain").count(), 0);
  const colour = async (/** @type {string} */ id, /** @type {string} */ v) =>
    tag(id).evaluate((node, name) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${name})`;
      document.body.append(probe);
      const want = getComputedStyle(probe).color;
      probe.remove();
      return getComputedStyle(node).color === want;
    }, v);
  assert.equal(await colour("risky", "--px-warn"), true);
  assert.equal(await colour("inter", "--px-warn"), false);
});

test("ux:UX-board-groups-04 a click on the blank part of a row's title bar toggles the row, as does its title text", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ok(ux, "job.create", { id: "act", title: "Act", status: "active" });
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  const card = page.locator('[data-card="job:act"]');
  await card.waitFor();

  const row = page.locator('[data-group="progress"]');
  const head = row.locator(".px-group-head");
  const toggle = row.locator(".px-group-toggle");
  /** @type {any} */
  let box = null;
  await waitFor(async () => {
    box = await head.boundingBox();
    return box !== null;
  }, "the bar to be laid out");
  assert.ok(box, "the bar is laid out");
  const blank = { x: box.width - 8, y: box.height / 2 };

  await head.click({ position: blank });
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.equal(await card.isVisible(), false);
  await head.click({ position: blank });
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  await card.waitFor();

  await row.locator(".px-group-title").click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  await page.reload();
  assert.equal(
    await page
      .locator('[data-group="progress"] .px-group-toggle')
      .getAttribute("aria-expanded"),
    "false",
    "the choice is kept",
  );
});
