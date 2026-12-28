// Races between a board or popup redraw and what the user is doing (plan
// FU-24): a second card's move while the first is in flight, a board
// refresh joined to one that started before a move, and a refetch that
// redraws an unchanged popup under the user's typing. Run by
// `npm run test:ux`.

import assert from "node:assert/strict";
import test from "node:test";
import { sleep, waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

/** A promise and its resolver. */
function gate() {
  /** @type {() => void} */
  let open = () => {};
  const promise = new Promise((resolve) => {
    open = () => resolve(undefined);
  });
  return { promise: /** @type {Promise<void>} */ (promise), open };
}

/** @param {string} id @param {string} status */
const card = (id, status) => ({
  kind: "job:task",
  id: `job:${id}`,
  title: id,
  tile: null,
  status,
  outcome: null,
  waiting_on: null,
  labels: [],
  refs: [],
  pending: false,
  attention: null,
  rank: null,
  ext: {},
  updated: "2026-11-30T00:00:00Z",
});

const TITLES = /** @type {Record<string, string>} */ ({
  todo: "To do",
  active: "Active",
  waiting: "Waiting",
  parked: "Parked",
  done: "Done",
});

/**
 * A board in memory. `board.show` takes its snapshot when called, then
 * waits for `boardHold` when set; `job.move` records its args and waits
 * for `moveHold` when set.
 */
function fakeBoard() {
  const state = {
    rev: 1,
    /** @type {Record<string, string[]>} */
    cols: { todo: ["a", "b"], active: [], waiting: [], parked: [], done: [] },
    /** @type {Record<string, any>[]} */
    moves: [],
    shows: 0,
    /** @type {Promise<void> | null} */
    moveHold: null,
    /** @type {Promise<void> | null} */
    boardHold: null,
  };
  const handlers = {
    "board.show": async () => {
      state.shows++;
      const reply = {
        rev: state.rev,
        columns: Object.entries(state.cols).map(([id, ids]) => ({
          id,
          title: TITLES[id],
          kind: "status",
          cards: ids.map((c) => card(c, id)),
        })),
        needs_you: [],
      };
      if (state.boardHold) await state.boardHold;
      return reply;
    },
    "job.move": async (/** @type {Record<string, any>} */ args) => {
      state.moves.push(args);
      if (state.moveHold) await state.moveHold;
      const from = Object.keys(state.cols).find((k) =>
        state.cols[k].includes(args.id),
      );
      if (!from) throw new Error(`no job ${args.id}`);
      state.cols[from] = state.cols[from].filter((c) => c !== args.id);
      state.cols[args.status ?? from].push(args.id);
      state.rev++;
      return { id: args.id, rev: state.rev };
    },
  };
  return { state, handlers };
}

/** @param {import("@playwright/test").Page} page @param {string} id */
const tile = (page, id) => page.locator(`[data-card="job:${id}"]`);

/** @param {import("@playwright/test").Page} page @param {string} column */
const head = (page, column) =>
  page.locator(`[data-column="${column}"] .px-column-head`);

/** @param {import("@playwright/test").Page} page @param {string} column */
const shown = (page, column) =>
  page
    .locator(`[data-column="${column}"] [data-card]`)
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-card")));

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

/** @param {import("../harness/index.js").PairedPage} ux */
async function openBoard(ux) {
  await ux.page.setViewportSize({ width: 2200, height: 900 });
  await ux.page.goto(`${ux.baseUrl}/#/board`);
  await ux.page.reload();
  await tile(ux.page, "b").waitFor();
}

test("plan:FU-24-1 a drop of a second card while the first card's job.move is in flight still moves it", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const board = fakeBoard();
  const ux = await openPairedPage(t, { server: { handlers: board.handlers } });
  if (!ux) return;
  const { page } = ux;
  await openBoard(ux);

  const slow = gate();
  board.state.moveHold = slow.promise;
  await drag(page, tile(page, "a"), head(page, "active"));
  await waitFor(() => board.state.moves.length === 1, "a's job.move");
  await waitFor(
    async () => (await shown(page, "active")).includes("job:a"),
    "a shown in Active",
  );
  await drag(page, tile(page, "b"), head(page, "active"));
  await waitFor(
    () => board.state.moves.length === 2,
    "b's job.move while a's is in flight",
    3000,
  ).finally(() => slow.open());
  assert.deepEqual(
    board.state.moves.map((m) => m.id),
    ["a", "b"],
  );
  await waitFor(
    async () =>
      JSON.stringify(await shown(page, "active")) === '["job:a","job:b"]',
    "a and b in Active",
  );
});

