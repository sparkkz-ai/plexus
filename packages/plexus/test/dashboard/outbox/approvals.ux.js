// The approval screen, `#/approvals`: outward actions and config changes in
// one queue. Run by `npm run test:ux`. The commands are test handlers; the
// server side of editing a proposal is in test/core/proposals/edit.test.js.

import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { canonicalize, sha256Hex } from "../../../src/core/jcs/index.js";
import { CommandError } from "../../../src/core/registry/errors.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

const AXE = fs.readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8",
);
const OPTS = { timeout: UX_TIMEOUT_MS };
const SESSION = "01JQ8M00000000000000000S01";
const id = (/** @type {string} */ c) => `01JQ9D000000000000000000${c}`;

/** @param {Record<string, any>} a @returns {any} */
function hashed(a) {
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

/** @param {string} c @param {string} at @param {Record<string, any>} [over] */
function comment(c, at, over = {}) {
  return hashed({
    id: id(c),
    job: "node22",
    integration: "github",
    action: "pr.comment",
    target: { repo: "example-org/web", number: 482 },
    content: "The build passes on **Node 22**.",
    summary: "Tell the reviewers the upgrade is ready",
    state: "submitted",
    policy: "ask",
    chat_approval: false,
    preview: {
      title: `Post a comment on example-org/web #482 as you (${c})`,
      lines: [],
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
  });
}

const YAML = "plexus.yaml";

/** @param {string} c @param {string} at @returns {any} */
function change(c, at) {
  return {
    id: id(c),
    job: "node22",
    run: "3",
    name: "send-comments",
    state: "proposed",
    reason: "You approve every comment unchanged",
    tier: "protected",
    files: [
      {
        path: YAML,
        change: "modify",
        sha256: "2".repeat(64),
        base_sha256: "3".repeat(64),
        diff: "--- a/plexus.yaml\n+++ b/plexus.yaml\n@@ -1,2 +1,2 @@\n github:\n-  mode: ask\n+  mode: auto\n",
        text: "github:\n  mode: auto\n",
      },
    ],
    effects: [
      { text: "GitHub comments are sent without asking you.", loosens: true },
      { text: "Logs are kept for 30 days.", loosens: false },
    ],
    restart: [],
    sha256: "a".repeat(64),
    proposed_by: { credential: "agent", session: SESSION },
    decision: null,
    commit: null,
    created: at,
    updated: at,
  };
}

/**
 * The page over a queue: comment 0A, then 0B, then the config change 0C.
 * @param {import("node:test").TestContext} t
 * @param {{ mode?: string }} [options]
 */
async function open(t, options = {}) {
  const now = Date.now();
  const at = (/** @type {number} */ min) =>
    new Date(now - min * 60_000).toISOString();
  /** @type {Map<string, any>} */
  const actions = new Map(
    [comment("0A", at(9)), comment("0B", at(6))].map((a) => [a.id, a]),
  );
  /** @type {Map<string, any>} */
  const proposals = new Map([[id("0C"), change("0C", at(3))]]);
  /** @type {{ name: string, input: any }[]} */
  const calls = [];
  const must = (/** @type {Map<string, any>} */ map, /** @type {any} */ i) => {
    const found = map.get(i.id);
    if (!found) throw new CommandError("not_found", "It does not exist.");
    return found;
  };
  /** @param {string} name @param {(input: any) => any} fn */
  const write = (name, fn) => [
    name,
    async (/** @type {any} */ input) => {
      const out = fn(input);
      calls.push({ name, input });
      return out;
    },
  ];
  const decide =
    (/** @type {Map<string, any>} */ map, /** @type {string} */ state) =>
    (/** @type {any} */ input) =>
      Object.assign(must(map, input), { state });
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "outbox.show": async (/** @type {any} */ i) => must(actions, i),
        "outbox.list": async () => ({
          items: [...actions.values()].filter((a) => a.state === "submitted"),
          next_cursor: null,
        }),
        "config.listProposals": async (/** @type {any} */ i) => ({
          items: [...proposals.values()].filter(
            (p) =>
              (i.state ?? ["proposed"]).includes(p.state) &&
              (!i.id || p.id === i.id),
          ),
          next_cursor: null,
        }),
        "policy.show": async () => ({
          outlets: [
            {
              outlet: "github",
              mode: options.mode ?? "ask",
              actions: {},
              chat_approval: false,
            },
          ],
        }),
        "outbox.catalog": async () => ({ actions: [] }),
        ...Object.fromEntries([
          write("outbox.approve", (i) => {
            const a = must(actions, i);
            if (i.content_sha256 !== a.content_sha256) {
              throw new CommandError("conflict", "The content changed.", {
                current: a.content_sha256,
              });
            }
            return Object.assign(a, { state: "sent" });
          }),
          write("outbox.reject", decide(actions, "rejected")),
          write("outbox.edit", (i) => {
            const a = must(actions, i);
            const next = hashed({ ...a, ...i, state: "draft", rev: "4" });
            delete next.expect_rev;
            actions.set(a.id, next);
            return next;
          }),
          write("outbox.submit", decide(actions, "submitted")),
          write("config.applyProposal", decide(proposals, "applied")),
          write("config.rejectProposal", decide(proposals, "rejected")),
          write("config.editProposal", (i) => {
            const p = must(proposals, i);
            const next = {
              ...p,
              sha256: "b".repeat(64),
              files: [{ ...p.files[0], text: i.text }],
            };
            proposals.set(p.id, next);
            return next;
          }),
        ]),
      },
    },
  });
  if (!ux) return null;
  const { page, baseUrl } = ux;
  const button = (/** @type {string} */ name) =>
    page.locator("[data-actions]").getByRole("button", { name, exact: true });
  return {
    ...ux,
    actions,
    proposals,
    calls,
    button,
    show: (/** @type {string} */ hash) => page.goto(`${baseUrl}/#/${hash}`),
    heading: (/** @type {string} */ text) =>
      page.locator(".pa-body h1", { hasText: text }).waitFor(),
    called: (/** @type {string} */ name) =>
      calls.filter((c) => c.name === name).map((c) => c.input),
  };
}

