// SE-1b: the session registry, second part: session.done, session.release,
// session.list, lost-session reconciliation and token revocation (api
// `commands/sessions.md`, behaviour `runs-sessions.md` and `auth.md`, plugin
// `host.md` sections 2 and 3).

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  createSessionReconciler,
  createWorktreeSweep,
} from "../../../src/core/sessions/index.js";
import { runGit } from "../../helpers/git.js";
import { OPTS, openSessionsHarness } from "./harness.js";

const HOUR = 3600000;

/** @param {any} res @param {string} code @param {number} [status] */
function refused(res, code, status) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
  if (status !== undefined) assert.equal(res.status, status);
}

/** @param {any} h */
const workPath = (h) => path.resolve(h.w.dataDir, "..", "work");

/** @param {string} result */
function reportInput(result, run = "1") {
  return {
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
      "- Regenerated package-lock.json.",
      "",
      "## Evidence",
      "",
      "npm test passes.",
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
  };
}

/**
 * Registers the orchestrator and starts a worker for a new planned run.
 * Resolves with the orchestrator result, the run id, the worker session and
 * the worker's token.
 * @param {any} h
 * @param {Record<string, unknown>} [placement]
 */
async function worker(h, placement) {
  const orch = await h.orchestrator();
  const run = await h.plannedRun();
  const result = await h.ok(
    "session.start",
    {
      role: "worker",
      job: "node22",
      run,
      placement: placement ?? { kind: "folder", path: workPath(h) },
    },
    orch.token,
  );
  const [spawn] = h.plugins.params("spawn").slice(-1);
  return {
    orch,
    run,
    session: result.session,
    token: /** @type {string} */ (spawn.env.PLEXUS_TOKEN),
  };
}

/** @param {any} h @param {string} box */
const box = (h, box) =>
  h
    .all("SELECT * FROM messages WHERE mailbox = ? ORDER BY seq", box)
    .map((/** @type {any} */ m) => ({ ...m, data: JSON.parse(m.data) }));

/** @param {any} h */
function reconciler(h) {
  const r = createSessionReconciler(h.sessions);
  return () => r.reconcile(h.w.wp);
}

/** @param {any} h @param {string} run */
async function reportAndDone(h, run, result = "partial") {
  await h.ok("run.report", reportInput(result, run));
}

test(
  "behaviour:RS-06 a worker whose run has no report is refused conflict by session.done",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { session, token } = await worker(h);
    refused(await h.call("session.done", {}, token), "conflict");
    assert.equal(h.row(session.id).done_at, null);
  },
);

test(
  "behaviour:RS-07 a worker with a partial report calls session.done: run partial, worker_done in report_to, done_at set, still live",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { session, token, run } = await worker(h);
    await reportAndDone(h, run, "partial");
    const s = await h.ok("session.done", {}, token);
    assert.equal(s.state, "live");
    assert.notEqual(s.done_at, null);
    assert.equal((await h.runJson(run)).status, "partial");
    const msgs = box(h, "role:orchestrator");
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].kind, "worker_done");
    assert.equal(msgs[0].session, session.id);
    assert.deepEqual(msgs[0].data, { job: "node22", run, result: "partial" });
    assert.ok(h.events().some((e) => e.type === "session.done"));
  },
);

test(
  "behaviour:RS-08 with completion_push true, session.done writes worker_done and send is not called",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { host: { completion_push: true } });
    const { token, run } = await worker(h);
    await reportAndDone(h, run, "done");
    await h.ok("session.done", {}, token);
    assert.equal(box(h, "role:orchestrator").length, 1);
    assert.equal(h.plugins.params("send").length, 0);
  },
);

