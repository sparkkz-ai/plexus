// One outward action on the approval screen: the acceptance scenarios (ux/inbox-outbox.md section 4,
// UX-inbox-outbox-06 to 15, plan DB-5), run by `npm run test:ux` through the
// DB-0 harness. Every command the view calls is a test handler.

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createContext } from "plexus-plugin-sdk";
import { createPlugin as createConfluence } from "../../../plugins/integration-confluence/src/plugin.js";
import { canonicalize, sha256Hex } from "../../../src/core/jcs/index.js";
import { CommandError } from "../../../src/core/registry/errors.js";
import { waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

const MIN = 60 * 1000;
const SESSION = "01JQ8M00000000000000000S01";
const VERIFIED = "matches the content shown";
const VERIFY_FAILED = "could not be verified";

/** @param {string} c Two characters. */
const id = (c) => `01JQ9D000000000000000000${c}`;

/**
 * An action whose `canonical` and `content_sha256` match its fields, unless
 * `raw` overrides them.
 * @param {string} actionId
 * @param {number} now
 * @param {Record<string, any>} [over]
 * @param {Record<string, any>} [raw]
 */
function makeAction(actionId, now, over = {}, raw = {}) {
  const at = new Date(now - 4 * MIN).toISOString();
  const a = {
    id: actionId,
    job: "node22",
    integration: "github",
    action: "pr.create",
    target: {
      repo: "example-org/app",
      head: "feature/node22",
      base: "main",
    },
    content:
      "Upgrades the build and CI images to Node 22.\n  Keeps Node 20 for the release branch.\nCloses #12.",
    summary: "Open the PR for the Node 22 upgrade",
    state: "submitted",
    policy: "ask",
    chat_approval: false,
    preview: {
      target_label:
        "New pull request in example-org/app from feature/node22 into main",
      lines: ["Draft: no"],
      warnings: [],
    },
    awaiting: "user",
    approval: null,
    rejection: null,
    result: null,
    error: null,
    drafted_by: { credential: "agent", session: SESSION },
    created: at,
    updated: at,
    rev: "3",
    ...over,
  };
  const canonical = /** @type {string} */ (
    canonicalize({
      integration: a.integration,
      action: a.action,
      target: a.target,
      content: a.content,
    })
  );
  return {
    ...a,
    canonical,
    content_sha256: sha256Hex(Buffer.from(canonical, "utf8")),
    ...raw,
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

/**
 * @param {Record<string, any>} [over]
 */
function outlet(over = {}) {
  return {
    outlet: "github",
    mode: "ask",
    actions: {},
    chat_approval: false,
    ...over,
  };
}

/**
 * Opens a page whose outbox commands are test handlers over `actions`.
 * @param {import("node:test").TestContext} t
 * @param {{ outlet?: Record<string, any>, events?: any[] }} [options]
 */
async function openApproval(t, options = {}) {
  /** @type {Map<string, any>} */
  const actions = new Map();
  const calls = {
    approve: recorder(),
    reject: recorder(),
    retry: recorder(),
    edit: recorder(),
    submit: recorder(),
    discard: recorder(),
  };
  /** @type {Record<string, (input: any) => any>} */
  const behave = {};
  const get = (/** @type {string} */ actionId) => {
    const a = actions.get(actionId);
    if (!a) throw new CommandError("not_found", "No such action");
    return a;
  };
  /** @param {string} name @param {(input: any) => any} fallback */
  const handler = (name, fallback) =>
    /** @type {any} */ (calls)[name].wrap((/** @type {any} */ input) =>
      (behave[name] ?? fallback)(input),
    );
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "outbox.show": async (/** @type {any} */ input) => get(input.id),
        "outbox.list": async (/** @type {any} */ input) => ({
          items: [...actions.values()].filter(
            (a) => !input.state || input.state.includes(a.state),
          ),
          next_cursor: null,
        }),
        "policy.show": async () => ({
          outlets: [outlet(options.outlet)],
        }),
        "outbox.catalog": async () => ({
          actions: [
            {
              integration: "github",
              action: "pr.create",
              target_schema: {
                type: "object",
                properties: {
                  repo: { type: "string" },
                  head: { type: "string" },
                  base: { type: "string" },
                  url: { type: "string" },
                },
                required: ["repo", "head", "base"],
              },
              content_schema: { type: "string" },
              mode: options.outlet?.mode ?? "ask",
              chat_approval: options.outlet?.chat_approval ?? false,
            },
          ],
        }),
        "event.list": async () => ({
          items: options.events ?? [],
          next_cursor: null,
        }),
        "outbox.approve": handler("approve", (input) => {
          const a = { ...get(input.id), state: "sent", awaiting: null };
          actions.set(a.id, a);
          return a;
        }),
        "outbox.reject": handler("reject", (input) => {
          const a = {
            ...get(input.id),
            state: "rejected",
            awaiting: null,
            rejection: { by: "user", at: a0(), note: input.note },
          };
          actions.set(a.id, a);
          return a;
        }),
        "outbox.retry": handler("retry", (input) => {
          const a = { ...get(input.id), state: "sent", error: null };
          actions.set(a.id, a);
          return a;
        }),
        "outbox.edit": handler("edit", (input) => {
          const old = get(input.id);
          const a = makeAction(old.id, Date.parse(old.updated) + 4 * MIN, {
            ...old,
            target: input.target ?? old.target,
            content: input.content ?? old.content,
            summary: input.summary ?? old.summary,
            state: "draft",
            policy: null,
            awaiting: null,
            approval: null,
            rev: String(Number(old.rev) + 1),
          });
          actions.set(a.id, a);
          return a;
        }),
        "outbox.submit": handler("submit", (input) => {
          const a = { ...get(input.id), state: "sent", policy: "auto" };
          actions.set(a.id, a);
          return a;
        }),
        "outbox.discard": handler("discard", (input) => {
          const a = { ...get(input.id), state: "discarded", awaiting: null };
          actions.set(a.id, a);
          return a;
        }),
      },
    },
  });
  const a0 = () => new Date(ux?.h.clock.nowMs() ?? 0).toISOString();
  return ux && { ux, actions, calls, behave, now: ux.h.clock.nowMs() };
}

