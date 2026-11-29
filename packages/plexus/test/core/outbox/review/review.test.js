// OB-3: review mode. A review outlet starts a reviewer session through the
// host with a `pxr_` token bound to the action; the review ends, and the
// token is revoked, on a decision, an edit, a discard, the decision timeout
// or the outlet tightening to ask. A server restart keeps the review.

import assert from "node:assert/strict";
import test from "node:test";
import { OPTS, openReviewHarness } from "./harness.js";

const MINUTE = 60000;

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

/**
 * A submitted comment under review; resolves with the action, its reviewer
 * session id and the reviewer token.
 * @param {any} h
 * @param {Record<string, unknown>} [input]
 */
async function reviewing(h, input = {}) {
  const s = await h.submit(input);
  assert.equal(s.awaiting, "reviewer", JSON.stringify(s));
  const session = h.action(s.id).review_session;
  assert.ok(session);
  return { action: s, session, token: h.reviewerToken() };
}

/** @param {any} h @param {string} token */
async function authenticates(h, token) {
  const res = await h.call("auth.whoami", {}, token);
  return res.ok === true;
}

test("behaviour:AC-10", OPTS, async (t) => {
  const h = await openReviewHarness(t);
  const { action, session, token } = await reviewing(h);
  assert.equal(action.state, "submitted");
  assert.equal(action.policy, "review");
  assert.equal(action.awaiting, "reviewer");
  assert.match(token, /^pxr_[A-Za-z0-9_-]{43}$/);

  const row = h.session(session);
  assert.equal(row.role, "reviewer");
  assert.equal(row.credential, "reviewer");
  assert.equal(row.state, "live");
  assert.equal(row.reviewer, "code");
  assert.equal(row.action_id, action.id);
  assert.equal(row.report_to, "user");
  assert.equal(row.tier, "deep");
  assert.equal(row.model, "model-deep");
  assert.notEqual(row.token_sha256, null);

  const spawns = h.params("spawn");
  assert.equal(spawns.length, 1);
  const spawn = spawns[0];
  assert.equal(spawn.role, "reviewer");
  assert.equal(spawn.session, session);
  assert.equal(spawn.name, `review-${action.id.slice(-8)}`);
  assert.deepEqual(spawn.placement, { kind: "folder", path: h.cacheDir });
  assert.equal(spawn.keep_open, false);
  assert.deepEqual(Object.keys(spawn.env), ["PLEXUS_TOKEN"]);
  assert.equal(spawn.runtime.model, "model-deep");
  assert.deepEqual(h.permissionCalls, [
    { runtime: "runtime-fake", role: "reviewer" },
  ]);
  assert.match(spawn.prompt, /^Run `plexus role reviewer`, then decide action/);
  assert.ok(spawn.prompt.includes(action.id));
  assert.ok(
    spawn.prompt.includes(
      `<external source="action" id="${action.id}">Rebased on main; CI is green.</external>`,
    ),
    spawn.prompt,
  );
  assert.ok(spawn.prompt.includes(action.content_sha256), spawn.prompt);
  assert.ok(spawn.prompt.includes('"repo":"example-org/app"'), spawn.prompt);

  // The token is known to the server only by its hash.
  const whoami = await h.ok("auth.whoami", {}, token);
  assert.equal(whoami.credential, "reviewer");
  assert.equal(whoami.session.id, session);
  const text = JSON.stringify([h.events(), h.sessions(), h.logged]);
  assert.ok(!text.includes(token));

  // One action.state event for the submit, awaiting the reviewer.
  const states = h
    .events()
    .filter((e) => e.type === "action.state" && e.data.action_id === action.id);
  assert.deepEqual(
    states.map((e) => [e.data.from, e.data.to, e.data.awaiting]),
    [
      [null, "draft", undefined],
      ["draft", "submitted", "reviewer"],
    ],
  );
});

test("behaviour:AC-11", OPTS, async (t) => {
  const h = await openReviewHarness(t);
  const { action, session, token } = await reviewing(h);
  const a = await h.ok(
    "outbox.approve",
    { id: action.id, content_sha256: action.content_sha256 },
    token,
  );
  assert.equal(a.state, "sent");
  assert.equal(a.approval.by, "reviewer");
  assert.equal(a.approval.via, "review");
  assert.equal(a.approval.reviewer, "code");
  assert.equal(a.approval.session, session);
  assert.equal(h.integrations.count("actions.send"), 1);
  assert.equal(h.session(session).state, "ended");
  assert.equal(h.action(action.id).review_session, null);
  assert.deepEqual(
    h.params("release").map((/** @type {any} */ p) => p.ref.id),
    [`h-${session}`],
  );
  const after = await h.call("auth.whoami", {}, token);
  assert.equal(after.ok, false);
  assert.equal(after.status, 401);
});

