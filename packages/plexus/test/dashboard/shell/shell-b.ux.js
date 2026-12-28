// The page shell's acceptance scenarios, second part (ux/README.md section
// 16, plan DB-1b): optimistic moves, mobile width, keyboard, accessibility
// in both themes, reduced motion. Run by `npm run test:ux`.

import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { CommandError } from "../../../src/core/registry/errors.js";
import { sleep, waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

const require = createRequire(import.meta.url);
const AXE = fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const ACTION_ID = "01JQ9D0000000000000000000A";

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
 * A board in memory with `board.show` and `job.move` handlers. `job.move`
 * records its args, waits for `hold` when set, and fails when `failing`.
 */
function fakeBoard() {
  const state = {
    rev: 1,
    /** @type {Record<string, string[]>} */
    cols: {
      todo: ["a"],
      active: ["b", "c"],
      waiting: [],
      parked: [],
      done: [],
    },
    /** @type {Record<string, any>[]} */
    moves: [],
    failing: false,
    /** @type {Promise<void> | null} */
    hold: null,
    approvals: 0,
  };
  const handlers = {
    "board.show": async () => {
      const columns = Object.entries(state.cols).map(([id, ids]) => ({
        id,
        title: TITLES[id],
        kind: "status",
        cards: ids.map((c) => card(c, id)),
      }));
      // One row, so the columns keep their order for the arrow keys.
      return {
        rev: state.rev,
        columns,
        rows: [
          { id: "work", title: "Work", collapsed: false, sections: columns },
        ],
        needs_you: [],
      };
    },
    "job.move": async (/** @type {Record<string, any>} */ args) => {
      state.moves.push(args);
      if (state.hold) await state.hold;
      if (state.failing) throw new CommandError("invalid", "Cannot move it.");
      const from = Object.keys(state.cols).find((k) =>
        state.cols[k].includes(args.id),
      );
      if (!from) throw new CommandError("not_found", "No such job.");
      state.cols[from] = state.cols[from].filter((c) => c !== args.id);
      const to = args.status ?? from;
      const list = state.cols[to];
      let at = list.length;
      if (args.before) at = list.indexOf(args.before);
      if (args.after) at = list.indexOf(args.after) + 1;
      list.splice(at, 0, args.id);
      state.rev++;
      return { id: args.id, rev: state.rev };
    },
    "job.show": async () => ({ id: "a", title: "a", status: "todo" }),
    "outbox.show": async () => ({
      id: ACTION_ID,
      state: "submitted",
      summary: "Post a comment",
    }),
    "outbox.approve": async () => {
      state.approvals++;
      return {};
    },
    "config.applyProposal": async () => {
      state.approvals++;
      return {};
    },
  };
  return { state, handlers };
}

/** @param {import("@playwright/test").Page} page @param {string} id */
const tile = (page, id) => page.locator(`[data-card="job:${id}"]`);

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
 * Waits until a column shows these cards.
 * @param {import("@playwright/test").Page} page
 * @param {string} column
 * @param {string[]} ids
 */
async function expectColumn(page, column, ids) {
  const want = ids.map((id) => `job:${id}`);
  await waitFor(
    async () =>
      JSON.stringify(await shown(page, column)) === JSON.stringify(want),
    `${column} to show ${ids.join(", ")}`,
  ).catch(async (err) => {
    throw new Error(
      `${err.message}; shown: ${JSON.stringify(await shown(page, column))}`,
    );
  });
}

/** @param {import("../harness/index.js").PairedPage} ux */
async function openBoard(ux) {
  await ux.page.goto(`${ux.baseUrl}/#/board`);
  await ux.page.reload();
  await tile(ux.page, "a").waitFor();
}

test("ux:UX-README-06 a failed drag-and-drop move puts the card back with an error toast; a second click in flight sends nothing", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const board = fakeBoard();
  const ux = await openPairedPage(t, { server: { handlers: board.handlers } });
  if (!ux) return;
  const { page } = ux;
  await openBoard(ux);

  const hold = gate();
  board.state.hold = hold.promise;
  board.state.failing = true;
  await tile(page, "a").dragTo(tile(page, "b"));
  await waitFor(() => board.state.moves.length === 1, "job.move to be called");
  assert.deepEqual(board.state.moves[0], {
    id: "a",
    status: "active",
    before: "b",
  });
  // Shown at once, before the command returns.
  await expectColumn(page, "active", ["a", "b", "c"]);
  await expectColumn(page, "todo", []);
  hold.open();
  await expectColumn(page, "todo", ["a"]);
  await expectColumn(page, "active", ["b", "c"]);
  await page
    .locator('[data-testid="toasts"] [data-toast]')
    .filter({ hasText: "Could not save: Cannot move it." })
    .waitFor();

  // A second click while the call is in flight sends no second call.
  board.state.failing = false;
  const slow = gate();
  board.state.hold = slow.promise;
  await tile(page, "c").getByRole("button", { name: "Actions for c" }).click();
  await page.getByRole("menuitem", { name: "Order in this list" }).click();
  const up = page.getByRole("menuitem", { name: "Up", exact: true });
  await up.click();
  await waitFor(() => board.state.moves.length === 2, "the second job.move");
  await up.click({ force: true }).catch(() => {});
  await sleep(200);
  assert.equal(board.state.moves.length, 2);
  slow.open();
  await expectColumn(page, "active", ["c", "b"]);
  assert.deepEqual(board.state.moves[1], { id: "c", before: "b" });
  await sleep(200);
  assert.equal(board.state.moves.length, 2);
});

