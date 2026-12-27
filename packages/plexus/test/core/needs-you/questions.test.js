// Questions to the user (behaviour `mailbox.md` "Questions to the user",
// `needs-you.md` `question` and `permission`): the open rule, reply,
// `mail.dismiss`, `mail.withdraw`, the worker-end withdrawal, `about` and the
// resolution fields of `mail.read`.

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { mintToken, PREFIX, sha256Hex } from "../../../src/core/auth/tokens.js";
import { OPTS, openRolesHarness } from "./harness.js";

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

let extra = 0;

/**
 * A session inserted as if it had been started, with a token.
 * @param {any} h
 * @param {string} role
 * @param {string | null} job
 * @param {string} [state]
 */
function session(h, role, job, state = "live") {
  extra += 1;
  const id = `01JQD0000000000000000${String(extra).padStart(5, "0")}`;
  const token = mintToken(PREFIX.agent, (n) => Buffer.alloc(n, 90 + extra));
  const at = h.w.clock.nowMs();
  h.w.state.db
    .prepare(
      `INSERT INTO sessions (id, role, job, run, name, host, runtime, report_to, credential,
         token_sha256, state, created_at, started_at, last_seen_at, ended_at)
       VALUES (?, ?, ?, ?, ?, 'host-fake', 'runtime-fake', 'user', 'agent', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      role,
      job,
      role === "worker" ? "1" : null,
      `asker-${extra}`,
      sha256Hex(token),
      state,
      at,
      at,
      at,
      state === "ended" ? at : null,
    );
  return { id, token };
}

/** @param {any} h @param {string} key @param {string} id */
function holdLease(h, key, id) {
  h.w.state.db
    .prepare(
      `INSERT INTO role_leases (role, session, acquired_at) VALUES (?, ?, 0)
       ON CONFLICT (role) DO UPDATE SET session = excluded.session`,
    )
    .run(key, id);
}

/** @param {any} h @param {string} box */
const box = (h, box) =>
  h
    .all("SELECT * FROM messages WHERE mailbox = ? ORDER BY seq", box)
    .map((/** @type {any} */ m) => ({ ...m, data: JSON.parse(m.data) }));

/**
 * @param {any} h @param {string} token
 * @param {Record<string, unknown>} [extraArgs]
 */
function ask(h, token, extraArgs = {}) {
  return h.ok(
    "mail.send",
    {
      to: "user",
      kind: "question",
      subject: "Which branch?",
      body: "Main or next?",
      job: "node22",
      ...extraArgs,
    },
    token,
  );
}

/** @param {string} id */
const permission = (id) => ({
  kind: "permission",
  session: id,
  host: "orca",
  dispatch: "ctx_1",
  prompt: "prm_1",
  command: "npm ci",
});

/** @param {any} h @param {string} id */
async function userRead(h, id) {
  const page = await h.ok("mail.read", { box: "user", include_acked: true });
  return page.items.find((/** @type {any} */ m) => m.id === id);
}

test(
  "behaviour:NY-10 an answer closes only the question it replies to",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const asker = session(h, "job_orchestrator", "node22");
    const first = await ask(h, asker.token, { subject: "First?" });
    const second = await ask(h, asker.token, { subject: "Second?" });
    await h.ok("mail.send", {
      to: `session:${asker.id}`,
      kind: "answer",
      reply_to: second.id,
      body: "Next.",
    });
    const items = await h.needs("question");
    assert.deepEqual(
      items.map((/** @type {any} */ n) => n.id),
      [first.id],
    );
  },
);

test(
  "behaviour:NY-11 mail.dismiss answers the asker with resolution dismissed and closes the question",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const asker = session(h, "job_orchestrator", "node22");
    const q = await ask(h, asker.token);
    const answer = await h.ok("mail.dismiss", { id: q.id, note: "Not now." });
    assert.equal(answer.kind, "answer");
    assert.equal(answer.box, `session:${asker.id}`);
    assert.equal(answer.reply_to, q.id);
    assert.equal(answer.from, "user");
    assert.deepEqual(answer.data, { resolution: "dismissed" });
    assert.equal(
      answer.body,
      'The user dismissed your question "Which branch?" without answering. Note: Not now.',
    );
    assert.deepEqual(await h.needs("question"), []);
    refused(await h.call("mail.dismiss", { id: q.id }), "conflict");
    refused(
      await h.call("mail.dismiss", { id: q.id }, asker.token),
      "forbidden",
    );
  },
);

test(
  "behaviour:NY-12 a question with about is a permission item; Deny answers with decision deny",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const orch = session(h, "job_orchestrator", "node22");
    const worker = session(h, "worker", "node22");
    const q = await ask(h, orch.token, {
      subject: "Permission needed",
      about: permission(worker.id),
    });
    assert.deepEqual(q.data, { about: permission(worker.id) });
    assert.deepEqual(await h.needs("question"), []);
    const items = await h.needs("permission");
    assert.deepEqual(items, [
      {
        kind: "permission",
        id: q.id,
        text: `Permission needed: ${h.row(worker.id).name}: npm ci`,
        command: "mail.dismiss",
      },
    ]);
    const plain = await ask(h, orch.token);
    refused(
      await h.call("mail.dismiss", { id: plain.id, decision: "deny" }),
      "invalid",
    );
    const answer = await h.ok("mail.dismiss", {
      id: q.id,
      decision: "deny",
      note: "Not that one.",
    });
    assert.equal(answer.box, `session:${orch.id}`);
    assert.deepEqual(answer.data, {
      resolution: "dismissed",
      decision: "deny",
      about: permission(worker.id),
    });
    assert.equal(
      answer.body,
      "The user denied the permission prompt. Relay it to the worker through the host. Note: Not that one.",
    );
    assert.deepEqual(await h.needs("permission"), []);
  },
);

test(
  "behaviour:NY-13 mail.withdraw is allowed to the asker and to the holder of its lease, and refused forbidden to another session",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const asker = session(h, "job_orchestrator", "node22");
    const other = session(h, "worker", "node22");
    holdLease(h, "job_orchestrator:node22", asker.id);
    const q1 = await ask(h, asker.token, { subject: "One?" });
    const q2 = await ask(h, asker.token, { subject: "Two?" });

    refused(
      await h.call(
        "mail.withdraw",
        { id: q1.id, reason: "Not mine" },
        other.token,
      ),
      "forbidden",
    );
    const notice = await h.ok(
      "mail.withdraw",
      { id: q1.id, reason: "Answered elsewhere" },
      asker.token,
    );
    assert.equal(notice.kind, "notice");
    assert.equal(notice.box, "user");
    assert.equal(notice.reply_to, q1.id);
    assert.equal(notice.body, "Answered elsewhere");
    assert.deepEqual(notice.data, { resolution: "withdrawn" });

    const successor = session(h, "job_orchestrator", "node22");
    holdLease(h, "job_orchestrator:node22", successor.id);
    const by = await h.ok(
      "mail.withdraw",
      { id: q2.id, reason: "Answered in Orca" },
      successor.token,
    );
    assert.equal(by.from, `session:${successor.id}`);
    assert.deepEqual(await h.needs("question"), []);
    refused(
      await h.call(
        "mail.withdraw",
        { id: q2.id, reason: "Again" },
        successor.token,
      ),
      "conflict",
    );
  },
);

test(
  "behaviour:NY-14 when the worker named in about ends, the server withdraws its open permission items",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const orch = await h.orchestrator();
    const run = await h.plannedRun();
    const started = await h.ok(
      "session.start",
      {
        role: "worker",
        job: "node22",
        run,
        placement: {
          kind: "folder",
          path: path.resolve(h.w.dataDir, "..", "work"),
        },
      },
      orch.token,
    );
    const worker = started.session;
    const p = await ask(h, orch.token, { about: permission(worker.id) });
    const plain = await ask(h, orch.token);
    await h.ok("session.release", { session: worker.id }, orch.token);

    assert.deepEqual(await h.needs("permission"), []);
    assert.deepEqual(
      (await h.needs("question")).map((/** @type {any} */ n) => n.id),
      [plain.id],
    );
    const withdrawn = box(h, "user").filter((m) => m.reply_to === p.id);
    assert.equal(withdrawn.length, 1);
    assert.equal(withdrawn[0].kind, "notice");
    assert.equal(withdrawn[0].from_actor, "server");
    assert.equal(withdrawn[0].body, "The worker session ended.");
    assert.deepEqual(withdrawn[0].data, { resolution: "withdrawn" });
    assert.equal((await userRead(h, p.id)).resolution, "withdrawn");
  },
);

test(
  "behaviour:NY-15 a question acknowledged by cursor stays closed without a reply",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const asker = session(h, "job_orchestrator", "node22");
    const q = await ask(h, asker.token);
    await h.ok("mail.ack", { box: "user", upto: q.seq });
    assert.deepEqual(await h.needs("question"), []);
    refused(await h.call("mail.dismiss", { id: q.id }), "conflict");
    assert.equal((await userRead(h, q.id)).resolution, null);
  },
);

test(
  "behaviour:MB-17 about is refused invalid on a non-question or a question not to user",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const asker = session(h, "job_orchestrator", "node22");
    const about = permission(asker.id);
    refused(
      await h.call(
        "mail.send",
        { to: "user", kind: "notice", body: "x", about },
        asker.token,
      ),
      "invalid",
    );
    refused(
      await h.call(
        "mail.send",
        { to: "role:orchestrator", kind: "question", body: "x", about },
        asker.token,
      ),
      "invalid",
    );
    refused(
      await h.call(
        "mail.send",
        {
          to: "user",
          kind: "question",
          body: "x",
          about: { ...about, session: "01JQD00000000000000000ZZZZ" },
        },
        asker.token,
      ),
      "not_found",
    );
  },
);

test(
  "behaviour:MB-18 mail.read gives a question's resolution and resolved_by",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const asker = session(h, "job_orchestrator", "node22");
    holdLease(h, "job_orchestrator:node22", asker.id);
    const open = await ask(h, asker.token, { subject: "Open?" });
    const answered = await ask(h, asker.token, { subject: "Answered?" });
    const dismissed = await ask(h, asker.token, { subject: "Dismissed?" });
    const withdrawn = await ask(h, asker.token, { subject: "Withdrawn?" });
    await h.ok("mail.send", {
      to: `session:${asker.id}`,
      kind: "answer",
      reply_to: answered.id,
      body: "Yes.",
    });
    await h.ok("mail.dismiss", { id: dismissed.id });
    await h.ok(
      "mail.withdraw",
      { id: withdrawn.id, reason: "Sorted" },
      asker.token,
    );
    const pick = async (/** @type {any} */ m) => {
      const r = await userRead(h, m.id);
      return [r.resolution, r.resolved_by];
    };
    assert.deepEqual(await pick(open), [null, null]);
    assert.deepEqual(await pick(answered), ["answered", "user"]);
    assert.deepEqual(await pick(dismissed), ["dismissed", "user"]);
    assert.deepEqual(await pick(withdrawn), [
      "withdrawn",
      `session:${asker.id}`,
    ]);
    const notice = (await h.ok("mail.read", { box: "user" })).items.find(
      (/** @type {any} */ m) => m.kind === "notice",
    );
    assert.equal(notice.resolution, null);
  },
);

test(
  "behaviour:MB-19 a dismissal reaches the job orchestrator's box after the asker ended, else the orchestrator's",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const asker = session(h, "worker", "node22");
    const q1 = await ask(h, asker.token, { subject: "One?" });
    const q2 = await ask(h, asker.token, { subject: "Two?" });
    h.w.state.db
      .prepare("UPDATE sessions SET state = 'ended', ended_at = 1 WHERE id = ?")
      .run(asker.id);
    const lead = session(h, "job_orchestrator", "node22");
    holdLease(h, "job_orchestrator:node22", lead.id);
    assert.equal(
      (await h.ok("mail.dismiss", { id: q1.id })).box,
      "role:job_orchestrator:node22",
    );
    h.w.state.db
      .prepare("DELETE FROM role_leases WHERE role = 'job_orchestrator:node22'")
      .run();
    assert.equal(
      (await h.ok("mail.dismiss", { id: q2.id })).box,
      "role:orchestrator",
    );
  },
);
