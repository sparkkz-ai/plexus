// The page shell's acceptance scenarios (ux/README.md section 16, plan
// DB-1a), run by `npm run test:ux` through the DB-0 harness.

import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "../../../src/core/registry/errors.js";
import { sleep, waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

const ACTION_ID = "01JQ9D0000000000000000000A";
const SESSION_ID = "01JQ8M4RXT2M8B5K7Q3W1Z6Y0D";
const BOX = `session:${SESSION_ID}`;

/**
 * @typedef {{ kind: string, id: string | null, text: string, command: string | null }} Item
 */

/**
 * A `board.show` handler with no cards and these needs-you items.
 * @param {() => Item[]} items
 * @param {{ count: number }} [counter]
 */
function boardShow(items, counter) {
  return async () => {
    if (counter) counter.count++;
    return { rev: 1, columns: [], needs_you: items() };
  };
}

/**
 * A full `Message` as `mail.read` returns it.
 * @param {number} seq
 * @param {Record<string, unknown>} [fields]
 */
function message(seq, fields = {}) {
  return {
    id: `01JQ9M00000000000000000${String(seq).padStart(3, "0")}`,
    box: BOX,
    seq,
    from: "server",
    kind: "notice",
    subject: `Subject ${seq}`,
    body: `Body ${seq}`,
    job: null,
    run: null,
    created: "2026-01-01T08:02:00Z",
    acked: false,
    ...fields,
  };
}

/** @param {...[string, unknown, string?]} frames `[event, data, id?]` */
function sse(...frames) {
  let body = "retry: 3000\n\n";
  for (const [event, data, id] of frames) {
    if (id !== undefined) body += `id: ${id}\n`;
    body += `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  }
  return body;
}

/**
 * Routes `/api/events`: each request takes the next responder; with none
 * left the request is held open, as an idle stream is. Use it on a page
 * from `freshPage`, before its first load.
 * @param {import("@playwright/test").Page} page
 */
async function controlEvents(page) {
  /** @type {(string | null)[]} */
  const lastIds = [];
  /** @type {((route: import("@playwright/test").Route) => Promise<void>)[]} */
  const queue = [];
  /** @type {import("@playwright/test").Route[]} */
  const held = [];
  await page.route("**/api/events", async (route, request) => {
    lastIds.push(request.headers()["last-event-id"] ?? null);
    const next = queue.shift();
    if (next) await next(route);
    else held.push(route);
  });
  return {
    lastIds,
    /** @param {string} body */
    send(body) {
      queue.push((route) =>
        route.fulfill({
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
          body,
        }),
      );
    },
    fail() {
      queue.push((route) => route.abort("connectionrefused"));
    },
    /** @param {Promise<void>} gate @param {string} body */
    sendAfter(gate, body) {
      queue.push(async (route) => {
        await gate;
        await route.fulfill({
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
          body,
        });
      });
    },
  };
}

/**
 * A new page in the paired context, the harness's page closed: no request
 * of an earlier page can reach the routes set on it.
 * @param {import("../harness/index.js").PairedPage} ux
 */
async function freshPage(ux) {
  const page = await ux.context.newPage();
  await ux.page.close();
  return page;
}

/** A promise and its resolver. */
function gate() {
  /** @type {() => void} */
  let open = () => {};
  const promise = new Promise((resolve) => {
    open = () => resolve(undefined);
  });
  return { promise: /** @type {Promise<void>} */ (promise), open };
}

/**
 * Pauses the page's clock; timers then run only through `runFor`.
 * @param {import("@playwright/test").Page} page
 */
async function pauseClock(page) {
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(now + 1000);
}

/**
 * Polls in the page until `fn` is true.
 * @param {import("@playwright/test").Page} page
 * @param {string} selector
 * @param {string} text
 */
async function expectText(page, selector, text) {
  await page
    .locator(selector)
    .filter({ hasText: text })
    .first()
    .waitFor({ state: "visible", timeout: 10000 });
}

test("ux:UX-README-01 an unknown route shows the Board with a toast; a missing card shows Not found", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;

  await page.goto(`${baseUrl}/#/nope`);
  await expectText(page, '[data-testid="toasts"]', "Page not found");
  await page.getByTestId("board").waitFor();
  assert.equal(
    await page.getByTestId("screen").getAttribute("data-view"),
    "board",
  );

  await page.goto(`${baseUrl}/#/card/job:nope`);
  const popup = page.getByTestId("popup");
  await expectText(page, '[data-testid="popup"]', "Not found");
  const back = popup.getByRole("link", { name: /Board/ });
  assert.equal(await back.getAttribute("href"), "#/board");
  await back.click();
  await page.waitForURL(`${baseUrl}/#/board`);
  await popup.waitFor({ state: "hidden" });
});

test("ux:UX-README-02 the needs-you flag counts items on --px-danger when one is an error, opens the For your attention row, and hides at 0; the header has no Outbox or Needs you tab", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {Item[]} */
  let items = [
    {
      kind: "approval",
      id: ACTION_ID,
      text: "Approve the comment",
      command: null,
    },
    {
      kind: "plugin",
      id: "integration-fake",
      text: "integration-fake failed",
      command: null,
    },
  ];
  const ux = await openPairedPage(t, {
    server: { handlers: { "board.show": boardShow(() => items) } },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.reload();

  const flag = page.getByTestId("needs-you-flag");
  await flag.waitFor();
  assert.equal(String(await flag.textContent()).trim(), "⚑ 2");
  const colours = await flag.evaluate((el) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--px-attn-error-bg)";
    document.body.append(probe);
    const want = getComputedStyle(probe).color;
    probe.remove();
    return { got: getComputedStyle(el).backgroundColor, want };
  });
  assert.equal(colours.got, colours.want);

  assert.deepEqual(await page.locator(".px-tabs a").allInnerTexts(), [
    "Board",
    "Inbox",
    "Sessions",
  ]);
  assert.equal(await page.getByTestId("needs-you-tab").count(), 0);

  assert.equal(await flag.getAttribute("href"), "#/board?attention=1");
  await flag.click();
  await page.waitForURL(`${baseUrl}/#/board`);
  const bar = page.getByTestId("attention-bar");
  assert.equal(await bar.getAttribute("data-state"), "error");
  assert.deepEqual(
    await page
      .locator('[data-group="attention"] [data-card]')
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-card"))),
    [`action:${ACTION_ID}`, "plugin:integration-fake"],
  );
  assert.equal(
    await bar.getByRole("button").getAttribute("aria-expanded"),
    "true",
  );

  items = [];
  await page.reload();
  await bar.getByText("Nothing needs you").waitFor();
  assert.equal(await flag.isVisible(), false);
});

