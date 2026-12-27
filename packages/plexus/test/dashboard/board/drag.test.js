// Unit tests for the board's drops and Move menu (plan DB-2b; ux/board.md
// section 1.4): the `job.move` args of each drop, the refusals and their
// reasons, the prompts, and the moves the Move menu offers.

import assert from "node:assert/strict";
import test from "node:test";
import {
  boardMenu,
  columnLabel,
  dropHint,
  dropReason,
  INBOX_TEXT,
  planDrop,
  RULE_TEXT,
} from "../../../src/dashboard/shell/assets/board/drops.js";

/**
 * @param {string} id
 * @param {string} status
 * @param {Record<string, any>} [extra]
 */
const card = (id, status, extra = {}) => ({
  kind: "job:task",
  id: id.includes(":") ? id : `job:${id}`,
  title: id,
  status,
  labels: [],
  refs: [],
  ...extra,
});

/** The work columns of the config (`board.columns`). */
const WORK = [
  {
    id: "ci",
    title: "CI",
    match: { status: ["active"], labels_any: ["ci"] },
  },
  { id: "docs", title: "Docs", match: { labels_all: ["docs"] } },
  { id: "reviews", title: "Reviews", match: { type: ["review"] } },
  {
    id: "build",
    title: "Build",
    match: { type: ["build"], labels_all: ["project:build"] },
  },
];

const columns = () => [
  {
    id: "inbox",
    title: "Inbox",
    kind: "inbox",
    cards: [
      card("inbox:01JQ9D0000000000000000000A", "new", { kind: "inbox:github" }),
      card("reminder:r1", "", { kind: "reminder" }),
    ],
  },
  {
    id: "ci",
    title: "CI",
    kind: "work",
    cards: [card("c1", "active", { labels: ["ci"] })],
  },
  {
    id: "docs",
    title: "Docs",
    kind: "work",
    cards: [
      card("d1", "todo", { labels: ["docs"] }),
      card("d2", "active", { labels: ["docs"] }),
      card("d3", "todo", { labels: ["docs"] }),
    ],
  },
  { id: "reviews", title: "Reviews", kind: "work", cards: [] },
  { id: "build", title: "Build", kind: "work", cards: [] },
  {
    id: "todo",
    title: "To do",
    kind: "status",
    cards: [card("a", "todo"), card("b", "todo")],
  },
  {
    id: "active",
    title: "Active",
    kind: "status",
    cards: [card("x", "active")],
  },
  { id: "waiting", title: "Waiting", kind: "status", cards: [] },
  { id: "parked", title: "Parked", kind: "status", cards: [] },
  {
    id: "done",
    title: "Done",
    kind: "status",
    cards: [card("f", "done", { outcome: "completed" })],
  },
];

test("plan:DB-2b-1 a label column has exactly one label criterion with exactly one label", () => {
  assert.equal(columnLabel({ labels_any: ["ci"], status: ["active"] }), "ci");
  assert.equal(columnLabel({ labels_all: ["docs"] }), "docs");
  assert.equal(columnLabel({ labels_all: ["a", "b"] }), null);
  assert.equal(columnLabel({ labels_all: ["a"], labels_any: ["b"] }), null);
  assert.equal(columnLabel({ type: ["review"] }), null);
  assert.equal(columnLabel(undefined), null);
});

