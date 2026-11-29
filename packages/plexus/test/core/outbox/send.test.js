// OB-2b: the send path. An approved action is sent through the integration's
// `actions.send` after the approval is committed, and the outcome is
// recorded in its own transaction; `outbox.retry`; timed-out, crashed and
// interrupted sends (behaviour `actions.md`, `server.md` R4).

import assert from "node:assert/strict";
import test from "node:test";
import { interruptedSends } from "../../../src/core/outbox/send/index.js";
import { COMMENT, OPTS, openOutboxHarness } from "./harness.js";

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

/** @param {import("./harness.js").OutboxHarness} h @param {string} id */
function log(h, id) {
  return h.w
    .all("SELECT * FROM actions_log WHERE action_id = ? ORDER BY seq", id)
    .map((r) => ({ ...r, data: JSON.parse(r.data) }));
}

/** @param {import("./harness.js").OutboxHarness} h */
function rateLimited(h) {
  h.plugins.on["actions.send"] = () => ({
    ok: false,
    code: "rate_limited",
    reason: "secondary rate limit",
  });
}

/** @param {import("./harness.js").OutboxHarness} h @param {any} s */
function approve(h, s, who = /** @type {any} */ ("user")) {
  return h.ok(
    "outbox.approve",
    { id: s.id, content_sha256: s.content_sha256 },
    who,
  );
}

test("api:O6", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  const s = await submitted(h);
  rateLimited(h);
  const f = await approve(h, s);
  assert.equal(f.state, "failed");
  assert.equal(f.error.code, "rate_limited");
  refused(
    await h.call(
      "outbox.retry",
      { id: s.id, content_sha256: s.content_sha256 },
      "agent",
    ),
    "forbidden",
  );
  assert.equal(h.plugins.count("actions.send"), 1);
  h.plugins.on["actions.send"] = () => ({ ok: true, url: "https://x.test/2" });
  const r = await h.ok("outbox.retry", {
    id: s.id,
    content_sha256: s.content_sha256,
  });
  assert.equal(r.state, "sent");
  assert.equal(r.result.url, "https://x.test/2");
  assert.equal(r.error, null);
  assert.equal(r.approval.by, "user");
  assert.equal(r.approval.via, "tray");
  assert.equal(h.plugins.count("actions.send"), 2);
});

test("behaviour:AC-17", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  h.addSession(h.agentSession);
  const s = await submitted(h, {}, "agent");
  rateLimited(h);
  const f = await approve(h, s);
  assert.equal(f.state, "failed");
  assert.deepEqual(f.error, {
    code: "rate_limited",
    reason: "secondary rate limit",
  });
  const msgs = box(h, `session:${h.agentSession}`);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].kind, "notice");
  assert.equal(msgs[0].action_id, s.id);
  assert.deepEqual(JSON.parse(msgs[0].data), {
    state: "failed",
    error: { code: "rate_limited", reason: "secondary rate limit" },
  });
  // Reads, a restart's recovery pass and a stale retry do not send again.
  await h.ok("outbox.show", { id: s.id });
  await h.ok("outbox.list", {});
  await interruptedSends(/** @type {any} */ ({ ...h.w, writePath: h.w.wp }));
  refused(
    await h.call("outbox.retry", { id: s.id, content_sha256: STALE }),
    "conflict",
  );
  h.w.clock.advance(3600000);
  assert.equal(row(h, s.id).state, "failed");
  assert.equal(h.plugins.count("actions.send"), 1);
  h.plugins.on["actions.send"] = () => ({ ok: true });
  const r = await h.ok("outbox.retry", {
    id: s.id,
    content_sha256: s.content_sha256,
  });
  assert.equal(r.state, "sent");
  assert.equal(h.plugins.count("actions.send"), 2);
});

test("behaviour:AC-18", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  h.plugins.plugins["integration-github"].actions = [
    { ...COMMENT, timeout_ms: 45000 },
  ];
  const s = await submitted(h);
  h.plugins.on["actions.send"] = () => ({
    ok: false,
    code: "timeout",
    reason: "actions.send did not answer in time",
  });
  const f = await approve(h, s);
  assert.equal(f.state, "failed");
  assert.equal(f.error.code, "timeout");
  assert.equal(
    f.error.reason,
    "no answer within 45 s; the result is unknown, check the target before Retry",
  );
  const send = h.plugins.calls.filter((c) => c.method === "actions.send");
  assert.equal(send.length, 1);
  assert.equal(send[0].options.timeoutMs, 45000);
  const ev = h.events().filter((e) => e.data.to === "failed");
  assert.equal(ev.length, 1);
  assert.equal(ev[0].data.from, "sending");
  assert.equal(ev[0].data.error.code, "timeout");
});

