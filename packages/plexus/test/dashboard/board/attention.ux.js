// The For your attention row's acceptance scenarios (ux/board.md section 4,
// UX-board-attention-01 to 10): the row first with its two sections, the bar
// when empty and when highlighted, collapsing by hand and by new items, no
// drops, a failed outbox read, and the attention popup. Run by
// `npm run test:ux`.

import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "../../../src/core/registry/errors.js";
import { waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

const ACTION_A = "01JQ9D0000000000000000000A";
const ACTION_F = "01JQ9D0000000000000000000F";
const ACTION_S = "01JQ9D0000000000000000000S";
const QUESTION = "01JQ9M0000000000000000000Q";
const PERMISSION = "01JQ9M0000000000000000000P";
const WORKER = "01JQ8M4RXT2M8B5K7Q3W1Z6Y0D";

/**
 * @typedef {{ kind: string, id: string | null, text: string, command: string | null }} Item
 */

/** @param {string} kind @param {string | null} id @param {string} text @returns {Item} */
const need = (kind, id, text) => ({ kind, id, text, command: null });

const JOB = {
  kind: "job:task",
  id: "job:a",
  title: "Job a",
  tile: null,
  status: "todo",
  outcome: null,
  waiting_on: null,
  labels: [],
  refs: [],
  pending: false,
  attention: null,
  rank: null,
  ext: {},
  updated: "2027-03-03T00:00:00Z",
};

/**
 * A `board.show` handler with one job and these needs-you items.
 * @param {() => Item[]} items
 */
function boardShow(items) {
  const columns = [
    { id: "todo", title: "To do", kind: "status", cards: [JOB] },
  ];
  return async () => ({
    rev: 1,
    columns,
    rows: [{ id: "work", title: "Work", collapsed: false, sections: columns }],
    needs_you: items(),
  });
}

/** @param {string} id @param {Record<string, unknown>} [extra] */
const action = (id, extra = {}) => ({
  id,
  job: "plexus-dev",
  integration: "github",
  action: "push",
  target: { repo: "example-org/app", branch: "iter/x" },
  summary: `Push ${id.slice(-1)}`,
  state: "submitted",
  awaiting: "user",
  policy: null,
  preview: null,
  updated: "2027-03-03T10:00:00+00:00",
  ...extra,
});

/** The waiting, failed and sending actions the handlers serve. */
const ACTIONS = [
  action(ACTION_A),
  action(ACTION_F, {
    state: "failed",
    awaiting: null,
    error: { code: "http_error", reason: "boom" },
  }),
  action(ACTION_S, { state: "sending", awaiting: null }),
];

/** In the order `board.show` lists them. */
const ALL_ITEMS = [
  need("approval", ACTION_A, "Approve github push: Push A"),
  need("question", QUESTION, "Which branch?"),
  need(
    "permission",
    PERMISSION,
    "Permission needed: plexus-dev-60: gh run view 1",
  ),
  need("failed_send", ACTION_F, "github push failed: Push F"),
  need("storage", null, "The data folder holds 6.0 GB."),
];

/**
 * Whether the element has the colour of a theme token as its background.
 * @param {import("@playwright/test").Locator} el
 * @param {string} token
 */
const hasBackground = (el, token) =>
  el.evaluate((node, token) => {
    const probe = document.createElement("span");
    probe.style.backgroundColor = `var(${token})`;
    document.body.append(probe);
    const want = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return getComputedStyle(node).backgroundColor === want;
  }, token);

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
 * A change event for the page: adding a reminder makes the shell fetch the board again.
 * @param {import("../harness/index.js").PairedPage} ux
 */
let reminders = 0;
const poke = (/** @type {import("../harness/index.js").PairedPage} */ ux) =>
  ok(ux, "reminder.add", {
    at: `2027-04-0${(reminders++ % 9) + 1}T12:00:00Z`,
    text: `poke ${reminders}`,
  });

/** @param {import("@playwright/test").Page} page */
const bar = (page) => page.getByTestId("attention-bar");

test("ux:UX-board-attention-01 the For your attention row is the first row, with an Outbox section of approvals and failed sends and a Needs you section of the rest in order, and a footer counting actions being sent", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "board.show": boardShow(() => ALL_ITEMS),
        "outbox.list": async () => ({ items: ACTIONS, next_cursor: null }),
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  await page.locator('[data-group="attention"] [data-card]').first().waitFor();

  assert.deepEqual(
    await page
      .locator("[data-group]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-group"))),
    ["attention", "work"],
  );
  assert.match(String(await bar(page).textContent()), /For your attention\s*5/);
  const ids = (/** @type {string} */ column) =>
    page
      .locator(`[data-column="${column}"] [data-card]`)
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-card")));
  assert.deepEqual(await ids("outbox"), [
    `action:${ACTION_A}`,
    `action:${ACTION_F}`,
  ]);
  assert.deepEqual(await ids("needs-you"), [
    `permission:${PERMISSION}`,
    `question:${QUESTION}`,
    "storage",
  ]);
  assert.deepEqual(
    await page
      .locator('[data-column="outbox"] h2, [data-column="needs-you"] h2')
      .evaluateAll((els) =>
        els.map((el) => String(el.textContent).replace(/\s+/g, " ").trim()),
      ),
    ["Outbox 2", "Needs you 3"],
  );

  // An action tile carries the fields of its outbox.list row.
  const approve = page.locator(`[data-card="action:${ACTION_A}"]`);
  assert.match(String(await approve.textContent()), /Approve/);
  assert.match(
    String(await approve.textContent()),
    /github push · example-org\/app iter\/x · plexus-dev/,
  );
  assert.match(
    String(
      await page.locator(`[data-card="action:${ACTION_F}"]`).textContent(),
    ),
    /Failed: http_error/,
  );
  assert.equal(
    String(await page.getByTestId("outbox-footer").textContent()).replace(
      /\s+/g,
      " ",
    ),
    "1 sending",
  );
  assert.equal(
    await bar(page)
      .getByRole("link", { name: "Outbox history" })
      .getAttribute("href"),
    "#/outbox",
  );

  await approve.getByRole("button").first().click();
  await page.waitForURL(`${baseUrl}/#/approvals/action:${ACTION_A}`);
});

