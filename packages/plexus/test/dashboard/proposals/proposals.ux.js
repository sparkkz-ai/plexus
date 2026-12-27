// Config proposals: acceptance scenarios UX-proposals-01 to 11
// (ux/proposals.md section 5, plan DB-9), run by `npm run test:ux` through
// the DB-0 harness. The config commands are test handlers over a list of
// proposals in memory.

import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "../../../src/core/registry/errors.js";
import { waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

const SESSION = "01JQ8M0000000000000000000S";
const COMMIT = "4f2a9c1e0b7d6a5c4f3e2d1c0b9a8f7e6d5c4b3a";
const AUTO_TEXT =
  "Agents will add or change skills, role fragments, overlays, job types and ordinary settings without asking you. Send policy, plugins, packages, retention and dashboard colours always need your approval. Each change is a commit in the config folder that you can review and revert.";
const EMPTY =
  "No config proposals waiting. Agents propose changes to your configuration here.";
const YAML_NOTE =
  "Send policy, plugins, packages, approval or retention settings.";

const SKILL_FILE = {
  path: "custom/skills/release-notes/SKILL.md",
  change: "add",
  sha256: "1".repeat(64),
  base_sha256: null,
  diff: [
    "--- /dev/null",
    "+++ b/custom/skills/release-notes/SKILL.md",
    "@@ -0,0 +1,3 @@",
    "+---",
    "+name: release-notes",
    "+<b>bold</b> <script>window.pxInjected = 1</script>",
    "",
  ].join("\n"),
};

const YAML_FILE = {
  path: "plexus.yaml",
  change: "modify",
  sha256: "2".repeat(64),
  base_sha256: "3".repeat(64),
  diff: [
    "--- a/plexus.yaml",
    "+++ b/plexus.yaml",
    "@@ -12,3 +12,3 @@",
    " send_policy:",
    "   github:",
    "-    mode: ask",
    "+    mode: auto",
    "",
  ].join("\n"),
};

/**
 * A proposal as `config.listProposals` returns it.
 * @param {string} id Last character of the ULID.
 * @param {Record<string, any>} fields
 * @returns {any}
 */
function proposal(id, fields = {}) {
  return {
    id: `01JQ9D000000000000000000${id.padStart(2, "0")}`,
    job: "node22",
    run: "3",
    name: `proposal-${id.toLowerCase()}`,
    state: "proposed",
    reason: `Reason ${id}`,
    tier: "custom",
    files: [SKILL_FILE],
    sha256: id.toLowerCase().repeat(64),
    proposed_by: { credential: "agent", session: SESSION },
    decision: null,
    commit: null,
    created: "2027-03-03T10:00:00.000Z",
    updated: "2027-03-03T10:00:00.000Z",
    ...fields,
  };
}

/** Proposals in each state. */
function fixtures() {
  return {
    skill: proposal("B", {
      name: "release-notes-skill",
      reason: "Add a release-notes skill",
      created: "2027-03-03T10:05:00.000Z",
    }),
    old: proposal("C", {
      name: "old-fragment",
      reason: "Change the review fragment",
      created: "2027-03-03T09:00:00.000Z",
    }),
    prot: proposal("D", {
      name: "github-auto",
      reason: "Set github to auto",
      tier: "protected",
      files: [SKILL_FILE, YAML_FILE],
      created: "2027-03-03T10:10:00.000Z",
    }),
    auto: proposal("E", {
      name: "review-tone",
      reason: "Change the review tone fragment",
      state: "applied",
      decision: {
        by: "policy",
        via: "auto",
        at: "2027-03-03T10:20:00.000Z",
        note: null,
      },
      commit: COMMIT,
      created: "2027-03-03T10:20:00.000Z",
    }),
    rejected: proposal("F", {
      name: "too-long",
      reason: "Lengthen the profile",
      state: "rejected",
      decision: {
        by: "user",
        via: "dashboard",
        at: "2027-03-03T10:30:00.000Z",
        note: "Keep it short",
      },
      created: "2027-03-03T10:25:00.000Z",
    }),
  };
}

/**
 * Fake config commands over the fixtures; `calls` collects write arguments
 * by command name.
 * @param {{ applyError?: CommandError }} [options]
 */
function proposalServer(options = {}) {
  const f = fixtures();
  /** @type {any[]} */
  const items = Object.values(f);
  /** @type {Record<string, any[]>} */
  const calls = {
    "config.applyProposal": [],
    "config.rejectProposal": [],
    "config.set": [],
  };
  let custom = "ask";
  /** @param {string} id */
  const find = (id) => {
    const p = items.find((x) => x.id === id);
    if (!p) throw new CommandError("not_found", "No such proposal");
    return p;
  };
  const handlers = {
    "config.listProposals": async (/** @type {any} */ args) => {
      const states = args.state ?? ["proposed"];
      return {
        items: items
          .filter((p) => states.includes(p.state))
          .filter((p) => args.id === undefined || p.id === args.id)
          .sort((a, b) => Date.parse(b.created) - Date.parse(a.created))
          .map((p) => structuredClone(p)),
        next_cursor: null,
      };
    },
    "config.applyProposal": async (/** @type {any} */ args) => {
      calls["config.applyProposal"].push(args);
      if (options.applyError) throw options.applyError;
      const p = find(args.id);
      p.state = "applied";
      p.commit = COMMIT;
      p.decision = {
        by: "user",
        via: "dashboard",
        at: "2027-03-03T11:00:00.000Z",
        note: null,
      };
      return structuredClone(p);
    },
    "config.rejectProposal": async (/** @type {any} */ args) => {
      calls["config.rejectProposal"].push(args);
      const p = find(args.id);
      p.state = "rejected";
      p.decision = {
        by: "user",
        via: "dashboard",
        at: "2027-03-03T11:00:00.000Z",
        note: args.note,
      };
      return structuredClone(p);
    },
    "config.show": async () => ({
      values: { "proposals.custom": { value: custom, layer: "plexus.yaml" } },
    }),
    "config.set": async (/** @type {any} */ args) => {
      calls["config.set"].push(args);
      custom = args.value;
      return { key: args.key, value: args.value, layer: "plexus.yaml" };
    },
    "event.list": async () => ({
      items: [
        {
          id: "01JQ9E0000000000000000000A",
          rev: 5,
          ts: "2027-03-03T10:10:00.000Z",
          type: "proposal.state",
          actor: { credential: "agent", session: SESSION },
          job: "node22",
          run: "3",
          session: SESSION,
          data: {
            proposal_id: f.prot.id,
            name: f.prot.name,
            from: null,
            to: "proposed",
            tier: "protected",
            reason: f.prot.reason,
          },
        },
      ],
      next_cursor: null,
    }),
  };
  return { f, items, calls, handlers };
}

/**
 * @param {import("node:test").TestContext} t
 * @param {ReturnType<typeof proposalServer>} fake
 * @param {Record<string, any>} [extra] More handlers.
 */
async function open(t, fake, extra = {}) {
  return openPairedPage(t, {
    server: { handlers: { ...fake.handlers, ...extra } },
  });
}

/** A modal opened over the proposal popup (the popup is a dialog too). */
const MODAL = '.px-dialog[role="dialog"]:not([data-testid="popup"])';

/** @param {import("@playwright/test").Locator} el */
async function text(el) {
  return (await el.textContent()) ?? "";
}

test("ux:UX-proposals-01 the Proposed tab lists proposed ones oldest first with text tier badges; the empty tab shows its text", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = proposalServer();
  const ux = await open(t, fake);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/proposals`);
  const rows = page.locator("[data-proposal-row]");
  await rows.first().waitFor();
  assert.deepEqual(
    await rows.evaluateAll((els) =>
      els.map((e) => e.getAttribute("data-proposal-row")),
    ),
    [fake.f.old.id, fake.f.skill.id, fake.f.prot.id],
  );
  const prot = page.locator(`[data-proposal-row="${fake.f.prot.id}"]`);
  assert.match(await text(prot), /PROTECTED/);
  assert.match(await text(prot), /Set github to auto/);
  assert.match(await text(prot), /2 files/);
  assert.match(
    await text(page.locator(`[data-proposal-row="${fake.f.skill.id}"]`)),
    /CUSTOM/,
  );
  await prot.getByRole("link", { name: "Review" }).waitFor();

  for (const p of fake.items) if (p.state === "proposed") p.state = "rejected";
  await page.getByRole("tab", { name: "Applied" }).click();
  await page.getByRole("tab", { name: /^Proposed/ }).click();
  await page.getByText(EMPTY).waitFor();
});

test("ux:UX-proposals-02 choosing auto in the proposals.custom select confirms before config.set", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = proposalServer();
  const ux = await open(t, fake);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/proposals`);
  const select = page.getByLabel("Custom proposals");
  await page.locator("[data-proposal-row]").first().waitFor();
  assert.equal(await select.inputValue(), "ask");
  await select.selectOption("auto");
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  assert.ok((await text(dialog)).includes(AUTO_TEXT));
  assert.equal(fake.calls["config.set"].length, 0);
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await waitFor(() => fake.calls["config.set"].length === 1, "config.set");
  assert.deepEqual(fake.calls["config.set"][0], {
    key: "proposals.custom",
    value: "auto",
  });
  // The notice while auto.
  await page.locator(".px-warn-text", { hasText: AUTO_TEXT }).waitFor();
});