test("ux:UX-README-20 the n key and #/needs-you open the Board with the For your attention row expanded and scrolled into view", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {Item[]} */
  const items = [
    {
      kind: "approval",
      id: ACTION_ID,
      text: "Approve the comment",
      command: null,
    },
  ];
  const ux = await openPairedPage(t, {
    server: { handlers: { "board.show": boardShow(() => items) } },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/sessions`);
  await page.getByTestId("needs-you-flag").waitFor();

  await page.locator("body").focus();
  await page.keyboard.press("n");
  await page.waitForURL(`${baseUrl}/#/board`);
  const toggle = page.getByTestId("attention-bar").getByRole("button");
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");

  // A tray link or bookmark to #/needs-you ends on the same place, with a
  // collapsed row opened.
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  await page.goto(`${baseUrl}/#/sessions`);
  await page.evaluate(() => {
    location.hash = "#/needs-you";
  });
  await page.waitForURL(`${baseUrl}/#/board`);
  await page.getByTestId("attention-bar").waitFor();
  await waitFor(
    async () =>
      (await page
        .getByTestId("attention-bar")
        .getByRole("button")
        .getAttribute("aria-expanded")) === "true",
    "the row opens",
  );
  assert.equal(
    await page.locator("html").evaluate(() => location.hash),
    "#/board",
  );
  // The Outbox history stays at #/outbox, named so.
  await page.goto(`${baseUrl}/#/outbox`);
  await page.getByRole("heading", { name: "Outbox history" }).waitFor();
});

test("ux:UX-README-03 backup and storage items show one banner, for storage; dismissing it keeps both in the For your attention row", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const items = () => [
    {
      kind: "backup",
      id: null,
      text: "No backup yet.",
      command: "backup.create",
    },
    {
      kind: "storage",
      id: null,
      text: "The data folder is over 5 GB.",
      command: null,
    },
  ];
  const ux = await openPairedPage(t, {
    server: { handlers: { "board.show": boardShow(items) } },
  });
  if (!ux) return;
  const { page } = ux;
  await page.reload();

  const banner = page.getByTestId("banner");
  await banner.waitFor();
  assert.equal(await banner.count(), 1);
  assert.match(
    String(await banner.textContent()),
    /The data folder is over 5 GB\./,
  );
  assert.doesNotMatch(String(await banner.textContent()), /No backup yet/);

  await banner.getByRole("button", { name: "Dismiss for today" }).click();
  await banner.waitFor({ state: "hidden" });
  assert.equal(
    await page.evaluate(() => localStorage.getItem("px.banner.storage")),
    "2027-03-03",
  );

  // Still gone after a reload today.
  await page.reload();
  await page.getByTestId("needs-you-flag").waitFor();
  assert.equal(await banner.count(), 0);

  await page.getByTestId("needs-you-flag").click();
  const backup = page.getByTestId("attention-backup");
  await backup.waitFor();
  assert.match(String(await backup.textContent()), /No backup yet\./);
  await backup.getByRole("button", { name: "Back up now" }).waitFor();
  assert.match(
    String(await page.getByTestId("attention-storage").textContent()),
    /The data folder is over 5 GB\./,
  );
});

