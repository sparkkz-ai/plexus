// The card menu (UI-2): the `⋯` button and a right-click open one dropdown
// with the moves, the order steps, Labels and Chat about this. Run by
// `npm run test:ux`.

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

test("ux:UX-board-menu-01 right-click and ⋯ open the same menu; arrows, Enter and Escape work and focus returns", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page } = ux;
  await ok(ux, "job.create", { id: "a", title: "Job a" });
  await ok(ux, "job.create", { id: "b", title: "Job b" });
  await page.setViewportSize({ width: 2200, height: 900 });
  await page.goto(`${ux.baseUrl}/#/board`);
  await page.reload();
  const tile = page.locator('[data-card="job:a"]');
  await tile.waitFor();

  const menu = page.getByRole("menu", { name: "Actions for a" });
  await tile.getByRole("button", { name: "Actions for a" }).click();
  await menu.waitFor();
  const viaButton = await menu.getByRole("menuitem").allTextContents();
  assert.ok(viaButton.includes("Move to Active"));
  assert.ok(!viaButton.includes("Move to To do"));
  assert.deepEqual(viaButton.slice(-2), ["Labels…", "Chat about this"]);
  assert.ok((await menu.getByRole("separator").count()) >= 2);

  // Escape closes it and focus goes back to the button.
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  assert.equal(
    await page.evaluate(() =>
      document.activeElement?.getAttribute("aria-label"),
    ),
    "Actions for a",
  );

  // Right-click opens the same items at the pointer.
  await tile.getByRole("button").first().click({ button: "right" });
  await menu.waitFor();
  assert.deepEqual(
    await menu.getByRole("menuitem").allTextContents(),
    viaButton,
  );

  // The first item has focus; ArrowDown moves on; a click outside closes.
  const focused = (/** @type {number} */ n) =>
    menu
      .getByRole("menuitem")
      .nth(n)
      .evaluate((el) => el === document.activeElement);
  assert.equal(await focused(0), true);
  await page.keyboard.press("ArrowDown");
  assert.equal(await focused(1), true);
  await page.mouse.click(5, 5);
  await menu.waitFor({ state: "detached" });

  // Enter on Move to Active moves the job.
  await tile.getByRole("button", { name: "Actions for a" }).click();
  await menu.getByRole("menuitem", { name: "Move to Active" }).focus();
  await page.keyboard.press("Enter");
  await waitFor(
    async () => (await ok(ux, "job.show", { id: "a" })).status === "active",
    "a active",
  );
});

test("ux:UX-board-menu-02 Labels… edits the labels and Chat about this puts the card in the chat box", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page } = ux;
  await ok(ux, "job.create", { id: "a", title: "Job a" });
  await page.goto(`${ux.baseUrl}/#/board`);
  await page.reload();
  const tile = page.locator('[data-card="job:a"]');
  await tile.waitFor();

  await tile.getByRole("button", { name: "Actions for a" }).click();
  await page.getByRole("menuitem", { name: "Labels…" }).click();
  const dialog = page.getByRole("dialog", { name: "Labels of a" });
  // A write that meets a newer revision redraws the editor: add again.
  await waitFor(async () => {
    if ((await ok(ux, "job.show", { id: "a" })).labels.includes("urgent")) {
      return true;
    }
    const add = dialog.getByRole("combobox", { name: "Add label" });
    await add.fill("urgent");
    await add.press("Enter");
    return false;
  }, "the label saved");
  await dialog.getByRole("button", { name: "Remove label urgent" }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });

  await tile.getByRole("button", { name: "Actions for a" }).click();
  await page.getByRole("menuitem", { name: "Chat about this" }).click();
  const box = page.getByRole("textbox", { name: "Message the orchestrator" });
  await box.waitFor();
  assert.match(await box.inputValue(), /^About job:a \(Job a\): $/);
});
