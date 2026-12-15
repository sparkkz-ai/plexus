// Unit tests for the run-mode rules of the board, card and Sessions view
// (ux/board.md sections 1.2 and 1.4.2, ux/sessions-chat.md section 1.2).

import assert from "node:assert/strict";
import test from "node:test";
import {
  liveModes,
  modeParts,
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

test("ui:startModeRun creates the run, then starts its worker; an empty interactive brief calls nothing", async () => {
  /** @type {any[]} */
  const calls = [];
  const ctx = /** @type {any} */ ({
    run: async (/** @type {string} */ name, /** @type {any} */ args) => {
      calls.push([name, args]);
      return name === "run.create" ? { run: "9" } : { session: { id: "S" } };
    },
  });
  assert.equal(await startModeRun(ctx, "a", "interactive", "  "), null);
  assert.equal(calls.length, 0);
  const done = await startModeRun(ctx, "a", "yolo", "");
  assert.equal(done?.run, "9");
  assert.deepEqual(calls, [
    ["run.create", { job: "a", mode: "yolo" }],
    ["session.start", { role: "worker", job: "a", run: "9" }],
  ]);
});