test("plan:DB-2b-2 a reorder sends the nearest neighbour with the job's status, never both", () => {
  const cols = columns();
  // d3 (todo) dropped before d2 (active): the next todo card is none, so
  // the neighbour is d1 before the drop point.
  const up = planDrop(cols, WORK, "job:d3", { column: "docs", index: 1 });
  assert.ok(up && "args" in up);
  assert.deepEqual(up.args, { id: "d3", after: "d1" });
  assert.equal(up.prompt, null);
  assert.deepEqual(
    up.columns.find((c) => c.id === "docs")?.cards.map((c) => c.id),
    ["job:d1", "job:d3", "job:d2"],
  );
  // d1 dropped at the end: d3 is before it.
  const end = planDrop(cols, WORK, "job:d1", { column: "docs", index: 2 });
  assert.ok(end && "args" in end);
  assert.deepEqual(end.args, { id: "d1", after: "d3" });
  // d1 dropped after d2 but before d3: d3 is the next todo card.
  const mid = planDrop(cols, WORK, "job:d1", { column: "docs", index: 1 });
  assert.ok(mid && "args" in mid);
  assert.deepEqual(mid.args, { id: "d1", before: "d3" });
  // No change: null.
  assert.equal(
    planDrop(cols, WORK, "job:a", { column: "todo", index: 0 }),
    null,
  );
});

test("plan:DB-2b-3 status columns: Waiting and Done prompt, Done sends no neighbour, a label column's label is removed", () => {
  const cols = columns();
  const toActive = planDrop(cols, WORK, "job:d1", {
    column: "active",
    index: 0,
  });
  assert.ok(toActive && "args" in toActive);
  assert.deepEqual(toActive.args, {
    id: "d1",
    status: "active",
    before: "x",
    remove_labels: ["docs"],
  });
  const wait = planDrop(cols, WORK, "job:a", { column: "waiting", index: 0 });
  assert.ok(wait && "args" in wait);
  assert.equal(wait.prompt, "waiting");
  assert.deepEqual(wait.args, { id: "a", status: "waiting" });
  const done = planDrop(cols, WORK, "job:a", { column: "done", index: 0 });
  assert.ok(done && "args" in done);
  assert.equal(done.prompt, "done");
  assert.deepEqual(done.args, { id: "a", status: "done" });
  // A done tile moves as a job tile.
  const back = planDrop(cols, WORK, "job:f", { column: "todo", index: 2 });
  assert.ok(back && "args" in back);
  assert.deepEqual(back.args, { id: "f", status: "todo", after: "b" });
  assert.equal(back.prompt, null);
});

test("plan:DB-2b-4 label columns add the label and the first status; rule columns and Inbox refuse with a reason", () => {
  const cols = columns();
  const ci = planDrop(cols, WORK, "job:a", { column: "ci", index: 1 });
  assert.ok(ci && "args" in ci);
  assert.deepEqual(ci.args, {
    id: "a",
    status: "active",
    after: "c1",
    add_labels: ["ci"],
  });
  const moved = ci.columns
    .find((c) => c.id === "ci")
    ?.cards.find((c) => c.id === "job:a");
  assert.equal(moved?.status, "active");
  assert.deepEqual(moved?.labels, ["ci"]);
  // From one label column to another: the old label goes in the same call.
  const docs = planDrop(cols, WORK, "job:c1", { column: "docs", index: 3 });
  assert.ok(docs && "args" in docs);
  assert.deepEqual(docs.args, {
    id: "c1",
    after: "d2",
    add_labels: ["docs"],
    remove_labels: ["ci"],
  });
  // Another criterion is false: refused before any call.
  const build = planDrop(cols, WORK, "job:a", { column: "build", index: 0 });
  assert.ok(build && "refused" in build);
  assert.notEqual(build.refused, "");
  assert.deepEqual(
    planDrop(cols, WORK, "job:a", { column: "reviews", index: 0 }),
    {
      refused: RULE_TEXT,
    },
  );
  assert.deepEqual(
    planDrop(cols, WORK, "job:a", { column: "inbox", index: 0 }),
    {
      refused: INBOX_TEXT,
    },
  );
  assert.equal(dropReason(cols, WORK, "job:a", "reviews"), RULE_TEXT);
  assert.equal(dropReason(cols, WORK, "job:a", "inbox"), INBOX_TEXT);
  assert.equal(dropReason(cols, WORK, "job:a", "ci"), null);
  assert.equal(dropReason(cols, WORK, "job:a", "todo"), null);
});

