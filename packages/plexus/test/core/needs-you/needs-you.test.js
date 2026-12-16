// SE-5: needs-you items (behaviour `needs-you.md`), derived by `board.show`,
// and the alert-once rule (D13).
// NY-08 (a stale approval is refused `conflict` with `details.current`) is
// covered by `plan:OB-2a-1` in outbox/approval.test.js.

import assert from "node:assert/strict";
import test from "node:test";
import { appendEvents } from "../../../src/core/events/index.js";
import { itemKey, nextAlerts } from "../../../src/core/needs-you/index.js";
import { OPTS, openRolesHarness } from "./harness.js";

/** @param {any} s */
const approve = (s) => ({ id: s.id, content_sha256: s.content_sha256 });

/** @param {any} h */
async function submitted(h) {
  const a = await h.draft();
  return h.ok("outbox.submit", { id: a.id });
}

test(
  "behaviour:NY-01 an ask-mode submit has one approval item until the user approves",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const s = await submitted(h);
    const items = await h.needs("approval");
    assert.deepEqual(
      items.map((/** @type {any} */ n) => [n.id, n.command]),
      [[s.id, "outbox.approve"]],
    );
    await h.ok("outbox.approve", approve(s));
    assert.deepEqual(await h.needs("approval"), []);
  },
);

test(
  "behaviour:NY-02 editing a submitted action clears its approval item; submitting again brings it back",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const s = await submitted(h);
    await h.ok("outbox.edit", { id: s.id, content: "Changed." });
    assert.deepEqual(await h.needs("approval"), []);
    await h.ok("outbox.submit", { id: s.id });
    assert.equal((await h.needs("approval")).length, 1);
  },
);

test(
  "behaviour:NY-03 a failed send has a failed_send item until outbox.retry succeeds",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const s = await submitted(h);
    h.fakePlugins.on["actions.send"] = () => ({
      ok: false,
      code: "rate_limited",
      reason: "slow down",
    });
    const failed = await h.ok("outbox.approve", approve(s));
    assert.equal(failed.state, "failed");
    const items = await h.needs("failed_send");
    assert.deepEqual(
      items.map((/** @type {any} */ n) => [n.id, n.command]),
      [[s.id, "outbox.retry"]],
    );
    assert.deepEqual(await h.needs("approval"), []);
    h.fakePlugins.on["actions.send"] = () => ({
      ok: true,
      url: "https://x.test/2",
    });
    await h.ok("outbox.retry", approve(s));
    assert.deepEqual(await h.needs("failed_send"), []);
  },
);

test(
  "behaviour:NY-04 a question to the user is an item until mail.ack on the user box covers it",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const orch = await h.orchestrator();
    const q = await h.ok(
      "mail.send",
      {
        to: "user",
        kind: "question",
        subject: "Which branch?",
        body: "Main or next?",
      },
      orch.token,
    );
    const notice = await h.ok(
      "mail.send",
      { to: "user", kind: "notice", body: "FYI" },
      orch.token,
    );
    const items = await h.needs("question");
    assert.equal(items.length, 1, "a notice is not a needs-you item");
    assert.equal(items[0].text, "Which branch?");
    assert.equal(items[0].command, "mail.send");
    await h.ok("mail.ack", { box: "user", upto: Math.max(q.seq, notice.seq) });
    assert.deepEqual(await h.needs("question"), []);
  },
);

test(
  "behaviour:NY-05 a disabled plugin has a plugin item with plugin.enable until it is ready",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    h.policy.plugins = ["integration-slack", "integration-github"];
    const slack = await h.needs("plugin");
    assert.deepEqual(
      slack.map((/** @type {any} */ n) => [n.id, n.command]),
      [["integration-slack", "plugin.enable"]],
    );
    assert.match(slack[0].text, /integration-slack/);
    h.fakePlugins.plugins["integration-github"].state = "failed";
    const both = await h.needs("plugin");
    assert.deepEqual(
      both.map((/** @type {any} */ n) => [n.id, n.command]),
      [
        ["integration-github", "plugin.restart"],
        ["integration-slack", "plugin.enable"],
      ],
    );
    h.fakePlugins.plugins["integration-slack"].state = "ready";
    h.fakePlugins.plugins["integration-github"].state = "ready";
    assert.deepEqual(await h.needs("plugin"), []);
  },
);