test("ux:UX-README-17 the For your attention row groups items into Outbox and Needs you with Review links and inline actions; Restart runs plugin.restart and Reply opens the chat", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {Item[]} */
  let items = [
    {
      kind: "plugin",
      id: "integration-fake",
      text: "Plugin integration-fake is failed.",
      command: "plugin.restart",
    },
    {
      kind: "question",
      id: SESSION_ID,
      text: "Which branch?",
      command: "mail.send",
    },
    {
      kind: "approval",
      id: ACTION_ID,
      text: "Approve the comment",
      command: "outbox.approve",
    },
    {
      kind: "proposal",
      id: "p1",
      text: "Review proposal p1: a reason",
      command: "config.applyProposal",
    },
  ];
  /** @type {unknown[]} */
  const restarts = [];
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "board.show": boardShow(() => items),
        "plugin.restart": async (/** @type {unknown} */ args) => {
          restarts.push(args);
          items = items.filter((i) => i.kind !== "plugin");
          return { id: "integration-fake", state: "starting" };
        },
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`${baseUrl}/#/board`);
  await page.getByTestId("attention-approval").waitFor();

  assert.deepEqual(
    await page
      .locator('[data-column="outbox"] h2, [data-column="needs-you"] h2')
      .evaluateAll((els) =>
        els.map((el) => String(el.textContent).replace(/\s+/g, " ").trim()),
      ),
    ["Outbox 1", "Needs you 3"],
  );
  assert.deepEqual(
    await page
      .locator('[data-column="needs-you"] [data-card]')
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-card"))),
    [`question:${SESSION_ID}`, "proposal:p1", "plugin:integration-fake"],
  );
  assert.equal(
    await page
      .getByTestId("attention-approval")
      .getByRole("link", { name: "Review" })
      .getAttribute("href"),
    `#/approvals/action:${ACTION_ID}`,
  );
  assert.equal(
    await page
      .getByTestId("attention-proposal")
      .getByRole("link", { name: "Review" })
      .getAttribute("href"),
    "#/approvals/proposal:p1",
  );

  await page
    .getByTestId("attention-plugin")
    .getByRole("button", { name: "Restart" })
    .click();
  await waitFor(() => restarts.length === 1, "plugin.restart");
  assert.deepEqual(restarts, [{ id: "integration-fake" }]);
  await page.getByTestId("attention-plugin").waitFor({ state: "detached" });

  await page
    .getByTestId("attention-question")
    .getByRole("button", { name: "Reply" })
    .click();
  await page.getByTestId("chat-composer").waitFor();
});

