// OB-2a: the ask and auto modes, the user's `outbox.approve` and
// `outbox.reject` with the hash check, and the effective mode. Since OB-2b
// an approved action is sent in the same call.

import assert from "node:assert/strict";
import test from "node:test";
import { OPTS, openOutboxHarness } from "./harness.js";

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

const snapshot = (/** @type {string} */ id) => `actions/2027-03/${id}.md`;
const STALE = "0".repeat(64);

/** @param {import("./harness.js").OutboxHarness} h */
async function submitted(h, input = {}, who = /** @type {any} */ ("user")) {
  const a = await h.draft(input, who);
  return h.ok("outbox.submit", { id: a.id }, who);
}

/** @param {import("./harness.js").OutboxHarness} h @param {string} id */
function row(h, id) {
  return h.w.all("SELECT * FROM actions WHERE id = ?", id)[0];
}

/** @param {import("./harness.js").OutboxHarness} h @param {string} box */
function box(h, box) {
  return h.w.all("SELECT * FROM messages WHERE mailbox = ? ORDER BY seq", box);
}

test("api:O2", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  h.plexus.send_policy.github = { mode: "ask" };
  const s = await submitted(h);
  assert.equal(s.awaiting, "user");
  const a = await h.ok("outbox.approve", {
    id: s.id,
    content_sha256: s.content_sha256,
  });
  assert.equal(a.state, "sent");
  assert.equal(a.awaiting, null);
  assert.equal(a.approval.by, "user");
  assert.equal(a.approval.via, "tray");
  assert.equal(a.approval.content_sha256, s.content_sha256);
  assert.equal(h.plugins.count("actions.send"), 1);
  await h.w.fire();
  const text = await h.w.read(snapshot(s.id));
  assert.ok(text);
  assert.match(text, /state: sent/);
  assert.match(text, /via: tray/);
  assert.equal(await h.w.status(), "");

  const s2 = await submitted(h, { content: "Second." });
  const d = await h.ok(
    "outbox.approve",
    { id: s2.id, content_sha256: s2.content_sha256 },
    "dashboard",
  );
  assert.equal(d.approval.by, "user");
  assert.equal(d.approval.via, "dashboard");
});

test("api:O3", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  h.plexus.send_policy.github = { mode: "auto" };
  const a = await h.draft();
  const s = await h.ok("outbox.submit", { id: a.id });
  assert.equal(s.state, "sent");
  assert.equal(s.policy, "auto");
  assert.equal(s.awaiting, null);
  assert.equal(s.approval.by, "policy");
  assert.equal(s.approval.via, "auto");
  assert.equal(s.approval.content_sha256, a.content_sha256);
  assert.equal(h.plugins.count("actions.send"), 1);
  const ev = h
    .events()
    .filter((e) => e.type === "action.state" && e.data.action_id === a.id);
  assert.deepEqual(
    ev.map((e) => [e.data.from, e.data.to, e.data.policy]),
    [
      [null, "draft", undefined],
      ["draft", "sending", "auto"],
      ["sending", "sent", undefined],
    ],
  );
});

test("api:O5", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  const s = await submitted(h);
  h.force(s.id, {
    state: "sent",
    awaiting: null,
    sent_at: 1,
    approval: JSON.stringify({
      by: "user",
      via: "tray",
      at: 1,
      content_sha256: s.content_sha256,
    }),
  });
  const before = h.rev();
  refused(
    await h.call("outbox.approve", {
      id: s.id,
      content_sha256: s.content_sha256,
    }),
    "conflict",
  );
  assert.equal(h.rev(), before);
  assert.equal(row(h, s.id).state, "sent");
  assert.equal(h.plugins.count("actions.send"), 0);
});

