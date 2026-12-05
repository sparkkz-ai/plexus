// The buttons on the board's triage tiles (BD-1): Create job and Dismiss on
// a raw inbox item, Dismiss and Start work on a triaged job in Incoming.
// Run by `npm run test:ux`.

import assert from "node:assert/strict";
import test from "node:test";
import { sleep, waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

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

test("ux:UX-board-triage-01 a To triage tile has Create job and Dismiss: Create job opens the Accept form with the job types, Dismiss asks for a reason and calls inbox.dismiss", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {import("../harness/index.js").PairedPage | null} */
  let ux = null;
  let now = 0;
  let status = "new";
  const item = () => ({
    id: ITEM_ID,
    source: "github",
    key: "github:pr:example-org/app#418",
    kind: "review_requested",
    title: "Review the retry change",
    url: "https://github.example/example-org/app/pull/418",
    summary: "Please review.",
    body: "",
    status,
    job: null,
    refs: [],
    received: new Date(now).toISOString(),
    updated: new Date(now).toISOString(),
    events: [],
  });
  const handlers = {
    "inbox.list": async (/** @type {any} */ input) => ({
      items: (input.status ?? ["new"]).includes(status) ? [item()] : [],
      next_cursor: null,
    }),
    "inbox.dismiss": async () => {
      status = "dismissed";
      return { item: item() };
    },
    "inbox.accept": async (/** @type {any} */ input) => {
      const job = await ok(/** @type {any} */ (ux), "job.create", input.create);
      status = "accepted";
      return { item: item(), job };
    },
  };
  ux = await openPairedPage(t, { server: { handlers } });
  if (!ux) return;
  now = ux.h.clock.nowMs();
  const { page, baseUrl } = ux;
  const sent = record(page, ["inbox.accept", "inbox.dismiss"]);
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  const tile = page.locator(`[data-card="inbox:${ITEM_ID}"]`);
  await tile.waitFor();
  assert.deepEqual(
    await tile
      .locator(".px-tile-action")
      .evaluateAll((els) => els.map((el) => el.textContent)),
    ["Create job", "Dismiss"],
  );

  // Dismiss: Cancel makes no call.
  await tile.getByRole("button", { name: /^Dismiss/ }).click();
  const ask = page.getByRole("dialog", { name: /^Dismiss Review the retry/ });
  await ask.waitFor();
  await ask.getByRole("button", { name: "Cancel", exact: true }).click();
  await ask.waitFor({ state: "detached" });
  await sleep(200);
  assert.equal(sent.length, 0);

  // Create job: the form is prefilled and offers the core types.
  await tile.getByRole("button", { name: /^Create job/ }).click();
  const form = page.getByRole("dialog", { name: "Accept as a new job" });
  await form.waitFor();
  assert.equal(
    await form.getByRole("textbox").first().inputValue(),
    "Review the retry change",
  );
  const type = form.getByRole("combobox", { name: "Type" });
  await waitFor(
    async () =>
      (await type.locator("option").allTextContents()).includes("review"),
    "the job types in the form",
  );
  const options = await type.locator("option").allTextContents();
  for (const name of ["task", "ticket", "fyi", "alert", "review"]) {
    assert.ok(options.includes(name), `${name} in ${options}`);
  }
  await type.selectOption("review");
  await form.getByRole("button", { name: "Create" }).click();
  await waitFor(() => sent.length === 1, "inbox.accept");
  assert.equal(sent[0].name, "inbox.accept");
  assert.equal(sent[0].args.create.type, "review");
  await waitFor(async () => {
    const { body } = await /** @type {any} */ (ux).call("job.show", {
      id: sent[0].args.create.id,
    });
    return body?.ok === true && body.result.type === "review";
  }, "the job to exist as a review");
});

test("ux:UX-board-triage-02 Dismiss asks for an optional reason and sends it", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  let now = 0;
  let status = "new";
  const item = () => ({
    id: ITEM_ID,
    source: "slack",
    key: "slack:m1",
    kind: "mentioned",
    title: "Someone said hi",
    url: null,
    summary: "",
    body: "",
    status,
    job: null,
    refs: [],
    received: new Date(now).toISOString(),
    updated: new Date(now).toISOString(),
    events: [],
  });
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "inbox.list": async (/** @type {any} */ input) => ({
          items: (input.status ?? ["new"]).includes(status) ? [item()] : [],
          next_cursor: null,
        }),
        "inbox.dismiss": async () => {
          status = "dismissed";
          return { item: item() };
        },
      },
    },
  });
  if (!ux) return;
  now = ux.h.clock.nowMs();
  const { page, baseUrl } = ux;
  const sent = record(page, ["inbox.dismiss"]);
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  const tile = page.locator(`[data-card="inbox:${ITEM_ID}"]`);
  await tile.waitFor();
  await tile.getByRole("button", { name: /^Dismiss/ }).click();
  const ask = page.getByRole("dialog", { name: /^Dismiss Someone said hi/ });
  await ask.getByRole("textbox", { name: "Reason" }).fill("noise");
  await ask.getByRole("button", { name: "Dismiss", exact: true }).click();
  await waitFor(() => sent.length === 1, "inbox.dismiss");
  assert.deepEqual(sent[0].args, { id: ITEM_ID, reason: "noise" });
  await tile.waitFor({ state: "detached" });
});

test("ux:UX-board-triage-03 a triaged job in Incoming has Dismiss and Start work: an FYI is dismissed without a confirm, a review asks first, Start work moves it to Tasks", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ok(ux, "job.create", { id: "note", title: "A note", type: "fyi" });
  await ok(ux, "job.create", { id: "rev", title: "A review", type: "review" });
  await ok(ux, "job.create", { id: "plain", title: "Plain" });
  const sent = record(page, ["job.move"]);
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  await page.locator('[data-card="job:rev"]').waitFor();
  assert.equal(
    await page.locator('[data-card="job:plain"] .px-tile-action').count(),
    0,
    "a job outside Incoming has no triage buttons",
  );

  await page
    .locator('[data-card="job:note"]')
    .getByRole("button", { name: /^Dismiss/ })
    .click();
  await waitFor(() => sent.length === 1, "job.move for the FYI");
  assert.deepEqual(sent[0].args, {
    id: "note",
    status: "done",
    outcome: "cancelled",
  });

  const review = page.locator('[data-card="job:rev"]');
  await review.getByRole("button", { name: /^Dismiss/ }).click();
  const confirm = page.getByRole("dialog", { name: "Dismiss rev?" });
  await confirm.waitFor();
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
  await confirm.waitFor({ state: "detached" });
  await sleep(200);
  assert.equal(sent.length, 1, "Cancel makes no call");

  await review.getByRole("button", { name: /^Start work/ }).click();
  await waitFor(() => sent.length === 2, "job.move to active");
  assert.deepEqual(sent[1].args, { id: "rev", status: "active" });
  await waitFor(
    async () =>
      (await page
        .locator('[data-column="tasks"] [data-card="job:rev"]')
        .count()) === 1,
    "the review in Tasks",
  );
  assert.equal(
    await page.locator('[data-card="job:rev"] .px-tile-action').count(),
    0,
  );
});