test("ux:UX-README-19 question and permission tiles have Dismiss…, which asks for a note and calls mail.dismiss; a permission row has Deny…, which calls it with decision deny; the tile goes when the item clears", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const PERMISSION_ID = "01JQ9P0000000000000000000P";
  /** @type {Item[]} */
  let items = [
    {
      kind: "question",
      id: SESSION_ID,
      text: "Which branch?",
      command: "mail.send",
    },
    {
      kind: "permission",
      id: PERMISSION_ID,
      text: "Permission needed: node22-3: npm ci",
      command: "mail.dismiss",
    },
  ];
  /** @type {unknown[]} */
  const dismissed = [];
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "board.show": boardShow(() => items),
        "mail.dismiss": async (/** @type {any} */ args) => {
          dismissed.push(args);
          items = items.filter((i) => i.id !== args.id);
          return message(1, {
            kind: "answer",
            from: "user",
            reply_to: args.id,
          });
        },
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/board`);
  const question = page.getByTestId("attention-question");
  await question.waitFor();
  assert.deepEqual(
    await page
      .locator('[data-column="needs-you"] [data-card]')
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-card"))),
    [`permission:${PERMISSION_ID}`, `question:${SESSION_ID}`],
  );
  assert.equal(
    await question.getByRole("button", { name: "Deny…" }).count(),
    0,
  );
  await question.getByRole("button", { name: "Dismiss…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("textbox", { name: "Tell the session why (optional)" })
    .fill("Sorted already");
  await dialog.getByRole("button", { name: "Dismiss", exact: true }).click();
  await page
    .getByTestId("toasts")
    .locator("[data-toast-text]", { hasText: "Dismissed: Which branch?" })
    .waitFor();
  await question.waitFor({ state: "detached" });

  const perm = page.getByTestId("attention-permission");
  await perm.getByRole("button", { name: "Reply" }).waitFor();
  await perm.getByRole("button", { name: "Deny…" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Deny", exact: true })
    .click();
  await perm.waitFor({ state: "detached" });
  assert.deepEqual(dismissed, [
    { id: SESSION_ID, note: "Sorted already" },
    { id: PERMISSION_ID, decision: "deny" },
  ]);
});

test("ux:UX-README-18 a failed_delivery tile has Read, which lists the unread messages as text, and Mark read, which acknowledges to the highest seq", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {Item[]} */
  let items = [
    {
      kind: "failed_delivery",
      id: BOX,
      text: `2 unread messages are overdue in ${BOX}.`,
      command: null,
    },
  ];
  const messages = [
    message(3, { body: "<b>raw</b> html", from: "session:other" }),
    message(5),
  ];
  /** @type {unknown[]} */
  const reads = [];
  /** @type {unknown[]} */
  const acks = [];
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "board.show": boardShow(() => items),
        "mail.read": async (/** @type {unknown} */ args) => {
          reads.push(args);
          return { items: messages, next_cursor: null };
        },
        "mail.ack": async (/** @type {unknown} */ args) => {
          acks.push(args);
          items = [];
          return { box: BOX, cursor: 5 };
        },
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/board`);
  const row = page.getByTestId("attention-failed_delivery");
  await row.waitFor();

  await row.getByRole("link", { name: "Read" }).click();
  await page.waitForURL(`${baseUrl}/#/mailbox/${encodeURIComponent(BOX)}`);
  const popup = page.getByTestId("popup");
  await popup.getByText("Subject 5").waitFor();
  assert.deepEqual(reads.at(-1), {
    box: BOX,
    include_acked: false,
    limit: 100,
  });
  // The body is text, never markup.
  assert.equal(await popup.locator("b").count(), 0);
  await popup.getByText("<b>raw</b> html").waitFor();
  assert.equal(await popup.getByTestId("external").count(), 2);
  await popup.getByRole("button", { name: "Close" }).click();

  await row.getByRole("button", { name: "Mark read" }).click();
  await waitFor(() => acks.length === 1, "mail.ack to be called");
  assert.deepEqual(acks, [{ box: BOX, upto: 5 }]);
  await page
    .locator("[data-toast-text]")
    .getByText(`Marked read: ${BOX}`)
    .waitFor();
  await row.waitFor({ state: "detached" });
});

