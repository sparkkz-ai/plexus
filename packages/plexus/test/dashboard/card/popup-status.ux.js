// The card popup's status row and backdrop (UI-2). Run by `npm run test:ux`.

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

test("ux:UX-board-popup-02 one icon button per status changes it, Waiting and Done still ask, a click on the backdrop closes", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ok(ux, "job.create", { id: "a", title: "Job a" });
  await page.goto(`${baseUrl}/#/board`);
  await page.goto(`${baseUrl}/#/card/job:a`);
  const popup = page.getByTestId("popup");
  const row = popup.getByRole("group", { name: "Status" });
  await row.waitFor();
  assert.deepEqual(
    await row
      .getByRole("button")
      .evaluateAll((els) =>
        els.map((el) => [
          el.getAttribute("aria-label"),
          el.getAttribute("aria-pressed"),
        ]),
      ),
    [
      ["To do", "true"],
      ["Active", "false"],
      ["Waiting", "false"],
      ["Parked", "false"],
      ["Done", "false"],
    ],
  );
  assert.equal(
    await popup.getByRole("combobox", { name: "Status" }).count(),
    0,
  );

  await row.getByRole("button", { name: "Active" }).click();
  await waitFor(
    async () => (await ok(ux, "job.show", { id: "a" })).status === "active",
    "a active",
  );
  await row.getByRole("button", { name: "Active", pressed: true }).waitFor();

  await row.getByRole("button", { name: "Waiting" }).click();
  const ask = page.getByRole("dialog", { name: "Waiting on" });
  await ask.getByRole("textbox", { name: "Waiting on" }).fill("CI runner");
  await ask.getByRole("button", { name: "Move" }).click();
  await waitFor(
    async () => (await ok(ux, "job.show", { id: "a" })).status === "waiting",
    "a waiting",
  );

  await row.getByRole("button", { name: "Parked" }).click();
  await waitFor(
    async () => (await ok(ux, "job.show", { id: "a" })).status === "parked",
    "a parked",
  );

  await row.getByRole("button", { name: "Done" }).click();
  const outcome = page.getByRole("dialog", { name: "Move a to Done" });
  await outcome.getByRole("button", { name: "Cancel" }).click();
  await outcome.waitFor({ state: "detached" });
  assert.equal((await ok(ux, "job.show", { id: "a" })).status, "parked");

  // The backdrop, not the dialog, closes the popup.
  await popup.click({ position: { x: 20, y: 20 } });
  assert.match(page.url(), /#\/card\/job:a$/);
  await page.mouse.click(3, 3);
  await waitFor(() => /#\/board/.test(page.url()), "back on the board");
  await popup.waitFor({ state: "detached" });
});

test("ux:UX-board-popup-03 the popup's type select lists the job types and changes the type with job.setFields", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ok(ux, "job.create", { id: "a", title: "Job a", type: "alert" });
  // The card Log renderer appends "created" after job.create returns and
  // changes the job's rev; a popup that loaded the earlier rev would send a
  // stale expect_rev and get a conflict.
  await waitFor(
    async () =>
      (await ok(ux, "job.show", { id: "a" })).sections.Log.includes("created"),
    "a's Log renders",
  );
  await page.goto(`${baseUrl}/#/board`);
  await page.goto(`${baseUrl}/#/card/job:a`);
  const select = page.getByTestId("popup").getByRole("combobox", {
    name: "Type",
  });
  await select.waitFor();
  assert.equal(await select.inputValue(), "alert");
  assert.ok(
    (await select.locator("option").allTextContents()).includes("task"),
  );
  await select.selectOption("task");
  await waitFor(
    async () => (await ok(ux, "job.show", { id: "a" })).type === "task",
    "a is a task",
  );
  await waitFor(async () => (await select.inputValue()) === "task", "select");
});