test("ux:UX-proposals-03 plexus.yaml is the first file block, marked protected with its text; diffs are text with + and - markers", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = proposalServer();
  const ux = await open(t, fake);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/proposal/${fake.f.prot.id}`);
  const view = page.locator(`[data-proposal="${fake.f.prot.id}"]`);
  const blocks = view.locator("[data-file]");
  await blocks.first().waitFor();
  // The view opens on Rendered (UX-proposals-12); the diffs are under Changes.
  await view.getByRole("tab", { name: "Changes" }).click();
  await view.locator("[data-diff-line]").first().waitFor();
  assert.deepEqual(
    await blocks.evaluateAll((els) =>
      els.map((e) => e.getAttribute("data-file")),
    ),
    ["plexus.yaml", SKILL_FILE.path],
  );
  const yaml = blocks.first();
  assert.match(await text(yaml), /modify · protected/);
  assert.ok((await text(yaml)).includes(YAML_NOTE));
  const lines = await yaml
    .locator("[data-diff-line]")
    .evaluateAll((els) => els.map((e) => e.textContent));
  assert.ok(
    lines.some((l) => /14\s*-\s*mode: ask/.test(l ?? "")),
    String(lines),
  );
  assert.ok(
    lines.some((l) => /14\s*\+\s*mode: auto/.test(l ?? "")),
    String(lines),
  );

  // A diff line is text, never markup.
  const skill = blocks.nth(1);
  assert.match(await text(skill), /add/);
  assert.ok((await text(skill)).includes("<b>bold</b>"));
  assert.equal(await skill.locator("b, script").count(), 0);
  assert.equal(
    await page.evaluate(() => /** @type {any} */ (window).pxInjected),
    undefined,
  );

  assert.match(await text(view), /Always needs your approval/);
  assert.match(await text(view), /proposed by session/);
});

test("ux:UX-proposals-04 Apply on a custom proposal sends the fetched sha256; on a protected one a confirm lists the protected files first", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = proposalServer();
  const ux = await open(t, fake);
  if (!ux) return;
  const { page, baseUrl } = ux;
  const calls = fake.calls["config.applyProposal"];

  await page.goto(`${baseUrl}/#/proposal/${fake.f.skill.id}`);
  const view = page.locator(`[data-proposal="${fake.f.skill.id}"]`);
  await view.getByRole("button", { name: "Apply" }).click();
  await waitFor(() => calls.length === 1, "config.applyProposal");
  assert.deepEqual(calls[0], {
    id: fake.f.skill.id,
    confirm: fake.f.skill.sha256,
  });
  // A decision closes the popup and returns to the Board behind it.
  await page
    .getByTestId("popup")
    .waitFor({ state: "detached", timeout: 10000 });
  assert.equal(await page.evaluate(() => location.hash), "#/board");

  await page.goto(`${baseUrl}/#/proposal/${fake.f.prot.id}`);
  const prot = page.locator(`[data-proposal="${fake.f.prot.id}"]`);
  await prot.getByRole("button", { name: "Apply" }).click();
  const dialog = page.locator(MODAL);
  await dialog.waitFor();
  const body = await text(dialog);
  assert.ok(body.includes("plexus.yaml"), body);
  assert.ok(body.includes(YAML_NOTE), body);
  assert.equal(calls.length, 1, "nothing is sent before the confirm");
  await dialog.getByRole("button", { name: "Apply" }).click();
  await waitFor(() => calls.length === 2, "second config.applyProposal");
  assert.deepEqual(calls[1], {
    id: fake.f.prot.id,
    confirm: fake.f.prot.sha256,
  });
});

