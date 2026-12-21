// Go to session (ux/board.md 1.4.3): which sessions a job offers, when the
// control is absent, and the calls the entries make.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  focusMenuItems,
  loadFocusTargets,
} from "../../../src/dashboard/shell/assets/board/focus.js";
import { focusTargets } from "../../../src/dashboard/shell/assets/board/model.js";

const SESSIONS = [
  { id: "o1", role: "job_orchestrator", state: "live", job: "a" },
  { id: "w2", role: "worker", state: "live", job: "a", run: "2" },
  { id: "w1", role: "worker", state: "live", job: "a", run: "1" },
  { id: "w3", role: "worker", state: "ended", job: "a", run: "3" },
  { id: "x", role: "worker", state: "live", job: "b", run: "1" },
  { id: "orch", role: "orchestrator", state: "live", job: null },
];

/** @param {boolean | undefined} focus @param {any[]} items */
const fakeApi = (focus, items = SESSIONS) => {
  /** @type {string[]} */
  const calls = [];
  return {
    calls,
    /** @param {string} name @param {any} [args] */
    async read(name, args) {
      calls.push(name);
      if (name === "host.status") {
        return { result: { capabilities: { focus } } };
      }
      return {
        result: { items: items.filter((s) => s.job === args.job) },
      };
    },
  };
};

test("ui:go to session: a job offers each live worker by run, then its job orchestrator", () => {
  assert.deepEqual(focusTargets(SESSIONS, "a"), [
    { id: "w1", label: "Worker of run 1" },
    { id: "w2", label: "Worker of run 2" },
    { id: "o1", label: "Job orchestrator" },
  ]);
});

test("ux:UX-board-menu-11 no live session of the job, or a host that cannot focus, offers nothing", async () => {
  assert.deepEqual(focusTargets(SESSIONS, "none"), []);
  assert.deepEqual(focusMenuItems({ run: async () => {} }, [], "a"), []);
  const no = fakeApi(false);
  assert.deepEqual(await loadFocusTargets(no, "a"), []);
  assert.deepEqual(no.calls, ["host.status"]);
  assert.deepEqual(await loadFocusTargets(fakeApi(undefined), "a"), []);
  assert.equal((await loadFocusTargets(fakeApi(true), "a")).length, 3);
});

test("ux:UX-board-menu-09 one session is a single Go to session entry that calls session.focus", async () => {
  /** @type {any[]} */
  const runs = [];
  const ctx = {
    run: async (/** @type {any[]} */ ...args) => void runs.push(args),
  };
  const items = /** @type {any[]} */ (
    focusMenuItems(ctx, [{ id: "w1", label: "Worker of run 1" }], "a")
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].label, "Go to session");
  items[0].run();
  assert.equal(runs[0][0], "session.focus");
  assert.deepEqual(runs[0][1], { session: "w1" });
});

test("ux:UX-board-menu-10 several sessions are a Go to session… submenu, one entry each", () => {
  /** @type {any[]} */
  const runs = [];
  const ctx = {
    run: async (/** @type {any[]} */ ...args) => void runs.push(args),
  };
  const [menu] = /** @type {any[]} */ (
    focusMenuItems(ctx, focusTargets(SESSIONS, "a"), "a")
  );
  assert.equal(menu.label, "Go to session…");
  assert.deepEqual(
    menu.submenu.map((/** @type {any} */ i) => i.label),
    ["Worker of run 1", "Worker of run 2", "Job orchestrator"],
  );
  menu.submenu[2].run();
  assert.deepEqual(runs[0][1], { session: "o1" });
});