test(
  "behaviour:RS-28 session.done warns of unread messages in the session's own box and stops warning once they are acknowledged",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { session, token, run } = await worker(h);
    await reportAndDone(h, run, "done");
    for (const body of ["first", "second"]) {
      await h.ok("mail.send", {
        to: `session:${session.id}`,
        kind: "chat",
        body,
      });
    }
    const s = await h.ok("session.done", {}, token);
    assert.notEqual(s.done_at, null);
    assert.equal(s.state, "live");
    assert.match(s.warning, /2 unread messages in session:/);
    const last = box(h, `session:${session.id}`).at(-1).seq;
    await h.ok("mail.ack", { upto: last }, token);
    const again = await h.ok("session.done", {}, token);
    assert.equal("warning" in again, false);
  },
);

test(
  "behaviour:RS-29 session.done gives no warning when the session's own box is empty",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { token, run } = await worker(h);
    await reportAndDone(h, run, "done");
    const s = await h.ok("session.done", {}, token);
    assert.equal("warning" in s, false);
  },
);

test(
  "behaviour:RS-09 releasing a live worker with a running run abandons the run and ends the session",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, session, run } = await worker(h);
    const s = await h.ok(
      "session.release",
      { session: session.id },
      orch.token,
    );
    assert.equal(s.state, "ended");
    assert.equal(h.row(session.id).end_reason, "released");
    assert.equal((await h.runJson(run)).status, "abandoned");
    const [rel] = h.plugins.params("release");
    assert.equal(rel.ref.id, `h-${session.id}`);
    assert.equal(rel.children, "keep");
    assert.equal(rel.worktree, "keep");
  },
);

test(
  "behaviour:RS-10 a host that refuses release makes session.release conflict and the session stays live",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, {
      host: {
        releaseFails: { ok: false, code: "refused", reason: "has children" },
      },
    });
    const { orch, session, run } = await worker(h);
    const res = await h.call(
      "session.release",
      { session: session.id },
      orch.token,
    );
    refused(res, "conflict");
    assert.equal(res.error.details.reason, "has children");
    assert.equal(h.row(session.id).state, "live");
    assert.equal((await h.runJson(run)).status, "running");
  },
);

test(
  "behaviour:RS-11 absent from two host lists makes a live session lost with a notice; one absence keeps it live; reappearing makes it live",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { session } = await worker(h);
    const reconcile = reconciler(h);
    h.host.listed = [{ id: "o-1", liveness: "idle" }];
    await reconcile();
    assert.equal(h.row(session.id).state, "live");
    await reconcile();
    assert.equal(h.row(session.id).state, "lost");
    const notices = box(h, "role:orchestrator").filter(
      (m) => m.kind === "notice",
    );
    assert.equal(notices.length, 1);
    assert.equal(notices[0].session, session.id);
    h.host.listed.push({ id: `h-${session.id}`, liveness: "running" });
    await reconcile();
    assert.equal(h.row(session.id).state, "live");
    // A miss after reappearing starts a new count.
    h.host.listed.pop();
    await reconcile();
    assert.equal(h.row(session.id).state, "live");
  },
);

test(
  "iter:IDLE-CHAT-1 a lost session that calls with its own token is live again at once and the call is answered",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const orch = await h.orchestrator();
    const reconcile = reconciler(h);
    h.host.listed = [];
    await reconcile();
    await reconcile();
    assert.equal(h.row(orch.session.id).state, "lost");
    h.w.clock.advance(HOUR);
    await h.ok("job.list", {}, orch.token);
    const row = h.row(orch.session.id);
    assert.equal(row.state, "live");
    assert.equal(row.last_seen_at, h.w.clock.nowMs());
    const states = () =>
      h
        .all("SELECT * FROM events WHERE type = 'session.state' ORDER BY seq")
        .filter((/** @type {any} */ e) => e.session === orch.session.id)
        .map((/** @type {any} */ e) => [e.actor, JSON.parse(e.data).to]);
    assert.deepEqual(states().at(-1), [`session:${orch.session.id}`, "live"]);
    const n = states().length;
    await h.ok("job.list", {}, orch.token);
    assert.equal(states().length, n);
  },
);

