// The chat panel's acceptance scenarios (ux/sessions-chat.md section 3,
// UX-sessions-chat-05 to 10, plan DB-6b), run by `npm run test:ux` through
// the DB-0 harness.

import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "../../../src/core/registry/errors.js";
import { waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

const WORKER = "01JQ8M4RXT2M8B5K7Q3W1Z6Y0D";
const QUESTION = "01JQA1000000000000000000QQ";
const NOTICE = "01JQA2000000000000000000NN";

/**
 * A full `Message` as `mail.read` returns it.
 * @param {Record<string, unknown>} fields
 */
function message(fields) {
  return {
    id: QUESTION,
    box: "user",
    seq: 1,
    from: `session:${WORKER}`,
    kind: "question",
    subject: null,
    body: "Should the runner image pin 22.4 or track 22.x?",
    data: {},
    job: "node22",
    run: "4",
    action: null,
    session: null,
    reply_to: null,
    created: "2026-01-01T10:41:00Z",
    resolved_at: null,
    acked: false,
    ...fields,
  };
}

/**
 * A `mail.read` handler: `user` box items, and none in other boxes.
 * @param {any[]} items
 */
function userBox(items) {
  return async (/** @type {any} */ args) => ({
    items: args.box === "user" ? items : [],
    next_cursor: null,
  });
}

/**
 * Opens the chat panel with the header's Chat button.
 * @param {import("@playwright/test").Page} page
 */
async function openChat(page) {
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  const panel = page.getByTestId("chat-panel");
  await panel.waitFor();
  return panel;
}

test("ux:UX-sessions-chat-05 Ctrl+Enter sends to, kind chat and body without from; Enter adds a line", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page } = ux;
  /** @type {any[]} */
  const sent = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/cmd/mail.send")) {
      sent.push(JSON.parse(req.postData() ?? "{}"));
    }
  });
  const panel = await openChat(page);
  const box = panel.getByRole("textbox", { name: "Message the orchestrator" });
  await box.click();
  await page.keyboard.type("Start a worker");
  await page.keyboard.press("Enter");
  await page.keyboard.type("on node22");
  assert.equal(sent.length, 0, "Enter does not send");
  assert.equal(await box.inputValue(), "Start a worker\non node22");
  await page.keyboard.press("Control+Enter");
  await waitFor(() => sent.length === 1, "mail.send to be called");
  assert.deepEqual(sent[0], {
    to: "role:orchestrator",
    kind: "chat",
    body: "Start a worker\non node22",
  });
  assert.equal("from" in sent[0], false);
  await panel
    .getByTestId("chat-message")
    .filter({ hasText: "Start a worker" })
    .waitFor();
  assert.equal(await box.inputValue(), "");
});

test("iter:CHAT-BAR-1 the open panel narrows the bar at the bottom of the board, so Parked stays in view", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(`${baseUrl}/#/board`);
  const parked = page.locator('[data-column="end:parked"]');
  await parked.waitFor();
  const right = async () => {
    const box = await parked.boundingBox();
    return Math.round((box?.x ?? 0) + (box?.width ?? 0));
  };
  assert.equal(await right(), 1200);
  const panel = await openChat(page);
  // Its stylesheet loads with the first open.
  await waitFor(
    async () => (await panel.boundingBox())?.x === 820,
    "the panel at the right",
  );
  assert.equal(await right(), 820);
});

test("iter:CHAT-WIDTH-1 the panel's border sets its width by drag and by key; the board makes room, a reload keeps it, and a double-click resets it", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(`${baseUrl}/#/board`);
  const panel = await openChat(page);
  const border = panel.getByRole("separator", { name: "Chat width" });
  const width = async () => Math.round((await panel.boundingBox())?.width ?? 0);
  const is = (/** @type {number} */ n) =>
    waitFor(async () => (await width()) === n, `a width of ${n}`);
  const drag = async (/** @type {number} */ by) => {
    const at = await border.boundingBox();
    assert.ok(at);
    const x = at.x + at.width / 2;
    await page.mouse.move(x, 400);
    await page.mouse.down();
    await page.mouse.move(x + by / 2, 400);
    await page.mouse.move(x + by, 400);
    await page.mouse.up();
  };
  await is(380);
  await drag(-120);
  await is(500);
  const bar = await page.locator(".px-ends").boundingBox();
  assert.equal(Math.round((bar?.x ?? 0) + (bar?.width ?? 0)), 900);
  await border.focus();
  await page.keyboard.press("ArrowLeft");
  await is(520);

  await page.reload();
  await is(520);
  // The board keeps 480 pixels, and the panel 300.
  await drag(-800);
  await is(920);
  await drag(900);
  await is(300);
  await border.dblclick();
  await is(380);
});