test("ux:UX-board-attention-02 with nothing waiting the bar is plain, its pills read 0, and the row is collapsed with no sections", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "board.show": boardShow(() => []),
        "outbox.list": async () => ({ items: [], next_cursor: null }),
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  await bar(page).waitFor();
  assert.match(
    String(await bar(page).textContent()),
    /^For your attention\s*Outbox 0\s*Needs you 0\s*Outbox history$/,
  );
  assert.equal(await bar(page).getAttribute("data-state"), "idle");
  assert.equal(await hasBackground(bar(page), "--px-surface"), true);
  assert.equal(
    await bar(page).getByRole("button").getAttribute("aria-expanded"),
    "false",
  );
  assert.equal(
    await page.locator('[data-group="attention"] .px-column').count(),
    0,
  );
  assert.equal(await page.locator('[data-column="todo"]').count(), 1);
});

test("ux:UX-board-attention-03 the whole bar is filled while anything waits, in the danger colour when an item is an error, and stays filled and visible when collapsed", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {Item[]} */
  let items = [need("question", QUESTION, "Which branch?")];
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "board.show": boardShow(() => items),
        "outbox.list": async () => ({ items: [], next_cursor: null }),
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  await bar(page).waitFor();
  assert.equal(await bar(page).getAttribute("data-state"), "warn");
  assert.equal(await hasBackground(bar(page), "--px-attn-bg"), true);
  assert.equal(await hasBackground(bar(page), "--px-surface"), false);

  // Collapsed, the bar is all that shows, and it keeps its colour.
  const toggle = bar(page).getByRole("button");
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  await page.locator('[data-group="attention"] .px-column').first().waitFor({
    state: "hidden",
  });
  assert.equal(await bar(page).isVisible(), true);
  // Its pills replace the total, in the ink of the highlighted bar.
  assert.match(
    String(await bar(page).textContent()),
    /^For your attention\s*Outbox 0\s*Needs you 1\s*Outbox history$/,
  );
  assert.equal(
    await bar(page)
      .locator(".px-column-closed")
      .evaluateAll((els) =>
        els.every(
          (el) =>
            getComputedStyle(el).color ===
            getComputedStyle(/** @type {Element} */ (el.closest("header")))
              .color,
        ),
      ),
    true,
  );
  assert.equal(await hasBackground(bar(page), "--px-attn-bg"), true);

  // An error item changes the variant.
  items = [
    ...items,
    need("failed_send", ACTION_F, "github push failed: Push F"),
  ];
  await poke(ux);
  await waitFor(
    async () => (await bar(page).getAttribute("data-state")) === "error",
    "the error variant",
  );
  assert.equal(await hasBackground(bar(page), "--px-attn-error-bg"), true);

  // The colours are theme tokens, so each theme redefines them.
  for (const scheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: /** @type {any} */ (scheme) });
    assert.equal(await hasBackground(bar(page), "--px-attn-error-bg"), true);
    const colours = await page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      return ["--px-attn-bg", "--px-attn-ink", "--px-attn-error-bg"].map((n) =>
        cs.getPropertyValue(n).trim(),
      );
    });
    assert.ok(
      colours.every((c) => c !== ""),
      `${scheme}: ${colours}`,
    );
  }
});