test("plan:DB-2b-5 an inbox tile opens the Accept form with the column's label and status; a reminder does not move", () => {
  const cols = columns();
  const item = "inbox:01JQ9D0000000000000000000A";
  const active = planDrop(cols, WORK, item, { column: "active", index: 0 });
  assert.ok(active && "accept" in active);
  assert.deepEqual(active.accept, {
    item: "01JQ9D0000000000000000000A",
    status: "active",
    labels: [],
  });
  const ci = planDrop(cols, WORK, item, { column: "ci", index: 0 });
  assert.ok(ci && "accept" in ci);
  assert.deepEqual(ci.accept, {
    item: "01JQ9D0000000000000000000A",
    status: "active",
    labels: ["ci"],
  });
  const docs = planDrop(cols, WORK, item, { column: "docs", index: 0 });
  assert.ok(docs && "accept" in docs);
  assert.equal(docs.accept.status, "todo");
  assert.ok(dropReason(cols, WORK, item, "reviews"));
  assert.ok(dropReason(cols, WORK, "reminder:r1", "todo"));
});

test("plan:DB-2b-6 the Move menu offers each allowed column and the steps, with the targets a drop would use", () => {
  const cols = columns();
  const menu = boardMenu(cols, WORK, "job:a");
  const items = menu.rows.flatMap((r) => r.items);
  assert.deepEqual(
    items.map((m) => m.label),
    ["CI", "Docs", "To do", "Active", "Waiting", "Parked", "Done"],
  );
  assert.equal(items[2].target, null, "the section it is in");
  assert.deepEqual(
    menu.order.map((m) => m.label),
    ["Down", "To the bottom"],
  );
  const ci = items[0];
  assert.deepEqual(ci.target, { column: "ci", index: 1 });
  assert.deepEqual(
    planDrop(cols, WORK, "job:a", /** @type {any} */ (ci).target),
    planDrop(cols, WORK, "job:a", { column: "ci", index: 1 }),
  );
  assert.deepEqual(boardMenu(cols, WORK, "inbox:01JQ9D0000000000000000000A"), {
    rows: [],
    order: [],
  });
});

