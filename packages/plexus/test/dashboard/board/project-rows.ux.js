// The board's project rows (ux/board.md sections 1.2, 1.4 and 3.2.3): a row
// per open project below In progress, its bar, Refresh, drops into and out of
// it, and the project popup's refresh on open. Run by `npm run test:ux`.

import assert from "node:assert/strict";
import test from "node:test";
import { waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

/**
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
 * @param {import("@playwright/test").Page} page
 * @param {string[]} names
 */
function record(page, names) {
  /** @type {{ name: string, args: any }[]} */
  const sent = [];
  page.on("request", (req) => {
    const m = /\/api\/cmd\/([\w.]+)/.exec(req.url());
    if (m && names.includes(m[1])) {
      sent.push({ name: m[1], args: JSON.parse(String(req.postData())) });
    }
  });
  return sent;
}

/**
 * Drags one element onto another by dispatching the drag events.
 * @param {import("@playwright/test").Page} page
 * @param {import("@playwright/test").Locator} from
 * @param {import("@playwright/test").Locator} to
 */
async function drag(page, from, to) {
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await from.dispatchEvent("dragstart", { dataTransfer });
  await to.dispatchEvent("dragover", { dataTransfer });
  await to.dispatchEvent("drop", { dataTransfer });
  await from.dispatchEvent("dragend", { dataTransfer });
}

/** @param {import("@playwright/test").Page} page @param {string} column */
const shown = (page, column) =>
  page
    .locator(`[data-column="${column}"] [data-card]`)
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-card")));

test("ux:UX-project-01 an open project is a row below In progress with Active, Waiting and To do; its tasks are in it, its bar shows the title, top line, count and a needs-you marker", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ok(ux, "job.create", {
    id: "gateway",
    title: "Gateway",
    type: "project",
    status: "active",
    card: "Certificate waits on security",
  });
  await ok(ux, "job.create", {
    id: "build",
    title: "Build",
    status: "active",
    project: "gateway",
  });
  await ok(ux, "job.create", {
    id: "cert",
    title: "Certificate",
    status: "todo",
    project: "gateway",
  });
  await ok(ux, "job.move", {
    id: "cert",
    status: "waiting",
    waiting_on: "security",
  });
  await ok(ux, "job.create", { id: "plain", title: "Plain", status: "active" });
  await page.setViewportSize({ width: 2200, height: 900 });
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  const row = page.locator('[data-group="project:gateway"]');
  await row.waitFor();

  // Live events redraw the board while the page loads: read it once drawn.
  /** @type {(string | null)[]} */
  let groups = [];
  await waitFor(async () => {
    groups = await page
      .locator("[data-group]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-group")));
    return groups.includes("progress");
  }, "the board's rows");
  assert.equal(
    groups[groups.indexOf("progress") + 1],
    "project:gateway",
    `the row follows In progress: ${groups}`,
  );
  assert.deepEqual(await shown(page, "project:gateway:active"), ["job:build"]);
  assert.deepEqual(await shown(page, "project:gateway:waiting"), ["job:cert"]);
  assert.deepEqual(await shown(page, "project:gateway:todo"), []);
  assert.deepEqual(await shown(page, "tasks"), ["job:plain"]);
  assert.equal(await page.locator('[data-card="job:gateway"]').count(), 0);

  const bar = row.locator(".px-group-head");
  assert.match(String(await bar.textContent()), /Gateway/);
  assert.match(
    String(await bar.textContent()),
    /Certificate waits on security/,
  );
  assert.match(String(await bar.textContent()), /2 cards/);
  assert.equal(await row.getByTestId("project-needs").count(), 0);

  // The bar spans the row and sits above the sections, as other rows' bars do.
  /** @type {any} */
  let rowBox = null;
  /** @type {any} */
  let barBox = null;
  /** @type {any} */
  let bodyBox = null;
  await waitFor(async () => {
    rowBox = await row.boundingBox();
    barBox = await bar.boundingBox();
    bodyBox = await row.locator(".px-group-body").boundingBox();
    return Boolean(rowBox && barBox && bodyBox);
  }, "row, bar and sections to be laid out");
  assert.ok(rowBox && barBox && bodyBox, "row, bar and sections are laid out");
  assert.ok(
    Math.abs(barBox.width - rowBox.width) <= 1,
    `bar width ${barBox.width} equals row width ${rowBox.width}`,
  );
  assert.ok(
    barBox.y + barBox.height <= bodyBox.y,
    "the bar is above the sections",
  );
  assert.ok(
    Math.abs(bodyBox.width - rowBox.width) <= 1,
    "the sections span the row",
  );
  assert.equal(
    await bar.locator("a").getAttribute("href"),
    "#/card/job:gateway",
  );

  // An unanswered request about a task marks the bar.
  await ok(ux, "mail.send", {
    to: "role:orchestrator",
    kind: "request",
    subject: "job:build",
    body: "What next?",
    job: "build",
  });
  await row.getByTestId("project-needs").waitFor();

  // The triangle collapses the row.
  const toggle = row.locator(".px-group-toggle");
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.equal(await row.locator(".px-group-body").count(), 0);
  assert.deepEqual(await bar.locator(".px-column-closed").allTextContents(), [
    "Active 1",
    "Waiting 1",
    "To do 0",
  ]);
  assert.doesNotMatch(String(await bar.textContent()), /2 cards/);
  assert.equal(await row.getByTestId("project-needs").count(), 1);
});

