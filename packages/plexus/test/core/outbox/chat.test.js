// OB-4: `outbox.approveFromChat`. Only a session holding the orchestrator
// lease, or the job orchestrator lease for the action's job, may relay the
// user's chat words as the approval, and only where the outlet has
// `chat_approval: true` now and the effective mode is ask.

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { takeLease } from "../../../src/core/sessions/leases/index.js";
import { createIdGenerator } from "../../helpers/index.js";
import { OPTS, openOutboxHarness } from "./harness.js";

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

const STALE = "0".repeat(64);

/** @param {import("./harness.js").OutboxHarness} h @param {string} id */
function row(h, id) {
  return h.w.all("SELECT * FROM actions WHERE id = ?", id)[0];
}

/** @param {import("./harness.js").OutboxHarness} h */
async function submitted(h, input = {}) {
  const a = await h.draft(input);
  return h.ok("outbox.submit", { id: a.id });
}

/**
 * Adds a live session with a session token, holding `lease` when given.
 * @param {import("./harness.js").OutboxHarness} h
 * @param {string} token
 * @param {string} role
 * @param {string | null} lease
 * @param {number} seed
 */
function session(h, token, role, lease, seed) {
  const id = createIdGenerator({ clock: h.w.clock, seed }).next();
  h.addSession(id);
  h.sessions.set(id, { state: "live" });
  h.tokens.set(token, { credential: "agent", session: id, role });
  if (lease !== null) takeLease(h.w.state.db, lease, id, 0, "test");
  return id;
}

/** @param {import("./harness.js").OutboxHarness} h */
function orchestrator(h) {
  return session(h, "tok-orch", "orchestrator", "orchestrator", 8100000);
}

/**
 * Calls `outbox.approveFromChat` with the action's current hash.
 * @param {import("./harness.js").OutboxHarness} h
 * @param {any} s The submitted action.
 * @param {string} token
 * @param {Record<string, unknown>} [input]
 */
function fromChat(h, s, token, input = {}) {
  return h.callToken(
    "outbox.approveFromChat",
    {
      id: s.id,
      content_sha256: s.content_sha256,
      words: "send it",
      ...input,
    },
    token,
  );
}

/**
 * Asserts the call changed nothing and sent nothing.
 * @param {import("./harness.js").OutboxHarness} h
 * @param {any} s
 * @param {number} before
 */
function untouched(h, s, before) {
  assert.equal(h.rev(), before);
  const r = row(h, s.id);
  assert.equal(r.state, "submitted");
  assert.equal(r.approval, null);
  assert.equal(h.plugins.count("actions.send"), 0);
}

test("api:C8", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  orchestrator(h);
  h.plexus.send_policy.github = { mode: "ask", chat_approval: false };
  const s = await submitted(h);
  const before = h.rev();
  const res = await fromChat(h, s, "tok-orch");
  refused(res, "forbidden");
  untouched(h, s, before);
});

test("api:C9", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  const orch = orchestrator(h);
  h.plexus.send_policy.github = { mode: "ask", chat_approval: true };
  const s = await submitted(h);
  const res = await fromChat(h, s, "tok-orch");
  assert.equal(res.ok, true, JSON.stringify(res));
  const a = res.result;
  assert.equal(a.state, "sent");
  assert.equal(a.approval.by, "user");
  assert.equal(a.approval.via, "chat");
  assert.equal(a.approval.words, "send it");
  assert.equal(a.approval.session, orch);
  assert.equal(a.approval.content_sha256, s.content_sha256);
  assert.equal(h.plugins.count("actions.send"), 1);
  await h.w.fire();
  const text = await h.w.read(`actions/2027-03/${s.id}.md`);
  assert.ok(text);
  assert.match(text, /via: chat/);
  assert.match(text, /words: send it/);
  assert.equal(await h.w.status(), "");
});

test("api:C10", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  orchestrator(h);
  session(h, "tok-worker", "worker", null, 8200000);
  h.tokens.set("tok-file", { credential: "agent" });
  h.plexus.send_policy.github = { mode: "ask", chat_approval: true };
  const s = await submitted(h);
  const before = h.rev();
  for (const token of ["tok-user", "tok-file", "tok-worker"]) {
    const res = await fromChat(h, s, token);
    refused(res, "forbidden");
  }
  untouched(h, s, before);
});