test(
  "plan:FU-33-1 a disabled or failed plugin not enabled in the configuration gives no item",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    h.fakePlugins.plugins["integration-github"].state = "failed";
    assert.deepEqual(await h.needs("plugin"), []);
  },
);

test(
  "plan:FU-33-2 the selected host or runtime counts as enabled in the configuration",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    h.fakePlugins.plugins["host-claude"].state = "disabled";
    const items = await h.needs("plugin");
    assert.deepEqual(
      items.map((/** @type {any} */ n) => n.id),
      ["host-claude"],
    );
  },
);

test(
  "plan:FU-33-3 a plugin enabled in plugins: and failed gives one item until it is ready",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    h.policy.plugins = ["integration-github"];
    h.fakePlugins.plugins["integration-github"].state = "failed";
    assert.deepEqual(
      (await h.needs("plugin")).map((/** @type {any} */ n) => n.id),
      ["integration-github"],
    );
    h.fakePlugins.plugins["integration-github"].state = "ready";
    assert.deepEqual(await h.needs("plugin"), []);
  },
);

test(
  "behaviour:NY-06 no backup is a backup item with backup.create until a backup is recorded",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const items = await h.needs("backup");
    assert.deepEqual(
      items.map((/** @type {any} */ n) => [n.id, n.command]),
      [[null, "backup.create"]],
    );
    h.w.state.db
      .prepare("INSERT INTO meta (key, value) VALUES ('last_backup_at', ?)")
      .run(String(h.w.clock.nowMs()));
    assert.deepEqual(await h.needs("backup"), []);
  },
);

test(
  "behaviour:NY-07 a proposed config proposal is an item until it is rejected",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const s = h.session("worker", "node22", "3");
    await h.put(
      "jobs/node22/runs/3/work/proposals/rn/custom/skills/rn/SKILL.md",
      "---\nname: rn\ndescription: Release notes\n---\n# rn\n\nWrite release notes.\n",
    );
    const p = await h.ok(
      "config.propose",
      { name: "rn", reason: "Add rn" },
      s.token,
    );
    const items = await h.needs("proposal");
    assert.deepEqual(
      items.map((/** @type {any} */ n) => [n.id, n.command]),
      [[p.id, "config.applyProposal"]],
    );
    await h.ok("config.rejectProposal", { id: p.id, note: "No" });
    assert.deepEqual(await h.needs("proposal"), []);
  },
);

test(
  "behaviour:NY-09 when the state behind one item changes, the other item stays",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const s = await submitted(h);
    const orch = await h.orchestrator();
    await h.ok(
      "mail.send",
      { to: "user", kind: "question", body: "Which branch?" },
      orch.token,
    );
    await h.ok("outbox.approve", approve(s));
    assert.deepEqual(await h.needs("approval"), []);
    assert.equal((await h.needs("question")).length, 1);
  },
);

test(
  "plan:SE-5-1 the storage item names storage.compactHistory",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    h.w.state.db
      .prepare("INSERT INTO meta (key, value) VALUES ('last_size_report', ?)")
      .run(JSON.stringify({ total: 3e9 }));
    const items = await h.needs("storage");
    assert.deepEqual(
      items.map((/** @type {any} */ n) => n.command),
      ["storage.compactHistory"],
    );
  },
);

test(
  "plan:SE-5-2 items are ordered by kind, then oldest first",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    h.policy.plugins = ["integration-slack"];
    const first = await submitted(h);
    h.w.clock.advance(1000);
    const second = await submitted(h);
    const board = await h.ok("board.show", {});
    const order = board.needs_you.map(
      (/** @type {any} */ n) => `${n.kind}:${n.id}`,
    );
    assert.deepEqual(order, [
      `approval:${first.id}`,
      `approval:${second.id}`,
      "backup:null",
      "plugin:integration-slack",
    ]);
  },
);