test("behaviour:AC-12", OPTS, async (t) => {
  const h = await openReviewHarness(t);
  const a = await reviewing(h);
  const b = await reviewing(h, { content: "Second." });
  const res = await h.call(
    "outbox.approve",
    { id: b.action.id, content_sha256: b.action.content_sha256 },
    a.token,
  );
  refused(res, "forbidden");
  assert.equal(h.action(b.action.id).state, "submitted");
  refused(
    await h.call("outbox.reject", { id: b.action.id, note: "no" }, a.token),
    "forbidden",
  );
  assert.equal(h.integrations.count("actions.send"), 0);
});

test("api:C6", OPTS, async (t) => {
  const h = await openReviewHarness(t);
  const a = await reviewing(h);
  const b = await reviewing(h, { content: "Another." });
  const res = await h.call(
    "outbox.approve",
    { id: a.action.id, content_sha256: a.action.content_sha256 },
    b.token,
  );
  assert.equal(res.status, 403);
  refused(res, "forbidden");
  assert.equal(h.action(a.action.id).awaiting, "reviewer");
});

test("api:C7", OPTS, async (t) => {
  const h = await openReviewHarness(t);
  const { action, session, token } = await reviewing(h);
  h.w.state.db
    .prepare("UPDATE actions SET drafted_by = ? WHERE id = ?")
    .run(`session:${session}`, action.id);
  const res = await h.call(
    "outbox.approve",
    { id: action.id, content_sha256: action.content_sha256 },
    token,
  );
  assert.equal(res.status, 403);
  refused(res, "forbidden");
  assert.equal(h.action(action.id).state, "submitted");
});

test("behaviour:AC-13", OPTS, async (t) => {
  const h = await openReviewHarness(t);
  const { action, session, token } = await reviewing(h);
  h.w.clock.advance(29 * MINUTE);
  await h.timers();
  assert.equal(h.action(action.id).awaiting, "reviewer");
  assert.equal(h.session(session).state, "live");

  h.w.clock.advance(MINUTE);
  await h.timers();
  const row = h.action(action.id);
  assert.equal(row.state, "submitted");
  assert.equal(row.awaiting, "user");
  assert.equal(row.review_session, null);
  assert.equal(h.integrations.count("actions.send"), 0);
  assert.equal(h.session(session).state, "ended");
  assert.equal(h.params("release").length, 1);
  assert.equal(await authenticates(h, token), false);
  const last = h
    .events()
    .filter((e) => e.type === "action.state" && e.data.action_id === action.id)
    .at(-1);
  assert.deepEqual(
    [last.data.from, last.data.to, last.data.awaiting],
    ["submitted", "submitted", "user"],
  );

  // A second pass changes nothing.
  await h.timers();
  assert.equal(h.params("release").length, 1);
});

test("behaviour:AC-14", OPTS, async (t) => {
  const h = await openReviewHarness(t);
  const { action, session, token } = await reviewing(h);
  const r = await h.ok("outbox.reject", { id: action.id, note: "Too terse." });
  assert.equal(r.state, "rejected");
  const notices = h.box("role:orchestrator");
  assert.equal(notices.length, 1);
  assert.equal(notices[0].kind, "notice");
  assert.deepEqual(JSON.parse(notices[0].data), {
    state: "rejected",
    note: "Too terse.",
  });
  assert.equal(h.session(session).state, "ended");
  assert.equal(h.params("release").length, 1);
  assert.equal(await authenticates(h, token), false);
});

test("behaviour:AC-15", OPTS, async (t) => {
  const h = await openReviewHarness(t, { host: { spawn: "agent-tool" } });
  const s = await h.submit();
  assert.equal(s.state, "submitted");
  assert.equal(s.policy, "review");
  assert.equal(s.awaiting, "user");
  assert.equal(h.params("spawn").length, 0);
  assert.deepEqual(h.sessions(), []);
});

test("behaviour:AC-16", OPTS, async (t) => {
  const h = await openReviewHarness(t);
  const { action, session, token } = await reviewing(h);
  h.w.clock.advance(10 * MINUTE);
  await h.restart();
  await h.timers();
  assert.equal(h.action(action.id).awaiting, "reviewer");
  assert.equal(h.action(action.id).review_session, session);
  const who = await h.ok("auth.whoami", {}, token);
  assert.equal(who.credential, "reviewer");
  assert.equal(who.session.id, session);

  // The timeout still runs from the recorded spawn time.
  h.w.clock.advance(20 * MINUTE);
  await h.timers();
  assert.equal(h.action(action.id).awaiting, "user");
  assert.equal(await authenticates(h, token), false);
});