test("ux:UX-proposals-05 a conflict with details.paths names the paths, says the agent must propose again, and Reject stays available", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = proposalServer({
    applyError: new CommandError("conflict", "Files changed", {
      paths: [SKILL_FILE.path],
    }),
  });
  const ux = await open(t, fake);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/proposal/${fake.f.skill.id}`);
  const view = page.locator(`[data-proposal="${fake.f.skill.id}"]`);
  await view.getByRole("button", { name: "Apply" }).click();
  await view
    .getByText(
      `These files changed since the proposal: ${SKILL_FILE.path}. The agent must propose again.`,
    )
    .waitFor();
  const reject = view.getByRole("button", { name: "Reject…" });
  assert.equal(await reject.isEnabled(), true);
});

test("ux:UX-proposals-06 Reject needs a note before config.rejectProposal", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = proposalServer();
  const ux = await open(t, fake);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/proposal/${fake.f.prot.id}`);
  const view = page.locator(`[data-proposal="${fake.f.prot.id}"]`);
  await view.getByRole("button", { name: "Reject…" }).click();
  const dialog = page.locator(MODAL);
  await dialog.waitFor();
  const send = dialog.getByRole("button", { name: "Reject", exact: true });
  assert.equal(await send.isDisabled(), true);
  assert.equal(fake.calls["config.rejectProposal"].length, 0);
  await dialog
    .getByLabel("Tell the proposing session why")
    .fill("Keep github on ask");
  await send.click();
  await waitFor(
    () => fake.calls["config.rejectProposal"].length === 1,
    "config.rejectProposal",
  );
  assert.deepEqual(fake.calls["config.rejectProposal"][0], {
    id: fake.f.prot.id,
    note: "Keep github on ask",
  });
  await page
    .getByTestId("popup")
    .waitFor({ state: "detached", timeout: 10000 });
});