test(
  "iter:IDLE-CHAT-2 a session that ended for being lost too long stays ended when it calls",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const orch = await h.orchestrator();
    const reconcile = reconciler(h);
    h.host.listed = [];
    await reconcile();
    await reconcile();
    h.w.clock.advance(25 * HOUR);
    await reconcile();
    refused(await h.call("job.list", {}, orch.token), "forbidden");
    assert.equal(h.row(orch.session.id).state, "ended");
  },
);

test(
  "a session never confirmed is ended by the reconciler after sessions.start_timeout",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { session } = await worker(h);
    const reconcile = reconciler(h);
    h.host.listed = [{ id: `h-${session.id}`, liveness: "running" }];
    h.w.state.db
      .prepare(
        "UPDATE sessions SET state = 'starting', started_at = NULL WHERE id = ?",
      )
      .run(session.id);
    h.w.clock.advance(9 * 60_000);
    await reconcile();
    assert.equal(h.row(session.id).state, "starting");
    h.w.clock.advance(2 * 60_000);
    await reconcile();
    const row = h.row(session.id);
    assert.equal(row.state, "ended");
    assert.equal(row.end_reason, "start_timeout");
  },
);

test(
  "behaviour:RS-12 a session lost for 25 hours is ended (lost) and its leases are freed",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const orch = await h.orchestrator();
    const reconcile = reconciler(h);
    h.host.listed = [];
    await reconcile();
    await reconcile();
    assert.equal(h.row(orch.session.id).state, "lost");
    h.w.clock.advance(23 * HOUR);
    await reconcile();
    assert.equal(h.row(orch.session.id).state, "lost");
    h.w.clock.advance(2 * HOUR);
    await reconcile();
    const row = h.row(orch.session.id);
    assert.equal(row.state, "ended");
    assert.equal(row.end_reason, "lost");
    assert.equal(h.all("SELECT * FROM role_leases").length, 0);
  },
);

test(
  "behaviour:RS-13 a disabled host plugin changes no session state on reconciliation",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { session, orch } = await worker(h);
    const reconcile = reconciler(h);
    h.host.down = { ok: false, code: "unavailable", reason: "disabled" };
    await reconcile();
    await reconcile();
    await reconcile();
    assert.equal(h.row(session.id).state, "live");
    assert.equal(h.row(orch.session.id).state, "live");
    // `list` unsupported changes nothing either.
    h.host.down = null;
    h.host.listed = null;
    await reconcile();
    await reconcile();
    assert.equal(h.row(session.id).state, "live");
  },
);

test(
  "behaviour:RS-19 releasing a session whose worktree Plexus did not create tells the host worktree keep",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, session } = await worker(h);
    await h.ok("session.release", { session: session.id }, orch.token);
    assert.equal(h.plugins.params("release")[0].worktree, "keep");
    assert.ok(h.logged.some((l) => /W1/.test(l.message)));
  },
);

/**
 * A repository with a merged branch and a Plexus-created worktree of it.
 * @param {any} h
 */
async function plexusWorktree(h) {
  const repo = path.resolve(h.w.dataDir, "..", "repo");
  await fs.mkdir(repo, { recursive: true });
  // Few git calls: each is a process spawn, and on Windows each costs about a
  // second under load. `runGit` supplies the identity, so no `git config`.
  await runGit(repo, ["init", "--initial-branch", "main"]);
  await runGit(repo, ["commit", "--allow-empty", "-m", "init"]);
  h.host.worktreeRefs = true;
  const w = await worker(h, {
    kind: "new_worktree",
    repo,
    branch: "feature/node22",
    base: "main",
  });
  const wt = /** @type {string} */ (w.session.host_ref.worktree);
  await fs.mkdir(path.dirname(wt), { recursive: true });
  await runGit(repo, ["worktree", "add", "-b", "feature/node22", wt]);
  return { ...w, repo, wt };
}

