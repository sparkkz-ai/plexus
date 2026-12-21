// SE-5: the role protocols as the server sees them (behaviour `roles.md`).
// Covered by earlier items and not rebuilt here: RL-01 (`behaviour:RL-01`),
// RL-04 (`behaviour:RL-04`) in sessions/leases/leases.test.js, and RL-03 by
// `api:C17` in the same file (a worker's `state.set` is refused forbidden).

import assert from "node:assert/strict";
import test from "node:test";
import { OPTS, openRolesHarness } from "../needs-you/harness.js";

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

/** @param {any} h @param {string} mailbox */
const box = (h, mailbox) =>
  h.all("SELECT * FROM messages WHERE mailbox = ? ORDER BY seq", mailbox);

/** @param {string} result @param {string} run */
const report = (result, run) => ({
  job: "node22",
  run,
  result,
  context: { used: "40%", fresh_recommended: false },
  body: [
    "## Result",
    "",
    `${result}: the lockfile is updated.`,
    "",
    "## What was done",
    "",
    "- Updated it.",
    "",
    "## Evidence",
    "",
    "Tests pass.",
    "",
    "## Open questions",
    "",
    "None.",
    "",
    "## Proposed outward actions",
    "",
    "None.",
    "",
    "## Context",
    "",
    "40% used.",
    "",
  ].join("\n"),
});

/**
 * A job orchestrator of node22 and a worker of a new run, both started by a
 * registered orchestrator.
 * @param {any} h
 */
async function team(h) {
  const orch = await h.orchestrator();
  const placement = { kind: "folder", path: h.w.dataDir };
  const jo = await h.ok(
    "session.start",
    { role: "job_orchestrator", job: "node22", placement },
    orch.token,
  );
  const joToken = h.plugins.params("spawn").at(-1).env.PLEXUS_TOKEN;
  const run = await h.plannedRun();
  const wk = await h.ok(
    "session.start",
    { role: "worker", job: "node22", run, placement },
    orch.token,
  );
  const workerToken = h.plugins.params("spawn").at(-1).env.PLEXUS_TOKEN;
  return {
    orch,
    jo: { id: jo.session.id, token: joToken },
    worker: { id: wk.session.id, token: workerToken, run },
  };
}

test(
  "behaviour:RL-02 a reviewer credential is refused job.setSection, outbox.draft and session.start",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const r = h.reviewerSession((await h.draft()).id);
    refused(
      await h.call(
        "job.setSection",
        { id: "node22", section: "Notes", content: "x" },
        r.token,
      ),
      "forbidden",
    );
    refused(
      await h.call(
        "outbox.draft",
        {
          integration: "github",
          action: "comment",
          target: { repo: "example-org/app", number: 412 },
          content: "x",
          summary: "x",
        },
        r.token,
      ),
      "forbidden",
    );
    refused(
      await h.call(
        "session.start",
        { role: "worker", job: "node22", run: "1" },
        r.token,
      ),
      "forbidden",
    );
  },
);

test(
  "behaviour:RL-05 an orchestrator that lost the lease is refused outbox.approveFromChat",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const orch = await h.orchestrator();
    const s = await h.ok("outbox.submit", { id: (await h.draft()).id });
    h.w.state.db
      .prepare("DELETE FROM role_leases WHERE role = 'orchestrator'")
      .run();
    refused(
      await h.call(
        "outbox.approveFromChat",
        { id: s.id, content_sha256: s.content_sha256, words: "yes, send it" },
        orch.token,
      ),
      "forbidden",
    );
    assert.equal(
      h.w.all("SELECT state FROM actions WHERE id = ?", s.id)[0].state,
      "submitted",
    );
  },
);

test(
  "behaviour:RL-06 a job orchestrator's session.done and session.release notify report_to and free the lease",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const { jo } = await team(h);
    const lease = () =>
      h.all(
        "SELECT session FROM role_leases WHERE role = 'job_orchestrator:node22'",
      );
    assert.equal(lease()[0]?.session, jo.id);
    await h.ok("session.done", {}, jo.token);
    const notices = box(h, "role:orchestrator").filter(
      (/** @type {any} */ m) =>
        m.kind === "notice" && m.from_actor === `session:${jo.id}`,
    );
    assert.equal(notices.length, 1);
    await h.ok("session.release", { session: jo.id }, jo.token);
    assert.deepEqual(lease(), []);
  },
);