test("ux:UX-proposals-07 a proposal applied by policy is only in the Applied tab with AUTO and its commit; the view offers git show and git revert to copy", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = proposalServer();
  const ux = await open(t, fake);
  if (!ux) return;
  const { page, baseUrl } = ux;
  const autoRow = page.locator(`[data-proposal-row="${fake.f.auto.id}"]`);
  await page.goto(`${baseUrl}/#/settings/proposals`);
  await page.locator("[data-proposal-row]").first().waitFor();
  assert.equal(await autoRow.count(), 0);

  await page.getByRole("tab", { name: "Rejected" }).click();
  await page.locator(`[data-proposal-row="${fake.f.rejected.id}"]`).waitFor();
  assert.equal(await autoRow.count(), 0);

  await page.getByRole("tab", { name: "Applied" }).click();
  await autoRow.waitFor();
  assert.match(await text(autoRow), /AUTO/);
  assert.match(await text(autoRow), new RegExp(COMMIT.slice(0, 7)));
  await autoRow.getByRole("link", { name: "View" }).click();

  const view = page.locator(`[data-proposal="${fake.f.auto.id}"]`);
  await view.getByText(`git show ${COMMIT}`).waitFor();
  await view.getByText(`git revert ${COMMIT}`).waitFor();
  assert.equal(
    (await view.getByRole("button", { name: "Copy" }).count()) >= 2,
    true,
  );
  assert.equal(await view.getByRole("button", { name: "Apply" }).count(), 0);
  assert.equal(await view.getByRole("button", { name: "Reject…" }).count(), 0);
  assert.match(
    await text(view),
    /Applied by policy: custom proposals are set to auto/,
  );
});