const SCREENS = [
  "#/board",
  "#/card/job:a",
  "#/approvals",
  `#/approvals/action:${ACTION_ID}`,
  "#/inbox",
  "#/outbox",
  "#/sessions",
  "#/needs-you",
  "#/settings/policy",
  "#/approvals/proposal:p1",
  "#/setup",
];

test("ux:UX-README-11 at 320 px nothing scrolls sideways, drag and drop is off, and the Move menu moves cards", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const board = fakeBoard();
  const ux = await openPairedPage(t, { server: { handlers: board.handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.setViewportSize({ width: 320, height: 640 });
  await openBoard(ux);

  for (const hash of SCREENS) {
    await page.goto(`${baseUrl}/${hash}`);
    await page.getByTestId("screen").waitFor();
    await sleep(100);
    const widths = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      view: document.documentElement.clientWidth,
    }));
    assert.ok(
      widths.scroll <= widths.view,
      `${hash}: ${JSON.stringify(widths)}`,
    );
  }

  // The header: tabs are in the menu.
  await page.goto(`${baseUrl}/#/board`);
  const tabs = page.getByRole("navigation", { name: "Screens" });
  await tabs.waitFor({ state: "hidden" });
  const menu = page.getByRole("button", { name: "Menu" });
  await menu.click();
  await tabs.waitFor();
  await tabs.getByRole("link", { name: "Sessions" }).click();
  await page.waitForURL(`${baseUrl}/#/sessions`);
  await tabs.waitFor({ state: "hidden" });

  await page.goto(`${baseUrl}/#/board`);
  await tile(page, "a").waitFor();
  assert.notEqual(await tile(page, "a").getAttribute("draggable"), "true");
  const box = await tile(page, "a").getByRole("button").first().boundingBox();
  assert.ok(box && box.height >= 44 && box.width >= 44, "touch target 44 px");

  // One column at a time, with a switcher.
  const active = page.locator('[data-column="active"]');
  assert.equal(await active.isVisible(), false);
  await page.getByRole("button", { name: "Active", exact: true }).click();
  await active.waitFor();

  await page.getByRole("button", { name: "To do", exact: true }).click();
  await tile(page, "a").getByRole("button", { name: "Actions for a" }).click();
  await page.getByRole("menuitem", { name: "Work", exact: true }).click();
  await page.getByRole("menuitem", { name: "Active", exact: true }).click();
  await waitFor(() => board.state.moves.length === 1, "job.move");
  assert.deepEqual(board.state.moves[0], {
    id: "a",
    status: "active",
    after: "c",
  });
  await expectColumn(page, "active", ["b", "c", "a"]);
});