test("api:O7", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  h.addSession(h.agentSession);
  const s = await submitted(h, {}, "agent");
  const r = await h.ok("outbox.reject", {
    id: s.id,
    note: "Mention the Windows runner too.",
  });
  assert.equal(r.state, "rejected");
  assert.equal(r.awaiting, null);
  assert.equal(r.rejection.by, "user");
  assert.equal(r.rejection.note, "Mention the Windows runner too.");
  const msgs = box(h, `session:${h.agentSession}`);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].kind, "notice");
  assert.equal(msgs[0].action_id, s.id);
  assert.match(msgs[0].body, /Mention the Windows runner too\./);
  assert.deepEqual(JSON.parse(msgs[0].data), {
    state: "rejected",
    note: "Mention the Windows runner too.",
  });
  const created = h.events().filter((e) => e.type === "message.created");
  assert.equal(created.length, 1);
  assert.equal(created[0].data.mailbox, `session:${h.agentSession}`);
  assert.equal(created[0].data.kind, "notice");
  await h.w.fire();
  assert.match(String(await h.w.read(snapshot(s.id))), /state: rejected/);
  assert.equal(await h.w.status(), "");
});

test("plan:OB-2a-1 a stale hash is refused", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  const s = await submitted(h);
  const before = h.rev();
  const seq = h.lastSeq();
  for (const who of /** @type {const} */ (["user", "dashboard"])) {
    const res = await h.call(
      "outbox.approve",
      { id: s.id, content_sha256: STALE },
      who,
    );
    refused(res, "conflict");
    assert.equal(res.error.details.current, s.content_sha256);
  }
  assert.equal(h.rev(), before);
  assert.equal(h.lastSeq(), seq);
  assert.equal(row(h, s.id).state, "submitted");
  assert.equal(row(h, s.id).awaiting, "user");
  // Draft and submit only: the hash is checked before the plugin.
  assert.equal(h.plugins.count("actions.validate"), 2);
});

test("behaviour:AC-03", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  const s = await submitted(h);
  const a = await h.ok("outbox.approve", {
    id: s.id,
    content_sha256: s.content_sha256,
  });
  assert.equal(a.state, "sent");
  assert.equal(a.result.url, "https://example.invalid/1");
  assert.equal(h.plugins.count("actions.send"), 1);
  await h.w.fire();
  const text = String(await h.w.read(snapshot(s.id)));
  assert.match(text, /state: sent/);
  assert.match(text, /by: user/);
});

test("behaviour:AC-09", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  h.plexus.send_policy.github = { mode: "ask", actions: { comment: "auto" } };
  const a = await h.draft();
  const s = await h.ok("outbox.submit", { id: a.id });
  assert.equal(s.state, "sent");
  assert.equal(s.approval.by, "policy");
  assert.equal(s.approval.via, "auto");
  assert.equal(h.plugins.count("actions.validate"), 2);
  assert.equal(h.plugins.count("actions.send"), 1);
});

test("behaviour:AC-21", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  h.plexus.send_policy.github = { mode: "ask" };
  const s = await submitted(h);
  await h.ok("policy.set", { outlet: "github", mode: "auto" });
  assert.equal(h.plexus.send_policy.github.mode, "auto");
  const shown = await h.ok("outbox.show", { id: s.id });
  assert.equal(shown.state, "submitted");
  assert.equal(shown.awaiting, "user");
  assert.equal(shown.approval, null);
  const a = await h.ok("outbox.approve", {
    id: s.id,
    content_sha256: s.content_sha256,
  });
  assert.equal(a.state, "sent");
  assert.equal(a.approval.by, "user");
  assert.equal(h.plugins.count("actions.send"), 1);
});

test("behaviour:AC-22", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  h.addSession(h.agentSession);
  const s = await submitted(h, {}, "agent");
  const a = await h.ok("outbox.approve", {
    id: s.id,
    content_sha256: s.content_sha256,
    note: "Good, thanks.",
  });
  assert.equal(a.state, "sent");
  assert.equal(a.approval.note, "Good, thanks.");
  const msgs = box(h, `session:${h.agentSession}`);
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].kind, "notice");
  assert.equal(msgs[0].action_id, s.id);
  assert.match(msgs[0].body, /Good, thanks\./);
  assert.deepEqual(JSON.parse(msgs[0].data), {
    state: "sending",
    note: "Good, thanks.",
  });
});

