// The board's acceptance scenarios, second part (ux/board.md section 4,
// plan DB-2b): reorders, drops on Waiting, Done, label and rule columns,
// inbox drops and the Move menu. Run by `npm run test:ux`.

import assert from "node:assert/strict";
import test from "node:test";
import { sleep, waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

/** The status sections of the default rows, for tests that set their own rows. */
const STATUS_SECTIONS = [
  { id: "todo", title: "To do", match: { status: ["todo"] } },
  { id: "active", title: "Active", match: { status: ["active"] } },
  { id: "waiting", title: "Waiting", match: { status: ["waiting"] } },
  { id: "parked", title: "Parked", match: { status: ["parked"] } },
  { id: "done", title: "Done", match: { status: ["done"] } },
];

/**
 * A `board.rows` value of one row: the given sections, then one per status.
 * @param {{ id: string, title: string, match: Record<string, string[]> }[]} first
 */
const oneRow = (first) => [
  { id: "work", title: "Work", sections: [...first, ...STATUS_SECTIONS] },
];

const ITEM_ID = "01JQ9D0000000000000000000A";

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
 * Records the args of every call of the commands the page sends.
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

/** @param {import("@playwright/test").Page} page @param {string} id */
const tile = (page, id) => page.locator(`[data-card="${id}"]`);

/**
 * Drags one element onto another by dispatching the drag events. Playwright's
 * native drag sometimes never delivers the drop under load.
 * @param {import("@playwright/test").Page} page
 * @param {import("@playwright/test").Locator} from
 * @param {import("@playwright/test").Locator} to
 */
async function drag(page, from, to) {
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await from.dispatchEvent("dragstart", { dataTransfer });
  await to.dispatchEvent("dragover", { dataTransfer });
  await to.dispatchEvent("drop", { dataTransfer });
  // A card that has moved is gone from here, and a browser sends it nothing.
  if ((await from.count()) > 0) {
    await from
      .dispatchEvent("dragend", { dataTransfer }, { timeout: 500 })
      .catch(() => {});
  }
}

/** @param {import("@playwright/test").Page} page @param {string} column */
const head = (page, column) =>
  page.locator(`[data-column="${column}"] .px-column-head`);

/** @param {import("@playwright/test").Page} page @param {string} column */
const zone = (page, column) => page.locator(`[data-column="${column}"]`);

/**
 * The card ids shown in a column, in order.
 * @param {import("@playwright/test").Page} page
 * @param {string} column
 */
const shown = (page, column) =>
  page
    .locator(`[data-column="${column}"] [data-card]`)
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-card")));

/**
 * The card ids of a `board.show` column, in order.
 * @param {import("../harness/index.js").PairedPage} ux
 * @param {string} column
 */
async function served(ux, column) {
  const board = await ok(ux, "board.show");
  return board.rows
    .flatMap((/** @type {any} */ r) => r.sections)
    .find((/** @type {any} */ c) => c.id === column)
    .cards.map((/** @type {any} */ c) => c.id);
}

/** @param {import("../harness/index.js").PairedPage} ux */
async function openBoard(ux) {
  // Wide enough for every column, so a drag needs no scrolling.
  await ux.page.setViewportSize({ width: 2200, height: 900 });
  await ux.page.goto(`${ux.baseUrl}/#/board`);
  await ux.page.reload();
  await tile(ux.page, "job:node22").waitFor();
}

test("ux:UX-board-03 a tile dropped between two tiles of its status sends before or after, never both, and the board shows board.show's order", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page } = ux;
  for (const id of ["a", "b", "c"]) {
    await ok(ux, "job.create", { id, title: `Job ${id}` });
  }
  const sent = record(page, ["job.move"]);
  await openBoard(ux);
  assert.deepEqual(await shown(page, "todo"), ["job:a", "job:b", "job:c"]);

  await drag(page, tile(page, "job:c"), tile(page, "job:b"));
  await waitFor(() => sent.length === 1, "job.move");
  const args = sent[0].args;
  assert.equal(args.id, "c");
  assert.ok(
    "before" in args !== "after" in args,
    `one of before or after: ${JSON.stringify(args)}`,
  );
  assert.equal(args.status, undefined);
  await waitFor(
    async () =>
      JSON.stringify(await shown(page, "todo")) ===
      JSON.stringify(await served(ux, "todo")),
    "the board to show board.show's order",
  );
  assert.deepEqual(await shown(page, "todo"), ["job:a", "job:c", "job:b"]);

  await drag(page, tile(page, "job:a"), head(page, "todo"));
  await waitFor(() => sent.length === 2, "the second job.move");
  assert.deepEqual(sent[1].args, { id: "a", after: "b" });
  await waitFor(
    async () =>
      JSON.stringify(await served(ux, "todo")) ===
      JSON.stringify(["job:c", "job:b", "job:a"]),
    "board.show to have the new order",
  );
  await waitFor(
    async () =>
      JSON.stringify(await shown(page, "todo")) ===
      JSON.stringify(["job:c", "job:b", "job:a"]),
    "the board to show it",
  );

  // In a work column of mixed statuses, the neighbour has the job's status.
  await ok(ux, "config.set", {
    key: "board.rows",
    value: oneRow([
      { id: "docs", title: "Docs", match: { labels_all: ["docs"] } },
    ]),
  });
  await ok(ux, "job.create", { id: "d1", title: "D1", labels: ["docs"] });
  await ok(ux, "job.create", {
    id: "d2",
    title: "D2",
    status: "active",
    labels: ["docs"],
  });
  await ok(ux, "job.create", { id: "d3", title: "D3", labels: ["docs"] });
  await openBoard(ux);
  await waitFor(
    async () => (await shown(page, "docs")).length === 3,
    "three cards in Docs",
  );
  await drag(page, tile(page, "job:d3"), tile(page, "job:d2"));
  await waitFor(() => sent.length === 3, "the third job.move");
  const mixed = sent[2].args;
  assert.equal(mixed.id, "d3");
  assert.equal(mixed.status, undefined);
  assert.ok(
    "before" in mixed !== "after" in mixed,
    `one of before or after: ${JSON.stringify(mixed)}`,
  );
  assert.equal(mixed.before ?? mixed.after, "d1");
  await waitFor(
    async () =>
      JSON.stringify(await shown(page, "docs")) ===
      JSON.stringify(await served(ux, "docs")),
    "Docs to show board.show's order",
  );
});