test("ux:UX-README-12 keyboard: Alt+Right moves the focused card and announces it; no single-key approve", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const board = fakeBoard();
  const ux = await openPairedPage(t, { server: { handlers: board.handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await openBoard(ux);

  const focused = () =>
    page.evaluate(() =>
      document.activeElement?.closest("[data-card]")?.getAttribute("data-card"),
    );
  await tile(page, "a").getByRole("button").first().focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), "job:b");
  await page.keyboard.press("ArrowDown");
  assert.equal(await focused(), "job:c");
  await page.keyboard.press("ArrowUp");
  assert.equal(await focused(), "job:b");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await focused(), "job:a");

  await page.keyboard.press("Alt+ArrowRight");
  await waitFor(() => board.state.moves.length === 1, "job.move");
  assert.deepEqual(board.state.moves[0], {
    id: "a",
    status: "active",
    after: "c",
  });
  await expectColumn(page, "active", ["b", "c", "a"]);
  await waitFor(
    async () =>
      (await page.getByTestId("announcer").textContent()) ===
      "Moved a to Active, position 3 of 3",
    "the move to be announced",
  );
  await waitFor(
    async () => (await focused()) === "job:a",
    "focus to stay on the card",
  );

  await page.keyboard.press("Alt+ArrowUp");
  await waitFor(() => board.state.moves.length === 2, "job.move up");
  assert.deepEqual(board.state.moves[1], { id: "a", before: "c" });
  await waitFor(
    async () =>
      (await page.getByTestId("announcer").textContent()) ===
      "Moved a to Active, position 2 of 3",
    "the second move to be announced",
  );

  // Enter opens the popup.
  await expectColumn(page, "active", ["b", "a", "c"]);
  await tile(page, "a").getByRole("button").first().focus();
  await page.keyboard.press("Enter");
  await page.waitForURL(`${baseUrl}/#/card/job:a`);
  await page.getByTestId("popup").waitFor();
  await page.keyboard.press("Escape");
  await page.getByTestId("popup").waitFor({ state: "hidden" });

  for (const hash of [
    `#/approvals/action:${ACTION_ID}`,
    "#/approvals/proposal:p1",
  ]) {
    await page.goto(`${baseUrl}/${hash}`);
    await page.getByTestId("screen").waitFor();
    await page.locator("body").focus();
    for (const k of ["a", "y", "Enter", " ", "Control+Enter"]) {
      await page.keyboard.press(k);
    }
  }
  await sleep(200);
  assert.equal(board.state.approvals, 0);
});