test("behaviour:AC-25", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  const s = await submitted(h);
  await h.ok("outbox.approve", { id: s.id, content_sha256: s.content_sha256 });
  const log = h.w.all(
    "SELECT * FROM actions_log WHERE action_id = ? AND to_state = 'sending'",
    s.id,
  );
  assert.equal(log.length, 1);
  const data = JSON.parse(log[0].data);
  assert.equal(data.approval.content_sha256, s.content_sha256);
  assert.equal(data.approval.by, "user");
  await h.w.fire();
  const text = String(await h.w.read(snapshot(s.id)));
  assert.match(text, new RegExp(`content_sha256: ${s.content_sha256}`));
  assert.match(text, /approval:\n {2}by: user/);
  assert.equal(await h.w.status(), "");
});

test("behaviour:AC-26", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  const s = await submitted(h);
  h.plugins.on["actions.validate"] = () => ({
    ok: false,
    code: "invalid",
    reason: "the pull request is closed",
  });
  const res = await h.call("outbox.approve", {
    id: s.id,
    content_sha256: s.content_sha256,
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.result.state, "failed");
  assert.deepEqual(res.result.error, {
    code: "invalid",
    reason: "the pull request is closed",
  });
  assert.equal(res.result.approval, null);
  assert.equal(h.plugins.count("actions.send"), 0);
  const ev = h.events().filter((e) => e.data.to === "failed");
  assert.equal(ev.length, 1);
});

test("behaviour:AC-27", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  const s = await submitted(h);
  h.plugins.plugins["integration-github"].state = "disabled";
  const before = h.rev();
  refused(
    await h.call("outbox.approve", {
      id: s.id,
      content_sha256: s.content_sha256,
    }),
    "unavailable",
  );
  assert.equal(h.rev(), before);
  assert.equal(row(h, s.id).state, "submitted");
  assert.equal(row(h, s.id).awaiting, "user");
});

test("plan:OB-2a-2 edit clears submitted_at", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  const s = await submitted(h);
  assert.notEqual(row(h, s.id).submitted_at, null);
  await h.ok("outbox.edit", { id: s.id, content: "Changed." });
  assert.equal(row(h, s.id).submitted_at, null);
});

test("plan:OB-2a-3 needs-you approval item", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  const s = await submitted(h);
  /** @param {any} board */
  const approvals = (board) =>
    board.needs_you.filter((/** @type {any} */ n) => n.kind === "approval");
  const b1 = await h.ok("board.show", {});
  assert.deepEqual(
    approvals(b1).map((/** @type {any} */ n) => [n.id, n.command]),
    [[s.id, "outbox.approve"]],
  );
  await h.ok("outbox.approve", { id: s.id, content_sha256: s.content_sha256 });
  assert.deepEqual(approvals(await h.ok("board.show", {})), []);
});

