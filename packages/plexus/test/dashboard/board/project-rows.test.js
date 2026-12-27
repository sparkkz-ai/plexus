// Unit tests for the board's project rows (ux/board.md sections 1.2, 1.4 and
// 3.2.3; project-tracking design 4.5): which cards a project row takes, its
// bar data, drops into and out of it, and the project popup's sections.

import assert from "node:assert/strict";
import test from "node:test";
import {
  boardMenu,
  dropReason,
  planDrop,
} from "../../../src/dashboard/shell/assets/board/drops.js";
import {
  groupColumns,
  layoutColumns as layout,
} from "../../../src/dashboard/shell/assets/board/model.js";
import { projectSections } from "../../../src/dashboard/shell/assets/card/model.js";

/**
 * @param {string} id
 * @param {Record<string, any>} [extra]
 */
const card = (id, extra = {}) => ({
  kind: "job:task",
  id: `job:${id}`,
  title: id,
  tile: "",
  status: "active",
  outcome: null,
  waiting_on: null,
  labels: [],
  refs: [],
  pending: false,
  attention: null,
  rank: id,
  ext: {},
  updated: "2027-03-03T10:00:00Z",
  ...extra,
});

/** The columns of the page; typed loosely because drops and layout name their cards differently. */
const layoutColumns = (/** @type {any[]} */ ...args) =>
  /** @type {any[]} */ (/** @type {any} */ (layout)(...args));

const NONE = { outbox: [], needs: [] };

/** Default rows with the given cards placed by status, as `board.show` does. */
const board = (/** @type {any[]} */ cards) => {
  const at = (/** @type {string[]} */ statuses, /** @type {string} */ type) =>
    cards.filter(
      (c) =>
        statuses.includes(c.status) &&
        (type === "review" ? c.kind === "job:review" : c.kind !== "job:review"),
    );
  return {
    rows: [
      {
        id: "incoming",
        title: "Incoming",
        collapsed: false,
        sections: [
          {
            id: "reviews",
            title: "Reviews",
            match: { status: ["todo"], type: ["review"] },
            cards: at(["todo"], "review"),
          },
        ],
      },
      {
        id: "progress",
        title: "In progress",
        collapsed: false,
        sections: [
          {
            id: "tasks",
            title: "Tasks",
            match: { status: ["active"] },
            cards: at(["active"], "task"),
          },
        ],
      },
      {
        id: "todo",
        title: "To do",
        collapsed: false,
        sections: [
          {
            id: "todo",
            title: "To do",
            match: { status: ["todo"] },
            cards: at(["todo"], "task"),
          },
          {
            id: "pending",
            title: "Pending",
            match: { status: ["waiting"] },
            cards: at(["waiting"], "task"),
          },
          {
            id: "parked",
            title: "Parked",
            match: { status: ["parked"] },
            cards: at(["parked"], "task"),
          },
        ],
      },
    ],
  };
};

const project = card("gateway", {
  kind: "job:project",
  title: "Gateway",
  status: "active",
  tile: "Card line",
});

test("ui:project-rows-1 a project row follows In progress, with Active, Waiting and To do sections holding the project's tasks", () => {
  const cols = layoutColumns(
    board([
      project,
      card("a", { project: "gateway", status: "active" }),
      card("b", { project: "gateway", status: "waiting" }),
      card("c", { project: "gateway", status: "todo" }),
      card("d", { project: "gateway", status: "parked" }),
      card("e", { project: "gateway", status: "done" }),
      card("f", { status: "active" }),
    ]),
    [],
    NONE,
  );
  const rows = groupColumns(cols);
  assert.deepEqual(
    rows.map((r) => r.id),
    ["attention", "incoming", "progress", "project:gateway", "todo", "ends"],
  );
  const row = /** @type {any} */ (rows.find((r) => r.id === "project:gateway"));
  assert.equal(row.title, "Gateway");
  assert.deepEqual(
    row.columns.map((/** @type {any} */ c) => [
      c.id,
      c.title,
      c.cards.map((/** @type {any} */ x) => x.id),
    ]),
    [
      ["project:gateway:active", "Active", ["job:a"]],
      ["project:gateway:waiting", "Waiting", ["job:b"]],
      ["project:gateway:todo", "To do", ["job:c"]],
    ],
  );
  assert.equal(row.cards, 3);
  assert.equal(row.project.topLine, "Card line");
  // The project's card is the bar, not a tile; parked and done stay put.
  const ids = (/** @type {string} */ id) =>
    cols.find((c) => c.id === id)?.cards.map((c) => c.id);
  assert.deepEqual(ids("tasks"), ["job:f"]);
  assert.deepEqual(ids("end:parked"), ["job:d"]);
  assert.deepEqual(ids("todo"), []);
  assert.deepEqual(
    cols.filter((c) => c.newJob).map((c) => c.id),
    ["todo"],
    "the + stays on the To do section, not on a project's",
  );
});