test("ux:UX-project-05 a card dropped on a pill of a closed project row goes to that section, and the row stays closed", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ok(ux, "job.create", {
    id: "gateway",
    title: "Gateway",
    type: "project",
    status: "active",
  });
  await ok(ux, "job.create", {
    id: "build",
    title: "Build",
    status: "todo",
    project: "gateway",
  });
  await ok(ux, "job.create", { id: "loose", title: "Loose", status: "todo" });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  const row = page.locator('[data-group="project:gateway"]');
  const loose = page.locator('[data-card="job:loose"]');
  await loose.waitFor();
  await row.locator(".px-group-toggle").click();
  const pill = row.locator('[data-column="project:gateway:active"]');
  assert.equal(await pill.textContent(), "Active 0");

  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await loose.dispatchEvent("dragstart", { dataTransfer });
  await row
    .locator('[data-column="project:gateway:active"][data-drop="ok"]')
    .waitFor();
  await pill.dispatchEvent("dragover", { dataTransfer });
  await row
    .locator('[data-column="project:gateway:active"][data-over]')
    .waitFor();
  assert.equal(await row.locator("[data-over]").count(), 1);
  await pill.dispatchEvent("drop", { dataTransfer });

  await pill.getByText("Active 1").waitFor();
  await waitFor(async () => {
    const job = await ok(ux, "job.show", { id: "loose" });
    return job.status === "active" && job.project === "gateway";
  }, "the move to be saved");
  assert.equal(
    await row.locator(".px-group-toggle").getAttribute("aria-expanded"),
    "false",
  );
});

test("ux:UX-project-02 Refresh calls project.refresh and the popup calls it with ask false when it opens", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ok(ux, "job.create", {
    id: "gateway",
    title: "Gateway",
    type: "project",
    status: "active",
  });
  await ok(ux, "job.create", {
    id: "build",
    title: "Build",
    status: "active",
    project: "gateway",
  });
  const sent = record(page, ["project.refresh"]);
  await page.setViewportSize({ width: 2200, height: 900 });
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  const row = page.locator('[data-group="project:gateway"]');
  await row.getByTestId("project-refresh").click();
  await waitFor(() => sent.length === 1, "project.refresh from the button");
  assert.deepEqual(sent[0].args, { job: "gateway" });

  await row.locator(".px-project-title").click();
  await page.getByTestId("popup").waitFor();
  await waitFor(() => sent.length === 2, "project.refresh on open");
  assert.deepEqual(sent[1].args, { job: "gateway", ask: false });
  const popup = page.getByTestId("popup");
  for (const name of ["Summary", "Plan", "In flight", "Decisions"]) {
    await popup.locator(`[data-section="${name}"]`).waitFor();
  }
  assert.match(
    String(await popup.locator('[data-section="In flight"]').textContent()),
    /Build/,
  );
});