/**
 * Opens `actionId` on the approval screen, with its Details unfolded.
 * @param {import("../harness/index.js").PairedPage} ux
 * @param {string} actionId
 */
async function openView(ux, actionId) {
  await ux.page.goto(`${ux.baseUrl}/#/approvals/action:${actionId}`);
  await ux.page
    .locator(`[data-approval="${actionId}"]`)
    .waitFor({ timeout: 10000 });
  await ux.page.locator(".pa-details > summary").click();
}

/** The exact content under Details. @param {import("@playwright/test").Page} page */
const exact = (page) => page.locator("[data-exact]").textContent();

/** @param {import("@playwright/test").Page} page */
const hashStatus = (page) =>
  page.locator("[data-hash-status]").textContent({ timeout: 10000 });

/** @param {import("@playwright/test").Page} page @param {string} name */
const button = (page, name) =>
  page.locator(".pa-main").getByRole("button", { name, exact: true });

/** @param {import("@playwright/test").Page} page */
async function waitVerified(page) {
  await waitFor(
    async () => (await hashStatus(page)) !== "checking",
    "the hash check",
  );
}

test("ux:UX-inbox-outbox-06 a submitted action shows every target field as text, the exact content, and the short hash", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const o = await openApproval(t);
  if (!o) return;
  const a = makeAction(id("06"), o.now, {
    target: {
      repo: "example-org/app",
      head: "feature/node22",
      base: "main",
      url: "https://github.example/example-org/app",
    },
  });
  o.actions.set(a.id, a);
  const { page } = o.ux;
  await openView(o.ux, a.id);

  for (const [key, value] of Object.entries(a.target)) {
    const field = page.locator(`[data-target-field="${key}"]`);
    assert.equal(
      (await field.locator("[data-target-value]").textContent())?.trim(),
      value,
    );
    const links = await field.locator("a").count();
    assert.equal(links, key === "url" ? 1 : 0, `link in ${key}`);
  }

  const lines = (await exact(page)) ?? "";
  assert.equal(lines, a.content);
  const hash = page.locator("[data-hash]");
  assert.equal(
    await hash.textContent(),
    `${a.content_sha256.slice(0, 6)}…${a.content_sha256.slice(-4)}`,
  );
  assert.equal(await hash.getAttribute("title"), a.content_sha256);
  await waitVerified(page);
  assert.equal(await hashStatus(page), VERIFIED);
  await waitFor(
    () => button(page, "Approve and send").isEnabled(),
    "Approve enabled",
  );
});