test(
  "behaviour:RS-20 releasing a clean, merged, Plexus-created worktree tells the host remove and sets removed_at",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, session, wt } = await plexusWorktree(h);
    await h.ok("session.release", { session: session.id }, orch.token);
    assert.equal(h.plugins.params("release")[0].worktree, "remove");
    const [row] = h.all("SELECT * FROM worktrees");
    assert.equal(row.path, path.resolve(wt));
    assert.notEqual(row.removed_at, null);
  },
);

/**
 * A worktree whose branch has a commit its base lacks (a squash merge leaves
 * it so), and a sent `pr.create` action for the branch.
 * @param {any} h
 * @param {{ pr?: boolean, job?: string }} [options]
 */
async function squashedWorktree(h, { pr = true, job = "node22" } = {}) {
  const w = await plexusWorktree(h);
  await runGit(w.wt, ["commit", "--allow-empty", "-m", "feature work"]);
  if (pr) {
    await h.w.state.writeTransaction((/** @type {any} */ tx) => {
      const at = h.w.clock.nowMs();
      tx.db
        .prepare(
          `INSERT INTO actions (id, job, integration, action, target, content, summary, state,
             content_sha256, drafted_by, created_at, updated_at, submitted_at, sent_at, result, approval)
           VALUES (?, ?, 'github', 'pr.create', ?, '"# t"', 's', 'sent', ?, 'user', ?, ?, ?, ?, ?, '{"by":"user"}')`,
        )
        .run(
          "01JQ9C4RXT2M8B5K7Q3W1Z6Y0D",
          job,
          JSON.stringify({
            repo: "example-org/app",
            head: "feature/node22",
            base: "main",
          }),
          "0".repeat(64),
          at,
          at,
          at,
          at + 1000,
          JSON.stringify({
            ok: true,
            url: "https://github.com/example-org/app/pull/7",
            external_id: "example-org/app#7",
          }),
        );
    });
  }
  return w;
}

/** @param {any} h */
const sweeper = (h) => {
  const s = createWorktreeSweep(h.sessions);
  return () => s.sweep(h.w.wp);
};

test(
  "behaviour:RS-24 the sweep removes the worktree of an ended session whose pull request has merged, though the branch is not an ancestor",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { host: { prLabel: "open" } });
    const { orch, session, wt, repo } = await squashedWorktree(h);
    h.w.clock.advance(5000);
    await h.ok("session.release", { session: session.id }, orch.token);
    assert.equal(h.plugins.params("release")[0].worktree, "keep");
    assert.ok(h.logged.some((l) => /W4/.test(l.message)));
    h.host.prLabel = "merged";
    await sweeper(h)();
    const releases = h.plugins.params("release");
    assert.equal(releases.length, 2);
    assert.equal(releases[1].worktree, "remove");
    assert.equal(releases[1].children, "keep");
    const [row] = h.all("SELECT * FROM worktrees");
    assert.equal(row.path, path.resolve(wt));
    assert.notEqual(row.removed_at, null);
    // `git branch -d` keeps the squash-merged branch.
    const branches = await runGit(repo, ["branch", "--list", "feature/node22"]);
    assert.match(branches.stdout, /feature\/node22/);
  },
);

// One test per case: each opens its own harness and real git folders, which
// together took most of a 60 s budget on a loaded Windows runner.
for (const [pr, label, what] of /** @type {const} */ ([
  [true, "open", "an open pull request"],
  [true, null, "an unreachable integration"],
  [false, "merged", "no pr.create action"],
])) {
  test(
    `behaviour:RS-25 the sweep removes nothing for ${what}`,
    OPTS,
    async (t) => {
      const h = await openSessionsHarness(t, { host: { prLabel: label } });
      const { orch, session } = await squashedWorktree(h, { pr });
      await h.ok("session.release", { session: session.id }, orch.token);
      await sweeper(h)();
      assert.equal(h.plugins.params("release").length, 1, `${pr} ${label}`);
      assert.equal(h.all("SELECT * FROM worktrees")[0].removed_at, null);
    },
  );
}