test("ux:UX-project-03 a drop into a project row sets project then status; a drop out clears the project; a review is refused", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ok(ux, "job.create", {
    id: "gateway",
    title: "Gateway",
    type: "project",
    status: "active",
  });
  await ok(ux, "job.create", { id: "loose", title: "Loose", status: "todo" });
  await ok(ux, "job.create", {
    id: "rev",
    title: "A review",
    type: "review",
    status: "todo",
  });
  const sent = record(page, ["job.setFields", "job.move"]);
  await page.setViewportSize({ width: 2200, height: 900 });
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  const loose = page.locator('[data-card="job:loose"]');
  await loose.waitFor();

  const target = page.locator(
    '[data-column="project:gateway:active"] .px-column-head',
  );
  await drag(page, loose, target);
  await waitFor(() => sent.length === 2, "setFields and move");
  assert.deepEqual(sent[0], {
    name: "job.setFields",
    args: { id: "loose", project: "gateway" },
  });
  assert.equal(sent[1].name, "job.move");
  assert.equal(sent[1].args.status, "active");
  await waitFor(
    async () =>
      (await shown(page, "project:gateway:active")).includes("job:loose"),
    "the task in the row",
  );
  await waitFor(
    async () => (await ok(ux, "job.show", { id: "loose" })).status === "active",
    "the move to be saved",
  );
  // The page ignores a second drop of a card until it has the reply to the
  // first; it says so once that is in and the board is redrawn.
  await page.getByText("Moved loose to Active").waitFor({ state: "attached" });
  assert.equal((await ok(ux, "job.show", { id: "loose" })).project, "gateway");

  await drag(
    page,
    page.locator('[data-card="job:loose"]'),
    page.locator('[data-column="todo"] .px-column-head'),
  );
  await waitFor(() => sent.length === 4, "move and clear");
  assert.equal(sent[2].name, "job.move");
  assert.deepEqual(sent[3], {
    name: "job.setFields",
    args: { id: "loose", project: null },
  });
  await waitFor(
    async () => (await ok(ux, "job.show", { id: "loose" })).project == null,
    "the project cleared",
  );

  await drag(page, page.locator('[data-card="job:rev"]'), target);
  assert.equal(sent.length, 4, "no call for a review");
});

test("ux:UX-project-04 a click on the blank part of a project bar toggles the row; the title, Refresh and Chat keep their own action; Chat puts the project in the chat box", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ok(ux, "job.create", {
    id: "gateway",
    title: "Gateway",
    type: "project",
    status: "active",
  });
  await ok(ux, "job.create", {
    id: "build",
    title: "Build",
    status: "active",
    project: "gateway",
  });
  const sent = record(page, ["project.refresh"]);
  await page.setViewportSize({ width: 2200, height: 900 });
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  const row = page.locator('[data-group="project:gateway"]');
  const bar = row.locator(".px-group-head");
  const toggle = row.locator(".px-group-toggle");
  await bar.waitFor();
  /** @type {{ width: number, height: number } | null} */
  let box = null;
  await waitFor(async () => {
    box = await bar.boundingBox();
    return box !== null;
  }, "the bar to be laid out");
  const { width, height } = /** @type {any} */ (box);

  // The right part of the bar, left of the buttons, is empty space.
  await bar.click({ position: { x: width - 400, y: height / 2 } });
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.equal(await row.locator(".px-group-body").count(), 0);
  assert.equal(await row.locator(".px-column-closed").count(), 3);
  await bar.click({ position: { x: width - 400, y: height / 2 } });
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");

  // Refresh does not toggle.
  await row.getByTestId("project-refresh").click();
  await waitFor(() => sent.length === 1, "project.refresh from the button");
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");

  // Chat does not toggle and puts the project in the chat box.
  const chat = row.getByTestId("project-chat");
  assert.equal(await chat.getAttribute("aria-label"), "Chat about Gateway");
  assert.equal(await chat.getAttribute("title"), "Chat about Gateway");
  await chat.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  const input = page.getByRole("textbox", { name: "Message the orchestrator" });
  await input.waitFor();
  assert.equal(await input.inputValue(), "About job:gateway (Gateway): ");
  assert.equal(
    await input.evaluate((el) => el === document.activeElement),
    true,
  );

  // The title opens the project card and does not toggle.
  await row.locator(".px-project-title").click();
  await page.getByTestId("popup").waitFor();
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
});

test("a board drawn while its own load still runs is not replaced by the loading state", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  // The shell's board reply draws the board; the board's own load also waits
  // for the plugins. The page's clock stands still until the board is drawn,
  // so that the loading state is due only then.
  /** @type {() => void} */
  let release = () => {};
  const held = new Promise((r) => {
    release = () => r(undefined);
  });
  await page.route(/plugin\.list/, async (route) => {
    await held;
    await route.continue();
  });
  await page.clock.pauseAt(ux.h.clock.nowMs() + 3_600_000);
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  const rows = page.locator("[data-group]");
  await rows.first().waitFor();
  await page.clock.runFor(1000);
  assert.notEqual(await rows.count(), 0, "the rows are still there");
  release();
});
