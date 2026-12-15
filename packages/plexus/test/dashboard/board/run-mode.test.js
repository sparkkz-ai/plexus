// Unit tests for the run-mode rules of the board, card and Sessions view
// (ux/board.md sections 1.2 and 1.4.2, ux/sessions-chat.md section 1.2).

import assert from "node:assert/strict";
import test from "node:test";
import {
  jobWorktrees,
  liveModes,
  modeParts,
  placementOf,
  runCellText,
  runModes,
  sessionMode,
  startModeRun,
} from "../../../src/dashboard/shell/assets/run-mode.js";

const modes = runModes([
  { job: "a", run: "1", mode: "interactive" },
  { job: "a", run: "2", mode: "yolo" },
  { job: "a", run: "3", mode: "standard" },
  { job: "a", run: "4" },
]);
const worker = (/** @type {string} */ job, /** @type {string} */ run) => ({
  role: "worker",
  state: "live",
  job,
  run,
});

test("ui:sessionMode names interactive and yolo runs only", () => {
  assert.equal(sessionMode(worker("a", "1"), modes), "interactive");
  assert.equal(sessionMode(worker("a", "2"), modes), "yolo");
  assert.equal(sessionMode(worker("a", "3"), modes), null);
  assert.equal(sessionMode(worker("a", "4"), modes), null);
  assert.equal(sessionMode(worker("a", "9"), modes), null);
  assert.equal(sessionMode({ job: null, run: null }, modes), null);
});

test("ui:runModes takes the job of Job.runs items from the card", () => {
  const m = runModes([{ run: "5", mode: "yolo" }], "b");
  assert.equal(m.get("b/5"), "yolo");
});

test("ui:liveModes shows yolo over interactive and skips ended and non-worker sessions", () => {
  const out = liveModes(
    [
      worker("a", "1"),
      worker("a", "2"),
      { ...worker("a", "1"), job: "c", state: "ended" },
      { ...worker("a", "1"), job: "d", role: "job_orchestrator" },
      worker("a", "3"),
    ],
    modes,
  );
  assert.deepEqual([...out], [["a", "yolo"]]);
});

test("ui:runCellText and modeParts add the mode and name for a marked run", () => {
  assert.equal(runCellText("4", "interactive"), "4 · interactive");
  assert.equal(runCellText("4", null), "4");
  assert.equal(runCellText(null, null), "—");
  assert.deepEqual(modeParts({ ...worker("a", "1"), name: "extra" }, modes), [
    "interactive",
    '"extra"',
  ]);
  assert.deepEqual(modeParts({ ...worker("a", "3"), name: "x" }, modes), []);
});

/**
 * A context whose `run` and `api.write` record calls.
 * @param {any[]} calls
 * @param {{ failStart?: any }} [options]
 */
function fakeCtx(calls, options = {}) {
  class ApiError extends Error {
    /** @param {string} code @param {string} message */
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }
  return /** @type {any} */ ({
    run: async (/** @type {string} */ name, /** @type {any} */ args) => {
      calls.push([name, args]);
      return { run: "9" };
    },
    api: {
      ApiError,
      NetworkError: class extends Error {},
      write: async (/** @type {string} */ name, /** @type {any} */ args) => {
        calls.push([name, args]);
        if (options.failStart) throw new ApiError("invalid", options.failStart);
        return { result: { session: { id: "S" } } };
      },
    },
  });
}

test("ui:startModeRun creates the run, then starts its worker; an empty interactive brief calls nothing", async () => {
  /** @type {any[]} */
  const calls = [];
  const ctx = fakeCtx(calls);
  assert.equal(await startModeRun(ctx, "a", "interactive", "  "), null);
  assert.equal(calls.length, 0);
  const done = await startModeRun(ctx, "a", "yolo", "");
  assert.equal(done?.run, "9");
  assert.deepEqual(calls, [
    ["run.create", { job: "a", mode: "yolo" }],
    ["session.start", { role: "worker", job: "a", run: "9" }],
  ]);
});

test("ui:startModeRun sends the placement; a refused session.start returns its text and a retry reuses the run", async () => {
  /** @type {any[]} */
  const calls = [];
  const placement = { kind: "folder", path: "/work/x" };
  const failed = await startModeRun(
    fakeCtx(calls, {
      failStart: "The placement is the orchestrator's folder.",
    }),
    "a",
    "yolo",
    "",
    { placement },
  );
  assert.equal(failed?.session, null);
  assert.equal(failed?.run, "9");
  assert.match(failed?.error ?? "", /orchestrator's folder/);
  calls.length = 0;
  const done = await startModeRun(fakeCtx(calls), "a", "yolo", "", {
    placement,
    run: "9",
  });
  assert.ok(done?.session);
  assert.deepEqual(calls, [
    ["session.start", { role: "worker", job: "a", run: "9", placement }],
  ]);
});

test("ui:jobWorktrees lists each worktree of a job's sessions once", () => {
  assert.deepEqual(
    jobWorktrees([
      { host_ref: { worktree: "/w/a" } },
      { host_ref: {} },
      { host_ref: null },
      {},
      { host_ref: { worktree: "/w/b" } },
      { host_ref: { worktree: "/w/a" } },
    ]),
    ["/w/a", "/w/b"],
  );
});

test("ui:placementOf builds each placement and returns null while a field is empty", () => {
  assert.equal(placementOf("default", {}), undefined);
  assert.equal(placementOf("folder", { path: " " }), null);
  assert.deepEqual(placementOf("folder", { path: " /x " }), {
    kind: "folder",
    path: "/x",
  });
  assert.deepEqual(placementOf("worktree", { path: "/w" }), {
    kind: "worktree",
    path: "/w",
  });
  assert.equal(placementOf("new_worktree", { repo: "/r", branch: "" }), null);
  assert.deepEqual(
    placementOf("new_worktree", { repo: "/r", branch: "b", base: "" }),
    { kind: "new_worktree", repo: "/r", branch: "b" },
  );
  assert.deepEqual(
    placementOf("new_worktree", {
      repo: "/r",
      branch: "b",
      base: "origin/main",
    }),
    { kind: "new_worktree", repo: "/r", branch: "b", base: "origin/main" },
  );
});
