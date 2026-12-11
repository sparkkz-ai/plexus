// The inbox and outbox lists' acceptance scenarios (ux/inbox-outbox.md
// section 4, plan DB-4), run by `npm run test:ux` through the DB-0 harness.

import assert from "node:assert/strict";
import test from "node:test";
import { sleep, waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

const ITEM_ID = "01JQ9D0000000000000000000A";
const MIN = 60 * 1000;

/**
 * @param {number} now
 * @param {Record<string, any>} [over]
 */
function inboxItem(now, over = {}) {
  return {
    id: ITEM_ID,
    source: "github",
    key: "github:pr:example-org/app#418",
    kind: "review_requested",
    title: "Review requested: Add retry to uploader",
    url: "https://github.example/example-org/app/pull/418",
    summary: "Please review the retry change.",
    body: "The uploader now retries <b>three</b> times.",
    status: "new",
    job: null,
    refs: [
      {
        system: "github",
        kind: "pr",
        id: "example-org/app#418",
        role: "primary",
      },
    ],
    received: new Date(now - 12 * MIN).toISOString(),
    updated: new Date(now - 12 * MIN).toISOString(),
    events: [
      { at: new Date(now - 12 * MIN).toISOString(), text: "review requested" },
      { at: new Date(now - 3 * MIN).toISOString(), text: "new commits" },
    ],
    ...over,
  };
}

/**
 * @param {string} title
 * @param {number} now
 * @param {string} slug
 */
function job(title, now, slug) {
  const at = new Date(now - 60 * MIN).toISOString();
  return {
    id: slug,
    type: "task",
    status: "active",
    title,
    labels: [],
    refs: [],
    rank: "m",
    created: at,
    updated: at,
    pending: 0,
    archived: false,
    rev: 1,
  };
}

/**
 * @param {string} id
 * @param {string} state
 * @param {number} updated
 * @param {Record<string, any>} [over]
 */
function action(id, state, updated, over = {}) {
  const at = new Date(updated).toISOString();
  return {
    id,
    job: "node22",
    integration: "github",
    action: "comment",
    target: { repo: "example-org/app", number: 418 },
    content: "Hello",
    summary: `Action in ${state}`,
    content_sha256: "0".repeat(64),
    canonical: '"Hello"',
    state,
    policy: state === "draft" ? null : "ask",
    chat_approval: false,
    preview: null,
    awaiting: null,
    approval: null,
    rejection: null,
    result: null,
    error: null,
    drafted_by: { credential: "agent" },
    review_session: null,
    created: at,
    updated: at,
    rev: 1,
    ...over,
  };
}

/** Records the input of each call of a handler. */
function recorder() {
  /** @type {any[]} */
  const calls = [];
  return {
    calls,
    /** @param {(input: any) => any} fn */
    wrap(fn) {
      return async (/** @type {any} */ input) => {
        calls.push(input);
        return fn(input);
      };
    },
  };
}

test("ux:UX-inbox-outbox-01 an empty New tab names the most recent poll time from schedule.list", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {number} */
  let now = 0;
  const schedule = (
    /** @type {string} */ id,
    /** @type {number | null} */ ago,
  ) => ({
    id,
    every: "15m",
    cron: null,
    working_hours: false,
    running: false,
    last_run: ago === null ? null : new Date(now - ago).toISOString(),
    last_exit: ago === null ? null : "ok",
    last_reason: null,
    last_duration_ms: null,
    next_run: null,
  });
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "inbox.list": async () => ({ items: [], next_cursor: null }),
        "schedule.list": async () => ({
          schedules: [
            schedule("core:backup", 1 * MIN),
            schedule("poll:integration-fake", 12 * MIN),
            schedule("source:pkg/feed", 120 * MIN),
          ],
        }),
      },
    },
  });
  if (!ux) return;
  now = ux.h.clock.nowMs();
  const { page, baseUrl } = ux;

  await page.goto(`${baseUrl}/#/inbox`);
  await page
    .getByText("Nothing new. Polls last ran 12 min ago.")
    .waitFor({ timeout: 10000 });
});