test("ui:project-rows-2 a project with no open card on the board, and a done project, leave its tasks as ordinary cards", () => {
  const done = { ...project, status: "done" };
  const cols = layoutColumns(
    board([done, card("a", { project: "gateway" })]),
    [],
    NONE,
  );
  assert.ok(!cols.some((c) => String(c.id).startsWith("project:")));
  assert.deepEqual(
    cols.find((c) => c.id === "tasks")?.cards.map((c) => c.id),
    ["job:a"],
  );
  const alone = layoutColumns(
    board([card("a", { project: "other" })]),
    [],
    NONE,
  );
  assert.ok(!alone.some((c) => String(c.id).startsWith("project:")));
});

test("ui:project-rows-3 the needs-you marker comes from the in-flight data, a task's approval, or an unanswered request", () => {
  const needs = (/** @type {any[]} */ cards, /** @type {any} */ flights) =>
    groupColumns(
      layoutColumns(board(cards), [], NONE, undefined, flights),
    ).find((r) => r.id === "project:gateway")?.project.needsYou;
  const task = (/** @type {Record<string, any>} */ extra) =>
    card("a", { project: "gateway", ...extra });
  assert.equal(needs([project, task({})], new Map()), false);
  assert.equal(needs([project, task({ attention: "Approve: x" })]), true);
  assert.equal(needs([project, task({ pending: true })]), true);
  assert.equal(
    needs([project, task({})], new Map([["gateway", true]])),
    true,
    "a blocked watched ticket or a session's question",
  );
});

test("ui:project-rows-4 a drop on a project section sets the project and the section's status; a drop out clears it", () => {
  const cols = layoutColumns(
    board([
      project,
      card("a", { project: "gateway", status: "active" }),
      card("f", { status: "active" }),
      card("g", { status: "todo" }),
    ]),
    [],
    NONE,
  );
  const into = /** @type {any} */ (
    planDrop(cols, [], "job:f", { column: "project:gateway:todo", index: 0 })
  );
  assert.deepEqual(into.project, { set: "gateway" });
  assert.equal(into.args.status, "todo");
  assert.equal(
    into.columns.find((/** @type {any} */ c) => c.id === "project:gateway:todo")
      .cards[0].project,
    "gateway",
  );
  const within = /** @type {any} */ (
    planDrop(cols, [], "job:a", { column: "project:gateway:waiting", index: 0 })
  );
  assert.equal(within.project, null, "already in this project");
  assert.equal(within.prompt, "waiting");
  const out = /** @type {any} */ (
    planDrop(cols, [], "job:a", { column: "todo", index: 0 })
  );
  assert.deepEqual(out.project, { clear: true });
  assert.equal(out.args.status, "todo");
  assert.equal(
    out.columns.find((/** @type {any} */ c) => c.id === "todo").cards[0]
      .project,
    undefined,
  );
  const alone = /** @type {any} */ (
    planDrop(cols, [], "job:g", { column: "tasks", index: 0 })
  );
  assert.equal(alone.project, null, "an ordinary card leaves nothing to clear");
});

test("ui:project-rows-5 a project row refuses a review and a project; a ticket keeps its type there", () => {
  const review = card("r", { kind: "job:review", status: "todo" });
  const cols = layoutColumns(
    board([
      project,
      review,
      card("t", { kind: "job:ticket", status: "todo" }),
      card("p2", { kind: "job:project", id: "job:p2" }),
    ]),
    [],
    NONE,
  );
  assert.match(
    String(dropReason(cols, [], "job:r", "project:gateway:todo")),
    /review stays in Reviews/,
  );
  const ticket = /** @type {any} */ (
    planDrop(cols, [], "job:t", { column: "project:gateway:active", index: 0 })
  );
  assert.equal(ticket.args.type, undefined);
  assert.deepEqual(ticket.project, { set: "gateway" });
  assert.ok(
    !boardMenu(cols, [], "job:r").rows.some((r) => r.title === "Gateway"),
  );
  assert.ok(
    boardMenu(cols, [], "job:t")
      .rows.find((r) => r.title === "Gateway")
      ?.items.some((i) => i.label === "Active" && i.target),
  );
});

test("ui:project-rows-6 a project's popup sections: the Card line, Summary, Plan, Decisions and Log", () => {
  assert.deepEqual(
    projectSections({ sections: {} }).map((s) => [s.name, s.edit]),
    [
      ["Summary", "section"],
      ["Plan", "section"],
      ["Decisions", "decide"],
    ],
  );
  assert.deepEqual(
    projectSections({
      sections: {
        Card: "Top",
        Summary: "S",
        Plan: "See [plan](https://example.com/plan)",
        "In flight": "x",
        "Where I am": "y",
        Log: "- a\n- b",
      },
    }).map((s) => s.name),
    ["Card", "Summary", "Plan", "Decisions", "Log"],
  );
});