test("plan:OB-2a-4 reviewer credential rules", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  h.plexus.reviewers.code = { skill: "review-outward", tier: "deep" };
  h.plexus.send_policy.github = { mode: "ask" };
  const s = await submitted(h);
  // Effective mode ask: the reviewer may not decide.
  refused(
    await h.call(
      "outbox.approve",
      { id: s.id, content_sha256: s.content_sha256 },
      "reviewer",
    ),
    "forbidden",
  );
  refused(
    await h.call("outbox.reject", { id: s.id, note: "no" }, "reviewer"),
    "forbidden",
  );
  // Effective mode review, but not the action's review session.
  h.force(s.id, {
    policy: "review",
    reviewer: "code",
    awaiting: "reviewer",
    review_session: h.agentSession,
  });
  h.plexus.send_policy.github = { mode: "review", reviewer: "code" };
  refused(
    await h.call(
      "outbox.approve",
      { id: s.id, content_sha256: s.content_sha256 },
      "reviewer",
    ),
    "forbidden",
  );
  // The action's review session, but the outlet tightened to ask.
  h.force(s.id, { review_session: h.reviewerSession });
  h.plexus.send_policy.github = { mode: "ask" };
  refused(
    await h.call(
      "outbox.approve",
      { id: s.id, content_sha256: s.content_sha256 },
      "reviewer",
    ),
    "forbidden",
  );
  // Effective mode review and the right session: the reviewer decides.
  h.plexus.send_policy.github = { mode: "review", reviewer: "code" };
  const a = await h.ok(
    "outbox.approve",
    { id: s.id, content_sha256: s.content_sha256 },
    "reviewer",
  );
  assert.equal(a.approval.by, "reviewer");
  assert.equal(a.approval.via, "review");
  assert.equal(a.approval.reviewer, "code");
  assert.equal(a.approval.session, h.reviewerSession);
  assert.equal(a.state, "sent");
  assert.equal(h.plugins.count("actions.send"), 1);
});

test(
  "plan:OB-2a-5 approve and reject need a submitted action",
  OPTS,
  async (t) => {
    const h = await openOutboxHarness(t);
    const d = await h.draft();
    refused(
      await h.call("outbox.approve", {
        id: d.id,
        content_sha256: d.content_sha256,
      }),
      "conflict",
    );
    refused(await h.call("outbox.reject", { id: d.id, note: "x" }), "conflict");
    refused(
      await h.call("outbox.approve", {
        id: "00000000",
        content_sha256: d.content_sha256,
      }),
      "not_found",
    );
    refused(
      await h.call(
        "outbox.approve",
        { id: d.id, content_sha256: d.content_sha256 },
        "agent",
      ),
      "forbidden",
    );
    // A user draft has no session box: the notice goes to the orchestrator.
    const s = await h.ok("outbox.submit", { id: d.id });
    const r = await h.ok("outbox.reject", { id: s.id, note: "Not now." });
    assert.equal(r.state, "rejected");
    const msgs = box(h, "role:orchestrator");
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].action_id, s.id);
    refused(await h.call("outbox.reject", { id: s.id, note: "x" }), "conflict");
    const e = await h.ok("outbox.edit", { id: s.id, content: "Later." });
    assert.equal(e.state, "draft");
    assert.equal(e.rejection, null);
  },
);

test(
  "plan:OB-2a-6 effective mode is the stricter of submit and now",
  OPTS,
  async (t) => {
    const h = await openOutboxHarness(t);
    h.plexus.reviewers.code = { skill: "review-outward", tier: "deep" };
    h.plexus.send_policy.github = { mode: "ask" };
    const s = await submitted(h);
    h.force(s.id, {
      policy: "auto",
      review_session: h.reviewerSession,
    });
    // Submitted under auto (forced), outlet now review: review applies.
    h.plexus.send_policy.github = { mode: "review", reviewer: "code" };
    h.force(s.id, { reviewer: "code" });
    const a = await h.ok(
      "outbox.approve",
      { id: s.id, content_sha256: s.content_sha256 },
      "reviewer",
    );
    assert.equal(a.approval.by, "reviewer");
    // Submitted under review, outlet loosened to auto: still review.
    const s2 = await submitted(h, { content: "Second." });
    assert.equal(s2.policy, "review");
    h.force(s2.id, { review_session: h.reviewerSession });
    h.plexus.send_policy.github = { mode: "auto" };
    const a2 = await h.ok(
      "outbox.approve",
      { id: s2.id, content_sha256: s2.content_sha256 },
      "reviewer",
    );
    assert.equal(a2.approval.by, "reviewer");
  },
);