test("ux:UX-inbox-outbox-02 an item's summary and body are drawn inside the box headed External content from <source>", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {number} */
  let now = 0;
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "inbox.list": async () => ({
          items: [inboxItem(now)],
          next_cursor: null,
        }),
        "inbox.show": async () => inboxItem(now),
      },
    },
  });
  if (!ux) return;
  now = ux.h.clock.nowMs();
  const { page, baseUrl } = ux;

  await page.goto(`${baseUrl}/#/inbox`);
  await page
    .getByRole("link", { name: "Review requested: Add retry to uploader" })
    .click();
  await waitFor(
    async () => page.url().endsWith(`#/card/inbox:${ITEM_ID}`),
    "the detail route",
  );
  const box = page.getByTestId("external");
  await box.waitFor({ timeout: 10000 });
  await box
    .getByRole("heading", { name: "External content from github" })
    .waitFor();
  await box.getByText("Please review the retry change.").waitFor();
  await box.getByText("The uploader now retries <b>three</b> times.").waitFor();
  assert.equal(await box.locator("b").count(), 0);
});

test("ux:UX-inbox-outbox-03 Dismiss calls inbox.dismiss with no confirm, and Undo calls inbox.restore", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {number} */
  let now = 0;
  let status = "new";
  const dismiss = recorder();
  const restore = recorder();
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "inbox.list": async (/** @type {any} */ input) => ({
          items: (input.status ?? ["new"]).includes(status)
            ? [inboxItem(now, { status })]
            : [],
          next_cursor: null,
        }),
        "inbox.dismiss": dismiss.wrap(() => {
          status = "dismissed";
          return inboxItem(now, { status });
        }),
        "inbox.restore": restore.wrap(() => {
          status = "new";
          return inboxItem(now, { status });
        }),
      },
    },
  });
  if (!ux) return;
  now = ux.h.clock.nowMs();
  const { page, baseUrl } = ux;
  /** @type {string[]} */
  const dialogs = [];
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });

  await page.goto(`${baseUrl}/#/inbox`);
  const row = page.locator(`[data-inbox-row="${ITEM_ID}"]`);
  await row.waitFor({ timeout: 10000 });
  await row.getByRole("button", { name: "Dismiss" }).click();
  await waitFor(async () => dismiss.calls.length === 1, "inbox.dismiss");
  assert.deepEqual(dismiss.calls[0], { id: ITEM_ID });
  assert.equal(await page.locator(".px-overlay").count(), 0);
  assert.deepEqual(dialogs, []);

  const undo = page.getByTestId("toasts").getByRole("button", { name: "Undo" });
  await undo.waitFor({ timeout: 5000 });
  await undo.click();
  await waitFor(async () => restore.calls.length === 1, "inbox.restore");
  assert.deepEqual(restore.calls[0], { id: ITEM_ID });
  await row.waitFor({ timeout: 10000 });
});

test("ux:UX-inbox-outbox-04 Link to job calls inbox.accept with the picked job", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {number} */
  let now = 0;
  const accept = recorder();
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "inbox.show": async () => inboxItem(now),
        "job.list": async () => ({
          items: [
            job("Upgrade the build to Node 22", now, "node22"),
            job("Flaky test in parser", now, "parser-flake"),
          ],
          next_cursor: null,
        }),
        "inbox.accept": accept.wrap((input) => ({
          item: inboxItem(now, { status: "accepted", job: input.job }),
          job: job("Flaky test in parser", now, "parser-flake"),
        })),
      },
    },
  });
  if (!ux) return;
  now = ux.h.clock.nowMs();
  const { page, baseUrl } = ux;

  await page.goto(`${baseUrl}/#/card/inbox:${ITEM_ID}`);
  await page
    .getByRole("button", { name: "Link to job…" })
    .click({ timeout: 10000 });
  const picker = page.getByRole("dialog", { name: "Link to job" });
  await picker.waitFor();
  await picker.getByRole("searchbox").fill("parser");
  await waitFor(
    async () =>
      (await picker.getByRole("button", { name: /node22/ }).count()) === 0,
    "the filtered job list",
  );
  await picker.getByRole("button", { name: /parser-flake/ }).click();
  await waitFor(async () => accept.calls.length === 1, "inbox.accept");
  assert.deepEqual(accept.calls[0], { id: ITEM_ID, job: "parser-flake" });
  await sleep(200);
  assert.equal(accept.calls.length, 1);
});