test("ux:UX-board-04 a drop on Waiting asks Waiting on and Cancel makes no call; the bar at the bottom takes the outcome from the zone, with Undo", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page } = ux;
  await ok(ux, "job.create", { id: "a", title: "Job a" });
  await ok(ux, "job.create", { id: "b", title: "Job b" });
  const sent = record(page, ["job.move"]);
  await openBoard(ux);

  // Waiting: Cancel aborts.
  await drag(page, tile(page, "job:a"), head(page, "pending"));
  let ask = page.getByRole("dialog", { name: "Waiting on" });
  await ask.waitFor();
  await ask.getByRole("button", { name: "Cancel", exact: true }).click();
  await ask.waitFor({ state: "detached" });
  await sleep(200);
  assert.equal(sent.length, 0);
  assert.deepEqual(await shown(page, "todo"), ["job:a", "job:b"]);

  await drag(page, tile(page, "job:a"), head(page, "pending"));
  ask = page.getByRole("dialog", { name: "Waiting on" });
  await ask.getByRole("textbox", { name: "Waiting on" }).fill("CI runner");
  await ask.getByRole("button", { name: "Move" }).click();
  await waitFor(() => sent.length === 1, "job.move");
  assert.deepEqual(sent[0].args, {
    id: "a",
    status: "waiting",
    waiting_on: "CI runner",
    after: "node22",
  });
  await waitFor(
    async () => (await shown(page, "pending")).includes("job:a"),
    "a in Waiting",
  );
  await waitFor(
    async () =>
      (await ok(ux, "job.show", { id: "a" })).waiting_on === "CI runner",
    "a waiting on CI runner",
  );

  // The bar at the bottom: the zone is the outcome, so nothing is asked.
  await drag(page, tile(page, "job:b"), zone(page, "end:cancelled"));
  await waitFor(() => sent.length === 2, "the second job.move");
  assert.deepEqual(sent[1].args, {
    id: "b",
    status: "done",
    outcome: "cancelled",
  });
  assert.equal(await page.getByRole("dialog").count(), 0);
  await zone(page, "end:cancelled").getByText("1").waitFor();

  // Undo in the notice puts it back.
  const undo = (/** @type {string} */ text) =>
    page
      .locator("[data-toast]")
      .filter({ hasText: text })
      .getByRole("button", { name: "Undo" });
  assert.equal(
    await undo("Moved to Cancelled").evaluate((el) => {
      const own = getComputedStyle(el);
      const toast = getComputedStyle(
        /** @type {Element} */ (el.closest("[data-toast]")),
      );
      return (
        own.color === toast.color && own.backgroundColor === "rgba(0, 0, 0, 0)"
      );
    }),
    true,
    "Undo reads like the rest of the notice",
  );
  await undo("Moved to Cancelled").click();
  await waitFor(
    async () => (await shown(page, "todo")).includes("job:b"),
    "b back in To do",
  );
  await waitFor(
    async () => (await ok(ux, "job.show", { id: "b" })).status === "todo",
    "b saved in To do",
  );

  // Parked is the fourth zone.
  await drag(page, tile(page, "job:b"), zone(page, "end:parked"));
  await waitFor(
    async () => (await ok(ux, "job.show", { id: "b" })).status === "parked",
    "b parked",
  );

  // The first move can still be undone, though b, its neighbour, has gone.
  await undo("Moved to To do, Pending").click();
  await waitFor(
    async () => (await ok(ux, "job.show", { id: "a" })).status === "todo",
    "a back in To do",
  );
});