test("ux:UX-README-05 loading after 150 ms, empty, error with Try again, and offline with write controls disabled", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {"ok" | "gate" | "error"} */
  let mode = "ok";
  let entered = 0;
  let release = gate();
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "board.show": async () => {
          entered++;
          if (mode === "gate") await release.promise;
          if (mode === "error") {
            throw new CommandError("unavailable", "The board is resting.");
          }
          return {
            rev: 1,
            columns: [],
            needs_you: [
              {
                kind: "backup",
                id: null,
                text: "No backup yet.",
                command: "backup.create",
              },
            ],
          };
        },
      },
    },
  });
  if (!ux) return;
  const { page } = ux;
  const screen = page.getByTestId("screen");

  // Loading: nothing before 150 ms, skeletons after.
  mode = "gate";
  await pauseClock(page);
  const before = entered;
  await page.reload();
  await waitFor(() => entered > before, "board.show to be called");
  // The header asks first; the 150 ms start when the board itself is there.
  await screen.locator('[data-state="wait"]').waitFor({ state: "attached" });
  assert.equal(await screen.locator('[data-state="loading"]').count(), 0);
  await page.clock.runFor(149);
  assert.equal(await screen.locator('[data-state="loading"]').count(), 0);
  await page.clock.runFor(1);
  await screen.locator('[data-state="loading"] .px-skeleton').first().waitFor();

  // Empty.
  mode = "ok";
  release.open();
  await expectText(
    page,
    '[data-testid="screen"] .px-empty',
    "No jobs yet. Create one with + in To do, or accept an item from the inbox.",
  );
  // The For your attention row is drawn on an empty board, with the backup item.
  await page.getByTestId("attention-backup").waitFor();

  // Error, then Try again.
  mode = "error";
  release = gate();
  await page.reload();
  const error = screen.locator('[data-state="error"]');
  await error.waitFor();
  assert.match(String(await error.textContent()), /The board is resting\./);
  assert.match(String(await error.textContent()), /unavailable/);
  mode = "ok";
  await error.getByRole("button", { name: "Try again" }).click();
  await screen.locator(".px-empty").waitFor();

  // Offline: the stream and /health fail for 30 s.
  await page.route("**/api/events", (route) =>
    route.abort("connectionrefused"),
  );
  await page.route("**/health", (route) => route.abort("connectionrefused"));
  await page.reload();
  await page.getByTestId("banner").waitFor();
  await pauseClock(page);
  await page.clock.runFor(31000);
  await page.locator("html[data-px-offline]").waitFor({ state: "attached" });
  assert.match(
    String(await page.getByTestId("connection").textContent()),
    /○ Offline/,
  );
  const writes = page.locator("[data-px-write]");
  assert.ok((await writes.count()) > 0, "the page has write controls");
  for (const el of await writes.all()) {
    assert.equal(await el.isDisabled(), true);
    assert.equal(
      await el.getAttribute("title"),
      "Plexus server is not reachable",
    );
  }
  // The last data stays.
  await screen.locator(".px-empty").waitFor();
});