test("ux:UX-inbox-outbox-05 Open, Sent and Closed hold the states of section 2, needs-you rows first in Open", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {any[]} */
  let actions = [];
  const list = recorder();
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "outbox.list": list.wrap((input) => ({
          items: actions.filter(
            (a) => !input.state || input.state.includes(a.state),
          ),
          next_cursor: null,
        })),
      },
    },
  });
  if (!ux) return;
  const now = ux.h.clock.nowMs();
  const id = (/** @type {string} */ c) => `01JQ9D000000000000000000${c}`;
  actions = [
    action(id("0A"), "draft", now - 1 * MIN),
    action(id("0B"), "submitted", now - 30 * MIN, { awaiting: "user" }),
    action(id("0C"), "submitted", now - 2 * MIN, {
      awaiting: "reviewer",
      policy: "review",
    }),
    action(id("0D"), "sending", now - 3 * MIN),
    action(id("0E"), "failed", now - 4 * MIN, {
      error: { code: "rate_limited", reason: "Slow down" },
    }),
    action(id("0F"), "rejected", now - 5 * MIN, {
      rejection: { by: "user", at: new Date(now).toISOString(), note: "No" },
    }),
    action(id("0G"), "sent", now - 6 * MIN),
    action(id("0H"), "discarded", now - 7 * MIN),
    action(id("0J"), "submitted", now - 60 * MIN, {
      awaiting: "user",
      policy: "review",
    }),
  ];
  const { page, baseUrl } = ux;
  /** The `state` of each `outbox.list` call from the screen (the header asks without one). */
  const stateCalls = () =>
    list.calls.filter((c) => c.state).map((c) => c.state);

  /** The row ids shown, in order. */
  const shown = () =>
    page
      .locator("[data-action-row]")
      .evaluateAll((els) =>
        els.map((el) => el.getAttribute("data-action-row")),
      );

  await page.goto(`${baseUrl}/#/outbox`);
  await page.locator("[data-action-row]").first().waitFor({ timeout: 10000 });
  await waitFor(async () => (await shown()).length === 6, "the Open rows");
  // The draft 0A is never listed.
  assert.deepEqual(await shown(), [
    id("0B"),
    id("0J"),
    id("0C"),
    id("0D"),
    id("0E"),
    id("0F"),
  ]);
  const first = page.locator(`[data-action-row="${id("0B")}"]`);
  await first.getByText("⚑ Needs you").waitFor();
  await first.getByRole("link", { name: "Review" }).waitFor();
  assert.equal(
    await first.getByRole("link", { name: "Review" }).getAttribute("href"),
    `#/action/${id("0B")}`,
  );
  assert.deepEqual(stateCalls().at(-1), [
    "submitted",
    "sending",
    "failed",
    "rejected",
  ]);

  await page.getByRole("tab", { name: /^Sent/ }).click();
  await waitFor(async () => {
    const ids = await shown();
    return ids.length === 1 && ids[0] === id("0G");
  }, "the Sent rows");
  assert.deepEqual(stateCalls().at(-1), ["sent"]);

  await page.getByRole("tab", { name: /^Closed/ }).click();
  await waitFor(async () => {
    const ids = await shown();
    return ids.length === 1 && ids[0] === id("0H");
  }, "the Closed rows");
  assert.deepEqual(stateCalls().at(-1), ["discarded"]);
});

test("ux:UX-inbox-outbox-21 the For your attention row reads submitted, sending and failed actions, never drafts, and no row of the Outbox history shows one", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const id = (/** @type {string} */ c) => `01JQ9D000000000000000000${c}`;
  /** @type {any[]} */
  let actions = [];
  const list = recorder();
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "outbox.list": list.wrap((input) => ({
          items: actions.filter(
            (a) => !input.state || input.state.includes(a.state),
          ),
          next_cursor: null,
        })),
      },
    },
  });
  if (!ux) return;
  const now = ux.h.clock.nowMs();
  actions = [
    action(id("0A"), "draft", now - 1 * MIN),
    action(id("0B"), "submitted", now - 2 * MIN, { awaiting: "user" }),
    action(id("0C"), "failed", now - 3 * MIN, {
      error: { code: "rate_limited", reason: "Slow down" },
    }),
  ];
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  await waitFor(
    () =>
      list.calls.some((c) => c.state?.join() === "submitted,sending,failed"),
    "the For your attention row asks for submitted, sending and failed",
  );
  assert.equal(await page.locator(".px-tabs a").count(), 3, "no Outbox tab");
  await page.goto(`${baseUrl}/#/outbox`);
  assert.ok(list.calls.every((c) => !c.state?.includes("draft")));
  await page.locator("[data-action-row]").first().waitFor();
  const rows = await page
    .locator("[data-action-row]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-action-row")));
  assert.deepEqual(rows, [id("0B"), id("0C")]);
});