test("ux:UX-inbox-outbox-07 a canonical that does not hash to content_sha256, or differs from what is shown, keeps Approve disabled", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const o = await openApproval(t);
  if (!o) return;
  const wrongHash = makeAction(
    id("7A"),
    o.now,
    {},
    {
      content_sha256: "ab".repeat(32),
    },
  );
  const otherCanonical = /** @type {string} */ (
    canonicalize({
      integration: "github",
      action: "pr.create",
      target: wrongHash.target,
      content: "Something other than what is shown.",
    })
  );
  const otherContent = makeAction(
    id("7B"),
    o.now,
    {},
    {
      canonical: otherCanonical,
      content_sha256: sha256Hex(Buffer.from(otherCanonical, "utf8")),
    },
  );
  o.actions.set(wrongHash.id, wrongHash);
  o.actions.set(otherContent.id, otherContent);
  const { page } = o.ux;

  for (const a of [wrongHash, otherContent]) {
    await openView(o.ux, a.id);
    await waitVerified(page);
    assert.equal(await hashStatus(page), VERIFY_FAILED, a.id);
    assert.equal(await button(page, "Approve and send").isDisabled(), true);
  }
  assert.equal(o.calls.approve.calls.length, 0);
});

test("ux:UX-inbox-outbox-08 content over 200,000 characters keeps Approve disabled until Load all", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const o = await openApproval(t);
  if (!o) return;
  const a = makeAction(id("08"), o.now, { content: "x".repeat(250000) });
  o.actions.set(a.id, a);
  const { page } = o.ux;
  await openView(o.ux, a.id);
  const loadAll = button(page, "Load all 250000 characters");
  await loadAll.waitFor({ timeout: 10000 });
  assert.equal(await button(page, "Approve and send").isDisabled(), true);
  await loadAll.click();
  await waitVerified(page);
  assert.equal(await hashStatus(page), VERIFIED);
  await waitFor(
    () => button(page, "Approve and send").isEnabled(),
    "Approve enabled",
  );
  const shown = (await exact(page)) ?? "";
  assert.equal(shown.length, 250000);
});

test("ux:UX-inbox-outbox-09 Approve and send carries the computed hash; a conflict reloads with a message", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const o = await openApproval(t);
  if (!o) return;
  const a = makeAction(id("9A"), o.now);
  const b = makeAction(id("9B"), o.now);
  o.actions.set(a.id, a);
  o.actions.set(b.id, b);
  const { page } = o.ux;

  await openView(o.ux, a.id);
  await waitVerified(page);
  await button(page, "Approve and send").click();
  await waitFor(() => o.calls.approve.calls.length === 1, "outbox.approve");
  assert.deepEqual(o.calls.approve.calls[0], {
    id: a.id,
    content_sha256: a.content_sha256,
  });
  // The next waiting item follows.
  await page.locator(`[data-approval="${b.id}"]`).waitFor({ timeout: 10000 });

  // The content changes on the server after the page has verified it.
  const changed = makeAction(b.id, o.now, { content: "A newer text." });
  o.behave.approve = () => {
    o.actions.set(b.id, changed);
    throw new CommandError("conflict", "The content changed", {
      current: changed.content_sha256,
    });
  };
  await waitVerified(page);
  await button(page, "Approve and send").click();
  await page
    .locator("[data-approval-message]")
    .getByText("The content changed after you opened it. Review it again.")
    .waitFor({ timeout: 10000 });
  await waitFor(async () => {
    const text = await page.locator("[data-rendered]").textContent();
    return text?.trim() === "A newer text.";
  }, "the reloaded content");
  assert.equal(o.calls.approve.calls.at(-1).content_sha256, b.content_sha256);
  await waitVerified(page);
  assert.equal(
    await page.locator("[data-hash]").getAttribute("title"),
    changed.content_sha256,
  );
});