test("behaviour:AC-07", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  const orch = orchestrator(h);
  h.plexus.send_policy.github = { mode: "ask", chat_approval: true };
  const s = await submitted(h);
  assert.equal(s.awaiting, "user");
  const since = h.lastSeq();
  const res = await fromChat(h, s, "tok-orch");
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.result.state, "sent");
  assert.deepEqual(
    {
      by: res.result.approval.by,
      via: res.result.approval.via,
      words: res.result.approval.words,
      session: res.result.approval.session,
    },
    { by: "user", via: "chat", words: "send it", session: orch },
  );
  const ev = h
    .events(since)
    .filter((e) => e.type === "action.state" && e.data.action_id === s.id);
  assert.deepEqual(
    ev.map((e) => [e.data.from, e.data.to]),
    [
      ["submitted", "sending"],
      ["sending", "sent"],
    ],
  );
  const log = h.w.all(
    "SELECT to_state, actor FROM actions_log WHERE action_id = ? AND to_state = 'sending'",
    s.id,
  );
  assert.equal(log.length, 1);
});

test("behaviour:AC-08", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  orchestrator(h);
  h.plexus.reviewers = {
    "code-reviewer": { skill: "review-outward", tier: "deep" },
  };
  h.plexus.send_policy.github = {
    mode: "review",
    reviewer: "code-reviewer",
    chat_approval: true,
  };
  const s = await submitted(h);
  assert.equal(s.policy, "review");
  const before = h.rev();
  refused(await fromChat(h, s, "tok-orch"), "conflict");
  assert.equal(h.rev(), before);
  assert.equal(row(h, s.id).state, "submitted");
  assert.equal(h.plugins.count("actions.send"), 0);

  // A policy loosened after submit leaves the effective mode ask.
  h.plexus.send_policy.github = { mode: "ask", chat_approval: true };
  const s2 = await submitted(h, { content: "Second." });
  h.plexus.send_policy.github = { mode: "auto", chat_approval: true };
  const res = await fromChat(h, s2, "tok-orch");
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.result.state, "sent");
});

test("plan:OB-4-1", OPTS, async (t) => {
  // The job orchestrator lease for the action's job allows it; a job
  // orchestrator lease for another job does not.
  const h = await openOutboxHarness(t);
  const jo = session(
    h,
    "tok-jo",
    "job_orchestrator",
    "job_orchestrator:node22",
    8300000,
  );
  session(h, "tok-jo2", "job_orchestrator", "job_orchestrator:other", 8400000);
  h.plexus.send_policy.github = { mode: "ask", chat_approval: true };
  const s = await submitted(h);
  h.force(s.id, { job: "node22" });
  const before = h.rev();
  refused(await fromChat(h, s, "tok-jo2"), "forbidden");
  assert.equal(h.rev(), before);
  const res = await fromChat(h, s, "tok-jo");
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.result.state, "sent");
  assert.equal(res.result.approval.session, jo);

  // A job orchestrator lease does not cover an action with no job.
  const s2 = await submitted(h, { content: "No job." });
  refused(await fromChat(h, s2, "tok-jo"), "forbidden");
});

test("plan:OB-4-2", OPTS, async (t) => {
  // The hash the user saw, the 500-character limit on words, the state, and
  // chat_approval read from the config at the time of the call.
  const h = await openOutboxHarness(t);
  orchestrator(h);
  h.plexus.send_policy.github = { mode: "ask", chat_approval: false };
  const s = await submitted(h);
  h.plexus.send_policy.github = { mode: "ask", chat_approval: true };
  const before = h.rev();

  const stale = await fromChat(h, s, "tok-orch", { content_sha256: STALE });
  refused(stale, "conflict");
  assert.equal(stale.error.details.current, s.content_sha256);
  untouched(h, s, before);

  refused(
    await fromChat(h, s, "tok-orch", { words: "x".repeat(501) }),
    "forbidden",
  );
  untouched(h, s, before);

  const res = await fromChat(h, s, "tok-orch", { words: "y".repeat(500) });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.result.state, "sent");

  refused(await fromChat(h, s, "tok-orch"), "conflict");
  assert.equal(h.plugins.count("actions.send"), 1);
});

test("plan:FU-28-1", OPTS, async (t) => {
  // `words` is counted in code points: 500 emoji are within the limit, 501
  // are not.
  const h = await openOutboxHarness(t);
  orchestrator(h);
  h.plexus.send_policy.github = { mode: "ask", chat_approval: true };
  const s = await submitted(h);
  const before = h.rev();
  refused(
    await fromChat(h, s, "tok-orch", { words: "\u{1F44D}".repeat(501) }),
    "forbidden",
  );
  untouched(h, s, before);
  const res = await fromChat(h, s, "tok-orch", {
    words: "\u{1F44D}".repeat(500),
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.result.state, "sent");
  assert.equal(res.result.approval.words, "\u{1F44D}".repeat(500));
});

test("plan:FU-28-2", OPTS, async (t) => {
  // A session that lost the orchestrator lease through takeover is refused,
  // both before the call and while the plugin revalidates the draft.
  const h = await openOutboxHarness(t);
  orchestrator(h);
  const next = session(h, "tok-next", "orchestrator", null, 8500000);
  h.plexus.send_policy.github = { mode: "ask", chat_approval: true };
  const s = await submitted(h);

  const validate = h.plugins.on["actions.validate"];
  h.plugins.on["actions.validate"] = (p, id) => {
    takeLease(h.w.state.db, "orchestrator", next, 0, "test");
    return validate(p, id);
  };
  refused(await fromChat(h, s, "tok-orch"), "forbidden");
  h.plugins.on["actions.validate"] = validate;
  const before = h.rev();
  untouched(h, s, before);

  refused(await fromChat(h, s, "tok-orch"), "forbidden");
  untouched(h, s, before);

  const res = await fromChat(h, s, "tok-next");
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.result.approval.session, next);
});

