// Asking about a job (`job.ask`): who gets the question, and the user's
// conversation about the job (`job.conversation`).

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { BRIEF, OPTS, openSessionsHarness } from "./harness.js";

/** @param {any} h */
const talk = (h) => h.ok("job.conversation", { id: "node22" });

/** @param {any} h @param {string} [to] */
const ask = (h, to, question = "Where is this up to?") =>
  h.ok("job.ask", { id: "node22", question, ...(to ? { to } : {}) });

/** The job's cards count one open question or none. @param {any} h */
const pending = async (h) => (await h.ok("job.show", { id: "node22" })).pending;

/**
 * A live worker of a new run of node22, and its token.
 * @param {any} h @param {string} mode
 */
async function worker(h, mode) {
  const { run } = await h.ok("run.create", {
    job: "node22",
    brief: BRIEF,
    mode,
  });
  const { session } = await h.ok("session.start", {
    role: "worker",
    job: "node22",
    run,
    placement: {
      kind: "folder",
      path: path.resolve(h.w.dataDir, "..", "work"),
    },
  });
  return {
    id: session.id,
    token: h.plugins.params("spawn").at(-1).env.PLEXUS_TOKEN,
  };
}

test(
  "iter:ASK-5 a question goes to the interactive worker, else the job orchestrator, else the orchestrator, else a quick session; a standard worker is not asked",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const order = async () =>
      (await talk(h)).targets.map((/** @type {any} */ x) => x.to);
    assert.deepEqual((await talk(h)).targets, [
      { to: "quick", session: null, name: null },
    ]);
    await worker(h, "standard");
    assert.deepEqual(await order(), ["quick"]);
    const orch = await h.orchestrator();
    assert.deepEqual(await order(), ["orchestrator", "quick"]);
    const job = await h.ok("session.start", {
      role: "job_orchestrator",
      job: "node22",
    });
    assert.deepEqual(await order(), [
      "job_orchestrator",
      "orchestrator",
      "quick",
    ]);
    const w = await worker(h, "interactive");
    assert.deepEqual(await order(), [
      "worker",
      "job_orchestrator",
      "orchestrator",
      "quick",
    ]);

    const spawned = h.plugins.params("spawn").length;
    const first = await ask(h);
    assert.deepEqual(first, {
      message: first.message,
      to: "worker",
      session: w.id,
      started: false,
      instructions: null,
    });
    // The user can pick another.
    assert.equal((await ask(h, "job_orchestrator")).session, job.session.id);
    assert.equal((await ask(h, "orchestrator")).session, orch.session.id);
    assert.equal(h.plugins.params("spawn").length, spawned);
    assert.deepEqual(
      h.all(
        "SELECT mailbox, kind, from_actor FROM messages WHERE kind = 'request' ORDER BY seq",
      ),
      [
        `session:${w.id}`,
        "role:job_orchestrator:node22",
        "role:orchestrator",
      ].map((mailbox) => ({ mailbox, kind: "request", from_actor: "user" })),
    );
  },
);

test(
  "iter:ASK-6 an answer joins the conversation under its question and clears the card's open question; one whose worker ended is closed",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const w = await worker(h, "interactive");
    const q = await ask(h);
    assert.equal(await pending(h), 1);
    await h.ok(
      "mail.send",
      {
        to: "user",
        kind: "answer",
        reply_to: q.message,
        job: "node22",
        body: "Two tests left.",
      },
      w.token,
    );
    assert.equal(await pending(h), 0);
    const second = await ask(h, undefined, "And then?");
    const shape = async () =>
      (await talk(h)).items.map((/** @type {any} */ i) => [
        i.body,
        i.question,
        i.to,
        i.state,
      ]);
    assert.deepEqual(await shape(), [
      ["Where is this up to?", null, "worker", "answered"],
      ["Two tests left.", q.message, "worker", null],
      ["And then?", null, "worker", "waiting"],
    ]);
    h.sessions.state.db
      .prepare("UPDATE sessions SET state = 'ended', ended_at = 1 WHERE id = ?")
      .run(w.id);
    assert.equal((await shape())[2][3], "closed");
    assert.equal(await pending(h), 0);
    assert.notEqual(second.message, q.message);
  },
);

test(
  "iter:ASK-7 a quick session answers on the dashboard too, gets the next question in the same chat, and is replaced when it is gone",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const q = await ask(h);
    assert.equal(q.to, "quick");
    assert.equal(q.started, true);
    const { prompt } = h.plugins.params("spawn")[0];
    assert.ok(
      prompt.includes(`--kind answer --reply-to ${q.message} --job node22`),
      prompt,
    );
    // The session has only the file token.
    await h.ok(
      "mail.send",
      {
        to: "user",
        kind: "answer",
        reply_to: q.message,
        job: "node22",
        body: "Done.",
      },
      h.tokens.file,
    );
    const next = await ask(h, undefined, "Sure?");
    assert.equal(next.started, false);
    assert.equal(next.session, q.session);
    assert.equal(h.plugins.params("spawn").length, 1);
    const [sent, ...more] = h.plugins.params("send");
    assert.deepEqual(more, []);
    assert.ok(sent.text.startsWith("Sure?\n"), sent.text);
    assert.ok(sent.text.includes(next.message), sent.text);
    assert.deepEqual(
      (await talk(h)).items.map((/** @type {any} */ i) => [i.body, i.state]),
      [
        ["Where is this up to?", "answered"],
        ["Done.", null],
        ["Sure?", "waiting"],
      ],
    );
    // A question to it is no open question on the card.
    assert.equal(await pending(h), 0);

    const call = h.plugins.call;
    h.plugins.call = async (id, method, params) =>
      method === "send"
        ? { ok: false, code: "not_found", reason: "closed" }
        : call(id, method, params);
    const fresh = await ask(h, undefined, "Still there?");
    assert.equal(fresh.started, true);
    assert.notEqual(fresh.session, q.session);
  },
);

test(
  "iter:ASK-8 asking a role nobody holds is refused, as is an unknown job, and only the user asks",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const args = { id: "node22", question: "Why?" };
    const none = await h.call("job.ask", { ...args, to: "worker" });
    assert.equal(none.error.code, "conflict");
    const gone = await h.call("job.ask", { ...args, id: "nope" });
    assert.equal(gone.error.code, "not_found");
    const agent = await h.call("job.ask", args, h.tokens.file);
    assert.equal(agent.error.code, "forbidden");
    assert.deepEqual(h.all("SELECT * FROM messages"), []);
  },
);