test(
  "plan:OB-2b-1 send is called once with the stored draft",
  OPTS,
  async (t) => {
    const h = await openOutboxHarness(t);
    const s = await submitted(h);
    /** @type {any[]} */
    const seen = [];
    h.plugins.on["actions.send"] = (p) => {
      // The approval is committed before the plugin is called.
      seen.push(row(h, p.id).state);
      return { ok: true, url: "https://x.test/1" };
    };
    await approve(h, s);
    assert.deepEqual(seen, ["sending"]);
    const send = h.plugins.calls.filter((c) => c.method === "actions.send");
    assert.equal(send.length, 1);
    assert.equal(send[0].id, "integration-github");
    assert.deepEqual(send[0].params, {
      id: s.id,
      action: "comment",
      target: { repo: "example-org/app", number: 412 },
      content: "Rebased on main; CI is green.",
    });
    // The default timeout applies when the action declares none.
    assert.equal(send[0].options.timeoutMs, undefined);
    // A sent action takes no further decision.
    refused(
      await h.call("outbox.retry", {
        id: s.id,
        content_sha256: s.content_sha256,
      }),
      "conflict",
    );
    refused(
      await h.call("outbox.approve", {
        id: s.id,
        content_sha256: s.content_sha256,
      }),
      "conflict",
    );
    assert.equal(h.plugins.count("actions.send"), 1);
  },
);

test(
  "plan:OB-2b-2 a crashed send is failed and never resent",
  OPTS,
  async (t) => {
    const h = await openOutboxHarness(t);
    const s = await submitted(h);
    h.plugins.on["actions.send"] = () => ({
      ok: false,
      code: "crashed",
      reason: "plugin integration-github crashed",
    });
    const f = await approve(h, s);
    assert.equal(f.state, "failed");
    assert.deepEqual(f.error, { code: "crashed", reason: "outcome unknown" });
    // A throw from the call is `internal`.
    const s2 = await submitted(h, { content: "Second." });
    h.plugins.on["actions.send"] = () => {
      throw new Error("pipe closed");
    };
    const f2 = await approve(h, s2);
    assert.equal(f2.state, "failed");
    assert.equal(f2.error.code, "internal");
    assert.equal(h.plugins.count("actions.send"), 2);
    assert.equal(row(h, s.id).attempts, 1);
  },
);

test("plan:OB-2b-3 a sent action records its result", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  h.addSession(h.agentSession);
  const s = await submitted(h, {}, "agent");
  h.plugins.on["actions.send"] = () => ({
    ok: true,
    url: "https://x.test/412#c1",
    external_id: "c1",
    already_existed: true,
  });
  const a = await approve(h, s);
  assert.equal(a.state, "sent");
  assert.deepEqual(a.result, {
    url: "https://x.test/412#c1",
    external_id: "c1",
    already_existed: true,
  });
  assert.equal(a.error, null);
  const r = row(h, s.id);
  assert.notEqual(r.sent_at, null);
  assert.equal(r.attempts, 1);
  const entries = log(h, s.id);
  assert.deepEqual(
    entries.map((e) => [e.from_state, e.to_state]),
    [
      [null, "draft"],
      ["draft", "submitted"],
      ["submitted", "sending"],
      ["sending", "sent"],
    ],
  );
  assert.equal(entries[3].actor, "server");
  const ev = h.events().filter((e) => e.data.to === "sent");
  assert.equal(ev.length, 1);
  assert.equal(ev[0].type, "action.state");
  assert.equal(ev[0].data.url, "https://x.test/412#c1");
  const msgs = box(h, `session:${h.agentSession}`);
  assert.equal(msgs.length, 1);
  assert.deepEqual(JSON.parse(msgs[0].data), {
    state: "sent",
    url: "https://x.test/412#c1",
  });
  assert.equal(
    h.events().filter((e) => e.type === "message.created").length,
    1,
  );
  await h.w.fire();
  const text = String(await h.w.read(snapshot(s.id)));
  assert.match(text, /state: sent/);
  assert.match(text, /attempts: 1/);
  assert.equal(await h.w.status(), "");
});

