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

test("ux:UX-board-triage-03 a triaged job in Incoming has Dismiss and a Start button: an FYI is dismissed without a confirm, a review asks first, Start review sends the orchestrator a request and moves nothing", {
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
    outcome: "dismissed",
  });

  const review = page.locator('[data-card="job:rev"]');
  await review.getByRole("button", { name: /^Dismiss/ }).click();
  const confirm = page.getByRole("dialog", { name: "Dismiss rev?" });
  await confirm.waitFor();
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
  await confirm.waitFor({ state: "detached" });
  await sleep(200);
  assert.equal(sent.length, 1, "Cancel makes no call");

  // A review is started by asking the orchestrator: a request mail, and the
  // card stays where it is and shows Pending.
  const mail = record(page, ["mail.send"]);
  await review.getByRole("button", { name: /^Start review/ }).click();
  await waitFor(() => mail.length === 1, "mail.send for the review");
  assert.deepEqual(mail[0].args, {
    to: "role:orchestrator",
    kind: "request",
    subject: "job:rev",
    body: "Start the PR review for job rev per my playbook",
    job: "rev",
  });
  await waitFor(
    async () =>
      (await page.locator('[data-card="job:rev"][data-pending]').count()) === 1,
    "the Pending marker",
  );
  assert.equal(sent.length, 1, "no job.move for a review");
});

test("ux:UX-board-triage-04 Start investigation sends the alert request; Start work on an FYI moves it to Active as a task in one call", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ok(ux, "job.create", { id: "al", title: "Disk alert", type: "alert" });
  await ok(ux, "job.create", { id: "fy", title: "An FYI", type: "fyi" });
  const sent = record(page, ["job.move", "mail.send"]);
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  await page
    .locator('[data-card="job:al"]')
    .getByRole("button", { name: /^Start investigation/ })
    .click();
  await waitFor(() => sent.length === 1, "mail.send for the alert");
  assert.equal(sent[0].name, "mail.send");
  assert.equal(
    sent[0].args.body,
    "Start the investigation for alert job al per my playbook; move it to Active when running",
  );
  await page
    .locator('[data-card="job:fy"]')
    .getByRole("button", { name: /^Start work/ })
    .click();
  await waitFor(() => sent.length === 2, "job.move for the FYI");
  assert.deepEqual(sent[1].args, { id: "fy", status: "active", type: "task" });
  await waitFor(
    async () =>
      (await page
        .locator('[data-column="tasks"] [data-card="job:fy"]')
        .count()) === 1,
    "the FYI in Tasks",
  );

  // The popup of a triaged job starts it too; Dismissed is one of its places.
  await page.goto(`${baseUrl}/#/card/job:al`);
  const row = page.locator(".px-card-actions");
  await row.getByRole("button", { name: "Start investigation" }).waitFor();
  assert.deepEqual(
    await row
      .locator("[data-action]")
      .evaluateAll((els) => els.map((e) => e.textContent)),
    ["Start investigation"],
  );
  await row.getByRole("button", { name: "Start investigation" }).click();
  await waitFor(() => sent.length === 3, "mail.send from the popup");
  assert.equal(sent[2].name, "mail.send");
  assert.equal(sent[2].args.job, "al");
});

test("ux:UX-board-triage-05 a GitHub PR item has Start review on its tile and in its popup: it creates a review job titled Review <repo>#<n> <title> and sends the start request; other items keep Create job, and the popup has the same primary button, Create job… and a described Link to job…", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {import("../harness/index.js").PairedPage | null} */
  let ux = null;
  let now = 0;
  let status = "new";
  /** @param {string} id @param {string} kind @param {string} key @param {string} title */
  const make = (id, kind, key, title) => ({
    id,
    source: "github",
    key,
    kind,
    title,
    url: `https://github.example/${key}`,
    summary: null,
    body: "",
    status,
    job: null,
    refs: [],
    received: new Date(now).toISOString(),
    updated: new Date(now).toISOString(),
    events: [],
  });
  const items = () => [
    make(ITEM_ID, "pr", "example-org/app#418", "Retry the poll"),
    make("01JQ9D0000000000000000000C", "issue", "example-org/app#9", "A bug"),
  ];
  const handlers = {
    "inbox.list": async () => ({
      items: status === "new" ? items() : [],
      next_cursor: null,
    }),
    "inbox.show": async (/** @type {any} */ input) =>
      items().find((i) => i.id === input.id),
    "inbox.accept": async (/** @type {any} */ input) => {
      const job = await ok(/** @type {any} */ (ux), "job.create", input.create);
      status = "accepted";
      return { item: items()[0], job };
    },
  };
  ux = await openPairedPage(t, { server: { handlers } });
  if (!ux) return;
  now = ux.h.clock.nowMs();
  const { page, baseUrl } = ux;
  const sent = record(page, ["inbox.accept", "mail.send"]);
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  const pr = page.locator(`[data-card="inbox:${ITEM_ID}"]`);
  await pr.waitFor();
  assert.deepEqual(
    await pr
      .locator(".px-tile-action")
      .evaluateAll((els) => els.map((el) => el.textContent)),
    ["Start review", "Dismiss"],
  );
  assert.deepEqual(
    await page
      .locator('[data-card="inbox:01JQ9D0000000000000000000C"] .px-tile-action')
      .evaluateAll((els) => els.map((el) => el.textContent)),
    ["Create job", "Dismiss"],
  );

  // The popup of the issue: Create job…, Link to job… with its description.
  await page.goto(`${baseUrl}/#/card/inbox:01JQ9D0000000000000000000C`);
  const popup = page.locator(".px-row-actions");
  await popup.getByRole("button", { name: "Create job…" }).waitFor();
  assert.equal(
    await popup.getByRole("button", { name: "Start review" }).count(),
    0,
  );
  assert.equal(
    await popup
      .getByRole("button", { name: "Link to job…" })
      .getAttribute("title"),
    "Add this item to an existing job",
  );
  assert.match(
    String(await page.locator('[data-testid="inbox-help"]').textContent()),
    /Link to job… adds it to an existing job/,
  );

  // The popup of the PR: Start review runs the whole flow.
  await page.goto(`${baseUrl}/#/card/inbox:${ITEM_ID}`);
  await page
    .locator(".px-row-actions")
    .getByRole("button", { name: "Start review" })
    .click();
  await waitFor(() => sent.length === 2, "accept and request");
  assert.equal(sent[0].name, "inbox.accept");
  assert.equal(sent[0].args.create.type, "review");
  assert.equal(sent[0].args.create.title, "Review app#418 Retry the poll");
  assert.equal(sent[1].name, "mail.send");
  assert.equal(sent[1].args.job, sent[0].args.create.id);
  assert.match(sent[1].args.body, /^Start the PR review for job /);
});