test(
  "ux:UX-approvals-01 the oldest waiting item opens, approving it sends the hash of what is shown, and the next one follows",
  OPTS,
  async (t) => {
    const o = await open(t);
    if (!o) return;
    const { page, actions } = o;
    await o.show("approvals");
    await o.heading("(0A)");
    assert.equal(await page.locator(".pa-queue li").count(), 3);
    assert.equal(
      await page.locator(".pa-content strong").innerText(),
      "Node 22",
    );
    assert.match(
      await page.locator(".pa-why").innerText(),
      /Tell the reviewers the upgrade is ready/,
    );
    // A double-click approves one item, not the one that follows it.
    await o.button("Approve and send").dblclick();
    await o.heading("(0B)");
    await page.locator(".pa-status", { hasText: "Sent." }).waitFor();
    assert.deepEqual(o.called("outbox.approve"), [
      { id: id("0A"), content_sha256: actions.get(id("0A")).content_sha256 },
    ]);
    await page.waitForFunction(
      () => document.querySelectorAll(".pa-queue li").length === 2,
    );
    assert.match(page.url(), /#\/approvals\/action:.*0B$/);
  },
);

test(
  "ux:UX-approvals-02 rejecting needs a note, and the note goes to the agent",
  OPTS,
  async (t) => {
    const o = await open(t);
    if (!o) return;
    const { page } = o;
    await o.show(`approvals/action:${id("0B")}`);
    await o.heading("(0B)");
    await o.button("Reject…").click();
    await o.button("Send back").click();
    await page
      .locator(".pa-bar .pa-error", { hasText: "short note" })
      .waitFor();
    assert.equal(o.called("outbox.reject").length, 0);
    await page.getByLabel("What should change?").fill("Name the version");
    await o.button("Send back").click();
    await o.heading("Change your configuration: 2 effects");
    assert.deepEqual(o.called("outbox.reject"), [
      { id: id("0B"), note: "Name the version" },
    ]);
  },
);

test(
  "ux:UX-approvals-03 a config change shows its effects with the less safe one marked, can be edited in place, and is applied with its new hash",
  OPTS,
  async (t) => {
    const o = await open(t);
    if (!o) return;
    const { page } = o;
    await o.show(`approvals/proposal:${id("0C")}`);
    await o.heading("2 effects");
    assert.match(
      await page.locator(".pa-warning").innerText(),
      /Less safe: GitHub comments are sent without asking you/,
    );
    assert.match(
      await page.locator("[data-restart]").innerText(),
      /No restart needed/,
    );
    assert.equal(await page.locator("[data-diff]").isVisible(), false);
    await page.locator("[data-file] summary").click();
    assert.match(await page.locator(".pa-diff-add").innerText(), /mode: auto/);
    await o.button("Edit").click();
    await page.locator(".pa-editor textarea").fill("github:\n  mode: ask\n");
    await o.button("Save").click();
    await o.button("Approve this change").click();
    await page.locator(".pa-status", { hasText: "Applied." }).waitFor();
    assert.deepEqual(o.called("config.editProposal"), [
      {
        id: id("0C"),
        confirm: "a".repeat(64),
        path: YAML,
        text: "github:\n  mode: ask\n",
      },
    ]);
    assert.deepEqual(o.called("config.applyProposal"), [
      { id: id("0C"), confirm: "b".repeat(64) },
    ]);
  },
);

test(
  "ux:UX-approvals-04 an action is edited in place and comes back to be approved with its new content",
  OPTS,
  async (t) => {
    const o = await open(t);
    if (!o) return;
    const { page, actions } = o;
    await o.show(`approvals/action:${id("0A")}`);
    await o.heading("(0A)");
    await o.button("Edit").click();
    await page.getByLabel("Text", { exact: true }).fill("Ready for review.");
    await o.button("Save").click();
    await page
      .locator(".pa-content", { hasText: "Ready for review" })
      .waitFor();
    const [edit] = o.called("outbox.edit");
    assert.equal(edit.content, "Ready for review.");
    assert.equal(edit.expect_rev, "3");
    assert.deepEqual(edit.target, { repo: "example-org/web", number: 482 });
    assert.equal(o.called("outbox.submit").length, 1);
    await o.button("Approve and send").click();
    await o.heading("(0B)");
    assert.equal(
      o.called("outbox.approve")[0].content_sha256,
      actions.get(id("0A")).content_sha256,
    );
  },
);

test(
  "ux:UX-approvals-05 content that changed under the user is not sent, and content that fails its check cannot be approved",
  OPTS,
  async (t) => {
    const o = await open(t);
    if (!o) return;
    const { page, actions } = o;
    const first = actions.get(id("0A"));
    await o.show(`approvals/action:${id("0A")}`);
    await o.heading("(0A)");
    await page.locator(".pa-primary:enabled").waitFor();
    actions.set(first.id, hashed({ ...first, content: "Something else" }));
    await o.button("Approve and send").click();
    await page
      .locator("[data-approval-message]", { hasText: "changed" })
      .waitFor();
    await page.locator(".pa-content", { hasText: "Something else" }).waitFor();
    assert.equal(o.called("outbox.approve").length, 0);

    const second = actions.get(id("0B"));
    actions.set(second.id, { ...second, content: "Not what was hashed" });
    await o.show(`approvals/action:${id("0B")}`);
    await page.locator(".pa-warning", { hasText: "not be verified" }).waitFor();
    await page.waitForTimeout(900);
    assert.equal(await o.button("Approve and send").isDisabled(), true);
  },
);

test(
  "ux:UX-approvals-06 an empty queue says so, a decided config change shows its record, and an unknown one says Not found",
  OPTS,
  async (t) => {
    const o = await open(t);
    if (!o) return;
    const { page, actions, proposals } = o;
    for (const a of actions.values()) a.state = "sent";
    Object.assign(proposals.get(id("0C")), {
      state: "applied",
      commit: "4f2a9c1",
      decision: {
        by: "policy",
        via: "auto",
        at: "2027-03-03T10:30:00.000Z",
        note: null,
      },
    });
    await o.show("approvals");
    await o.heading("Nothing is waiting for you");
    await o.show(`approvals/proposal:${id("0C")}`);
    await o.heading("You approve every comment unchanged");
    await page
      .locator("[data-decision]", { hasText: "automatically" })
      .waitFor();
    await page.getByText("git revert 4f2a9c1").waitFor();
    assert.equal(await page.locator("[data-actions]").count(), 0);
    await o.show(`approvals/action:${id("ZZ")}`);
    await o.heading("Not found");
  },
);

test(
  "ux:UX-approvals-07 the buttons stay in view on a narrow screen with long content",
  OPTS,
  async (t) => {
    const o = await open(t);
    if (!o) return;
    const { page, actions } = o;
    const a = actions.get(id("0A"));
    actions.set(
      a.id,
      hashed({ ...a, content: "A paragraph.\n\n".repeat(200) }),
    );
    await page.setViewportSize({ width: 390, height: 700 });
    await o.show("approvals");
    await o.heading("(0A)");
    await page.locator(".pa-primary:enabled").waitFor();
    // The backup banner comes after the first drawing and pushes it down.
    await page.getByText("No backup has been made.").waitFor();
    await page.waitForFunction(() => {
      const bar = document.querySelector(".pa-bar")?.getBoundingClientRect();
      return bar && Math.round(bar.bottom) <= window.innerHeight;
    });
    const box = await page.locator(".pa-primary").boundingBox();
    assert.ok(
      box && box.y >= 0 && box.y + box.height <= 700,
      JSON.stringify(box),
    );
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      true,
    );
  },
);

