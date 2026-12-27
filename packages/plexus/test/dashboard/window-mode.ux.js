// FU-30: the window mode of the approval view and the proposal view
// (`?window=1` in the hash, ux/tray.md sections 4 and 5), run by
// `npm run test:ux` through the DB-0 harness. The commands are test
// handlers. A page cannot close itself in a test browser, so `window.close`
// is replaced by a counter.

import assert from "node:assert/strict";
import test from "node:test";
import { canonicalize, sha256Hex } from "../../src/core/jcs/index.js";
import { CommandError } from "../../src/core/registry/errors.js";
import { waitFor } from "../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "./harness/index.js";

const OPTS = { timeout: UX_TIMEOUT_MS };
const ACTION_ID = "01JQ9D00000000000000000001";
const PROPOSAL_ID = "01JQ9D00000000000000000002";
const LONG = 200001;

/** @param {Record<string, any>} [over] */
function makeAction(over = {}) {
  const a = {
    id: ACTION_ID,
    job: "node22",
    integration: "github",
    action: "pr.create",
    target: { repo: "example-org/app", head: "feature/node22", base: "main" },
    content: "Upgrades the build and CI images to Node 22.",
    summary: "Open the PR for the Node 22 upgrade",
    state: "submitted",
    policy: "ask",
    chat_approval: false,
    preview: null,
    awaiting: "user",
    approval: null,
    rejection: null,
    result: null,
    error: null,
    drafted_by: { credential: "agent", session: "01JQ8M00000000000000000S01" },
    created: "2027-03-03T10:00:00.000Z",
    updated: "2027-03-03T10:00:00.000Z",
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
  };
}

/** @param {Record<string, any>} [over] */
function makeProposal(over = {}) {
  return {
    id: PROPOSAL_ID,
    job: "node22",
    run: "3",
    name: "github-auto",
    state: "proposed",
    reason: "Set github to auto",
    tier: "custom",
    files: [
      {
        path: "custom/skills/x/SKILL.md",
        change: "add",
        sha256: "2".repeat(64),
        base_sha256: null,
        diff: "+++ b/custom/skills/x/SKILL.md\n@@ -0,0 +1 @@\n+name: x\n",
      },
    ],
    sha256: "d".repeat(64),
    proposed_by: { credential: "agent", session: "01JQ8M0000000000000000000S" },
    decision: null,
    commit: null,
    created: "2027-03-03T10:00:00.000Z",
    updated: "2027-03-03T10:00:00.000Z",
    ...over,
  };
}

/**
 * A page over one action and one proposal that the tests change.
 * @param {import("node:test").TestContext} t
 */
async function openWindows(t) {
  const state = {
    action: makeAction(),
    proposal: makeProposal(),
    /** @type {string[]} */
    approved: [],
    /** @type {any[]} */
    applied: [],
    /** @type {any[]} */
    rejected: [],
    /** @type {Error | null} */
    approveError: null,
    /** @type {Error | null} */
    applyError: null,
  };
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "outbox.show": async () => state.action,
        "outbox.list": async () => ({ items: [], next_cursor: null }),
        "policy.show": async () => ({ outlets: [] }),
        "outbox.catalog": async () => ({ actions: [] }),
        "event.list": async () => ({ items: [], next_cursor: null }),
        "outbox.approve": async (/** @type {any} */ input) => {
          if (state.approveError) throw state.approveError;
          state.approved.push(input.content_sha256);
          state.action = { ...state.action, state: "sent" };
          return state.action;
        },
        "outbox.reject": async (/** @type {any} */ input) => {
          state.rejected.push(input);
          state.action = { ...state.action, state: "rejected" };
          return state.action;
        },
        "config.listProposals": async () => ({
          items: [structuredClone(state.proposal)],
          next_cursor: null,
        }),
        "config.applyProposal": async (/** @type {any} */ input) => {
          if (state.applyError) throw state.applyError;
          state.applied.push(input);
          state.proposal = { ...state.proposal, state: "applied" };
          return state.proposal;
        },
        "config.rejectProposal": async (/** @type {any} */ input) => {
          state.rejected.push(input);
          state.proposal = { ...state.proposal, state: "rejected" };
          return state.proposal;
        },
      },
    },
  });
  if (!ux) return null;
  await ux.page.addInitScript(() => {
    /** @type {any} */ (window).__closed = 0;
    window.close = () => {
      /** @type {any} */ (window).__closed += 1;
    };
  });
  const { page } = ux;
  return {
    ...ux,
    state,
    closed: () => page.evaluate(() => /** @type {any} */ (window).__closed),
    /** @param {string} hash */
    async open(hash) {
      await page.goto(`${ux.baseUrl}/#${hash}`);
      await page.reload();
    },
    /** Refetches the open view as a change frame would. */
    refetch: () =>
      page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      ),
  };
}