test("ux:UX-sessions-chat-06 a sent message shows waiting until its seq is acknowledged, then read", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page } = ux;
  const panel = await openChat(page);
  await panel
    .getByRole("textbox", { name: "Message the orchestrator" })
    .fill("Check node22");
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  const sent = panel
    .getByTestId("chat-message")
    .filter({ hasText: "Check node22" });
  await sent.getByText("◌ waiting").waitFor();

  const read = await ux.call("mail.read", {
    box: "role:orchestrator",
    include_acked: true,
  });
  const seq = read.body.result.items.at(-1).seq;
  const acked = await ux.call("mail.ack", {
    box: "role:orchestrator",
    upto: seq,
  });
  assert.equal(acked.body.ok, true);
  await sent.getByText("✓ read").waitFor();
  assert.equal(await sent.getByText("◌ waiting").count(), 0);
});

test("ux:UX-sessions-chat-07 replying to a question answers it with reply_to and acknowledges nothing, so an earlier question stays open; opening acknowledges nothing", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {any[]} */
  const sends = [];
  /** @type {any[]} */
  const acks = [];
  const EARLIER = "01JQA0000000000000000000Q1";
  const earlier = message({
    id: EARLIER,
    seq: 6,
    subject: "Which branch?",
    body: "Main or next?",
    created: "2026-01-01T10:40:00Z",
  });
  /** @type {any} */
  let question = message({ seq: 7 });
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "mail.read": async (/** @type {any} */ args) => ({
          items: args.box === "user" ? [earlier, question] : [],
          next_cursor: null,
        }),
        "mail.send": async (/** @type {any} */ args) => {
          sends.push(args);
          question = {
            ...question,
            resolution: "answered",
            resolved_by: "user",
          };
          return message({
            id: "01JQA3000000000000000000AA",
            box: `session:${WORKER}`,
            seq: 1,
            from: "user",
            kind: "answer",
            body: args.body,
            reply_to: args.reply_to,
          });
        },
        "mail.ack": async (/** @type {any} */ args) => {
          acks.push(args);
          return { box: args.box ?? "user", acked_seq: args.upto };
        },
      },
    },
  });
  if (!ux) return;
  const { page } = ux;
  const panel = await openChat(page);
  const item = panel.locator(`[data-id="${QUESTION}"]`);
  await item
    .getByText("Should the runner image pin 22.4 or track 22.x?")
    .waitFor();
  await item.getByText("node22 run 4").waitFor();
  await item.getByText(WORKER.slice(-8)).waitFor();
  assert.equal(acks.length, 0, "opening the panel acknowledges nothing");

  await item.getByRole("button", { name: "Reply…" }).click();
  await item
    .getByRole("textbox", { name: "Re: Should the runner image" })
    .fill("Track 22.x");
  await item.getByRole("button", { name: "Send", exact: true }).click();
  await item.getByText("Answered by you").waitFor();
  assert.deepEqual(sends, [
    {
      to: `session:${WORKER}`,
      kind: "answer",
      reply_to: QUESTION,
      body: "Track 22.x",
    },
  ]);
  assert.deepEqual(acks, [], "a reply acknowledges nothing");
  await panel
    .locator(`[data-id="${EARLIER}"]`)
    .getByRole("button", { name: "Reply…" })
    .waitFor();
});

