// Unit tests for the page shell's pure modules, second part (plan DB-1b):
// tokens and themes, shortcuts, moves and the in-flight guard.

import assert from "node:assert/strict";
import test from "node:test";
import {
  globalAction,
  tileAction,
} from "../../../src/dashboard/shell/assets/keys.js";
import {
  menuMoves,
  planMove,
  stepTarget,
} from "../../../src/dashboard/shell/assets/moves.js";
import {
  THEME_KEY,
  themeAttr,
} from "../../../src/dashboard/shell/assets/theme.js";
import { inFlight } from "../../../src/dashboard/shell/assets/write.js";

test("plan:DB-1b-2 the theme preference maps to data-theme: System sets none", () => {
  assert.equal(THEME_KEY, "px.theme");
  assert.equal(themeAttr("light"), "light");
  assert.equal(themeAttr("dark"), "dark");
  // Chosen by name in an earlier version.
  assert.equal(themeAttr("fern"), "light");
  assert.equal(themeAttr("blueprint"), "dark");
  assert.equal(themeAttr("system"), null);
  assert.equal(themeAttr(null), null);
  assert.equal(themeAttr("purple"), null);
});

/** @param {string} k @param {Partial<import("../../../src/dashboard/shell/assets/keys.js").Key>} [more] */
const key = (k, more = {}) => ({
  key: k,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  inText: false,
  ...more,
});

test("plan:DB-1b-3 global shortcuts: g sequences, / c n ?, and nothing in a text field", () => {
  let step = globalAction(null, key("g"));
  assert.equal(step.action, null);
  assert.equal(step.pending, "g");
  for (const [k, action] of [
    ["b", "go:board"],
    ["i", "go:inbox"],
    ["o", "go:outbox"],
    ["s", "go:sessions"],
  ]) {
    step = globalAction("g", key(k));
    assert.deepEqual(step, { action, pending: null });
  }
  assert.deepEqual(globalAction("g", key("x")), {
    action: null,
    pending: null,
  });
  assert.equal(globalAction(null, key("/")).action, "filter");
  assert.equal(globalAction(null, key("c")).action, "chat");
  assert.equal(globalAction(null, key("n")).action, "needs-you");
  assert.equal(globalAction(null, key("?")).action, "help");
  assert.equal(globalAction(null, key("b")).action, null);
  assert.deepEqual(globalAction(null, key("g", { inText: true })), {
    action: null,
    pending: null,
  });
  assert.equal(globalAction(null, key("n", { ctrlKey: true })).action, null);
  assert.equal(
    globalAction(null, key("a")).action,
    null,
    "no single-key approve",
  );
});

test("plan:DB-1b-4 tile keys: arrows move focus, Alt+arrows move the card, Enter m e", () => {
  assert.equal(tileAction(key("ArrowUp")), "focus:up");
  assert.equal(tileAction(key("ArrowDown")), "focus:down");
  assert.equal(tileAction(key("ArrowLeft")), "focus:left");
  assert.equal(tileAction(key("ArrowRight")), "focus:right");
  assert.equal(tileAction(key("ArrowUp", { altKey: true })), "move:up");
  assert.equal(tileAction(key("ArrowDown", { altKey: true })), "move:down");
  assert.equal(tileAction(key("ArrowLeft", { altKey: true })), "move:prev");
  assert.equal(tileAction(key("ArrowRight", { altKey: true })), "move:next");
  assert.equal(tileAction(key("Enter")), "open");
  assert.equal(tileAction(key("m")), "menu");
  assert.equal(tileAction(key("e")), "file");
  assert.equal(tileAction(key("x")), null);
});

/** @param {string} id @param {string} status */
const card = (id, status) => ({ id: `job:${id}`, title: id, status });
const columns = () => [
  { id: "todo", title: "To do", kind: "status", cards: [card("a", "todo")] },
  {
    id: "active",
    title: "Active",
    kind: "status",
    cards: [card("b", "active"), card("c", "active"), card("d", "active")],
  },
  { id: "waiting", title: "Waiting", kind: "status", cards: [] },
  { id: "parked", title: "Parked", kind: "status", cards: [] },
  { id: "done", title: "Done", kind: "status", cards: [] },
];