test("ux:UX-board-attention-04 a new item opens a row the user collapsed, an item going away does not, and the last item going collapses it", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {Item[]} */
  let items = [need("question", QUESTION, "Which branch?")];
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "board.show": boardShow(() => items),
        "outbox.list": async () => ({ items: ACTIONS, next_cursor: null }),
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  const toggle = bar(page).getByRole("button");
  await waitFor(
    async () => (await toggle.getAttribute("aria-expanded")) === "true",
    "the row opens for the first item",
  );

  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  // The same item again: the user's choice stays.
  await poke(ux);
  await waitFor(
    async () => (await page.locator(".px-tile").count()) >= 0,
    "a redraw",
  );
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");

  items = [...items, need("approval", ACTION_A, "Approve github push: Push A")];
  await poke(ux);
  await waitFor(
    async () => (await toggle.getAttribute("aria-expanded")) === "true",
    "a new item opens the row",
  );
  await page.locator(`[data-card="action:${ACTION_A}"]`).waitFor();

  // One item going away leaves the row as it is.
  items = items.filter((i) => i.kind !== "question");
  await poke(ux);
  await page.locator(`[data-card="question:${QUESTION}"]`).waitFor({
    state: "detached",
  });
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");

  items = [];
  await poke(ux);
  await waitFor(
    async () =>
      (await toggle.getAttribute("aria-expanded")) === "false" &&
      (await bar(page).getAttribute("data-state")) === "idle",
    "the last item collapses the row",
  );
  assert.match(String(await bar(page).textContent()), /Outbox 0\s*Needs you 0/);
});

test("ux:UX-board-attention-05 neither section takes a drop, and the tooltip says why", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {{ name: string }[]} */
  const sent = [];
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "board.show": boardShow(() => ALL_ITEMS),
        "outbox.list": async () => ({ items: ACTIONS, next_cursor: null }),
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  page.on("request", (req) => {
    const m = /\/api\/cmd\/(job\.[\w.]+)/.exec(req.url());
    if (m) sent.push({ name: m[1] });
  });
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  await page.locator('[data-column="outbox"] [data-card]').first().waitFor();
  const job = page.locator('[data-card="job:a"]');
  for (const column of ["outbox", "needs-you"]) {
    const dt = await page.evaluateHandle(() => new DataTransfer());
    await job.dispatchEvent("dragstart", { dataTransfer: dt });
    const head = page.locator(`[data-column="${column}"] .px-column-head`);
    await head.dispatchEvent("dragover", { dataTransfer: dt });
    assert.equal(
      await page.locator(`[data-column="${column}"]`).getAttribute("title"),
      "The For your attention row shows what waits for you",
    );
    assert.equal(
      await page.locator(`[data-column="${column}"]`).getAttribute("data-drop"),
      "no",
    );
    await head.dispatchEvent("drop", { dataTransfer: dt });
    await job.dispatchEvent("dragend", { dataTransfer: dt });
  }
  assert.deepEqual(sent, []);
});