test(
  "behaviour:RS-25 the sweep ignores a pr.create action of another job",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { host: { prLabel: "open" } });
    const { orch, session } = await squashedWorktree(h, { job: "other" });
    await h.ok("session.release", { session: session.id }, orch.token);
    h.host.prLabel = "merged";
    await sweeper(h)();
    assert.equal(h.plugins.params("release").length, 1);
  },
);

test(
  "behaviour:RS-26 the sweep never touches a worktree that a live session records",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { host: { prLabel: "merged" } });
    await squashedWorktree(h);
    await sweeper(h)();
    assert.equal(h.plugins.params("release").length, 0);
    assert.equal(h.all("SELECT * FROM worktrees")[0].removed_at, null);
  },
);

test(
  "behaviour:RS-27 the sweep keeps a merged worktree that is dirty",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { host: { prLabel: "open" } });
    const { orch, session, wt } = await squashedWorktree(h);
    await h.ok("session.release", { session: session.id }, orch.token);
    await fs.writeFile(path.join(wt, "scratch.txt"), "x\n");
    h.host.prLabel = "merged";
    await sweeper(h)();
    assert.equal(h.plugins.params("release").length, 1);
    assert.equal(h.all("SELECT * FROM worktrees")[0].removed_at, null);
  },
);

test(
  "behaviour:RS-27 a host refusal leaves the row for the next sweep",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { host: { prLabel: "open" } });
    const { orch, session } = await squashedWorktree(h);
    await h.ok("session.release", { session: session.id }, orch.token);
    h.host.releaseFails = { ok: false, code: "refused", reason: "busy" };
    h.host.prLabel = "merged";
    await sweeper(h)();
    assert.equal(h.all("SELECT * FROM worktrees")[0].removed_at, null);
    h.host.releaseFails = null;
    h.host.prLabel = "merged";
    await sweeper(h)();
    assert.notEqual(h.all("SELECT * FROM worktrees")[0].removed_at, null);
  },
);

test(
  "auth:AUTH-02 a released worker's token is refused 401",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, session, token } = await worker(h);
    await h.ok("auth.whoami", {}, token);
    await h.ok("session.release", { session: session.id }, orch.token);
    refused(await h.call("auth.whoami", {}, token), "forbidden", 401);
  },
);

test(
  "auth:AUTH-03 a lost session's token still works: the call makes the session live, and it stays live once its host lists it",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { session, token } = await worker(h);
    const reconcile = reconciler(h);
    h.host.listed = [{ id: "o-1", liveness: "idle" }];
    await reconcile();
    await reconcile();
    assert.equal(h.row(session.id).state, "lost");
    const who = await h.ok("auth.whoami", {}, token);
    assert.equal(who.session.id, session.id);
    assert.equal(h.row(session.id).state, "live");
    h.host.listed.push({ id: `h-${session.id}`, liveness: "idle" });
    await reconcile();
    assert.equal(h.row(session.id).state, "live");
  },
);

test(
  "api:C14 session S is released, then calls job.log with its old token: 401",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, session, token } = await worker(h);
    await h.ok("session.release", { session: session.id }, orch.token);
    refused(
      await h.call("job.log", { id: "node22", text: "hello" }, token),
      "forbidden",
      401,
    );
  },
);

test(
  "api:SM3 session.done by a worker without a report is conflict; after run.report it succeeds and the parent box has one worker_done",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { token, run } = await worker(h);
    refused(await h.call("session.done", {}, token), "conflict");
    await h.ok("run.report", reportInput("done", run), token);
    await h.ok("session.done", {}, token);
    const done = box(h, "role:orchestrator").filter(
      (m) => m.kind === "worker_done",
    );
    assert.equal(done.length, 1);
  },
);