test("plan:FU-28-3", OPTS, async (t) => {
  // A reviewer token may not approve from chat.
  const h = await openOutboxHarness(t);
  orchestrator(h);
  h.plexus.send_policy.github = { mode: "ask", chat_approval: true };
  const s = await submitted(h);
  const before = h.rev();
  refused(await fromChat(h, s, "tok-reviewer"), "forbidden");
  untouched(h, s, before);
});

/**
 * Adds a live worker session of `run` in `job`, and the run's `run.json`
 * with `mode` (none written when `mode` is undefined, as in old records).
 * @param {import("./harness.js").OutboxHarness} h
 * @param {string} token
 * @param {string} job
 * @param {string} run
 * @param {string | undefined} mode
 * @param {number} seed
 */
async function worker(h, token, job, run, mode, seed) {
  const id = session(h, token, "worker", null, seed);
  h.w.state.db
    .prepare(
      "UPDATE sessions SET role = 'worker', job = ?, run = ? WHERE id = ?",
    )
    .run(job, run, id);
  const dir = path.join(h.w.dataDir, "jobs", job, "runs", run);
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "run.json"),
    JSON.stringify({ job, run, ...(mode ? { mode } : {}) }),
  );
  return id;
}

test("plan:interactive-chat-approval-1", OPTS, async (t) => {
  // The live worker of an interactive run of the action's job may approve
  // from chat; every other condition still applies.
  const h = await openOutboxHarness(t);
  const id = await worker(h, "tok-iw", "node22", "1", "interactive", 8500000);
  h.plexus.send_policy.github = { mode: "ask", chat_approval: true };
  const s = await submitted(h);
  h.force(s.id, { job: "node22" });
  const res = await fromChat(h, s, "tok-iw");
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.result.state, "sent");
  assert.equal(res.result.approval.via, "chat");
  assert.equal(res.result.approval.session, id);

  // Chat approval still needs the outlet flag, ask mode and words.
  const s2 = await submitted(h, { content: "Second." });
  h.force(s2.id, { job: "node22" });
  h.plexus.send_policy.github = { mode: "ask", chat_approval: false };
  refused(await fromChat(h, s2, "tok-iw"), "forbidden");
  h.plexus.send_policy.github = { mode: "ask", chat_approval: true };
  refused(
    await fromChat(h, s2, "tok-iw", { words: "x".repeat(501) }),
    "forbidden",
  );
  assert.equal(row(h, s2.id).state, "submitted");
});

test("plan:interactive-chat-approval-2", OPTS, async (t) => {
  // Refused: an interactive worker of another job, a standard worker, a
  // worker of a record with no mode, a yolo worker, an ended session, and
  // an action with no job.
  const h = await openOutboxHarness(t);
  h.plexus.send_policy.github = { mode: "ask", chat_approval: true };
  await worker(h, "tok-other", "other", "1", "interactive", 8600000);
  await worker(h, "tok-std", "node22", "2", "standard", 8700000);
  await worker(h, "tok-old", "node22", "3", undefined, 8800000);
  await worker(h, "tok-yolo", "node22", "4", "yolo", 8900000);
  const ended = await worker(
    h,
    "tok-end",
    "node22",
    "5",
    "interactive",
    9000000,
  );
  await worker(h, "tok-iw", "node22", "6", "interactive", 9100000);
  const s = await submitted(h);
  h.force(s.id, { job: "node22" });
  const before = h.rev();
  for (const token of ["tok-other", "tok-std", "tok-old", "tok-yolo"]) {
    refused(await fromChat(h, s, token), "forbidden");
  }
  h.w.state.db
    .prepare("UPDATE sessions SET state = 'ended', ended_at = 1 WHERE id = ?")
    .run(ended);
  h.sessions.set(ended, { state: "ended" });
  refused(await fromChat(h, s, "tok-end"), "forbidden");
  untouched(h, s, before);

  const s2 = await submitted(h, { content: "No job." });
  refused(await fromChat(h, s2, "tok-iw"), "forbidden");
});