test("plan:BD1-drop sections of the default rows: a drop sets the section's status, a type section changes the type, Waiting prompts, an inbox tile prefills the type", () => {
  const section = (
    /** @type {string} */ id,
    /** @type {Record<string, string[]>} */ match,
    /** @type {any[]} */ cards = [],
  ) => ({ id, title: id, kind: "section", match, cards });
  const cols = [
    {
      id: "inbox",
      title: "To triage",
      kind: "inbox",
      cards: [
        card("inbox:01JQ9D0000000000000000000A", "new", {
          kind: "inbox:slack",
        }),
      ],
    },
    section("fyi", { status: ["todo"], type: ["fyi"] }, [
      card("n1", "todo", { kind: "job:fyi" }),
    ]),
    section("tickets", { status: ["active"], type: ["ticket"] }),
    section("tasks", { status: ["active"] }),
    section("todo", { status: ["todo"] }, [card("t1", "todo")]),
    section("pending", { status: ["waiting"] }),
    section("done", { status: ["done"] }),
    section("parked", { status: ["parked"] }),
    section("unplaced", {}, [card("u1", "todo")]),
  ];
  const tasks = planDrop(cols, [], "job:t1", { column: "tasks", index: 0 });
  assert.ok(tasks && "args" in tasks);
  assert.deepEqual(tasks.args, { id: "t1", status: "active" });

  const wrong = planDrop(cols, [], "job:t1", { column: "tickets", index: 0 });
  assert.ok(wrong && "args" in wrong);
  assert.deepEqual(wrong.args, { id: "t1", status: "active", type: "ticket" });
  assert.equal(dropReason(cols, [], "job:t1", "tickets"), null);
  assert.equal(
    dropHint(cols, [], "job:t1", "tickets"),
    "Drop to make this a ticket",
  );
  assert.equal(dropHint(cols, [], "job:t1", "tasks"), null);
  assert.equal(dropReason(cols, [], "job:t1", "unplaced") !== null, true);

  const ticket = planDrop(
    [
      ...cols.slice(0, 1),
      section("tickets", { status: ["active"], type: ["ticket"] }),
      section("tasks", { status: ["active"] }, [
        card("k1", "active", { kind: "job:ticket" }),
      ]),
    ],
    [],
    "job:k1",
    { column: "tickets", index: 0 },
  );
  assert.equal(ticket, null, "same status: nothing to send");

  // A typed job dropped on a type-less section: Tasks and To do make it a task; Pending keeps the type.
  const toTasks = planDrop(cols, [], "job:n1", { column: "tasks", index: 0 });
  assert.ok(toTasks && "args" in toTasks);
  assert.deepEqual(toTasks.args, { id: "n1", status: "active", type: "task" });
  assert.equal(
    dropHint(cols, [], "job:n1", "tasks"),
    "Drop to make this a task",
  );
  const toTodo = planDrop(cols, [], "job:n1", { column: "todo", index: 0 });
  assert.ok(toTodo && "args" in toTodo);
  assert.deepEqual(toTodo.args, { id: "n1", type: "task", before: "t1" });
  const toPending = planDrop(cols, [], "job:n1", {
    column: "pending",
    index: 0,
  });
  assert.ok(toPending && "args" in toPending);
  assert.equal(toPending.args.type, undefined);
  // The first of several types; a job that already has one of them keeps it.
  const several = [
    section("rev", { status: ["todo"], type: ["review", "alert"] }),
    section("fyi", { status: ["todo"], type: ["fyi"] }, [
      card("n1", "todo", { kind: "job:fyi" }),
      card("n2", "todo", { kind: "job:alert" }),
    ]),
  ];
  const first = planDrop(several, [], "job:n1", { column: "rev", index: 0 });
  assert.ok(first && "args" in first);
  assert.equal(first.args.type, "review");
  assert.equal(
    planDrop(several, [], "job:n2", { column: "rev", index: 0 }),
    null,
  );
  // A rule the job still fails after the type change refuses the drop.
  const refs = [
    section("gh", { type: ["review"], ref_system: ["github"] }),
    section("fyi", { status: ["todo"], type: ["fyi"] }, [
      card("n1", "todo", { kind: "job:fyi" }),
    ]),
  ];
  assert.deepEqual(planDrop(refs, [], "job:n1", { column: "gh", index: 0 }), {
    refused: "The card does not match this column's rule",
  });

  const waiting = planDrop(cols, [], "job:t1", { column: "pending", index: 0 });
  assert.ok(waiting && "args" in waiting);
  assert.equal(waiting.prompt, "waiting");
  assert.equal(waiting.args.status, "waiting");
  const parked = planDrop(cols, [], "job:t1", { column: "parked", index: 0 });
  assert.ok(parked && "args" in parked);
  assert.equal(parked.args.status, "parked");
  assert.equal(parked.prompt, null);

  const accept = planDrop(cols, [], "inbox:01JQ9D0000000000000000000A", {
    column: "fyi",
    index: 0,
  });
  assert.deepEqual(accept, {
    accept: {
      item: "01JQ9D0000000000000000000A",
      status: "todo",
      labels: [],
      type: "fyi",
    },
  });
  const inTickets = planDrop(cols, [], "inbox:01JQ9D0000000000000000000A", {
    column: "tickets",
    index: 0,
  });
  assert.ok(inTickets && "accept" in inTickets);
  assert.equal(inTickets.accept.type, "ticket");
  assert.equal(inTickets.accept.status, "active");

  const menu = boardMenu(cols, [], "job:t1")
    .rows.flatMap((r) => r.items)
    .map((m) => m.label);
  assert.ok(menu.includes("tasks"));
  assert.ok(menu.includes("tickets"));
  assert.ok(menu.includes("pending"));
});