test("plan:OB-2b-4 retry refusals change nothing", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  const s = await submitted(h);
  refused(
    await h.call("outbox.retry", {
      id: s.id,
      content_sha256: s.content_sha256,
    }),
    "conflict",
  );
  refused(
    await h.call("outbox.retry", {
      id: "00000000",
      content_sha256: s.content_sha256,
    }),
    "not_found",
  );
  rateLimited(h);
  await approve(h, s);
  const before = h.rev();
  const seq = h.lastSeq();
  const res = await h.call("outbox.retry", { id: s.id, content_sha256: STALE });
  refused(res, "conflict");
  assert.equal(res.error.details.current, s.content_sha256);
  for (const who of /** @type {const} */ (["agent", "reviewer"])) {
    refused(
      await h.call(
        "outbox.retry",
        { id: s.id, content_sha256: s.content_sha256 },
        who,
      ),
      "forbidden",
    );
  }
  assert.equal(h.rev(), before);
  assert.equal(h.lastSeq(), seq);
  assert.equal(row(h, s.id).state, "failed");
  assert.equal(h.plugins.count("actions.send"), 1);
});

test(
  "plan:OB-2b-5 retry is a new approval through steps 1 to 4",
  OPTS,
  async (t) => {
    const h = await openOutboxHarness(t);
    const s = await submitted(h);
    rateLimited(h);
    await approve(h, s);
    // V1 again: a disabled integration refuses and changes nothing.
    h.plugins.plugins["integration-github"].state = "disabled";
    const before = h.rev();
    refused(
      await h.call("outbox.retry", {
        id: s.id,
        content_sha256: s.content_sha256,
      }),
      "unavailable",
    );
    assert.equal(h.rev(), before);
    h.plugins.plugins["integration-github"].state = "ready";
    // V3 again: the action stays failed with the reason, and is not sent.
    h.plugins.on["actions.validate"] = () => ({
      ok: false,
      code: "invalid",
      reason: "the pull request is closed",
    });
    const v = await h.ok("outbox.retry", {
      id: s.id,
      content_sha256: s.content_sha256,
    });
    assert.equal(v.state, "failed");
    assert.deepEqual(v.error, {
      code: "invalid",
      reason: "the pull request is closed",
    });
    assert.equal(h.plugins.count("actions.send"), 1);
    // A good retry from the dashboard: a new approval, the old one kept.
    h.plugins.on["actions.validate"] = () => ({ ok: true });
    h.plugins.on["actions.send"] = () => ({ ok: true });
    const r = await h.ok(
      "outbox.retry",
      { id: s.id, content_sha256: s.content_sha256 },
      "dashboard",
    );
    assert.equal(r.state, "sent");
    assert.equal(r.approval.via, "dashboard");
    const approvals = log(h, s.id)
      .filter((e) => e.to_state === "sending")
      .map((e) => [e.from_state, e.data.approval.via]);
    assert.deepEqual(approvals, [
      ["submitted", "tray"],
      ["failed", "dashboard"],
    ]);
    assert.equal(row(h, s.id).attempts, 2);
    assert.equal(h.plugins.count("actions.send"), 2);
  },
);

test("plan:OB-2b-6 R4 fails interrupted sends at start-up", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  h.addSession(h.agentSession);
  const s = await submitted(h, {}, "agent");
  const other = await submitted(h, { content: "Second." }, "agent");
  h.force(s.id, {
    state: "sending",
    awaiting: null,
    approval: JSON.stringify({
      by: "user",
      via: "tray",
      at: 1,
      content_sha256: s.content_sha256,
    }),
  });
  await h.w.fire();
  const seq = h.lastSeq();
  const ctx = /** @type {any} */ ({ ...h.w, writePath: h.w.wp });
  await interruptedSends(ctx);
  const r = row(h, s.id);
  assert.equal(r.state, "failed");
  assert.deepEqual(JSON.parse(r.error), {
    code: "interrupted",
    reason: "server stopped during send; result unknown",
  });
  assert.equal(row(h, other.id).state, "submitted");
  const last = log(h, s.id).at(-1);
  assert.equal(last.from_state, "sending");
  assert.equal(last.to_state, "failed");
  assert.equal(last.actor, "server");
  const ev = h.events(seq);
  assert.deepEqual(
    ev.map((e) => e.type),
    ["action.state", "message.created"],
  );
  assert.equal(ev[0].data.from, "sending");
  assert.equal(ev[0].data.to, "failed");
  assert.equal(ev[0].data.error.code, "interrupted");
  const msgs = box(h, `session:${h.agentSession}`);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].from_actor, "server");
  assert.deepEqual(JSON.parse(msgs[0].data), {
    state: "failed",
    error: {
      code: "interrupted",
      reason: "server stopped during send; result unknown",
    },
  });
  await h.w.fire();
  assert.equal((await h.w.subjects())[0], "plexus: startup sends");
  assert.match(String(await h.w.read(snapshot(s.id))), /state: failed/);
  // Idempotent: a second pass writes nothing, and nothing is sent.
  const rev = h.rev();
  await interruptedSends(ctx);
  assert.equal(h.rev(), rev);
  assert.equal(h.plugins.count("actions.send"), 0);
});