test("ux:UX-board-04b a card can be dropped on a section of a closed row", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page } = ux;
  await ok(ux, "job.create", { id: "a", title: "Job a" });
  await openBoard(ux);
  await page.locator('[data-group="progress"] .px-group-toggle').click();
  await drag(page, tile(page, "job:a"), zone(page, "tasks"));
  await waitFor(
    async () => (await ok(ux, "job.show", { id: "a" })).status === "active",
    "a active",
  );
  await zone(page, "tasks").getByText("1").waitFor();
  assert.equal(await tile(page, "job:a").count(), 0, "the row stays closed");
});

test("ux:UX-board-05 a drop on a label section adds its label; a section of another type changes the job's type in one job.move and the tooltip says so; the Outbox makes no call and the tooltip gives the reason", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page } = ux;
  await ok(ux, "config.set", {
    key: "board.rows",
    value: oneRow([
      { id: "ci", title: "CI", match: { labels_any: ["ci"] } },
      { id: "reviews", title: "Reviews", match: { type: ["review"] } },
    ]),
  });
  await ok(ux, "job.create", { id: "a", title: "Job a" });
  await ok(ux, "job.create", { id: "b", title: "Job b" });
  const sent = record(page, ["job.move"]);
  await openBoard(ux);

  await drag(page, tile(page, "job:a"), head(page, "ci"));
  await waitFor(() => sent.length === 1, "job.move");
  assert.deepEqual(sent[0].args, { id: "a", add_labels: ["ci"] });
  await waitFor(
    async () => JSON.stringify(await shown(page, "ci")) === '["job:a"]',
    "a in CI",
  );
  await waitFor(
    async () =>
      JSON.stringify((await ok(ux, "job.show", { id: "a" })).labels) ===
      '["ci"]',
    "a labelled ci",
  );

  {
    const dt = await page.evaluateHandle(() => new DataTransfer());
    await tile(page, "job:b").dispatchEvent("dragstart", {
      dataTransfer: dt,
    });
    await head(page, "reviews").dispatchEvent("dragover", {
      dataTransfer: dt,
    });
    assert.equal(
      await page.locator('[data-column="reviews"]').getAttribute("title"),
      "Drop to make this a review",
    );
    await head(page, "reviews").dispatchEvent("drop", { dataTransfer: dt });
    await tile(page, "job:b").dispatchEvent("dragend", { dataTransfer: dt });
    await waitFor(() => sent.length === 2, "job.move for the type");
    assert.deepEqual(sent[1].args, { id: "b", type: "review" });
    await waitFor(
      async () => (await ok(ux, "job.show", { id: "b" })).type === "review",
      "b is a review",
    );
    await waitFor(
      async () => (await shown(page, "reviews")).includes("job:b"),
      "b in Reviews",
    );
  }

  // The default backup item gives the Needs you section a tile on a fresh server.
  for (const [column, reason] of [
    ["needs-you", "The For your attention row shows what waits for you"],
  ]) {
    const dt = await page.evaluateHandle(() => new DataTransfer());
    await tile(page, "job:b").dispatchEvent("dragstart", {
      dataTransfer: dt,
    });
    await head(page, column).dispatchEvent("dragover", { dataTransfer: dt });
    const title = await page
      .locator(`[data-column="${column}"]`)
      .getAttribute("title");
    if (reason) assert.equal(title, reason);
    else assert.ok(title && title.length > 0, `${column} gives a reason`);
    assert.equal(
      await page.locator(`[data-column="${column}"]`).getAttribute("data-drop"),
      "no",
    );
    await head(page, column).dispatchEvent("drop", { dataTransfer: dt });
    await tile(page, "job:b").dispatchEvent("dragend", { dataTransfer: dt });
    await sleep(200);
    assert.equal(sent.length, 2, `no call for a drop on ${column}`);
  }
});