test("ux:UX-sessions-chat-18 Dismiss on a question asks for a note and calls mail.dismiss; resolved questions show their resolution instead of Reply", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {any[]} */
  const dismissed = [];
  const WITHDRAWN = "01JQA0000000000000000000Q2";
  /** @type {any} */
  let question = message({ seq: 7, subject: "Pin the image?" });
  const withdrawn = message({
    id: WITHDRAWN,
    seq: 5,
    body: "Allow npm ci?",
    created: "2026-01-01T10:30:00Z",
    resolution: "withdrawn",
    resolved_by: `session:${WORKER}`,
  });
  const notice = message({
    id: NOTICE,
    seq: 6,
    kind: "notice",
    body: "Answered in Orca",
    reply_to: WITHDRAWN,
    created: "2026-01-01T10:31:00Z",
  });
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "mail.read": async (/** @type {any} */ args) => ({
          items: args.box === "user" ? [withdrawn, notice, question] : [],
          next_cursor: null,
        }),
        "mail.dismiss": async (/** @type {any} */ args) => {
          dismissed.push(args);
          question = {
            ...question,
            resolution: "dismissed",
            resolved_by: "user",
          };
          return message({ kind: "answer", from: "user", reply_to: args.id });
        },
      },
    },
  });
  if (!ux) return;
  const { page } = ux;
  const panel = await openChat(page);
  const old = panel.locator(`[data-id="${WITHDRAWN}"]`);
  await old.getByText("Withdrawn: Answered in Orca").waitFor();
  assert.equal(await old.getByRole("button").count(), 0);

  const item = panel.locator(`[data-id="${QUESTION}"]`);
  await item.getByRole("button", { name: "Dismiss" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("textbox", { name: "Tell the session why (optional)" })
    .fill("Not needed");
  await dialog.getByRole("button", { name: "Dismiss", exact: true }).click();
  await page
    .getByTestId("toasts")
    .locator("[data-toast-text]", { hasText: "Dismissed: Pin the image?" })
    .waitFor();
  await item.getByText("Dismissed by you").waitFor();
  assert.deepEqual(dismissed, [{ id: QUESTION, note: "Not needed" }]);
});

test("ux:UX-sessions-chat-19 Mark all read dismisses the open questions after a confirm naming how many askers are told, then acknowledges the box", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {string[]} */
  const calls = [];
  const OTHER = "01JQ8M4RXT2M8B5K7Q3W1Z6Y0E";
  const items = [
    message({ id: "01JQA0000000000000000000Q1", seq: 3 }),
    message({ id: "01JQA0000000000000000000Q2", seq: 4 }),
    message({
      id: "01JQA0000000000000000000Q3",
      seq: 5,
      from: `session:${OTHER}`,
    }),
    message({
      id: "01JQA0000000000000000000Q4",
      seq: 6,
      resolution: "answered",
      resolved_by: "user",
    }),
  ];
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "mail.read": userBox(items),
        "mail.dismiss": async (/** @type {any} */ args) => {
          calls.push(`dismiss ${args.id.slice(-2)}`);
          return message({ kind: "answer", from: "user", reply_to: args.id });
        },
        "mail.ack": async (/** @type {any} */ args) => {
          calls.push(`ack ${args.upto}`);
          return { box: "user", acked_seq: args.upto };
        },
      },
    },
  });
  if (!ux) return;
  const { page } = ux;
  const panel = await openChat(page);
  await panel.locator('[data-id="01JQA0000000000000000000Q3"]').waitFor();
  await panel.getByRole("button", { name: "Mark all read" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByText("Dismiss 3 open questions? 2 askers will be told.")
    .waitFor();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  assert.deepEqual(calls, [], "Cancel changes nothing");

  await panel.getByRole("button", { name: "Mark all read" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Dismiss and mark read" })
    .click();
  await waitFor(() => calls.length === 4, "three dismissals and the ack");
  assert.deepEqual(calls, ["dismiss Q1", "dismiss Q2", "dismiss Q3", "ack 6"]);
});

test("ux:UX-sessions-chat-20 Reply on a For your attention question tile opens the chat at that question with its reply box focused, fetching it when it is past the loaded pages", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const question = message({ seq: 1207, subject: "Pin the image?" });
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "board.show": async () => ({
          rev: 1,
          columns: [],
          needs_you: [
            {
              kind: "question",
              id: QUESTION,
              text: "Pin the image?",
              command: "mail.send",
            },
          ],
        }),
        "mail.read": async (/** @type {any} */ args) => ({
          items: args.box === "user" && !args.include_acked ? [question] : [],
          next_cursor: null,
        }),
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`${baseUrl}/#/board`);
  await page
    .getByTestId("attention-question")
    .getByRole("button", { name: "Reply" })
    .click();
  const box = page
    .getByTestId("chat-panel")
    .locator(`[data-id="${QUESTION}"]`)
    .getByRole("textbox", { name: "Re: Pin the image?" });
  await box.waitFor();
  await waitFor(
    async () => await box.evaluate((el) => el === document.activeElement),
    "the reply box to have focus",
  );
});