test("ux:UX-proposals-08 offline disables Apply and Reject; no key applies or rejects", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = proposalServer();
  const ux = await open(t, fake);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/proposal/${fake.f.skill.id}`);
  const view = page.locator(`[data-proposal="${fake.f.skill.id}"]`);
  const apply = view.getByRole("button", { name: "Apply" });
  const reject = view.getByRole("button", { name: "Reject…" });
  await apply.waitFor();

  await view.getByRole("heading", { level: 1 }).click();
  for (const key of ["a", "A", "r", "R", "y", "Enter", "Control+Enter"]) {
    await page.keyboard.press(key);
  }
  assert.equal(fake.calls["config.applyProposal"].length, 0);
  assert.equal(fake.calls["config.rejectProposal"].length, 0);
  assert.equal(await page.locator(MODAL).count(), 0);

  await page.route("**/api/events", (route) =>
    route.abort("connectionrefused"),
  );
  await page.route("**/health", (route) => route.abort("connectionrefused"));
  await page.reload();
  await apply.waitFor();
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(now + 1000);
  await page.clock.runFor(31000);
  await page.locator("html[data-px-offline]").waitFor({ state: "attached" });
  assert.equal(await apply.isDisabled(), true);
  assert.equal(await reject.isDisabled(), true);
});

test("ux:UX-proposals-09 with a contributed renderer for an action kind the proposal view is drawn by the core", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = proposalServer();
  const ux = await open(t, fake, {
    "board.show": async () => ({
      rev: 1,
      columns: [{ id: "todo", title: "To do", kind: "status", cards: [] }],
      needs_you: [],
      backup: { last: null, warn: false },
      storage: { total: 0, warn: false },
      contributions: [
        {
          type: "cardRenderer",
          kind: "action:github",
          module: "ui/action.js",
          package: "team-pack",
          url: "/ext/team-pack/ui/action.js",
        },
      ],
    }),
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.route(`${baseUrl}/ext/**`, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: [
        'export const tile = (model, ui) => ui.h("span", { class: "pkg-tile" }, "PKG");',
        'export const popup = (model, ui) => ui.h("span", { class: "pkg-popup" }, "PKG");',
      ].join("\n"),
    }),
  );
  await page.goto("about:blank");
  await page.goto(`${baseUrl}/#/proposal/${fake.f.prot.id}`);
  const view = page.locator(`[data-proposal="${fake.f.prot.id}"]`);
  await view.locator("[data-file]").first().waitFor();
  await view.getByRole("button", { name: "Apply" }).waitFor();
  assert.equal(await page.locator(".pkg-tile, .pkg-popup").count(), 0);
});

test("plan:DB-9-1 a config.applyProposal command link previews the proposal and fills confirm with its sha256", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = proposalServer();
  const ux = await open(t, fake);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/cmd/config.applyProposal?id=${fake.f.prot.id}`);
  await page.locator("[data-file='plexus.yaml']").waitFor();
  const confirm = page.locator("#px-cmd-confirm");
  await waitFor(
    async () => (await confirm.inputValue()) === fake.f.prot.sha256,
    "confirm filled",
  );
  assert.equal(fake.calls["config.applyProposal"].length, 0);
  await page.getByRole("button", { name: "Run" }).click();
  await waitFor(
    () => fake.calls["config.applyProposal"].length === 1,
    "config.applyProposal",
  );
  assert.deepEqual(fake.calls["config.applyProposal"][0], {
    id: fake.f.prot.id,
    confirm: fake.f.prot.sha256,
  });
});

test("plan:DB-9-2 an unknown proposal shows Not found with a link to the list", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = proposalServer();
  const ux = await open(t, fake);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/proposal/01JQ9D00000000000000000099`);
  await page.getByText("Not found").waitFor();
  await page.locator('a[href="#/settings/proposals"]').first().waitFor();
});

test("ux:UX-proposals-10 a proposal opens as a popup over the list it was opened from, and closing returns to the list", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = proposalServer();
  const ux = await open(t, fake);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/proposals`);
  // One that waits is decided on the approval screen instead.
  await page
    .locator(`a[href="#/approvals/proposal:${fake.f.prot.id}"]`)
    .first()
    .waitFor();
  await page.getByRole("tab", { name: "Applied" }).click();
  const row = page.locator(`a[href="#/proposal/${fake.f.auto.id}"]`).first();
  await row.click();
  const popup = page.getByTestId("popup");
  await popup
    .locator(`[data-proposal="${fake.f.auto.id}"]`)
    .waitFor({ timeout: 10000 });
  assert.equal(
    await page.evaluate(() => location.hash),
    `#/proposal/${fake.f.auto.id}`,
  );
  assert.equal(
    await page.locator(`a[href="#/proposal/${fake.f.auto.id}"]`).count(),
    1,
    "the list stays behind the popup",
  );
  assert.equal(
    await popup.getByRole("heading", { level: 1 }).getAttribute("id"),
    "px-popup-title",
  );
  await popup.getByRole("button", { name: "Close" }).click();
  await popup.waitFor({ state: "detached", timeout: 10000 });
  assert.equal(
    await page.evaluate(() => location.hash),
    "#/settings/proposals",
  );
});

test("ux:UX-proposals-11 a direct link opens the popup over the Board, and Reject closes it", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = proposalServer();
  const ux = await open(t, fake);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/proposal/${fake.f.prot.id}`);
  const popup = page.getByTestId("popup");
  await popup
    .locator(`[data-proposal="${fake.f.prot.id}"]`)
    .waitFor({ timeout: 10000 });
  await popup.getByRole("button", { name: "Reject…" }).click();
  const dialog = page.locator(MODAL);
  await dialog.getByLabel("Tell the proposing session why").fill("No");
  await dialog.getByRole("button", { name: "Reject", exact: true }).click();
  await popup.waitFor({ state: "detached", timeout: 10000 });
  assert.equal(await page.evaluate(() => location.hash), "#/board");
});

const LONG_LINE = `The worker reads the brief, ${"keeps the card current and ".repeat(12)}reports.`;

const FRAGMENT_FILE = {
  path: "custom/fragments/sdlc-on-plexus.md",
  change: "add",
  sha256: "4".repeat(64),
  base_sha256: null,
  diff: [
    "--- /dev/null",
    "+++ b/custom/fragments/sdlc-on-plexus.md",
    "@@ -0,0 +1,9 @@",
    "+---",
    "+roles: [worker, job_orchestrator]",
    "+---",
    "+## Where stages run",
    "+",
    "+- Research goes to workers.",
    "+- See [the guide](https://example.com/guide).",
    "+",
    `+${LONG_LINE}`,
    "",
  ].join("\n"),
};

test("ux:UX-proposals-12 the view opens on Rendered with the reason and files in plain words; Changes shows the diff wrapped", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = proposalServer();
  const p = proposal("G", {
    name: "sdlc-on-plexus",
    reason: "Add the bankfeeds-sdlc on Plexus fragment",
    files: [FRAGMENT_FILE, YAML_FILE],
    tier: "protected",
  });
  fake.items.push(p);
  const ux = await open(t, fake);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.setViewportSize({ width: 640, height: 640 });
  await page.goto(`${baseUrl}/#/proposal/${p.id}?window=1`);
  const view = page.locator(`[data-proposal="${p.id}"]`);
  await view.locator("[data-file]").first().waitFor();

  // The reason and each file in plain words, at the top.
  assert.equal(await text(view.locator("h1")), p.reason);
  assert.deepEqual(
    await view
      .locator("[data-proposal-summary] li")
      .evaluateAll((els) => els.map((e) => e.textContent)),
    [
      "Main configuration (plexus.yaml): changed",
      "Role fragment sdlc-on-plexus, for roles worker, job_orchestrator: new file",
    ],
  );

  // Rendered: the fragment as it will read, with its front matter as text.
  const rendered = view.getByRole("tab", { name: "Rendered" });
  assert.equal(await rendered.getAttribute("aria-selected"), "true");
  const fragment = view.locator(`[data-file="${FRAGMENT_FILE.path}"]`);
  const md = fragment.locator("[data-proposed] .px-md");
  await md.waitFor();
  assert.equal(
    await md.locator("strong", { hasText: "Where stages run" }).count(),
    1,
  );
  assert.deepEqual(
    await md.locator("li").evaluateAll((els) => els.map((e) => e.textContent)),
    ["Research goes to workers.", "See the guide."],
  );
  assert.equal(
    await md.locator("a", { hasText: "the guide" }).getAttribute("href"),
    "https://example.com/guide",
  );
  assert.match(
    await text(fragment.locator("[data-proposed] pre")),
    /roles: \[worker, job_orchestrator\]/,
  );
  assert.equal(await fragment.locator("[data-diff-line]").count(), 0);
  // A changed file shows only its changed parts and says so.
  const yaml = view.locator('[data-file="plexus.yaml"] [data-proposed]');
  assert.match(await text(yaml), /Only the changed parts/);
  assert.match(await text(yaml), /mode: auto/);
  assert.doesNotMatch(await text(yaml), /mode: ask/);

  // Changes: the diff, its long line wrapped inside the window.
  await view.getByRole("tab", { name: "Changes" }).click();
  const long = fragment.locator("[data-diff-line]", { hasText: "reports." });
  await long.waitFor();
  const box = await long.evaluate((el) => {
    const text = /** @type {HTMLElement} */ (el.querySelector(".px-diff-text"));
    return {
      lineHeight: parseFloat(getComputedStyle(text).lineHeight) || 16,
      height: text.getBoundingClientRect().height,
      right: el.getBoundingClientRect().right,
      scroll: document.scrollingElement?.scrollWidth ?? 0,
      width: document.documentElement.clientWidth,
    };
  });
  assert.ok(
    box.height > box.lineHeight * 1.5,
    `wrapped: ${JSON.stringify(box)}`,
  );
  assert.ok(
    box.right <= box.width,
    `inside the window: ${JSON.stringify(box)}`,
  );
  assert.ok(
    box.scroll <= box.width,
    `no sideways scroll: ${JSON.stringify(box)}`,
  );
  assert.equal(await fragment.locator("[data-proposed]").count(), 0);
});