test("ux:UX-README-07 each error code shows its toast; a 401 goes to /signin", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {() => never} */
  let fail = () => {
    throw new Error("unset");
  };
  const ux = await openPairedPage(t, {
    server: { handlers: { "job.setSection": async () => fail() } },
  });
  if (!ux) return;
  const { page, context } = ux;
  // A command answers only the codes it lists (invoke step 6), so each
  // listed failure is answered here in the server's envelope (http.md 3);
  // an `internal` failure comes from the real server.
  /** @type {Record<string, number>} */
  const STATUS = {
    usage: 400,
    invalid: 422,
    not_found: 404,
    conflict: 409,
    forbidden: 403,
    unsupported: 501,
    unavailable: 503,
  };
  await page.route("**/api/cmd/job.setSection", async (route) => {
    try {
      fail();
    } catch (err) {
      if (err instanceof CommandError) {
        /** @type {Record<string, string>} */
        const headers = { "Content-Type": "application/json; charset=utf-8" };
        if (err.details.plugin_code === "timeout")
          headers["Retry-After"] = "30";
        await route.fulfill({
          status: STATUS[err.code],
          headers,
          body: JSON.stringify({
            ok: false,
            error: {
              code: err.code,
              message: err.message,
              details: err.details,
              command: "job.setSection",
              request_id: "01JQ9D2B7C8E0F1G2H3J4K5M6N",
            },
          }),
        });
        return;
      }
    }
    await route.continue();
  });

  /** @param {() => never} thrower @returns {Promise<string>} */
  const toastFor = async (thrower) => {
    fail = thrower;
    await page.evaluate(async () => {
      const url = "/assets/shell.js";
      const shell = await import(url);
      document
        .querySelectorAll('[data-testid="toasts"] [data-toast]')
        .forEach((el) => {
          el.remove();
        });
      await shell.run(
        "job.setSection",
        { id: "node22", section: "Where I am", text: "x" },
        { thing: "Job node22" },
      );
    });
    const toast = page.locator('[data-testid="toasts"] [data-toast]').last();
    await toast.waitFor();
    return String(
      await toast.locator("[data-toast-text]").textContent(),
    ).trim();
  };

  /** @param {string} code @param {string} message @param {Record<string, unknown>} [details] */
  const thrower = (code, message, details) => () => {
    throw new CommandError(/** @type {any} */ (code), message, details);
  };

  assert.equal(
    await toastFor(thrower("usage", "The section is unknown.")),
    "Could not save: The section is unknown.",
  );
  assert.equal(
    await toastFor(thrower("invalid", "The text is too long.")),
    "Could not save: The text is too long.",
  );
  assert.equal(
    await toastFor(thrower("not_found", "No job node22.")),
    "Job node22 no longer exists",
  );
  assert.equal(
    await toastFor(thrower("conflict", "Job node22 is done.")),
    "Changed since you opened it: Job node22 is done.",
  );
  assert.equal(
    await toastFor(thrower("forbidden", "Only the user may.")),
    "Not allowed: Only the user may.",
  );
  assert.equal(
    await toastFor(
      thrower("unsupported", "No.", { plugin: "integration-fake" }),
    ),
    "integration-fake does not support this",
  );
  assert.equal(
    await toastFor(thrower("unavailable", "The plugin is busy.")),
    "Not available: The plugin is busy. Try again later.",
  );
  assert.equal(
    await toastFor(
      thrower("unavailable", "The plugin timed out.", {
        plugin_code: "timeout",
      }),
    ),
    "Not available: The plugin timed out. Try again later. Retry after 30 s.",
  );
  assert.match(
    await toastFor(() => {
      throw new Error("boom");
    }),
    /^Plexus hit an error\. Request [0-9A-HJKMNP-TV-Z]{26} is in the log\.$/,
  );
  // Error toasts stay and use the assertive region.
  const errors = page.locator('[data-testid="toasts"] [aria-live="assertive"]');
  assert.match(String(await errors.textContent()), /Plexus hit an error/);

  await context.clearCookies();
  await page.evaluate(async () => {
    const url = "/assets/shell.js";
    const shell = await import(url);
    void shell.run("job.setSection", {
      id: "node22",
      section: "Where I am",
      text: "x",
    });
  });
  await page.waitForURL("**/signin");
});