test("plan:FU-24-2 the board fetched after a move starts after it, so the card never jumps back", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const board = fakeBoard();
  const ux = await openPairedPage(t, { server: { handlers: board.handlers } });
  if (!ux) return;
  const { page } = ux;
  await openBoard(ux);

  // a's move fetches the board; that fetch is still running when b moves.
  const slow = gate();
  board.state.boardHold = slow.promise;
  const shows = board.state.shows;
  await drag(page, tile(page, "a"), head(page, "active"));
  await waitFor(() => board.state.moves.length === 1, "a's job.move");
  await waitFor(() => board.state.shows > shows, "a board.show in flight");
  await drag(page, tile(page, "b"), head(page, "active"));
  await waitFor(() => board.state.moves.length === 2, "b's job.move");
  await sleep(200);
  slow.open();
  board.state.boardHold = null;

  await waitFor(
    async () =>
      JSON.stringify(await shown(page, "active")) === '["job:a","job:b"]',
    "a and b in Active",
  );
  await sleep(500);
  assert.deepEqual(await shown(page, "todo"), []);
  const toasts = await page
    .locator('[data-testid="toasts"] [data-toast]')
    .allTextContents();
  assert.equal(
    toasts.some((x) => x.includes("is in To do")),
    false,
    `no toast says a card went back: ${JSON.stringify(toasts)}`,
  );
});

test("plan:FU-24-3 a refetch that returns the same job does not redraw the popup under the user's typing", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  let shows = 0;
  page.on("response", (res) => {
    if (res.url().includes("/api/q/job.show")) shows++;
  });

  await page.goto(`${baseUrl}/#/card/job:node22`);
  const popup = page.getByTestId("popup");
  const input = popup.getByRole("combobox", { name: "Add label" });
  await input.waitFor();
  await waitFor(() => shows >= 1, "the popup's job.show");
  await input.fill("half-typed");

  // The page becoming visible again refetches the open screens.
  const before = shows;
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await waitFor(() => shows > before, "the popup's refetch");
  await sleep(200);
  assert.equal(await input.inputValue(), "half-typed");
});

test("iter:UNDO-RACE-1 Undo reads the board first, so a read from before the neighbour's move does not put a card beside it", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const { state, handlers } = fakeBoard();
  state.cols.todo.push("c");
  const ux = await openPairedPage(t, { server: { handlers } });
  if (!ux) return;
  const { page } = ux;
  await openBoard(ux);
  await drag(page, tile(page, "a"), head(page, "active"));
  const undo = page
    .locator("[data-toast]", { hasText: "Moved to" })
    .getByRole("button", { name: "Undo" })
    .first();
  await undo.waitFor();

  // c's move reads the board, and b, a's neighbour, moves before the reply.
  const early = gate();
  state.boardHold = early.promise;
  const shows = state.shows;
  await drag(page, tile(page, "c"), head(page, "active"));
  await waitFor(() => state.shows > shows, "a read from before b's move");
  await drag(page, tile(page, "b"), head(page, "active"));
  await waitFor(() => state.cols.active.includes("b"), "b's move to be done");
  const late = gate();
  state.boardHold = late.promise;
  early.open();
  await waitFor(
    async () => (await shown(page, "todo")).includes("job:b"),
    "the early reply on the page",
  );

  await undo.click();
  await sleep(200);
  state.boardHold = null;
  late.open();
  await waitFor(() => state.moves.length === 4, "a's way back");
  assert.deepEqual(state.moves[3], { id: "a", status: "todo" });
});