test("ux:UX-board-attention-06 a failed outbox read is shown in the Outbox footer, not drawn as zero sending", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "board.show": boardShow(() => [
          need("approval", ACTION_A, "Approve github push: Push A"),
        ]),
        "outbox.list": async () => {
          throw new CommandError("unavailable", "The outbox is resting.");
        },
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  const footer = page.getByTestId("outbox-footer");
  await footer.waitFor();
  assert.match(
    String(await footer.textContent()),
    /Could not read the outbox actions: The outbox is resting\./,
  );
  assert.equal(await footer.getAttribute("role"), "alert");
  assert.doesNotMatch(String(await footer.textContent()), /sending/);
  // The tile still comes from needs_you.
  await page.locator(`[data-card="action:${ACTION_A}"]`).waitFor();
});

/**
 * Handlers for the attention popup: a question and a permission in the user
 * box, and the sessions that asked.
 * @param {{ sessionState: string, items: () => Item[], dismissed: any[] }} o
 */
function popupHandlers(o) {
  const message = (/** @type {Record<string, unknown>} */ f) => ({
    box: "user",
    seq: 1,
    kind: "question",
    data: {},
    job: "plexus-dev",
    run: "60",
    action: null,
    session: null,
    reply_to: null,
    created: "2027-03-03T09:55:00+00:00",
    acked: false,
    resolved_at: null,
    resolution: null,
    resolved_by: null,
    ...f,
  });
  return {
    "board.show": boardShow(o.items),
    "outbox.list": async () => ({ items: [], next_cursor: null }),
    "mail.read": async (/** @type {any} */ args) => ({
      items:
        args.box === "user"
          ? [
              message({
                id: QUESTION,
                from: `session:${WORKER}`,
                subject: "Which branch?",
                body: "Should I target main or iter/x?",
              }),
              message({
                id: PERMISSION,
                seq: 2,
                from: `session:${WORKER}`,
                subject: "Permission needed: plexus-dev-60",
                body: "plexus-dev-60 asks to run: gh run view 1. Allow it in Orca.",
                data: {
                  about: {
                    kind: "permission",
                    session: WORKER,
                    command: "gh run view 1",
                  },
                },
              }),
              message({
                id: "01JQ9M0000000000000000000N",
                seq: 3,
                from: "server",
                kind: "notice",
                subject: null,
                body: `The asker of question:${QUESTION} ended.`,
              }),
            ]
          : [],
      next_cursor: null,
    }),
    "session.list": async () => ({
      items: [
        {
          id: WORKER,
          name: "plexus-dev-60",
          role: "worker",
          state: o.sessionState,
        },
      ],
      next_cursor: null,
    }),
    "mail.dismiss": async (/** @type {any} */ args) => {
      o.dismissed.push(args);
      return message({ id: "01JQ9M0000000000000000000X", from: "user" });
    },
  };
}

const POPUP_ITEMS = () => [
  need("question", QUESTION, "Which branch?"),
  need(
    "permission",
    PERMISSION,
    "Permission needed: plexus-dev-60: gh run view 1",
  ),
];

