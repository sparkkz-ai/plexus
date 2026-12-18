// The card popup's status row and backdrop (UI-2). Run by `npm run test:ux`.

import assert from "node:assert/strict";
import test from "node:test";
import { waitFor } from "../../core/server/harness.js";
import { openPairedPage, openPart, UX_TIMEOUT_MS } from "../harness/index.js";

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

/**
 * Makes the next `job.setFields` from the page meet a stale `expect_rev`: the
 * route runs `change` against the server, then lets the request through.
 * @param {import("../harness/index.js").PairedPage} ux
 * @param {() => Promise<void>} change
 */
async function staleOnce(ux, change) {
  let first = true;
  await ux.page.route("**/api/cmd/job.setFields", async (route) => {
    if (first) {
      first = false;
      await change();
    }
    await route.continue();
  });
}

test("ux:UX-board-popup-04 a stale type change is reloaded and sent again when it still applies, and says so when it does not", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ok(ux, "job.create", { id: "a", title: "Job a", type: "alert" });
  await waitFor(
    async () =>
      (await ok(ux, "job.show", { id: "a" })).sections.Log.includes("created"),
    "a's Log renders",
  );
  await page.goto(`${baseUrl}/#/board`);
  await page.goto(`${baseUrl}/#/card/job:a`);
  const popup = page.getByTestId("popup");
  const select = popup.getByRole("combobox", { name: "Type" });
  await select.waitFor();

  // Another writer changes the job between the popup's load and the edit.
  await staleOnce(ux, async () => {
    await ok(ux, "job.setFields", { id: "a", add_labels: ["other"] });
  });
  await select.selectOption("task");
  await waitFor(
    async () => (await ok(ux, "job.show", { id: "a" })).type === "task",
    "the retry changed the type",
  );
  assert.deepEqual((await ok(ux, "job.show", { id: "a" })).labels, ["other"]);
  assert.equal(await page.locator("[data-toast].px-toast-error").count(), 0);

  // The other writer already made the same change: nothing to send again.
  await page.unroute("**/api/cmd/job.setFields");
  await staleOnce(ux, async () => {
    await ok(ux, "job.setFields", { id: "a", type: "fyi" });
  });
  await select.selectOption("fyi");
  const toast = page.locator("[data-toast].px-toast-error");
  await toast.waitFor();
  assert.match(
    (await toast.textContent()) ?? "",
    /Not saved: a changed meanwhile and this change no longer applies/,
  );
  assert.equal((await ok(ux, "job.show", { id: "a" })).type, "fyi");
  await waitFor(async () => (await select.inputValue()) === "fyi", "select");
});

test("ux:UX-board-popup-05 a stale label change is rebuilt for the current labels and sent again", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ok(ux, "job.create", { id: "a", title: "Job a", labels: ["one"] });
  await waitFor(
    async () =>
      (await ok(ux, "job.show", { id: "a" })).sections.Log.includes("created"),
    "a's Log renders",
  );
  await page.goto(`${baseUrl}/#/board`);
  await page.goto(`${baseUrl}/#/card/job:a`);
  const popup = page.getByTestId("popup");
  const input = popup.getByRole("combobox", { name: "Add label" });
  await input.waitFor();

  await staleOnce(ux, async () => {
    await ok(ux, "job.setFields", { id: "a", add_labels: ["two"] });
  });
  await input.fill("three");
  await input.press("Enter");
  await waitFor(
    async () =>
      (await ok(ux, "job.show", { id: "a" })).labels.includes("three"),
    "the retry added the label",
  );
  assert.deepEqual([...(await ok(ux, "job.show", { id: "a" })).labels].sort(), [
    "one",
    "three",
    "two",
  ]);
  assert.equal(await page.locator("[data-toast].px-toast-error").count(), 0);
});

test("ux:UX-board-popup-06 the popup's Outbox section asks for submitted, sending and failed actions and lists no draft", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {any[]} */
  const calls = [];
  const at = new Date("2026-12-01T00:00:00Z").toISOString();
  const action = (/** @type {string} */ id, /** @type {string} */ state) => ({
    id,
    job: "a",
    integration: "github",
    action: "comment",
    state,
    updated: at,
  });
  const all = [
    action("01JQ9D0000000000000000000A", "draft"),
    action("01JQ9D0000000000000000000B", "submitted"),
    action("01JQ9D0000000000000000000C", "failed"),
  ];
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "outbox.list": (/** @type {any} */ input) => {
          calls.push(input);
          return {
            items: all.filter(
              (a) => !input.state || input.state.includes(a.state),
            ),
            next_cursor: null,
          };
        },
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ok(ux, "job.create", { id: "a", title: "Job a" });
  await page.goto(`${baseUrl}/#/board`);
  await page.goto(`${baseUrl}/#/card/job:a`);
  const popup = page.getByTestId("popup");
  // Parts other than Summary and In flight start collapsed (UX-board-popup-08).
  await openPart(popup, "Outbox");
  await popup.getByRole("link", { name: "Review" }).first().waitFor();
  assert.equal(await popup.getByRole("link", { name: "Review" }).count(), 2);
  assert.equal(await popup.getByText(/\bdraft\b/).count(), 0);
  const asked = calls.filter((c) => c.job === "a");
  assert.ok(asked.length > 0);
  for (const c of asked) {
    assert.deepEqual(c.state, ["submitted", "sending", "failed"]);
  }
});