test(
  "plan:SE-1b-1 session.list filters by state, role, job, id and lease, newest first, with pages",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, session } = await worker(h);
    h.w.clock.advance(1000);
    const run2 = await h.plannedRun();
    const second = (
      await h.ok(
        "session.start",
        {
          role: "worker",
          job: "node22",
          run: run2,
          placement: { kind: "folder", path: workPath(h) },
        },
        orch.token,
      )
    ).session;
    await h.ok("session.release", { session: session.id }, orch.token);

    const all = await h.ok("session.list", {});
    assert.deepEqual(
      all.items.map((/** @type {any} */ s) => s.id),
      [second.id, session.id, orch.session.id],
    );
    const live = await h.ok("session.list", { state: ["live"] });
    assert.deepEqual(
      live.items.map((/** @type {any} */ s) => s.id),
      [second.id, orch.session.id],
    );
    const workers = await h.ok("session.list", { role: "worker" });
    assert.equal(workers.items.length, 2);
    const leased = await h.ok("session.list", { lease: true });
    assert.deepEqual(
      leased.items.map((/** @type {any} */ s) => s.id),
      [orch.session.id],
    );
    assert.equal(leased.items[0].lease, "orchestrator");
    const byShort = await h.ok("session.list", { id: [second.id.slice(-8)] });
    assert.deepEqual(
      byShort.items.map((/** @type {any} */ s) => s.id),
      [second.id],
    );
    const byJob = await h.ok("session.list", { job: "node22" });
    assert.equal(byJob.items.length, 2);

    const p1 = await h.ok("session.list", { limit: 2 });
    assert.equal(p1.items.length, 2);
    assert.notEqual(p1.next_cursor, null);
    const p2 = await h.ok("session.list", { limit: 2, cursor: p1.next_cursor });
    assert.deepEqual(
      p2.items.map((/** @type {any} */ s) => s.id),
      [orch.session.id],
    );
    assert.equal(p2.next_cursor, null);
    // An agent may list too.
    assert.equal((await h.ok("session.list", {}, orch.token)).items.length, 3);
  },
);

test(
  "plan:SE-1b-2 a repeated session.done returns the session and writes one message",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { token, run } = await worker(h);
    await reportAndDone(h, run, "done");
    const first = await h.ok("session.done", {}, token);
    h.w.clock.advance(1000);
    const again = await h.ok("session.done", {}, token);
    assert.equal(again.done_at, first.done_at);
    assert.equal(box(h, "role:orchestrator").length, 1);
  },
);

test(
  "plan:SE-1b-3 session.done naming another session is forbidden for an agent; ended or lost is conflict",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, session, token, run } = await worker(h);
    refused(
      await h.call("session.done", { session: orch.session.id }, token),
      "forbidden",
    );
    refused(await h.call("session.done", { session: "ZZZZZZZZ" }), "not_found");
    await reportAndDone(h, run, "done");
    await h.ok("session.release", { session: session.id }, orch.token);
    refused(await h.call("session.done", { session: session.id }), "conflict");
  },
);

test(
  "plan:SE-1b-4 a done session absent from a host list is ended (exited) with no lost notice",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { session, token, run } = await worker(h);
    await reportAndDone(h, run, "done");
    await h.ok("session.done", {}, token);
    h.host.listed = [{ id: "o-1", liveness: "idle" }];
    await reconciler(h)();
    const row = h.row(session.id);
    assert.equal(row.state, "ended");
    assert.equal(row.end_reason, "exited");
    assert.equal(
      box(h, "role:orchestrator").filter((m) => m.kind === "notice").length,
      0,
    );
    assert.equal((await h.runJson(run)).status, "done");
  },
);

test(
  "plan:SE-1b-5 a session exited in one host list is lost",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { session } = await worker(h);
    h.host.listed = [
      { id: "o-1", liveness: "idle" },
      { id: `h-${session.id}`, liveness: "exited" },
    ];
    await reconciler(h)();
    assert.equal(h.row(session.id).state, "lost");
  },
);