test("ux:UX-README-08 an action.state change refetches board.show and the open approval view, board.show at most once per second", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const board = { count: 0 };
  let shown = 0;
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "board.show": boardShow(() => [], board),
        "outbox.show": async () => {
          shown++;
          return {
            id: ACTION_ID,
            job: null,
            integration: "github",
            action: "comment",
            target: { repo: "example-org/app", number: 7 },
            content: "Thanks.",
            canonical: "{}",
            content_sha256: "0".repeat(64),
            state: "submitted",
            summary: "Post a comment",
            policy: "ask",
            chat_approval: false,
            preview: null,
            awaiting: "user",
            approval: null,
            rejection: null,
            result: null,
            error: null,
            drafted_by: { credential: "agent", session: null },
            created: "2027-03-03T10:00:00.000Z",
            updated: "2027-03-03T10:00:00.000Z",
            rev: "1",
          };
        },
      },
    },
  });
  if (!ux) return;
  const { baseUrl } = ux;
  const page = await freshPage(ux);
  const events = await controlEvents(page);
  const frames = gate();
  const change = (/** @type {number} */ rev) => [
    "change",
    {
      rev,
      events: [
        {
          type: "action.state",
          job: null,
          run: null,
          session: null,
          id: ACTION_ID,
        },
      ],
    },
    String(rev),
  ];
  events.sendAfter(
    frames.promise,
    sse(
      ["hello", { rev: 10, api: 1 }],
      /** @type {any} */ (change(11)),
      /** @type {any} */ (change(12)),
      /** @type {any} */ (change(13)),
    ),
  );
  await page.goto(`${baseUrl}/#/approvals/action:${ACTION_ID}`);
  await expectText(page, "[data-approval]", "Post a comment");
  await waitFor(() => board.count >= 1, "the first board.show");
  await pauseClock(page);
  await sleep(200);
  const b0 = board.count;
  const o0 = shown;

  frames.open();
  await waitFor(() => shown > o0, "outbox.show to be refetched");
  await waitFor(() => board.count > b0, "board.show to be refetched");
  await sleep(300);
  assert.equal(board.count, b0 + 1, "one board.show within the second");

  await page.clock.runFor(1000);
  await waitFor(() => board.count === b0 + 2, "the trailing board.show");
  await sleep(300);
  assert.equal(board.count, b0 + 2);
});

test("ux:UX-README-09 a dropped stream shows Reconnecting, then Offline after 30 s; reconnect sends Last-Event-ID and handles reset", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const board = { count: 0 };
  const ux = await openPairedPage(t, {
    server: { handlers: { "board.show": boardShow(() => [], board) } },
  });
  if (!ux) return;
  const page = await freshPage(ux);
  let healthDown = true;
  await page.route("**/health", (route) =>
    healthDown ? route.abort("connectionrefused") : route.continue(),
  );
  const events = await controlEvents(page);
  const first = gate();
  events.sendAfter(
    first.promise,
    sse(["hello", { rev: 5, api: 1 }], ["change", { rev: 7, events: [] }, "7"]),
  );
  for (let i = 0; i < 10; i++) events.fail();

  await page.goto(`${ux.baseUrl}/`);
  await waitFor(() => events.lastIds.length >= 1, "the first connect");
  await pauseClock(page);
  first.open();
  const dot = page.getByTestId("connection");
  await expectText(page, '[data-testid="connection"]', "● Live");

  await page.clock.runFor(1000);
  await expectText(page, '[data-testid="connection"]', "◌ Reconnecting");
  assert.equal(await page.locator("html[data-px-offline]").count(), 0);

  await page.clock.runFor(29500);
  await expectText(page, '[data-testid="connection"]', "○ Offline");
  await page.locator("html[data-px-offline]").waitFor({ state: "attached" });

  // Back: /health answers, the stream reconnects with Last-Event-ID, gets
  // `reset`, and the open screen is fetched again.
  const tries = events.lastIds.length;
  healthDown = false;
  // Replace the remaining failures with a reset.
  await page.unroute("**/api/events");
  /** @type {(string | null)[]} */
  const ids = [];
  await page.route("**/api/events", async (route, request) => {
    ids.push(request.headers()["last-event-id"] ?? null);
    if (ids.length === 1) {
      await route.fulfill({
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
        body: sse(["reset", { rev: 9 }]),
      });
    }
  });
  const before = board.count;
  await page.clock.runFor(15000);
  await waitFor(() => ids.length >= 1, "the reconnect");
  assert.ok(tries >= 2);
  assert.equal(ids[0], "7");
  await waitFor(() => board.count > before, "the refetch after reset");
  await expectText(page, '[data-testid="connection"]', "● Live");
  assert.equal(await page.locator("html[data-px-offline]").count(), 0);
  assert.match(String(await dot.textContent()), /Live/);
});