/** @param {import("@playwright/test").Page} page @param {string} name */
const button = (page, name) => page.getByRole("button", { name, exact: true });

/** @param {import("@playwright/test").Page} page */
async function verified(page) {
  await page.locator("[data-approval]").waitFor({ timeout: 10000 });
  await waitFor(
    async () =>
      (await page.locator("[data-hash-status]").textContent()) ===
      "matches the content shown",
    "the hash check",
  );
}

test(
  "plan:FU-30-1 in window mode the approval view has Open in dashboard, no Edit, and Approve closes the window; the dashboard has Edit",
  OPTS,
  async (t) => {
    const o = await openWindows(t);
    if (!o) return;
    const { page } = o;
    o.state.action = makeAction({ state: "draft", policy: null });
    await o.open(`/approvals/action:${ACTION_ID}`);
    await page.locator("[data-approval]").waitFor();
    assert.equal(await button(page, "Edit").count(), 1);
    assert.equal(await button(page, "Open in dashboard").count(), 0);

    o.state.action = makeAction();
    await o.open(`/approvals/action:${ACTION_ID}?window=1`);
    await verified(page);
    assert.equal(await button(page, "Open in dashboard").count(), 1);
    assert.equal(await button(page, "Edit").count(), 0);
    assert.equal(await button(page, "Discard").count(), 0);
    await button(page, "Approve and send").click();
    await waitFor(async () => (await o.closed()) === 1, "the window closing");
    assert.equal(o.state.approved.length, 1);
  },
);

test(
  "plan:FU-30-2 Reject in window mode closes the window",
  OPTS,
  async (t) => {
    const o = await openWindows(t);
    if (!o) return;
    const { page } = o;
    await o.open(`/approvals/action:${ACTION_ID}?window=1`);
    await verified(page);
    await button(page, "Reject…").click();
    await page.getByLabel("What should change?").fill("No");
    await button(page, "Send back").click();
    await waitFor(async () => (await o.closed()) === 1, "the window closing");
    assert.equal(o.state.rejected.length, 1);
  },
);

test(
  "plan:FU-30-3 an action that leaves submitted shows Changed elsewhere with Open in dashboard and no Approve; the window stays open",
  OPTS,
  async (t) => {
    const o = await openWindows(t);
    if (!o) return;
    const { page } = o;
    await o.open(`/approvals/action:${ACTION_ID}?window=1`);
    await verified(page);
    o.state.action = makeAction({ state: "sent", rev: "4" });
    await o.refetch();
    await page.getByText("Changed elsewhere.").waitFor();
    assert.equal(await button(page, "Approve and send").count(), 0);
    assert.equal(await button(page, "Reject…").count(), 0);
    assert.equal(await button(page, "Open in dashboard").count(), 1);
    assert.equal(await o.closed(), 0);
  },
);

test(
  "plan:FU-30-4 content over 200,000 characters shows 'This action is too long to review here.' with Open in dashboard only",
  OPTS,
  async (t) => {
    const o = await openWindows(t);
    if (!o) return;
    const { page } = o;
    o.state.action = makeAction({ content: "x".repeat(LONG) });
    await o.open(`/approvals/action:${ACTION_ID}?window=1`);
    await page.getByText("This action is too long to review here.").waitFor();
    assert.equal(await button(page, "Open in dashboard").count(), 1);
    assert.equal(await button(page, "Approve and send").count(), 0);
    assert.equal(await button(page, "Reject…").count(), 0);
    assert.equal(await page.locator("[data-exact]").count(), 0);
  },
);