test("plan:DB-1b-5 planMove sends one neighbour at most, the status for another column, and the new place", () => {
  const cols = columns();
  const down = planMove(cols, "job:b", { column: "active", index: 1 });
  assert.ok(down);
  assert.deepEqual(down.args, { id: "b", before: "d" });
  assert.deepEqual(
    down.columns[1].cards.map((c) => c.id),
    ["job:c", "job:b", "job:d"],
  );
  assert.equal(down.column, "Active");
  assert.equal(down.position, 2);
  assert.equal(down.total, 3);
  assert.equal(cols[1].cards[0].id, "job:b", "the input is not changed");

  const bottom = planMove(cols, "job:b", { column: "active", index: 2 });
  assert.deepEqual(bottom?.args, { id: "b", after: "d" });

  const across = planMove(cols, "job:a", { column: "active", index: 0 });
  assert.deepEqual(across?.args, { id: "a", status: "active", before: "b" });
  assert.equal(across?.position, 1);
  assert.equal(across?.total, 4);
  assert.equal(across?.columns[0].cards.length, 0);
  assert.equal(across?.columns[1].cards[0].status, "active");

  const empty = planMove(cols, "job:a", { column: "parked", index: 0 });
  assert.deepEqual(empty?.args, { id: "a", status: "parked" });

  assert.equal(planMove(cols, "job:a", { column: "waiting", index: 0 }), null);
  assert.equal(planMove(cols, "job:a", { column: "done", index: 0 }), null);
  assert.equal(
    planMove(cols, "job:a", { column: "todo", index: 0 }),
    null,
    "no change",
  );
});

test("plan:DB-1b-6 steps and the Move menu offer the allowed moves only", () => {
  const cols = columns();
  assert.deepEqual(stepTarget(cols, "job:c", "up"), {
    column: "active",
    index: 0,
  });
  assert.deepEqual(stepTarget(cols, "job:c", "down"), {
    column: "active",
    index: 2,
  });
  assert.deepEqual(stepTarget(cols, "job:c", "top"), {
    column: "active",
    index: 0,
  });
  assert.deepEqual(stepTarget(cols, "job:c", "bottom"), {
    column: "active",
    index: 2,
  });
  assert.equal(stepTarget(cols, "job:b", "up"), null);
  assert.equal(stepTarget(cols, "job:d", "down"), null);
  assert.deepEqual(stepTarget(cols, "job:a", "next"), {
    column: "active",
    index: 3,
  });
  assert.equal(stepTarget(cols, "job:a", "prev"), null);
  assert.deepEqual(
    stepTarget(cols, "job:b", "next"),
    { column: "parked", index: 0 },
    "Waiting is skipped: it needs the full board's prompt",
  );

  assert.deepEqual(
    menuMoves(cols, "job:c").map((m) => m.label),
    [
      "Move to To do",
      "Move to Parked",
      "Move to top",
      "Move up",
      "Move down",
      "Move to bottom",
    ],
  );
  assert.deepEqual(
    menuMoves(cols, "job:a").map((m) => m.label),
    ["Move to Active", "Move to Parked"],
  );
});

test("plan:DB-1b-7 inFlight ignores calls while the first is pending", async () => {
  let calls = 0;
  /** @type {() => void} */
  let finish = () => {};
  const guarded = inFlight(async () => {
    calls++;
    await new Promise((resolve) => {
      finish = () => resolve(undefined);
    });
    return "done";
  });
  const first = guarded();
  assert.equal(guarded.busy(), true);
  assert.equal(await guarded(), undefined);
  assert.equal(calls, 1);
  finish();
  assert.equal(await first, "done");
  assert.equal(guarded.busy(), false);
  const again = guarded();
  assert.equal(calls, 2);
  finish();
  await again;
});