test("ux:UX-inbox-outbox-10 Reject needs a note before outbox.reject is called", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const o = await openApproval(t);
  if (!o) return;
  const a = makeAction(id("10"), o.now);
  o.actions.set(a.id, a);
  const { page } = o.ux;
  await openView(o.ux, a.id);
  await button(page, "Reject…").click();
  const note = page.getByLabel("What should change?");
  await note.fill("   ");
  await button(page, "Send back").click();
  await page
    .getByText("Write a short note so the agent knows what to change.")
    .waitFor();
  assert.equal(o.calls.reject.calls.length, 0);
  await note.fill("Mention the Windows runner too.");
  await button(page, "Send back").click();
  await waitFor(() => o.calls.reject.calls.length === 1, "outbox.reject");
  assert.deepEqual(o.calls.reject.calls[0], {
    id: a.id,
    note: "Mention the Windows runner too.",
  });
  await page.getByText("Nothing is waiting for you").waitFor();
});

test("ux:UX-inbox-outbox-11 a failed action offers Retry only after the hash check passes, and no Edit", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const o = await openApproval(t);
  if (!o) return;
  const failed = {
    state: "failed",
    awaiting: null,
    error: { code: "rate_limited", reason: "Slow down" },
  };
  const bad = makeAction(id("1A"), o.now, failed, {
    content_sha256: "cd".repeat(32),
  });
  const good = makeAction(id("1B"), o.now, failed);
  o.actions.set(bad.id, bad);
  o.actions.set(good.id, good);
  const { page } = o.ux;

  await openView(o.ux, bad.id);
  await waitVerified(page);
  assert.equal(await hashStatus(page), VERIFY_FAILED);
  assert.equal(await button(page, "Retry").isDisabled(), true);
  assert.equal(await button(page, "Edit").count(), 0);

  await openView(o.ux, good.id);
  await waitVerified(page);
  assert.equal(await button(page, "Edit").count(), 0);
  await page
    .getByText(
      "Retry it as it is, or discard it and ask the agent for a new draft.",
    )
    .waitFor();
  await waitFor(() => button(page, "Retry").isEnabled(), "Retry enabled");
  await button(page, "Retry").click();
  await waitFor(() => o.calls.retry.calls.length === 1, "outbox.retry");
  assert.deepEqual(o.calls.retry.calls[0], {
    id: good.id,
    content_sha256: good.content_sha256,
  });
  assert.equal(o.calls.edit.calls.length, 0);
});

test("ux:UX-inbox-outbox-12 Edit and Save on a submitted action sends expect_rev, submits it again and shows the new content", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const o = await openApproval(t);
  if (!o) return;
  const a = makeAction(id("12"), o.now);
  o.actions.set(a.id, a);
  const { page } = o.ux;
  await openView(o.ux, a.id);
  await button(page, "Edit").click();
  await page
    .getByLabel("Text", { exact: true })
    .fill("Upgrades CI to Node 22.");
  await page.getByText("Change where it goes").click();
  await page.getByLabel("base", { exact: true }).fill("release");
  await button(page, "Save").click();
  await waitFor(() => o.calls.submit.calls.length === 1, "outbox.submit");
  assert.deepEqual(o.calls.edit.calls, [
    {
      id: a.id,
      target: {
        repo: "example-org/app",
        head: "feature/node22",
        base: "release",
      },
      content: "Upgrades CI to Node 22.",
      expect_rev: "3",
    },
  ]);
  await page
    .locator("[data-rendered]", { hasText: "Upgrades CI to Node 22." })
    .waitFor({ timeout: 10000 });
});

test("ux:UX-inbox-outbox-13 chat approval on is shown with the policy, and chat words are quoted with the warning", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const o = await openApproval(t, { outlet: { chat_approval: true } });
  if (!o) return;
  const open = makeAction(id("3A"), o.now, { chat_approval: true });
  const words = "yes, send it";
  const sent = makeAction(id("3B"), o.now, {
    chat_approval: true,
    state: "sent",
    awaiting: null,
    result: { url: "https://github.example/example-org/app/pull/9" },
  });
  sent.approval = {
    by: "user",
    via: "chat",
    at: sent.updated,
    content_sha256: sent.content_sha256,
    session: SESSION,
    words,
    note: null,
  };
  o.actions.set(open.id, open);
  o.actions.set(sent.id, sent);
  const { page } = o.ux;

  await openView(o.ux, open.id);
  await page
    .locator("[data-policy]")
    .getByText("the orchestrator may also approve it from your words in chat")
    .waitFor({ timeout: 10000 });

  await openView(o.ux, sent.id);
  const record = page.locator("[data-approval-record]");
  await record
    .getByText(
      `Approved via chat. Words relayed by session ${SESSION.slice(-8)}:`,
    )
    .waitFor({ timeout: 10000 });
  assert.equal(
    (await record.locator("blockquote").textContent())?.trim(),
    words,
  );
  await record
    .getByText(
      "These words were reported by an agent; Plexus did not see you type them.",
    )
    .waitFor();
});