test("ux:UX-README-13 axe-core finds no WCAG 2.2 AA violation on each screen in the light and dark themes", {
  timeout: UX_TIMEOUT_MS * 2,
}, async (t) => {
  const board = fakeBoard();
  const ux = await openPairedPage(t, { server: { handlers: board.handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;

  for (const theme of ["light", "dark"]) {
    // Reduced motion removes the 120 ms background-color transition on
    // menu items (shell.css), so axe never samples a mid-transition colour.
    await page.emulateMedia({
      colorScheme: /** @type {"light" | "dark"} */ (theme),
      reducedMotion: "reduce",
    });
    await page.goto(`${baseUrl}/#/board`);
    await page.evaluate((v) => localStorage.setItem("px.theme", v), theme);
    await page.reload();
    await tile(page, "a").waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.theme),
      theme,
    );
    const bg = await page.evaluate(() =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--px-bg")
        .trim(),
    );
    assert.equal(bg, theme === "light" ? "#f8f8f6" : "#0f1114");
    await page.addScriptTag({ content: AXE });

    const check = async (/** @type {string} */ what) => {
      const violations = await page.evaluate(async () => {
        // @ts-expect-error axe is injected above.
        const result = await window.axe.run(document, {
          runOnly: {
            type: "tag",
            values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
          },
        });
        return result.violations.map(
          (/** @type {any} */ v) =>
            `${v.id}: ${v.nodes.map((/** @type {any} */ n) => n.target.join(" ")).join(", ")}`,
        );
      });
      assert.deepEqual(violations, [], `${theme} ${what}`);
    };

    for (const hash of SCREENS) {
      await page.evaluate((h) => {
        location.hash = h;
      }, hash);
      await page.getByTestId("screen").waitFor();
      await sleep(150);
      await check(hash);
    }
    await page.evaluate(() => {
      location.hash = "#/board";
    });
    await tile(page, "a").waitFor();
    await tile(page, "a")
      .getByRole("button", { name: "Actions for a" })
      .click();
    await page.getByRole("menuitem").first().waitFor();
    await check("Move menu");
    await page.keyboard.press("Escape");
    await page.locator("body").focus();
    await page.keyboard.press("?");
    await page.getByRole("dialog", { name: "Keyboard shortcuts" }).waitFor();
    await check("shortcuts");
    await page.keyboard.press("Escape");
  }
});

test("ux:UX-README-14 with prefers-reduced-motion: reduce, no animation runs", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;

  const toast = page.locator("[data-toast]").first();
  await page.goto(`${baseUrl}/#/nope`);
  await toast.waitFor();
  assert.notEqual(
    await toast.evaluate((el) => getComputedStyle(el).animationName),
    "none",
    "toasts animate when motion is allowed",
  );

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  await page.goto(`${baseUrl}/#/nope2`);
  await toast.waitFor();
  const moving = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll("*")) {
      const s = getComputedStyle(el);
      if (s.animationName !== "none")
        out.push(`${el.tagName} animation ${s.animationName}`);
      if (
        s.transitionDuration.split(",").some((d) => Number.parseFloat(d) > 0)
      ) {
        out.push(`${el.tagName} transition ${s.transitionDuration}`);
      }
    }
    return { out, running: document.getAnimations().length };
  });
  assert.deepEqual(moving, { out: [], running: 0 });
});

test("plan:DB-1b-8 shortcuts: g o goes to the Outbox history, n opens the For your attention row on the Board, ? lists the keys and Esc returns focus; nothing fires in a text field", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const board = fakeBoard();
  const ux = await openPairedPage(t, { server: { handlers: board.handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await openBoard(ux);

  await page.locator("body").focus();
  await page.keyboard.press("g");
  await page.keyboard.press("o");
  await page.waitForURL(`${baseUrl}/#/outbox`);
  await page.keyboard.press("g");
  await page.keyboard.press("b");
  await page.waitForURL(`${baseUrl}/#/board`);

  await page.keyboard.press("g");
  await page.keyboard.press("s");
  await page.waitForURL(`${baseUrl}/#/sessions`);
  await page.keyboard.press("n");
  await page.waitForURL(`${baseUrl}/#/board`);
  await page.getByTestId("attention-bar").waitFor();

  const opener = tile(page, "a").getByRole("button").first();
  await opener.focus();
  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await help.waitFor();
  assert.match(
    String(await help.textContent()),
    /Go to Board, Outbox, Sessions/,
  );
  assert.equal(
    await page.evaluate(
      () => !!document.activeElement?.closest('[role="dialog"]'),
    ),
    true,
    "focus moves into the dialog",
  );
  for (let i = 0; i < 4; i++) await page.keyboard.press("Tab");
  assert.equal(
    await page.evaluate(
      () => !!document.activeElement?.closest('[role="dialog"]'),
    ),
    true,
    "focus stays in the dialog",
  );
  await help.getByRole("button", { name: "Close" }).waitFor();
  await page.keyboard.press("Escape");
  await help.waitFor({ state: "hidden" });
  assert.equal(
    await page.evaluate(() =>
      document.activeElement?.closest("[data-card]")?.getAttribute("data-card"),
    ),
    "job:a",
    "focus returns to the opener",
  );

  await page.evaluate(() => {
    const input = document.createElement("input");
    input.id = "probe";
    input.setAttribute("aria-label", "probe");
    document.body.append(input);
  });
  await page.locator("#probe").focus();
  await page.keyboard.type("gi");
  await sleep(100);
  assert.equal(page.url(), `${baseUrl}/#/board`);
});