test(
  "behaviour:RL-07 an action is drafted_by the worker; its outcome notice goes to the worker while it lives, then to the job's role box",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const { worker } = await team(h);
    const first = await h.ok("outbox.draft", draftInput(), worker.token);
    assert.deepEqual(first.drafted_by, {
      credential: "agent",
      session: worker.id,
    });
    const s1 = await h.ok("outbox.submit", { id: first.id }, worker.token);
    await h.ok("outbox.approve", {
      id: s1.id,
      content_sha256: s1.content_sha256,
    });
    assert.equal(
      box(h, `session:${worker.id}`).filter(
        (/** @type {any} */ m) => m.action_id === s1.id,
      ).length,
      1,
    );
    const second = await h.ok(
      "outbox.draft",
      draftInput("Second."),
      worker.token,
    );
    const s2 = await h.ok("outbox.submit", { id: second.id }, worker.token);
    h.w.state.db
      .prepare("UPDATE sessions SET state = 'ended', ended_at = 1 WHERE id = ?")
      .run(worker.id);
    await h.ok("outbox.approve", {
      id: s2.id,
      content_sha256: s2.content_sha256,
    });
    const rows = h.all(
      "SELECT mailbox FROM messages WHERE action_id = ?",
      s2.id,
    );
    assert.deepEqual(
      rows.map((/** @type {any} */ m) => m.mailbox),
      ["role:job_orchestrator:node22"],
    );
  },
);

/** @param {string} [content] */
function draftInput(content = "Rebased on main.") {
  return {
    integration: "github",
    action: "comment",
    target: { repo: "example-org/app", number: 412 },
    content,
    summary: "Tell reviewers the PR is rebased",
    job: "node22",
  };
}

test(
  "behaviour:RL-08 end to end: a worker drafts and submits on an ask outlet, the user approves, the send is recorded and worker_done reaches the coordinator",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const { worker } = await team(h);
    const a = await h.ok("outbox.draft", draftInput(), worker.token);
    const s = await h.ok("outbox.submit", { id: a.id }, worker.token);
    assert.equal(s.awaiting, "user");
    refused(
      await h.call(
        "outbox.approve",
        { id: s.id, content_sha256: s.content_sha256 },
        worker.token,
      ),
      "forbidden",
    );
    const sent = await h.ok("outbox.approve", {
      id: s.id,
      content_sha256: s.content_sha256,
    });
    assert.equal(sent.state, "sent");
    assert.equal(h.fakePlugins.count("actions.send"), 1);
    await h.w.fire();
    assert.match(
      String(await h.w.read(`actions/2027-03/${s.id}.md`)),
      /state: sent/,
    );
    await h.ok("run.report", report("done", worker.run), worker.token);
    await h.ok("session.done", {}, worker.token);
    const done = box(h, "role:orchestrator").filter(
      (/** @type {any} */ m) => m.kind === "worker_done",
    );
    assert.equal(done.length, 1);
  },
);

test(
  "behaviour:RL-11 a worker that has reported and called session.done may still send a notice to report_to until released",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const { orch, worker } = await team(h);
    await h.ok("run.report", report("done", worker.run), worker.token);
    await h.ok("session.done", {}, worker.token);
    const body = `User has finished with run ${worker.run}; session can be released.`;
    await h.ok(
      "mail.send",
      {
        to: "role:job_orchestrator:node22",
        kind: "notice",
        run: worker.run,
        body,
      },
      worker.token,
    );
    const sent = box(h, "role:job_orchestrator:node22").filter(
      (/** @type {any} */ m) =>
        m.kind === "notice" && m.from_actor === `session:${worker.id}`,
    );
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body, body);
    await h.ok("session.release", { session: worker.id }, orch.token);
    refused(
      await h.call(
        "mail.send",
        {
          to: "role:job_orchestrator:node22",
          kind: "notice",
          body: "late",
        },
        worker.token,
      ),
      "forbidden",
    );
  },
);

test(
  "behaviour:RL-09 a job orchestrator is refused run.report for a run of its job",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const { jo, worker } = await team(h);
    refused(
      await h.call("run.report", report("done", worker.run), jo.token),
      "forbidden",
    );
  },
);

test(
  "plan:SE-5-4 only a job orchestrator or orchestrator may accept, dismiss or restore inbox items",
  OPTS,
  async (t) => {
    const h = await openRolesHarness(t);
    const { jo, worker } = await team(h);
    for (const name of ["inbox.accept", "inbox.dismiss", "inbox.restore"]) {
      refused(
        await h.call(
          name,
          { id: "01JQ9C4RXT2M8B5K7Q3W1Z6Y0D", job: "node22" },
          worker.token,
        ),
        "forbidden",
      );
      const res = await h.call(
        name,
        { id: "01JQ9C4RXT2M8B5K7Q3W1Z6Y0D", job: "node22" },
        jo.token,
      );
      assert.notEqual(res.error?.code, "forbidden", name);
    }
  },
);