test(
  "plan:FU-30-5 a conflict on Approve reloads the window view with a message and keeps it open",
  OPTS,
  async (t) => {
    const o = await openWindows(t);
    if (!o) return;
    const { page } = o;
    await o.open(`/approvals/action:${ACTION_ID}?window=1`);
    await verified(page);
    const changed = makeAction({ content: "A newer text." });
    o.state.approveError = new CommandError("conflict", "The content changed", {
      current: changed.content_sha256,
    });
    o.state.action = changed;
    await button(page, "Approve and send").click();
    await page.getByText("The content changed after you opened it.").waitFor();
    await page.locator("[data-exact]", { hasText: "A newer text." }).waitFor({
      state: "attached",
    });
    assert.equal(await o.closed(), 0);
  },
);

test(
  "plan:FU-30-6 Open in dashboard opens the same route without window mode",
  OPTS,
  async (t) => {
    const o = await openWindows(t);
    if (!o) return;
    const { page } = o;
    await o.open(`/approvals/action:${ACTION_ID}?window=1`);
    await verified(page);
    const popup = page.waitForEvent("popup");
    await button(page, "Open in dashboard").click();
    const url = (await popup).url();
    assert.equal(url, `${o.baseUrl}/#/approvals/action:${ACTION_ID}`);
  },
);

test(
  "plan:FU-30-7 in window mode approving closes the window, and an applied or conflicting proposal keeps it open with Open in dashboard",
  OPTS,
  async (t) => {
    const o = await openWindows(t);
    if (!o) return;
    const { page } = o;
    await o.open(`/approvals/proposal:${PROPOSAL_ID}`);
    await button(page, "Approve this change").waitFor();
    assert.equal(await button(page, "Open in dashboard").count(), 0);

    o.state.applyError = new CommandError("conflict", "Changed", {
      current: "e".repeat(64),
    });
    await o.open(`/approvals/proposal:${PROPOSAL_ID}?window=1`);
    await button(page, "Open in dashboard").waitFor();
    await button(page, "Approve this change").click();
    await page
      .getByText("The proposal changed after you opened it. Review it again.")
      .waitFor();
    assert.equal(await o.closed(), 0);

    o.state.applyError = null;
    await button(page, "Approve this change").click();
    await waitFor(async () => (await o.closed()) === 1, "the window closing");
    assert.equal(o.state.applied.length, 1);
  },
);

test(
  "plan:FU-30-8 Reject on a proposal in window mode closes the window; a proposal decided elsewhere shows its state with Open in dashboard",
  OPTS,
  async (t) => {
    const o = await openWindows(t);
    if (!o) return;
    const { page } = o;
    await o.open(`/approvals/proposal:${PROPOSAL_ID}?window=1`);
    await button(page, "Reject…").click();
    await page.getByLabel("What should change?").fill("No");
    await button(page, "Send back").click();
    await waitFor(async () => (await o.closed()) === 1, "the window closing");

    o.state.proposal = makeProposal({
      state: "applied",
      decision: {
        by: "user",
        via: "dashboard",
        at: "2027-03-03T11:00:00.000Z",
        note: null,
      },
    });
    await o.refetch();
    // Approve is already gone after "Send back", so wait for the new state.
    await button(page, "Open in dashboard").waitFor();
    assert.equal(await button(page, "Approve this change").count(), 0);
  },
);

test(
  "plan:FU-30-9 a proposal over 200,000 characters of diff shows 'This proposal is too long to review here.' with Open in dashboard only",
  OPTS,
  async (t) => {
    const o = await openWindows(t);
    if (!o) return;
    const { page } = o;
    const [file] = o.state.proposal.files;
    o.state.proposal = makeProposal({
      files: [{ ...file, diff: `+${"x".repeat(LONG)}\n` }],
    });
    await o.open(`/approvals/proposal:${PROPOSAL_ID}?window=1`);
    await page.getByText("This proposal is too long to review here.").waitFor();
    assert.equal(await button(page, "Open in dashboard").count(), 1);
    assert.equal(await button(page, "Approve this change").count(), 0);
  },
);