test("ux:UX-board-06 an inbox tile dropped on Tasks opens the Accept form; nothing changes until it is submitted, then job.move sets active", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {import("../harness/index.js").PairedPage | null} */
  let ux = null;
  let now = 0;
  let accepted = false;
  const item = () => ({
    id: ITEM_ID,
    source: "github",
    key: "github:pr:example-org/app#418",
    kind: "review_requested",
    title: "Review the retry change",
    url: "https://github.example/example-org/app/pull/418",
    summary: "Please review.",
    body: "",
    status: accepted ? "accepted" : "new",
    job: null,
    refs: [],
    received: new Date(now).toISOString(),
    updated: new Date(now).toISOString(),
    events: [],
  });
  const handlers = {
    "inbox.list": async (/** @type {any} */ input) => ({
      items: (input.status ?? ["new"]).includes(item().status) ? [item()] : [],
      next_cursor: null,
    }),
    "inbox.accept": async (/** @type {any} */ input) => {
      const job = await ok(/** @type {any} */ (ux), "job.create", input.create);
      accepted = true;
      return { item: item(), job };
    },
  };
  ux = await openPairedPage(t, { server: { handlers } });
  if (!ux) return;
  now = ux.h.clock.nowMs();
  const { page } = ux;
  const sent = record(page, ["inbox.accept", "job.move"]);
  await openBoard(ux);
  const inboxTile = tile(page, `inbox:${ITEM_ID}`);
  await inboxTile.waitFor();

  await drag(page, inboxTile, head(page, "tasks"));
  let form = page.getByRole("dialog", { name: "Accept as a new job" });
  await form.waitFor();
  await sleep(200);
  assert.equal(sent.length, 0, "nothing until the form is submitted");
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  await form.waitFor({ state: "detached" });
  await sleep(200);
  assert.equal(sent.length, 0);
  assert.deepEqual(await shown(page, "tasks"), []);

  await drag(page, inboxTile, head(page, "tasks"));
  form = page.getByRole("dialog", { name: "Accept as a new job" });
  await form.getByRole("button", { name: "Create" }).click();
  await waitFor(
    () => sent.filter((s) => s.name === "job.move").length === 1,
    "job.move after inbox.accept",
  );
  assert.deepEqual(
    sent.map((s) => s.name),
    ["inbox.accept", "job.move"],
  );
  assert.equal(sent[0].args.id, ITEM_ID);
  assert.equal(sent[0].args.create.id, "review-the-retry-change");
  assert.deepEqual(sent[1].args, {
    id: "review-the-retry-change",
    status: "active",
  });
  await waitFor(
    async () =>
      (await shown(page, "tasks")).includes("job:review-the-retry-change"),
    "the new job in Tasks",
  );
});

