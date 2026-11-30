// Unit tests for the Sessions view's pure rules (ux/sessions-chat.md
// section 1, plan DB-6a).

import assert from "node:assert/strict";
import test from "node:test";
import {
  canRelease,
  disabledHosts,
  durationText,
  overdueText,
  releaseText,
  roleRows,
} from "../../../src/dashboard/shell/assets/sessions-data.js";

const ORCH = "01JQ7Y00000000000000000000";
const JOBO = "01JQ8A00000000000000000000";
const WORKER = "01JQ8M4RXT2M8B5K7Q3W1Z6Y0D";

/**
 * @param {Record<string, unknown>} fields
 * @returns {any}
 */
const s = (fields) => ({
  id: WORKER,
  role: "worker",
  job: null,
  run: null,
  state: "live",
  lease: null,
  ...fields,
});

test("plan:DB-6a-1 Release is offered for live or lost workers and polls only", () => {
  assert.equal(canRelease(s({ role: "worker", state: "live" })), true);
  assert.equal(canRelease(s({ role: "poll", state: "lost" })), true);
  assert.equal(canRelease(s({ role: "worker", state: "ended" })), false);
  assert.equal(canRelease(s({ role: "worker", state: "starting" })), false);
  for (const role of ["orchestrator", "job_orchestrator", "reviewer"]) {
    assert.equal(canRelease(s({ role, state: "live" })), false, role);
  }
});

test("plan:DB-6a-2 the Release confirm names the session, its job and run, and says the worktree is kept", () => {
  assert.equal(
    releaseText(s({ job: "node22", run: "4" })),
    "End session 3W1Z6Y0D (worker, node22 run 4)? Its worktree is kept.",
  );
  assert.equal(
    releaseText(s({ role: "poll" })),
    "End session 3W1Z6Y0D (poll)? Its worktree is kept.",
  );
});

test("plan:DB-6a-3 role rows: the orchestrator always shows; a lease with no live holder says so", () => {
  assert.deepEqual(roleRows([]), [{ lease: "orchestrator", holder: null }]);
  const live = s({ id: ORCH, role: "orchestrator", lease: "orchestrator" });
  const lost = s({
    id: JOBO,
    role: "job_orchestrator",
    lease: "job_orchestrator:node22",
    state: "lost",
  });
  assert.deepEqual(roleRows([lost, live]), [
    { lease: "orchestrator", holder: live },
    { lease: "job_orchestrator:node22", holder: null },
  ]);
});

test("plan:DB-6a-4 the overdue text uses delivery.overdue_after", () => {
  assert.equal(durationText("15m"), "15 min");
  assert.equal(durationText("2h"), "2 h");
  assert.equal(durationText("30s"), "30 s");
  assert.equal(durationText("1d"), "1 d");
  assert.equal(
    overdueText("15m"),
    "a message is overdue (not acknowledged for 15 min)",
  );
});

test("plan:DB-6a-5 disabled host plugins are found in plugin.list", () => {
  /** @type {any[]} */
  const plugins = [
    { id: "host-orca", interface: "host", state: "disabled" },
    { id: "host-ok", interface: "host", state: "ready" },
    { id: "runtime-x", interface: "runtime", state: "disabled" },
  ];
  assert.deepEqual(disabledHosts(plugins), ["host-orca"]);
});