test("ux:UX-inbox-outbox-14 each mode indicator of section 3.4 shows in the row and the view", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const o = await openApproval(t);
  if (!o) return;
  const now = o.now;
  const sentAuto = makeAction(id("4G"), now, {
    state: "sent",
    awaiting: null,
    policy: "auto",
  });
  sentAuto.approval = {
    by: "policy",
    via: "auto",
    at: sentAuto.updated,
    content_sha256: sentAuto.content_sha256,
    session: null,
    words: null,
    note: null,
  };
  /** @type {[any, string, string][]} action, text, tab */
  const cases = [
    [makeAction(id("4A"), now), "⚑ Needs you", "Open"],
    [
      makeAction(id("4E"), now, {
        state: "rejected",
        awaiting: null,
        rejection: { by: "user", at: new Date(now).toISOString(), note: "No" },
      }),
      "✕ Rejected by you: No",
      "Open",
    ],
    [
      makeAction(id("4F"), now, { state: "sending", awaiting: null }),
      "◌ Sending…",
      "Open",
    ],
    [
      makeAction(id("4H"), now, {
        state: "failed",
        awaiting: null,
        error: { code: "unavailable", reason: "outcome unknown" },
        preview: {
          target_label: "New pull request in example-org/app",
          lines: [],
          warnings: [],
          url: "https://github.example/example-org/app/pulls",
        },
      }),
      "✕ unavailable: outcome unknown",
      "Open",
    ],
    [sentAuto, "Sent without approval (auto)", "Sent"],
  ];
  for (const [a] of cases) o.actions.set(a.id, a);
  const { page, baseUrl } = o.ux;

  await page.goto(`${baseUrl}/#/outbox`);
  for (const [a, text, tab] of cases) {
    await page.getByRole("tab", { name: new RegExp(`^${tab}`) }).click();
    await page
      .locator(`[data-action-row="${a.id}"]`)
      .getByText(text, { exact: true })
      .waitFor({ timeout: 10000 });
  }

  // One that waits has its buttons instead.
  for (const [a, text] of cases.slice(1)) {
    await openView(o.ux, a.id);
    await page
      .locator("[data-indicator]")
      .getByText(text)
      .waitFor({ timeout: 10000 });
    if (a.state === "sending") {
      assert.equal(
        await page.locator(".pa-main [data-actions] button").count(),
        0,
      );
    }
  }

  await openView(o.ux, id("4H"));
  await page
    .locator("[data-indicator]")
    .getByRole("link", {
      name: "https://github.example/example-org/app/pulls",
    })
    .waitFor({ timeout: 10000 });
});

test("ux:UX-inbox-outbox-15 under an auto mode the buttons say that saving or submitting sends", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const o = await openApproval(t, { outlet: { mode: "auto" } });
  if (!o) return;
  const a = makeAction(id("15"), o.now, {
    state: "draft",
    policy: null,
    awaiting: null,
  });
  o.actions.set(a.id, a);
  const { page } = o.ux;
  await openView(o.ux, a.id);
  await button(page, "Submit and send").waitFor();
  await button(page, "Edit").click();
  assert.equal(o.calls.edit.calls.length, 0);
  await button(page, "Save and send").click();
  await waitFor(() => o.calls.submit.calls.length === 1, "outbox.submit");
  assert.equal(o.calls.edit.calls.length, 1);
  assert.equal(o.calls.edit.calls[0].expect_rev, "3");
  assert.deepEqual(o.calls.submit.calls[0], { id: a.id });
  await page.locator(".pa-status", { hasText: "Saved and sent." }).waitFor();
});