test("behaviour:AC-19", OPTS, async (t) => {
  const h = await openReviewHarness(t);
  const { action, token } = await reviewing(h);
  await h.ok("policy.set", {
    outlet: "github",
    mode: "auto",
    actions: { comment: null },
  });
  assert.equal(h.action(action.id).awaiting, "reviewer");
  assert.equal(h.integrations.count("actions.send"), 0);
  const a = await h.ok(
    "outbox.approve",
    { id: action.id, content_sha256: action.content_sha256 },
    token,
  );
  assert.equal(a.state, "sent");
  assert.equal(a.approval.by, "reviewer");
});

test("behaviour:AC-20", OPTS, async (t) => {
  const h = await openReviewHarness(t);
  const { action, session, token } = await reviewing(h);
  const before = h.w.state.storeRev();
  await h.ok("policy.set", { outlet: "github", actions: { comment: "ask" } });
  const row = h.action(action.id);
  assert.equal(row.state, "submitted");
  assert.equal(row.awaiting, "user");
  assert.equal(row.review_session, null);
  assert.equal(h.session(session).state, "ended");
  assert.equal(h.params("release").length, 1);
  // The policy change and the move to the user are one command.
  const types = h.w
    .all("SELECT type FROM events WHERE seq > ? ORDER BY seq", before)
    .map((/** @type {any} */ e) => e.type);
  assert.ok(types.includes("policy.changed"), JSON.stringify(types));
  assert.ok(types.includes("action.state"), JSON.stringify(types));
  assert.equal(h.w.state.storeRev(), before + types.length);
  const res = await h.call(
    "outbox.approve",
    { id: action.id, content_sha256: action.content_sha256 },
    token,
  );
  assert.equal(res.ok, false);
  assert.equal(h.integrations.count("actions.send"), 0);
});

test("behaviour:AUTH-07", OPTS, async (t) => {
  const h = await openReviewHarness(t);
  const { action, session, token } = await reviewing(h);
  const e = await h.ok("outbox.edit", { id: action.id, content: "Edited." });
  assert.equal(e.state, "draft");
  assert.equal(h.action(action.id).review_session, null);
  assert.equal(h.session(session).state, "ended");
  assert.equal(h.params("release").length, 1);
  assert.equal(await authenticates(h, token), false);
});

test("plan:OB-3-1 a failed spawn waits for the user", OPTS, async (t) => {
  const h = await openReviewHarness(t, {
    host: { spawnFails: { ok: false, code: "refused", reason: "no parent" } },
  });
  const s = await h.submit();
  assert.equal(s.state, "submitted");
  assert.equal(s.awaiting, "user");
  const row = h.action(s.id);
  assert.equal(row.review_session, null);
  const [session] = h.sessions();
  assert.equal(session.state, "ended");
  assert.equal(session.end_reason, "spawn_failed");
  assert.equal(await authenticates(h, h.reviewerToken()), false);
});

test("plan:OB-3-2 an unknown reviewer waits for the user", OPTS, async (t) => {
  const h = await openReviewHarness(t);
  h.plexus.send_policy.github.reviewer = "missing";
  const s = await h.submit();
  assert.equal(s.policy, "review");
  assert.equal(s.awaiting, "user");
  assert.equal(h.params("spawn").length, 0);
});

test("plan:OB-3-3 a discard ends the review", OPTS, async (t) => {
  const h = await openReviewHarness(t);
  const { action, session, token } = await reviewing(h);
  const d = await h.ok("outbox.discard", { id: action.id });
  assert.equal(d.state, "discarded");
  assert.equal(h.session(session).state, "ended");
  assert.equal(h.params("release").length, 1);
  assert.equal(await authenticates(h, token), false);
});

test(
  "plan:OB-3-4 a reviewer session that ends hands the action to the user",
  OPTS,
  async (t) => {
    const h = await openReviewHarness(t);
    const { action, session } = await reviewing(h);
    h.w.state.db
      .prepare(
        "UPDATE sessions SET state = 'ended', ended_at = 1, end_reason = 'lost' WHERE id = ?",
      )
      .run(session);
    await h.timers();
    const row = h.action(action.id);
    assert.equal(row.awaiting, "user");
    assert.equal(row.review_session, null);
    assert.equal(h.params("release").length, 0);
  },
);

test(
  "plan:OB-3-5 a user approval ends the review and sends",
  OPTS,
  async (t) => {
    const h = await openReviewHarness(t);
    const { action, session, token } = await reviewing(h);
    const a = await h.ok("outbox.approve", {
      id: action.id,
      content_sha256: action.content_sha256,
    });
    assert.equal(a.state, "sent");
    assert.equal(a.approval.by, "user");
    assert.equal(h.session(session).state, "ended");
    assert.equal(await authenticates(h, token), false);
  },
);