test(
  "ux:UX-approvals-08 axe-core finds no WCAG 2.2 AA violation in the light and dark themes",
  OPTS,
  async (t) => {
    const o = await open(t);
    if (!o) return;
    const { page } = o;
    for (const theme of ["light", "dark"]) {
      await o.show("approvals");
      await page.evaluate((v) => localStorage.setItem("px.theme", v), theme);
      for (const [name, hash, heading] of [
        ["action", `approvals/action:${id("0A")}`, "(0A)"],
        ["config", `approvals/proposal:${id("0C")}`, "2 effects"],
      ]) {
        await o.show(hash);
        await page.reload();
        await o.heading(heading);
        await page.locator(".pa-primary:enabled").waitFor();
        const shots = process.env.PLEXUS_TEST_SHOTS;
        if (shots) {
          await page.screenshot({ path: `${shots}/${theme}-${name}.png` });
        }
        for (const more of await page.locator(".pa-body summary").all()) {
          await more.click();
        }
        await page.evaluate(AXE);
        const found = await page.evaluate(async () => {
          // @ts-expect-error axe is injected above.
          const result = await window.axe.run(document, {
            runOnly: {
              type: "tag",
              values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
            },
          });
          return result.violations.map(
            (/** @type {any} */ v) =>
              `${v.id}: ${v.nodes.map((/** @type {any} */ n) => n.target.join(" ")).join(", ")}`,
          );
        });
        assert.deepEqual(found, [], `${theme} ${name}`);
      }
    }
  },
);

test(
  "ux:UX-approvals-09 an item that cannot be drawn says so and has no Approve, and the others still open",
  OPTS,
  async (t) => {
    const o = await open(t);
    if (!o) return;
    o.actions.get(id("0A")).target = null;
    await o.show(`approvals/action:${id("0A")}`);
    await o.heading("This item could not be shown");
    assert.equal(await o.page.locator("[data-actions]").count(), 0);
    await o.show(`approvals/action:${id("0B")}`);
    await o.button("Approve and send").waitFor();
  },
);