test("ux:UX-sessions-chat-08 agent text with raw HTML is shown as text, not rendered", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const body =
    '<img src="x" onerror="window.__pwned=1"><b>bold</b> and **strong** for job:node22';
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "mail.read": userBox([
          message({ id: NOTICE, kind: "notice", body, job: null, run: null }),
        ]),
      },
    },
  });
  if (!ux) return;
  const { page } = ux;
  const panel = await openChat(page);
  const item = panel.getByTestId("chat-message");
  await item
    .getByText('<img src="x" onerror="window.__pwned=1"><b>bold</b>')
    .waitFor();
  assert.equal(await item.locator("img").count(), 0);
  assert.equal(await item.locator("b").count(), 0);
  assert.equal(await item.locator("strong").textContent(), "strong");
  assert.equal(
    await item.getByRole("link", { name: "job:node22" }).getAttribute("href"),
    "#/card/job:node22",
  );
  assert.equal(
    await page.evaluate(() => /** @type {any} */ (window).__pwned),
    undefined,
  );
});

test("ux:UX-sessions-chat-17 New messages shows only when a message arrives while the list is scrolled up; at the bottom the message scrolls into view; scrolling down or clicking hides it", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @param {number} n */
  const note = (n) =>
    message({
      id: `01JQB${String(n).padStart(21, "0")}`,
      kind: "notice",
      seq: n,
      body: `Notice number ${n}\n\n\n\n\nend of ${n}`,
      job: null,
      run: null,
    });
  const items = Array.from({ length: 30 }, (_, i) => note(i + 1));
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "mail.read": userBox(items),
        "mail.ack": async () => ({ acked: true }),
      },
    },
  });
  if (!ux) return;
  const { page } = ux;
  const panel = await openChat(page);
  const newer = panel.getByRole("button", { name: "New messages ↓" });
  const log = panel.locator(".px-chat-log");
  await panel.getByText("Notice number 30").waitFor();
  const atBottom = () =>
    log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 8);
  await waitFor(async () => await atBottom(), "the list to be at the bottom");
  const refresh = async () =>
    panel.getByRole("button", { name: "Mark all read" }).click();

  items.push(note(31));
  await refresh();
  await panel.getByText("Notice number 31").waitFor();
  assert.equal(await newer.isVisible(), false, "at the bottom: no button");
  assert.equal(await atBottom(), true, "at the bottom: new message in view");

  await log.evaluate((el) => {
    el.scrollTop = 0;
  });
  items.push(note(32));
  await refresh();
  await panel.getByText("Notice number 32").waitFor({ state: "attached" });
  await newer.waitFor();
  await log.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await newer.waitFor({ state: "hidden" });

  await log.evaluate((el) => {
    el.scrollTop = 0;
  });
  items.push(note(33));
  await refresh();
  await newer.waitFor();
  await newer.click();
  await newer.waitFor({ state: "hidden" });
  assert.equal(await atBottom(), true);
});

test("ux:UX-sessions-chat-09 with no orchestrator lease holder the header says messages wait and Send stays enabled", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const panel = await openChat(ux.page);
  await panel
    .getByText("Orchestrator not running. Messages wait in its mailbox.")
    .waitFor();
  assert.equal(
    await panel.getByRole("button", { name: "Send", exact: true }).isEnabled(),
    true,
  );
});

test("ux:UX-sessions-chat-10 a draft survives a reload", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page } = ux;
  let panel = await openChat(page);
  await panel
    .getByRole("textbox", { name: "Message the orchestrator" })
    .fill("Half a thought");
  await page.reload();
  // The shell builds the header and the panel together.
  await page.getByRole("button", { name: "Chat", exact: true }).waitFor();
  panel = page.getByTestId("chat-panel");
  if (!(await panel.isVisible())) panel = await openChat(page);
  const box = panel.getByRole("textbox", { name: "Message the orchestrator" });
  await box.waitFor();
  assert.equal(await box.inputValue(), "Half a thought");
});

test("ux:UX-sessions-chat-11 with no lease holder the panel offers Start orchestrator; a failed start shows its reason, a successful one hides the button", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  let fail = true;
  /** @type {any[]} */
  const calls = [];
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "session.startOrchestrator": async (/** @type {any} */ args) => {
          calls.push(args);
          if (fail) {
            throw new CommandError(
              "unavailable",
              "host-orca spawn failed: unavailable: orca orchestration worker-start: runtime_unavailable: Orca is not running.",
            );
          }
          return { session: {}, host_call: null, instructions: null };
        },
      },
    },
  });
  if (!ux) return;
  const panel = await openChat(ux.page);
  const start = panel.getByRole("button", { name: "Start orchestrator" });
  await start.waitFor();
  await start.click();
  await panel
    .getByRole("alert")
    .filter({ hasText: "Orca is not running" })
    .waitFor();
  assert.equal(
    await panel.getByRole("alert").textContent(),
    "Could not start the orchestrator: Orca is not running.",
  );
  assert.equal(await start.isEnabled(), true);
  fail = false;
  await start.click();
  await waitFor(() => calls.length === 2, "the second start call");
  assert.deepEqual(calls[1], {});
});