test("plan:SE-5-3 D13: an alert fires once per item id each time the item appears", () => {
  const plugin = {
    kind: "plugin",
    id: "integration-slack",
    text: "t",
    command: null,
  };
  const backup = { kind: "backup", id: null, text: "t", command: null };
  assert.notEqual(itemKey(plugin), itemKey(backup));
  let shown = new Set();
  let step = nextAlerts(shown, [plugin]);
  assert.deepEqual(step.fresh, [plugin]);
  shown = step.shown;
  step = nextAlerts(shown, [plugin, backup]);
  assert.deepEqual(step.fresh, [backup], "the known item does not alert again");
  shown = step.shown;
  step = nextAlerts(shown, [backup]);
  assert.deepEqual(step.fresh, []);
  shown = step.shown;
  step = nextAlerts(shown, [plugin, backup]);
  assert.deepEqual(step.fresh, [plugin], "an item that returns alerts again");
});

/**
 * Adds a `schedules` row (once) and one `schedule.run` event.
 * @param {any} h
 * @param {string} entry
 * @param {Record<string, unknown>} data
 */
async function scheduleRun(h, entry, data) {
  await h.w.state.writeTransaction((/** @type {any} */ tx) => {
    tx.db
      .prepare(
        "INSERT OR IGNORE INTO schedules (id, owner, kind, interval_s) VALUES (?, 'integration-slack', 'poll', 900)",
      )
      .run(entry);
    appendEvents(tx, [
      {
        type: "schedule.run",
        actor: `schedule:${entry}`,
        data: { entry, duration_ms: 5, ...data },
      },
    ]);
  });
}

test(
  "behaviour:NY-16 a schedule has one item once it fails 3 times in a row, until an ok run",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const entry = "poll:integration-slack";
    const first = h.w.clock.nowMs();
    await scheduleRun(h, entry, {
      exit: "failed",
      error: "invalid_auth",
      failures: 1,
      first_failed_at: first,
    });
    await scheduleRun(h, entry, {
      exit: "failed",
      error: "invalid_auth",
      failures: 2,
      first_failed_at: first,
    });
    assert.deepEqual(await h.needs("schedule"), []);
    await scheduleRun(h, entry, {
      exit: "timeout",
      error: "timed out after 5m",
      failures: 3,
      first_failed_at: first,
    });
    const three = await h.needs("schedule");
    assert.equal(three.length, 1);
    assert.equal(three[0].id, entry);
    assert.match(three[0].text, /poll:integration-slack/);
    assert.match(three[0].text, /failed 3 times in a row since \d{4}-/);
    assert.match(three[0].text, /last error: timed out after 5m$/);
    await scheduleRun(h, entry, {
      exit: "failed",
      error: "invalid_auth",
      failures: 4,
      first_failed_at: first,
    });
    const four = await h.needs("schedule");
    assert.equal(four.length, 1);
    assert.match(four[0].text, /failed 4 times/);
    await scheduleRun(h, entry, { exit: "ok", recovered_after: 4 });
    assert.deepEqual(await h.needs("schedule"), []);
  },
);

test(
  "behaviour:SCH-14 a skipped firing does not end a run of failures",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const entry = "poll:integration-slack";
    for (const failures of [1, 2, 3]) {
      await scheduleRun(h, entry, {
        exit: "failed",
        failures,
        first_failed_at: h.w.clock.nowMs(),
      });
    }
    h.w.state.db
      .prepare(
        "UPDATE schedules SET last_exit = 'skipped', last_reason = 'outside_hours', last_error = NULL WHERE id = ?",
      )
      .run(entry);
    const items = await h.needs("schedule");
    assert.equal(items.length, 1);
    assert.match(items[0].text, /last error: no message$/);
  },
);
