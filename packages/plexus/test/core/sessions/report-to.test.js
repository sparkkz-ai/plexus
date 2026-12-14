// `report_to` of a worker: a run in `interactive` or `yolo` mode that the user
// (or a session with no lease) starts reports to the job orchestrator when that
// lease is held (behaviour `runs-sessions.md`, session.start).

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { BRIEF, OPTS, openSessionsHarness } from "./harness.js";

/** @param {any} h */
const workPath = (h) => path.resolve(h.w.dataDir, "..", "work");

/**
 * Starts a job orchestrator for node22 as the registered orchestrator.
 * @param {any} h
 */
async function jobOrchestrator(h) {
  const orch = await h.orchestrator();
  await h.ok(
    "session.start",
    {
      role: "job_orchestrator",
      job: "node22",
      placement: { kind: "folder", path: workPath(h) },
    },
    orch.token,
  );
  return { orch, token: h.plugins.params("spawn").at(-1).env.PLEXUS_TOKEN };
}

/**
 * Creates a run of `mode` and starts its worker with `token` (default: the
 * user). Resolves with the new session's `report_to`.
 * @param {any} h @param {string} mode @param {string} [token]
 */
async function startedReportTo(h, mode, token) {
  const { run } = await h.ok("run.create", {
    job: "node22",
    brief: BRIEF,
    mode,
  });
  const res = await h.ok(
    "session.start",
    {
      role: "worker",
      job: "node22",
      run,
      placement: { kind: "folder", path: workPath(h) },
    },
    token,
  );
  return res.session.report_to;
}

for (const mode of ["interactive", "yolo"]) {
  test(
    `behaviour:RS-32 a user-started ${mode} run reports to the job orchestrator when its lease is held`,
    OPTS,
    async (t) => {
      const h = await openSessionsHarness(t);
      await jobOrchestrator(h);
      assert.equal(
        await startedReportTo(h, mode),
        "role:job_orchestrator:node22",
      );
    },
  );

  test(
    `behaviour:RS-32 a user-started ${mode} run reports to user when no job orchestrator lease is held`,
    OPTS,
    async (t) => {
      const h = await openSessionsHarness(t);
      assert.equal(await startedReportTo(h, mode), "user");
    },
  );
}

test(
  "behaviour:RS-32 a user-started standard run still reports to user with a job orchestrator live",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    await jobOrchestrator(h);
    assert.equal(await startedReportTo(h, "standard"), "user");
  },
);

test(
  "behaviour:RS-32 an interactive run started by a lease holder reports to that holder's box",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, token } = await jobOrchestrator(h);
    assert.equal(
      await startedReportTo(h, "interactive", token),
      "role:job_orchestrator:node22",
    );
    assert.equal(
      await startedReportTo(h, "interactive", orch.token),
      "role:orchestrator",
    );
  },
);
