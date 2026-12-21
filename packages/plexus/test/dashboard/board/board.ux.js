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

test("ux:UX-board-01 rows are For your attention (Outbox, Needs you), Incoming (To triage, FYI, Alerts, Reviews), In progress (Tickets, Tasks), To do (To do, Pending) and Done / Parked, each section header with its card count", {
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
  // The Done / Parked row is collapsed until opened, so its cards are attached only.
  await page.locator('[data-card="job:fin"]').waitFor({ state: "attached" });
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
    "Done 1",
    "Parked 1",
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
      "done",
      "parked",
    ],
  );
  assert.deepEqual(
    await page
      .locator("[data-group]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-group"))),
    ["attention", "incoming", "progress", "todo", "done"],
  );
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
    assert.equal(
      await page.getByRole("combobox", { name: "Project" }).inputValue(),
      "build",
    );
    assert.equal(
      await page
        .getByRole("button", { name: /Needs you/ })
        .getAttribute("aria-pressed"),
      "true",
    );
  };

  await page.goto(`${baseUrl}/#/board?project=build&needs=1`);
  await check();
  calls.length = 0;
  await page.reload();
  await check();

  // Turning Needs you off writes the hash; a reload keeps the project.
  await page.getByRole("button", { name: /Needs you/ }).click();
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

  // Esc in the text box clears it.
  const text = page.getByRole("searchbox", { name: "Filter" });
  await text.fill("zzz");
  await waitFor(
    async () => new URL(page.url()).hash.includes("q=zzz"),
    "q in the hash",
  );
  await text.press("Escape");
  assert.equal(await text.inputValue(), "");
  await waitFor(
    async () => new URL(page.url()).hash === "#/board?project=build",
    "q gone from the hash",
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

test("ux:UX-board-groups-01 columns are drawn in collapsible groups with card counts; Done starts collapsed and the choice survives a reload", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ok(ux, "job.create", { id: "act", title: "Act", status: "active" });
  await ok(ux, "job.create", { id: "fin", title: "Fin", status: "active" });
  await ok(ux, "job.move", { id: "fin", status: "done", outcome: "completed" });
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
  assert.equal(await toggle("done").getAttribute("aria-expanded"), "false");
  assert.equal(await page.locator('[data-card="job:fin"]').isVisible(), false);

  await toggle("done").click();
  await page.locator('[data-card="job:fin"]').waitFor();
  await toggle("progress").click();
  assert.equal(await page.locator('[data-card="job:act"]').isVisible(), false);

  await page.reload();
  await page.locator('[data-card="job:fin"]').waitFor();
  assert.equal(await toggle("progress").getAttribute("aria-expanded"), "false");
  assert.equal(await toggle("done").getAttribute("aria-expanded"), "true");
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
    /integration-fake: /,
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