test("ux:UX-inbox-outbox-16 Review of a failed action on the Outbox list opens its record, and Back returns to the list", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const o = await openApproval(t);
  if (!o) return;
  const a = makeAction(id("P1"), o.now, {
    state: "failed",
    error: { code: "invalid", reason: "Refused" },
  });
  o.actions.set(a.id, a);
  const { page, baseUrl } = o.ux;
  await page.goto(`${baseUrl}/#/outbox`);
  await page
    .locator(`[data-action-row="${a.id}"]`)
    .getByRole("link", { name: "Review" })
    .click();
  await page.locator(`[data-approval="${a.id}"]`).waitFor({ timeout: 10000 });
  await page.locator("[data-indicator]", { hasText: "Refused" }).waitFor();
  await page.goBack();
  await page.locator(`[data-action-row="${a.id}"]`).waitFor();
});

test("ux:UX-inbox-outbox-17 an old #/action link opens the approval screen, and a draft can be discarded there", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const o = await openApproval(t);
  if (!o) return;
  const a = makeAction(id("P2"), o.now, { state: "draft", awaiting: null });
  o.actions.set(a.id, a);
  const { page } = o.ux;
  await page.goto(`${o.ux.baseUrl}/#/action/${a.id}`);
  await page.locator(`[data-approval="${a.id}"]`).waitFor({ timeout: 10000 });
  await button(page, "Discard…").click();
  await button(page, "Discard").click();
  await waitFor(() => o.calls.discard.calls.length === 1, "outbox.discard");
  assert.deepEqual(o.calls.discard.calls[0], { id: a.id });
  await page.locator(".pa-status", { hasText: "Discarded." }).waitFor();
});

test("ux:UX-inbox-outbox-18 content opens as wrapped Markdown, raw HTML and unsafe links stay text, and Exact shows the source", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const o = await openApproval(t);
  if (!o) return;
  const source =
    '# Title\n\nSome **bold** text and `code`.\n\n- one\n- two\n\n<img src=x onerror="window.__pwned=1">\n\n[bad](javascript:alert(1)) [ok](https://example.com/a)\n\n' +
    "w".repeat(400);
  const a = makeAction(id("P3"), o.now, { content: source });
  o.actions.set(a.id, a);
  const { page } = o.ux;
  await openView(o.ux, a.id);
  const rendered = page.locator("[data-rendered]");
  await rendered.waitFor({ timeout: 10000 });
  assert.equal(await rendered.locator("strong").count(), 2); // heading and bold
  assert.equal(await rendered.locator("li").count(), 2);
  assert.equal(await rendered.locator("code").first().textContent(), "code");
  assert.equal(await rendered.locator("img").count(), 0);
  assert.match((await rendered.textContent()) ?? "", /<img src=x/);
  const hrefs = await rendered
    .locator("a")
    .evaluateAll((els) => els.map((el) => el.getAttribute("href")));
  assert.deepEqual(hrefs, ["https://example.com/a"]);
  assert.equal(await page.evaluate(() => "__pwned" in window), false);
  assert.equal(
    await rendered.evaluate((el) => el.scrollWidth <= el.clientWidth),
    true,
    "long words wrap",
  );

  const lines = (await exact(page)) ?? "";
  assert.equal(lines, source);
  await waitVerified(page);
  assert.equal(await hashStatus(page), VERIFIED);
});

test("ux:UX-inbox-outbox-19 JSON content shows each string field as Markdown under its key", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const o = await openApproval(t);
  if (!o) return;
  const a = makeAction(id("P4"), o.now, {
    action: "review.submit",
    content: { body: "Looks **good**.", comments: [{ path: "a.js", line: 3 }] },
  });
  o.actions.set(a.id, a);
  const { page } = o.ux;
  await openView(o.ux, a.id);
  const rendered = page.locator("[data-rendered]");
  await rendered.waitFor({ timeout: 10000 });
  assert.equal(
    await rendered
      .locator("dt")
      .allTextContents()
      .then((x) => x.join(",")),
    "body,comments",
  );
  assert.equal(await rendered.locator("strong").textContent(), "good");
  assert.match(
    (await rendered.locator("pre").textContent()) ?? "",
    /"path": "a.js"/,
  );
});