test(
  "plan:SE-1b-6 session.release is forbidden for an unrelated agent and allowed for the session itself; an ended session is returned unchanged",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, session, token } = await worker(h);
    const run2 = await h.plannedRun();
    await h.ok(
      "session.start",
      {
        role: "worker",
        job: "node22",
        run: run2,
        placement: { kind: "folder", path: workPath(h) },
      },
      orch.token,
    );
    const [spawn2] = h.plugins.params("spawn").slice(-1);
    refused(
      await h.call(
        "session.release",
        { session: session.id },
        spawn2.env.PLEXUS_TOKEN,
      ),
      "forbidden",
    );
    const ended = await h.ok("session.release", { session: session.id }, token);
    assert.equal(ended.state, "ended");
    const again = await h.ok("session.release", { session: session.id });
    assert.deepEqual(again, ended);
    assert.equal(h.plugins.params("release").length, 1);
  },
);

test(
  "plan:SE-1b-7 a job orchestrator's session.done writes a notice with session and job set to report_to",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const orch = await h.orchestrator();
    const jo = await h.ok(
      "session.start",
      {
        role: "job_orchestrator",
        job: "node22",
        placement: { kind: "folder", path: workPath(h) },
      },
      orch.token,
    );
    const [spawn] = h.plugins.params("spawn").slice(-1);
    await h.ok("session.done", {}, spawn.env.PLEXUS_TOKEN);
    const msgs = box(h, "role:orchestrator");
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].kind, "notice");
    assert.equal(msgs[0].session, jo.session.id);
    assert.equal(msgs[0].job, "node22");
  },
);

test(
  "plan:SE-1b-8 a dirty Plexus-created worktree is kept on release (W3)",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, session, wt } = await plexusWorktree(h);
    await fs.writeFile(path.join(wt, "untracked.txt"), "x\n");
    await h.ok("session.release", { session: session.id }, orch.token);
    assert.equal(h.plugins.params("release")[0].worktree, "keep");
    assert.equal(h.all("SELECT * FROM worktrees")[0].removed_at, null);
    assert.ok(h.logged.some((l) => /W3/.test(l.message)));
  },
);

test(
  "plan:SE-1b-9 the recovery hook and the scheduler job reconcile sessions",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { session } = await worker(h);
    const r = createSessionReconciler(h.sessions);
    h.host.listed = [{ id: "o-1", liveness: "idle" }];
    await r.hook(/** @type {any} */ ({ writePath: h.w.wp }));
    await r.job(/** @type {any} */ ({ writePath: h.w.wp }));
    assert.equal(h.row(session.id).state, "lost");
  },
);

test(
  "plan:WT-1-3 a run abandoned by release before its report takes one late report from its coordinator, not from another agent",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, session, run, token } = await worker(h);
    // A second worker: an agent that is neither the run's session nor its coordinator.
    const other = await h.plannedRun();
    await h.ok(
      "session.start",
      {
        role: "worker",
        job: "node22",
        run: other,
        placement: { kind: "folder", path: workPath(h) },
      },
      orch.token,
    );
    const otherToken = h.plugins.params("spawn").at(-1).env.PLEXUS_TOKEN;
    await h.ok("session.release", { session: session.id }, orch.token);
    assert.equal((await h.runJson(run)).status, "abandoned");
    // The released worker's token is refused; another agent is forbidden.
    assert.equal(
      (await h.call("run.report", reportInput("done", run), token)).ok,
      false,
    );
    refused(
      await h.call("run.report", reportInput("done", run), otherToken),
      "forbidden",
    );
    const ok = await h.ok("run.report", reportInput("done", run), orch.token);
    assert.equal(ok.status, "done");
    assert.equal((await h.runJson(run)).status, "done");
    const moved = h
      .events()
      .filter((/** @type {any} */ e) => e.type === "run.status")
      .at(-1);
    assert.deepEqual(moved.data, { from: "abandoned", to: "done" });
    assert.equal(moved.actor, `session:${orch.session.id}`);
    // Once reported, it is closed again: the coordinator may not replace it.
    refused(
      await h.call("run.report", reportInput("failed", run), orch.token),
      "forbidden",
    );
    assert.equal((await h.runJson(run)).status, "done");
  },
);