test("ux:UX-sessions-chat-12 Start orchestrator is not offered while a session holds the lease", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "session.list": async () => ({
          items: [
            {
              id: "01JQ7Y00000000000000000000",
              role: "orchestrator",
              lease: "orchestrator",
              state: "live",
              host: "host-fake",
              started: "2026-01-01T10:00:00Z",
            },
          ],
          next_cursor: null,
        }),
      },
    },
  });
  if (!ux) return;
  const panel = await openChat(ux.page);
  await panel.getByText("live", { exact: false }).first().waitFor();
  assert.equal(
    await panel.getByRole("button", { name: "Start orchestrator" }).isVisible(),
    false,
  );
});

const OLD = "01JQ7Y00000000000000000000";
const NEW = "01JQ7Y00000000000000000001";

/** @param {string} id */
function holderList(id) {
  return {
    items: [
      {
        id,
        role: "orchestrator",
        lease: "orchestrator",
        state: "live",
        host: "host-fake",
        started: "2026-01-01T10:00:00Z",
      },
    ],
    next_cursor: null,
  };
}

test("ux:UX-sessions-chat-14 while a session holds the lease the panel offers New orchestrator session: it confirms in plain words, shows progress, the stale-state warning, and that the new session took over", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  let holder = OLD;
  /** @type {any[]} */
  const calls = [];
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "session.list": async () => holderList(holder),
        "session.startOrchestrator": async (/** @type {any} */ args) => {
          calls.push(args);
          await gate;
          return {
            session: { id: NEW },
            host_call: null,
            instructions: null,
            stale_state: true,
          };
        },
      },
    },
  });
  if (!ux) return;
  const panel = await openChat(ux.page);
  const replace = panel.getByRole("button", {
    name: "New orchestrator session",
  });
  await replace.waitFor();
  assert.equal(
    await panel.getByRole("button", { name: "Start orchestrator" }).isVisible(),
    false,
  );

  await replace.click();
  const dialog = ux.page.getByRole("dialog", {
    name: "New orchestrator session",
  });
  await dialog
    .getByText("asked to write its hand-over", { exact: false })
    .waitFor();
  assert.match(
    (await dialog.textContent()) ?? "",
    /The old session keeps running until you close it/,
  );
  await dialog.getByRole("button", { name: "Cancel" }).click();
  assert.equal(calls.length, 0);

  await replace.click();
  await dialog.getByRole("button", { name: "Replace orchestrator" }).click();
  await panel
    .getByText("Asking the current orchestrator to hand over", { exact: false })
    .waitFor();
  await waitFor(() => calls.length === 1, "the replace call");
  assert.deepEqual(calls, [{ replace: true }]);
  assert.equal(await replace.isDisabled(), true);
  release();
  await panel
    .getByText("Waiting for it to take over", { exact: false })
    .waitFor();
  await panel
    .getByText(
      "The old session did not write a hand-over; the new one may be missing recent state.",
    )
    .waitFor();

  holder = NEW;
  await ux.page.getByRole("button", { name: "Close chat" }).click();
  await openChat(ux.page);
  await panel
    .getByText("New orchestrator took over. You can close the old session.")
    .waitFor();
});

test("ux:UX-sessions-chat-15 a failed replace shows its reason and leaves the button usable", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "session.list": async () => holderList(OLD),
        "session.startOrchestrator": async () => {
          throw new CommandError(
            "unavailable",
            "host-orca spawn failed: unavailable: orca orchestration worker-start: runtime_unavailable: Orca is not running.",
          );
        },
      },
    },
  });
  if (!ux) return;
  const panel = await openChat(ux.page);
  const replace = panel.getByRole("button", {
    name: "New orchestrator session",
  });
  await replace.click();
  await ux.page
    .getByRole("dialog")
    .getByRole("button", { name: "Replace orchestrator" })
    .click();
  await panel
    .getByRole("alert")
    .filter({ hasText: "Orca is not running" })
    .waitFor();
  assert.equal(await replace.isEnabled(), true);
});