test("ux:UX-inbox-outbox-20 a Jira comment shows the preview's action line, the linked issue and its text as Markdown; Exact shows the stored content", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const o = await openApproval(t);
  if (!o) return;
  const stored = JSON.stringify({
    type: "doc",
    version: 1,
    content: [
      {
        type: "heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: "Initiation" }],
      },
    ],
  });
  const a = makeAction(id("P5"), o.now, {
    integration: "jira",
    action: "comment.add",
    target: { key: "ABC-12" },
    content: stored,
    summary: "Initiation comment",
    preview: {
      title: "Comment on ABC-12",
      target_label: "ABC-12: Use Node 22 in CI",
      url: "https://tracker.example.com/browse/ABC-12",
      text: "## Initiation\n\n- Depth: **epic**\n- Stage: design\n\n[the spec](https://example.com/s)",
    },
  });
  o.actions.set(a.id, a);
  const { page } = o.ux;
  await openView(o.ux, a.id);
  assert.equal(
    await page.locator(".pa-body h1").textContent(),
    "Comment on ABC-12",
  );
  const issue = page.locator("[data-preview-label] a");
  assert.equal(await issue.textContent(), "ABC-12: Use Node 22 in CI");
  assert.equal(
    await issue.getAttribute("href"),
    "https://tracker.example.com/browse/ABC-12",
  );
  const rendered = page.locator("[data-rendered]");
  await rendered.waitFor({ timeout: 10000 });
  // The chat renderer draws a heading as a bold paragraph.
  assert.equal(
    await rendered.locator(".px-md > p > strong").first().textContent(),
    "Initiation",
  );
  assert.equal(await rendered.locator("li").count(), 2);
  assert.equal(
    await rendered.locator("a").getAttribute("href"),
    "https://example.com/s",
  );
  assert.doesNotMatch(
    (await rendered.textContent()) ?? "",
    /"type"/,
    "no JSON in the rendered text",
  );

  const lines = (await exact(page)) ?? "";
  assert.equal(lines, stored);
  await waitVerified(page);
  assert.equal(await hashStatus(page), VERIFIED);
});

test("ux:UX-inbox-outbox-22 a Jira card opens with the action in plain words: the linked issue and each field changed by name, before the policy and target", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const o = await openApproval(t);
  if (!o) return;
  const edit = makeAction(id("P6"), o.now, {
    integration: "jira",
    action: "issue.edit",
    target: { key: "ABC-12" },
    content: {
      labels: ["ci"],
      fields: { customfield_14038: { id: "10123" } },
    },
    summary: "Set the demand type",
    preview: {
      title: "Edit ABC-12: labels, Taxonomy of Demand",
      target_label: "ABC-12: Use Node 22 in CI",
      url: "https://tracker.example.com/browse/ABC-12",
      lines: ["Labels: ci", "Taxonomy of Demand: Feature work"],
    },
  });
  const comment = makeAction(id("P7"), o.now, {
    integration: "jira",
    action: "comment.add",
    target: { key: "ABC-12" },
    content: "## Plan\n\n- One\n- Two\n\n[the design](https://example.com/d)",
    summary: "Plan comment",
    preview: {
      title: "Comment on ABC-12",
      target_label: "ABC-12: Use Node 22 in CI",
      url: "https://tracker.example.com/browse/ABC-12",
      text: "## Plan\n\n- One\n- Two\n\n[the design](https://example.com/d)",
    },
  });
  o.actions.set(edit.id, edit);
  o.actions.set(comment.id, comment);
  const { page } = o.ux;

  await openView(o.ux, edit.id);
  const summary = page.locator("[data-approval]");
  await summary.waitFor({ timeout: 10000 });
  assert.equal(
    await page.locator(".pa-body h1").textContent(),
    "Edit ABC-12: labels, Taxonomy of Demand",
  );
  const issue = summary.locator("[data-preview-label] a");
  assert.equal(await issue.textContent(), "ABC-12: Use Node 22 in CI");
  assert.equal(
    await issue.getAttribute("href"),
    "https://tracker.example.com/browse/ABC-12",
  );
  assert.deepEqual(
    await summary.locator("[data-preview-lines] li").allTextContents(),
    ["Labels: ci", "Taxonomy of Demand: Feature work"],
  );
  /** The order of the summary, policy and target parts on the page. */
  const order = () =>
    page.evaluate(() => {
      const at = (/** @type {string} */ sel) => {
        const all = [...document.querySelectorAll("[data-approval] *")];
        const el = document.querySelector(sel);
        return el ? all.indexOf(el) : -1;
      };
      return [
        at("[data-preview-label]"),
        at("[data-policy]"),
        at("[data-target-field]"),
      ];
    });
  const [s1, p1, t1] = await order();
  assert.ok(s1 >= 0 && s1 < p1 && s1 < t1, `summary first: ${[s1, p1, t1]}`);

  await openView(o.ux, comment.id);
  const rendered = page.locator("[data-rendered]");
  await rendered.waitFor({ timeout: 10000 });
  assert.equal(
    await page.locator(".pa-body h1").textContent(),
    "Comment on ABC-12",
  );
  const [s2, p2] = await order();
  assert.ok(s2 >= 0 && s2 < p2, `summary first: ${[s2, p2]}`);
  assert.equal(
    await rendered.locator(".px-md > p > strong").first().textContent(),
    "Plan",
  );
  assert.deepEqual(await rendered.locator("li").allTextContents(), [
    "One",
    "Two",
  ]);
  assert.equal(
    await rendered.locator("a").getAttribute("href"),
    "https://example.com/d",
  );
});

