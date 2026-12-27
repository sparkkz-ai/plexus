// Opening a job's sessions in the host: which sessions a job offers, what
// the entries are called, and the calls they make.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  focusMenuItems,
  loadFocusTargets,
  openLabel,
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

/** @param {string} focus @param {any[]} items */
const fakeApi = (focus, items = SESSIONS) => {
  /** @type {string[]} */
  const calls = [];
  return {
    calls,
    /** @param {string} name @param {any} [args] */
    async read(name, args) {
      calls.push(name);
      if (name === "host.status") {
        return { result: { name: "Orca", capabilities: { focus } } };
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

test("iter:ASK-5 an open question is offered after the job's workers, by its name", () => {
  assert.deepEqual(
    focusTargets(
      [
        { id: "q", role: "quick", state: "live", job: "a", name: "a-ask" },
        ...SESSIONS,
      ],
      "a",
    ).at(-1),
    { id: "q", label: "Question a-ask", question: true },
  );
});

const ORCA = { name: "Orca", focus: "workspace" };

test("ux:UX-board-menu-11 a job without a live session offers nothing; a live session is offered whatever the host can do", async () => {
  assert.deepEqual(focusTargets(SESSIONS, "none"), []);
  assert.deepEqual(focusMenuItems({ run: async () => {} }, ORCA, [], "a"), []);
  const { host, targets } = await loadFocusTargets(fakeApi("none"), "a");
  assert.deepEqual(host, { name: "Orca", focus: "none" });
  assert.equal(targets.length, 3);
});

test("iter:HOST-OPEN-4 the label says where the link leads", () => {
  assert.equal(openLabel(ORCA), "Open in Orca");
  assert.equal(openLabel({ name: "Orca", focus: "session" }), "Open session");
});

test("ux:UX-board-menu-09 one session is a single entry that calls session.focus", async () => {
  /** @type {any[]} */
  const runs = [];
  const ctx = {
    run: async (/** @type {any[]} */ ...args) => void runs.push(args),
  };
  const items = /** @type {any[]} */ (
    focusMenuItems(ctx, ORCA, [{ id: "w1", label: "Worker of run 1" }], "a")
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].label, "Open in Orca");
  items[0].run();
  assert.equal(runs[0][0], "session.focus");
  assert.deepEqual(runs[0][1], { session: "w1" });
});

test("ux:UX-board-menu-10 several sessions are a submenu, one entry each", () => {
  /** @type {any[]} */
  const runs = [];
  const ctx = {
    run: async (/** @type {any[]} */ ...args) => void runs.push(args),
  };
  const [menu] = /** @type {any[]} */ (
    focusMenuItems(ctx, ORCA, focusTargets(SESSIONS, "a"), "a")
  );
  assert.equal(menu.label, "Open in Orca…");
  assert.deepEqual(
    menu.submenu.map((/** @type {any} */ i) => i.label),
    ["Worker of run 1", "Worker of run 2", "Job orchestrator"],
  );
  menu.submenu[2].run();
  assert.deepEqual(runs[0][1], { session: "o1" });
});