test("ux:UX-README-10 a conflict opens the dialog with both texts and the actor; Replace resends with current_rev only on a click", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {any[]} */
  const calls = [];
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "job.setSection": async (/** @type {any} */ input) => {
          calls.push(input);
          if (calls.length === 1) {
            throw new CommandError(
              "conflict",
              "Job node22 changed since it was loaded",
              {
                current_rev: "a7e20c4b19f3d856",
              },
            );
          }
          return {
            id: "node22",
            section: "Where I am",
            rev: "b000000000000001",
          };
        },
        "event.list": async () => ({
          items: [
            {
              id: "01JQ9D0000000000000000000B",
              rev: 20,
              ts: "2027-03-03T10:01:57.000Z",
              type: "job.updated",
              actor: { credential: "agent", session: SESSION_ID },
              job: "node22",
              run: null,
              session: SESSION_ID,
              data: {},
            },
          ],
          next_cursor: null,
        }),
      },
    },
  });
  if (!ux) return;
  const { page } = ux;

  await page.evaluate(async () => {
    const url = "/assets/shell.js";
    const shell = await import(url);
    /** @type {any} */ (window).pxSaved = shell.saveEdit({
      command: "job.setSection",
      args: { id: "node22", section: "Where I am", text: "My text" },
      expectRev: "1111111111111111",
      job: "node22",
      what: '"Where I am" on node22',
      current: async () => "Their text",
    });
  });
  const dialog = page.getByRole("dialog", {
    name: "This changed while you were editing",
  });
  await dialog.waitFor();
  const text = String(await dialog.textContent());
  assert.match(text, /"Where I am" on node22 was changed by session 3W1Z6Y0D/);
  assert.match(text, /My text/);
  assert.match(text, /Their text/);
  for (const name of [
    "Use the current text",
    "Replace it with mine",
    "Copy my text",
  ]) {
    await dialog.getByRole("button", { name }).waitFor();
  }
  await sleep(300);
  assert.equal(calls.length, 1, "nothing is retried without a click");
  assert.equal(calls[0].expect_rev, "1111111111111111");

  await dialog.getByRole("button", { name: "Replace it with mine" }).click();
  await dialog.waitFor({ state: "hidden" });
  const saved = await page.evaluate(() => /** @type {any} */ (window).pxSaved);
  assert.equal(saved.status, "saved");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].expect_rev, "a7e20c4b19f3d856");
  assert.equal(calls[1].text, "My text");

  // "Use the current text" drops the edit and sends nothing.
  calls.length = 0;
  await page.evaluate(async () => {
    const url = "/assets/shell.js";
    const shell = await import(url);
    /** @type {any} */ (window).pxSaved = shell.saveEdit({
      command: "job.setSection",
      args: { id: "node22", section: "Where I am", text: "Mine again" },
      expectRev: "1111111111111111",
      job: "node22",
      what: '"Where I am" on node22',
      current: async () => "Their text",
    });
  });
  await dialog.waitFor();
  await dialog.getByRole("button", { name: "Use the current text" }).click();
  await dialog.waitFor({ state: "hidden" });
  const kept = await page.evaluate(() => /** @type {any} */ (window).pxSaved);
  assert.deepEqual(kept, { status: "current", text: "Their text" });
  assert.equal(calls.length, 1);
});

test("ux:UX-README-15 a hello frame with another api version shows the update banner", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const page = await freshPage(ux);
  const events = await controlEvents(page);
  events.send(sse(["hello", { rev: 1, api: 99 }]));
  await page.goto(`${ux.baseUrl}/`);
  const banner = page.getByTestId("version-banner");
  await banner.waitFor();
  assert.match(String(await banner.textContent()), /Plexus was updated\./);
  await banner.getByRole("button", { name: "Reload" }).waitFor();
});

test("plan:DB-1a-7 with the real stream and a matching api, the page is Live with no update banner", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page } = ux;
  await expectText(page, '[data-testid="connection"]', "● Live");
  await page.getByTestId("board").waitFor();
  assert.equal(await page.getByTestId("version-banner").count(), 0);
});