test("ux:UX-inbox-outbox-23 a Confluence page.create shows the parent page linked, the page in plain words, and the page text with its heading, bold text, list and link", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const o = await openApproval(t);
  if (!o) return;
  // The preview comes from the plugin itself, replaying its fixtures.
  const pkg = fileURLToPath(
    new URL("../../../plugins/integration-confluence/", import.meta.url),
  );
  const params = {
    config: { base_url: "https://wiki.example.com", me: "me@example.com" },
    secrets: { tracker_token: "confluence-fake-token-5821" },
    test: {
      replay_dir: path.join(pkg, "test", "fixtures", "integration-confluence"),
    },
  };
  const ctx = /** @type {any} */ (createContext(params));
  const plugin = /** @type {any} */ (createConfluence());
  await plugin.init(params, ctx);
  const target = { space: "ENG", parent: "65601" };
  const content = {
    title: "Payments PRD",
    body: "# Payments PRD\n\n**Status:** draft, *for review*\n\n- Scope\n- Risks\n\nSee [the ERD](https://wiki.example.com/wiki/spaces/ENG/pages/65777).",
  };
  const { preview } = await plugin.actions.preview(
    { action: "page.create", target, content },
    ctx,
  );
  const a = makeAction(id("P8"), o.now, {
    integration: "confluence",
    action: "page.create",
    target,
    content,
    summary: "Publish the PRD",
    preview,
  });
  o.actions.set(a.id, a);
  const { page } = o.ux;
  await openView(o.ux, a.id);
  const summary = page.locator("[data-approval]");
  await summary.waitFor({ timeout: 10000 });
  assert.equal(
    await page.locator(".pa-body h1").textContent(),
    "Create a page in ENG: Payments PRD",
  );
  const parent = summary.locator("[data-preview-label] a");
  assert.equal(await parent.textContent(), "Design docs");
  assert.equal(
    await parent.getAttribute("href"),
    "https://wiki.example.com/wiki/spaces/ENG/pages/65601/Design+docs",
  );
  assert.deepEqual(
    await summary.locator("[data-preview-lines] li").allTextContents(),
    [
      "Action: create a new page",
      "Space: Engineering (ENG)",
      "Parent page: Design docs",
      "Title: Payments PRD",
      "Body: 8 lines, shown as the text",
    ],
  );
  const rendered = page.locator("[data-rendered]");
  await rendered.waitFor({ timeout: 10000 });
  // The chat renderer draws a heading as a bold paragraph.
  assert.deepEqual(
    await rendered.locator(".px-md > p > strong").allTextContents(),
    ["Payments PRD", "Status:"],
  );
  assert.equal(await rendered.locator("em").textContent(), "for review");
  assert.deepEqual(await rendered.locator("li").allTextContents(), [
    "Scope",
    "Risks",
  ]);
  const link = rendered.locator("a");
  assert.equal(await link.textContent(), "the ERD");
  assert.equal(
    await link.getAttribute("href"),
    "https://wiki.example.com/wiki/spaces/ENG/pages/65777",
  );
});