test("ux:UX-board-attention-07 a question tile opens #/attention/<id> with the question as external content and Reply, Dismiss…", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const dismissed = /** @type {any[]} */ ([]);
  const ux = await openPairedPage(t, {
    server: {
      handlers: popupHandlers({
        sessionState: "live",
        items: POPUP_ITEMS,
        dismissed,
      }),
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  await page.locator(`[data-card="question:${QUESTION}"] .px-tile`).click();
  await page.waitForURL(`${baseUrl}/#/attention/${QUESTION}`);
  const popup = page.getByTestId("popup");
  await popup.getByRole("heading", { name: "Which branch?" }).waitFor();
  assert.match(
    String(await popup.getByTestId("external").textContent()),
    /External content from session:.*Should I target main or iter\/x\?/s,
  );
  assert.match(String(await popup.textContent()), /Raised by plexus-dev-60/);
  assert.equal(await popup.getByRole("button", { name: "Deny…" }).count(), 0);

  await popup.getByRole("button", { name: "Dismiss…" }).click();
  const dialog = page.getByRole("dialog").last();
  await dialog
    .getByRole("textbox", { name: "Tell the session why (optional)" })
    .fill("Use main");
  await dialog.getByRole("button", { name: "Dismiss", exact: true }).click();
  await waitFor(() => dismissed.length === 1, "mail.dismiss");
  assert.deepEqual(dismissed, [{ id: QUESTION, note: "Use main" }]);
  await page.waitForURL(`${baseUrl}/#/board`);
});

test("ux:UX-board-attention-08 a permission popup shows the command and says to allow it in the session; Deny… sends decision deny", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const dismissed = /** @type {any[]} */ ([]);
  const ux = await openPairedPage(t, {
    server: {
      handlers: popupHandlers({
        sessionState: "live",
        items: POPUP_ITEMS,
        dismissed,
      }),
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/attention/${PERMISSION}`);
  const popup = page.getByTestId("popup");
  await popup
    .getByRole("heading", { name: "Permission needed: plexus-dev-60" })
    .waitFor();
  assert.equal(
    String(await popup.locator("pre").textContent()),
    "gh run view 1",
  );
  assert.match(
    String(await popup.textContent()),
    /Allow it in the session itself\. Deny can be sent from here\./,
  );
  await popup.getByRole("button", { name: "Deny…" }).click();
  await page
    .getByRole("dialog")
    .last()
    .getByRole("button", { name: "Deny", exact: true })
    .click();
  await waitFor(() => dismissed.length === 1, "mail.dismiss");
  assert.deepEqual(dismissed, [{ id: PERMISSION, decision: "deny" }]);
});

test("ux:UX-board-attention-09 Reply opens that question's reply box in the chat panel while the asker is live", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t, {
    server: {
      handlers: popupHandlers({
        sessionState: "live",
        items: POPUP_ITEMS,
        dismissed: [],
      }),
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  await page
    .locator(`[data-card="question:${QUESTION}"]`)
    .getByRole("button", { name: "Reply" })
    .click();
  await page.getByTestId("chat-composer").waitFor();
  await page.getByRole("textbox", { name: /Re: Which branch\?/ }).waitFor();
  assert.equal(
    await page.getByTestId("chat-composer").locator("textarea").inputValue(),
    "",
    "the main box is left alone",
  );
});

test("ux:UX-board-attention-10 Reply puts Re: question:<id> (<subject>): in the main chat box when the asker has ended", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t, {
    server: {
      handlers: popupHandlers({
        sessionState: "ended",
        items: POPUP_ITEMS,
        dismissed: [],
      }),
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/attention/${QUESTION}`);
  const popup = page.getByTestId("popup");
  await popup.getByRole("button", { name: "Reply" }).click();
  const box = page.getByTestId("chat-composer").locator("textarea");
  await box.waitFor();
  assert.equal(
    await box.inputValue(),
    `Re: question:${QUESTION} (Which branch?): `,
  );
  assert.equal(
    await page.evaluate(() => document.activeElement?.tagName),
    "TEXTAREA",
  );
  await page.waitForURL(`${baseUrl}/#/board`);
});

test("ux:UX-sessions-chat-21 with the asker ended, Reply fills the main chat box and opens no reply box, and question:<id> in a chat message links to the attention popup", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t, {
    server: {
      handlers: popupHandlers({
        sessionState: "ended",
        items: POPUP_ITEMS,
        dismissed: [],
      }),
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`${baseUrl}/#/board`);
  await page.reload();
  await page
    .locator(`[data-card="question:${QUESTION}"]`)
    .getByRole("button", { name: "Reply" })
    .click();
  const box = page.getByTestId("chat-composer").locator("textarea");
  await box.waitFor();
  assert.equal(
    await box.inputValue(),
    `Re: question:${QUESTION} (Which branch?): `,
  );
  assert.equal(
    await page.getByRole("textbox", { name: /Re: Which branch\?/ }).count(),
    0,
  );
  const link = page.getByRole("link", { name: `question:${QUESTION}` }).first();
  await link.waitFor();
  assert.equal(await link.getAttribute("href"), `#/attention/${QUESTION}`);
});
