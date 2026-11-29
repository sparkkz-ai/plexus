// FU-14: `job.show` lists the job's runs and sessions (api `commands/jobs.md`
// job.show; registry `$defs/Job` runs and sessions).

import assert from "node:assert/strict";
import test from "node:test";
import { OPTS, openJobsHarness } from "./harness.js";

const BRIEF = "# Brief\n\n## Goal\n\nUpdate the lockfile.\n";

let seeded = 0;

/**
 * A session row as `session.start` would leave it.
 * @param {Awaited<ReturnType<typeof openJobsHarness>>} h
 * @param {{ role: string, job: string | null, run?: string | null, state?: string }} o
 */
function seedSession(h, o) {
  seeded += 1;
  const id = `01JQC0000000000000000${String(seeded).padStart(5, "0")}`;
  const at = h.w.clock.nowMs();
  h.w.state.db
    .prepare(
      `INSERT INTO sessions (id, role, job, run, name, host, runtime, host_ref, report_to,
         credential, token_sha256, state, created_at, started_at, ended_at)
       VALUES (?, ?, ?, ?, ?, 'host-fake', 'runtime-fake', ?, 'user', 'agent', ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      o.role,
      o.job,
      o.run ?? null,
      `s-${seeded}`,
      JSON.stringify({ host: "fake", id: `h-${seeded}` }),
      String(seeded).padStart(64, "0"),
      o.state ?? "live",
      at,
      at,
      o.state === "ended" ? at : null,
    );
  return id;
}

test("plan:FU-14-1", OPTS, async (t) => {
  // job.show lists the job's runs as RunSummary, newest first, as run.list
  // with job does; another job's runs are not listed.
  const h = await openJobsHarness(t);
  await h.ok("job.create", { id: "other", title: "Other job" });
  const first = await h.ok("run.create", { job: "node22", brief: BRIEF });
  h.w.clock.advance(60000);
  const second = await h.ok("run.create", {
    job: "node22",
    brief: BRIEF,
    tier: "deep",
  });
  await h.ok("run.create", { job: "other", brief: BRIEF });

  const shown = await h.ok("job.show", { id: "node22" });
  assert.deepEqual(shown.runs, [second, first]);
  const listed = await h.ok("run.list", { job: "node22" });
  assert.deepEqual(shown.runs, listed.items);

  const empty = await h.ok("job.create", { id: "fresh", title: "Fresh" });
  assert.deepEqual(empty.runs, []);
});

test("plan:FU-14-2", OPTS, async (t) => {
  // job.show lists the job's sessions as Session, newest first, ended ones
  // included, with the lease each holds; other jobs' and job-less sessions
  // are not listed.
  const h = await openJobsHarness(t);
  await h.ok("job.create", { id: "other", title: "Other job" });
  const run = await h.ok("run.create", { job: "node22", brief: BRIEF });
  const lead = seedSession(h, { role: "job_orchestrator", job: "node22" });
  h.w.state.db
    .prepare(
      "INSERT INTO role_leases (role, session, acquired_at) VALUES (?, ?, ?)",
    )
    .run("job_orchestrator:node22", lead, h.w.clock.nowMs());
  h.w.clock.advance(60000);
  const worker = seedSession(h, {
    role: "worker",
    job: "node22",
    run: run.run,
    state: "ended",
  });
  seedSession(h, { role: "job_orchestrator", job: "other" });
  seedSession(h, { role: "orchestrator", job: null });

  const shown = await h.ok("job.show", { id: "node22" });
  assert.deepEqual(
    shown.sessions.map((/** @type {any} */ s) => s.id),
    [worker, lead],
  );
  const [w, l] = shown.sessions;
  assert.equal(w.role, "worker");
  assert.equal(w.job, "node22");
  assert.equal(w.run, run.run);
  assert.equal(w.state, "ended");
  assert.equal(w.ended, "2027-03-03T10:03:00+00:00");
  assert.equal(w.lease, null);
  assert.equal(l.lease, "job_orchestrator:node22");
  assert.equal(l.started, "2027-03-03T10:02:00+00:00");
  assert.equal(l.unacked, 0);
  assert.equal(l.delivery_overdue, false);

  const fresh = await h.ok("job.show", { id: "other" });
  assert.equal(fresh.sessions.length, 1);
  assert.equal(fresh.sessions[0].role, "job_orchestrator");
});