test("ux:UX-board-07 each move the Move menu offers calls the same job.move a drop would", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page } = ux;
  await ok(ux, "config.set", {
    key: "board.rows",
    value: oneRow([
      {
        id: "ci",
        title: "CI",
        match: { status: ["active"], labels_any: ["ci"] },
      },
      { id: "reviews", title: "Reviews", match: { type: ["review"] } },
    ]),
  });
  await ok(ux, "job.create", { id: "a", title: "Job a" });
  await ok(ux, "job.create", { id: "b", title: "Job b" });
  const sent = record(page, ["job.move"]);
  await openBoard(ux);

  const menu = async (/** @type {string} */ id) => {
    await tile(page, `job:${id}`)
      .getByRole("button", { name: `Actions for ${id}` })
      .click();
    const m = page.getByRole("menu", { name: `Actions for ${id}` });
    await m.waitFor();
    return m;
  };
  // Each row of the board is a submenu with its sections.
  const moves = async (/** @type {string} */ id, row = "Work") => {
    const m = await menu(id);
    await m.getByRole("menuitem", { name: row, exact: true }).click();
    const sub = page.getByRole("menu", { name: row, exact: true });
    await sub.waitFor();
    return sub;
  };
  const top = await (await menu("a")).getByRole("menuitem").allTextContents();
  assert.deepEqual(top, [
    "Work",
    "Finish or park",
    "Order in this list",
    "Ask a question…",
    "Start interactive run…",
    "Start yolo session…",
    "Labels…",
    "Chat about this",
  ]);
  await page.keyboard.press("Escape");
  const items = await (await moves("a"))
    .getByRole("menuitem")
    .allTextContents();
  assert.deepEqual(items, ["CI", "Reviews", "To dohere", "Active", "Waiting"]);

  // Move to CI: the same call as a drop on CI.
  await page.getByRole("menuitem", { name: "CI", exact: true }).click();
  await waitFor(() => sent.length === 1, "job.move from the menu");
  const fromMenu = sent[0].args;
  assert.deepEqual(fromMenu, {
    id: "a",
    status: "active",
    add_labels: ["ci"],
  });
  await waitFor(
    async () => JSON.stringify(await shown(page, "ci")) === '["job:a"]',
    "a in CI",
  );
  await ok(ux, "job.move", {
    id: "a",
    status: "todo",
    remove_labels: ["ci"],
  });
  // `ux.call` goes through the page too: drop the test's own call.
  sent.splice(1);
  await waitFor(
    async () => JSON.stringify(await shown(page, "ci")) === "[]",
    "a back in To do",
  );
  await drag(page, tile(page, "job:a"), head(page, "ci"));
  await waitFor(() => sent.length === 2, "job.move from the drop");
  assert.deepEqual(sent[1].args, fromMenu);

  // Move to Waiting prompts as the drop does.
  // A board redraw after the drop can close the menu; reopen until the
  // prompt shows.
  const ask = page.getByRole("dialog", { name: "Waiting on" });
  await waitFor(async () => {
    await (await moves("b"))
      .getByRole("menuitem", { name: "Waiting", exact: true })
      .click();
    return ask.isVisible();
  }, "the Waiting on prompt");
  await ask.getByRole("textbox", { name: "Waiting on" }).fill("Review");
  await ask.getByRole("button", { name: "Move" }).click();
  await waitFor(() => sent.length === 3, "job.move to Waiting");
  assert.deepEqual(sent[2].args, {
    id: "b",
    status: "waiting",
    waiting_on: "Review",
    after: "node22",
  });

  // Up, down, top and bottom use the new neighbours.
  await ok(ux, "job.create", { id: "c", title: "Job c" });
  await ok(ux, "job.create", { id: "d", title: "Job d" });
  await waitFor(
    async () =>
      JSON.stringify(await shown(page, "todo")) === '["job:c","job:d"]',
    "c and d in To do",
  );
  await (await moves("d", "Order in this list"))
    .getByRole("menuitem", { name: "To the top" })
    .click();
  await waitFor(() => sent.length === 4, "job.move to top");
  assert.deepEqual(sent[3].args, { id: "d", before: "c" });
});
