// OP-1b review fix: compaction pauses the scheduler (behaviour `storage.md`
// "History compaction" step 1), so an entry due during a compaction starts
// after it, `running_since` is never left set, and the next compaction passes
// C3.

import assert from "node:assert/strict";
import test from "node:test";
import { createScheduler } from "../../../src/core/scheduler/runner.js";
import { noise, OPTS, openStorageHarness } from "./backup-harness.js";

const ENTRY = "source:pack/feed";
const MIN = 60_000;

/** Injected timers: nothing fires until the test says so. */
function fakeTimers() {
  return {
    /** @param {() => void} _fn @param {number} _ms */
    setTimeout(_fn, _ms) {
      return {};
    },
    clearTimeout() {},
  };
}

test(
  "plan:OP-1b-8 an entry due during a compaction does not start until it ends, and a second compaction succeeds",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    /** @type {number[]} */
    const starts = [];
    const runner = createScheduler({
      declared: [
        { id: ENTRY, owner: "pack", interval: "1m", working_hours: false },
      ],
      jobs: {
        [ENTRY]: (/** @type {any} */ run) => {
          starts.push(run.startedAt);
        },
      },
      timers: fakeTimers(),
      paused: () => h.maintenance.active,
    });
    await runner.start(
      /** @type {any} */ ({
        state: h.w.state,
        writePath: h.w.wp,
        clock: h.w.clock,
        settings: { timezone: "UTC", working_hours: null },
        log: (/** @type {string} */ message) =>
          h.w.logged.push({ message, error: null }),
      }),
    );
    t.after(async () => {
      runner.stop();
      await runner.interrupt();
    });
    await runner.drain();
    assert.equal(starts.length, 1);
    const running = () =>
      /** @type {any} */ (
        h.w.state.db
          .prepare("SELECT running_since FROM schedules WHERE id = ?")
          .get(ENTRY)
      ).running_since;
    assert.equal(running(), null);

    /** @param {string} rel */
    async function compact(rel) {
      await h.commit(rel, noise(200_000, rel), `add ${rel}`);
      await h.remove(rel, `drop ${rel}`);
      const preview = await h.ok("storage.compactHistory", { paths: [rel] });
      return h.ok("storage.compactHistory", {
        paths: [rel],
        plan: preview.plan_sha256,
      });
    }

    h.setMeta("last_backup_at", String(h.w.clock.nowMs()));
    let ticked = false;
    h.hooks.beforeGit = async (args) => {
      if (ticked || !args.includes("update-ref")) return;
      ticked = true;
      h.w.clock.advance(MIN);
      runner.tick();
      await runner.drain();
    };
    assert.equal((await compact("jobs/node22/runs/1/a.log")).applied, true);
    h.hooks.beforeGit = undefined;
    assert.equal(ticked, true);
    assert.equal(starts.length, 1, "no entry started during the compaction");
    assert.equal(running(), null);

    runner.tick();
    await runner.drain();
    assert.equal(starts.length, 2, "the due entry runs once maintenance ends");
    assert.equal(running(), null);

    assert.equal((await compact("jobs/node22/runs/1/b.log")).applied, true);
  },
);