test(
  "plan:WT-1-3c the user records a late report on a run abandoned before its report",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, session, run } = await worker(h);
    await h.ok("session.release", { session: session.id }, orch.token);
    const ok = await h.ok("run.report", reportInput("partial", run));
    assert.equal(ok.status, "partial");
    assert.match(
      /** @type {string} */ (
        await h.w.read(`jobs/node22/runs/${run}/report.md`)
      ),
      /^result: partial$/m,
    );
  },
);

/**
 * @param {any} h
 * @param {string} id
 * @param {string} by The `drafted_by` actor.
 */
function insertDraft(h, id, by) {
  h.w.state.db
    .prepare(
      `INSERT INTO actions (id, integration, action, target, content, summary, state,
         content_sha256, drafted_by, created_at, updated_at)
       VALUES (?, 'github', 'comment', '{}', '"x"', 's', 'draft', ?, ?, 0, 0)`,
    )
    .run(id, "0".repeat(64), by);
}

/** @param {any} h @param {string} id */
const actionState = (h, id) =>
  h.all("SELECT state FROM actions WHERE id = ?", id)[0].state;

const DRAFT_1 = "01JQ9C4RXT2M8B5K7Q3W1Z6Y01";
const DRAFT_2 = "01JQ9C4RXT2M8B5K7Q3W1Z6Y02";

test(
  "behaviour:AC-38 releasing a session discards its drafts as the server and notices the job's box",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, session } = await worker(h);
    insertDraft(h, DRAFT_1, `session:${session.id}`);
    insertDraft(h, DRAFT_2, `session:${orch.session.id}`);

    await h.ok("session.release", { session: session.id }, orch.token);

    assert.equal(actionState(h, DRAFT_1), "discarded");
    assert.equal(actionState(h, DRAFT_2), "draft");
    const log = h.all(
      "SELECT actor, data FROM actions_log WHERE action_id = ?",
      DRAFT_1,
    )[0];
    assert.equal(log.actor, "server");
    assert.equal(JSON.parse(log.data).note, "Never submitted");
    assert.ok(
      h
        .events()
        .some(
          (e) =>
            e.type === "action.state" &&
            e.data.action_id === DRAFT_1 &&
            e.data.to === "discarded",
        ),
    );
    const notices = box(h, "role:orchestrator").filter(
      (m) => m.action_id === DRAFT_1,
    );
    assert.equal(notices.length, 1);
    assert.equal(notices[0].kind, "notice");
    assert.deepEqual(notices[0].data, {
      state: "discarded",
      note: "Never submitted",
    });
  },
);

test(
  "behaviour:AC-39 a done session that exits is reconciled ended and its drafts discarded; a lost session keeps them until it ends",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { session, token, run } = await worker(h);
    insertDraft(h, DRAFT_1, `session:${session.id}`);
    const reconcile = reconciler(h);
    h.host.listed = [{ id: "o-1", liveness: "idle" }];
    await reconcile();
    await reconcile();
    assert.equal(h.row(session.id).state, "lost");
    assert.equal(actionState(h, DRAFT_1), "draft");

    h.w.clock.advance(25 * HOUR);
    await reconcile();
    assert.equal(h.row(session.id).state, "ended");
    assert.equal(h.row(session.id).end_reason, "lost");
    assert.equal(actionState(h, DRAFT_1), "discarded");

    const second = await worker(h);
    insertDraft(h, DRAFT_2, `session:${second.session.id}`);
    await reportAndDone(h, second.run, "done");
    await h.ok("session.done", {}, second.token);
    assert.equal(actionState(h, DRAFT_2), "draft");
    h.host.listed = [{ id: "o-1", liveness: "idle" }];
    await reconcile();
    assert.equal(h.row(second.session.id).end_reason, "exited");
    assert.equal(actionState(h, DRAFT_2), "discarded");
    assert.ok(token && run);
  },
);
