// Unit tests for the board's pure helpers (plan DB-2a; ux/board.md sections
// 1 and 2): job ids from titles, filters and the hash, the page's own
// filters, inbox cards and label changes.

import assert from "node:assert/strict";
import test from "node:test";
import {
  boardArgs,
  boardLabels,
  filterHash,
  inboxCards,
  jobIdFromTitle,
  labelChange,
  projectOf,
  readFilters,
  shownColumns,
} from "../../../src/dashboard/shell/assets/board/model.js";

/**
 * @param {string} id
 * @param {Record<string, any>} [extra]
 */
const card = (id, extra = {}) => ({
  kind: "job:task",
  id: `job:${id}`,
  title: id,
  tile: "",
  status: "todo",
  outcome: null,
  waiting_on: null,
  labels: [],
  refs: [],
  pending: false,
  attention: null,
  rank: null,
  ext: {},
  updated: "2027-03-03T10:00:00Z",
  ...extra,
});

const NONE = { q: "", label: "", type: "", needs: false, pending: false };

test("plan:DB-2a-1 the job id follows the title: lower case, non-alphanumerics to -, at most 40 characters", () => {
  assert.equal(
    jobIdFromTitle("Upgrade the build to Node 22"),
    "upgrade-the-build-to-node-22",
  );
  assert.equal(
    jobIdFromTitle("  Fix: CI / runner (again)!  "),
    "fix-ci-runner-again",
  );
  assert.equal(
    jobIdFromTitle(
      "A very long title that goes on and on past the forty character limit",
    ),
    "a-very-long-title-that-goes-on-and-on-pa",
  );
  assert.equal(
    jobIdFromTitle("Forty chars exactly then a dash- more"),
    "forty-chars-exactly-then-a-dash-more",
  );
  assert.equal(
    jobIdFromTitle("abcdefghij abcdefghij abcdefghij abcdefgh-xyz"),
    "abcdefghij-abcdefghij-abcdefghij-abcdefg",
  );
  assert.equal(
    jobIdFromTitle("abcdefghij abcdefghij abcdefghij abcdefg xyz"),
    "abcdefghij-abcdefghij-abcdefghij-abcdefg",
  );
  assert.equal(jobIdFromTitle("Über café"), "ber-caf");
  assert.equal(jobIdFromTitle("!!!"), "");
});

test("plan:DB-2a-2 filters read from the hash query and write back to it", () => {
  const f = readFilters({ label: "project:build", needs: "1", q: "node" });
  assert.deepEqual(f, {
    q: "node",
    label: "project:build",
    type: "",
    needs: true,
    pending: false,
  });
  assert.equal(filterHash(f), "#/board?q=node&label=project:build&needs=1");
  assert.equal(filterHash(readFilters({})), "#/board");
  assert.equal(
    filterHash({ ...NONE, q: "a b", type: "review", pending: true }),
    "#/board?q=a+b&type=review&pending=1",
  );
  assert.deepEqual(readFilters({ needs: "0", pending: "yes" }), NONE);
});

test("plan:DB-2a-3 text, label and type go to board.show; empty ones are left out", () => {
  assert.deepEqual(
    boardArgs({
      q: "node",
      label: "project:build",
      type: "task",
      needs: true,
      pending: true,
    }),
    { text: "node", label: "project:build", type: "task" },
  );
  assert.deepEqual(boardArgs({ ...NONE, needs: true }), {});
});

test("plan:DB-2a-4 Needs you and Pending filter the cards on the page; label, type and text also apply to the inbox", () => {
  const columns = [
    {
      id: "inbox",
      title: "Inbox",
      kind: "inbox",
      cards: [
        card("i1", {
          id: "inbox:1",
          kind: "inbox:github",
          title: "Node issue",
        }),
        card("i2", { id: "inbox:2", kind: "inbox:github", title: "Other" }),
      ],
    },
    {
      id: "todo",
      title: "To do",
      kind: "status",
      cards: [
        card("a", { attention: "Approve: x" }),
        card("b", { pending: true }),
        card("c", { attention: "Approve: y", pending: true }),
      ],
    },
  ];
  const ids = (/** @type {any[]} */ cols) =>
    cols.map((c) => [c.id, c.cards.map((/** @type {any} */ x) => x.id)]);
  assert.deepEqual(ids(shownColumns(columns, NONE)), [
    ["inbox", ["inbox:1", "inbox:2"]],
    ["todo", ["job:a", "job:b", "job:c"]],
  ]);
  assert.deepEqual(ids(shownColumns(columns, { ...NONE, needs: true })), [
    ["inbox", []],
    ["todo", ["job:a", "job:c"]],
  ]);
  assert.deepEqual(ids(shownColumns(columns, { ...NONE, pending: true })), [
    ["inbox", []],
    ["todo", ["job:b", "job:c"]],
  ]);
  assert.deepEqual(
    ids(shownColumns(columns, { ...NONE, needs: true, pending: true })),
    [
      ["inbox", []],
      ["todo", ["job:c"]],
    ],
  );
  // board.show filtered the job columns already; the page filters the inbox.
  assert.deepEqual(ids(shownColumns(columns, { ...NONE, q: "NODE" })), [
    ["inbox", ["inbox:1"]],
    ["todo", ["job:a", "job:b", "job:c"]],
  ]);
  assert.deepEqual(ids(shownColumns(columns, { ...NONE, label: "x" })), [
    ["inbox", []],
    ["todo", ["job:a", "job:b", "job:c"]],
  ]);
  assert.equal(columns[1].cards.length, 3, "the input is not changed");
});

test("plan:DB-2a-5 the inbox column: due unlinked reminders first by at, then new items by received descending", () => {
  const now = Date.parse("2027-03-03T10:00:00Z");
  const item = (/** @type {string} */ id, /** @type {string} */ received) => ({
    id,
    source: "github",
    key: id,
    kind: "issue",
    title: `Item ${id}`,
    url: null,
    summary: id === "I1" ? "A summary" : null,
    body: null,
    status: "new",
    job: null,
    refs: [],
    received,
    updated: received,
  });
  const reminder = (
    /** @type {string} */ id,
    /** @type {string} */ at,
    /** @type {string | null} */ job = null,
  ) => ({ id, at, text: `Reminder ${id}`, job, done_at: null });
  const cards = inboxCards(
    [item("I1", "2027-03-01T00:00:00Z"), item("I2", "2027-03-02T00:00:00Z")],
    [
      reminder("R1", "2027-03-03T20:00:00Z"),
      reminder("R2", "2027-03-03T09:00:00Z"),
      reminder("R3", "2027-03-05T09:00:00Z"),
      reminder("R4", "2027-03-03T11:00:00Z", "node22"),
    ],
    now,
  );
  assert.deepEqual(
    cards.map((c) => c.id),
    ["reminder:R2", "reminder:R1", "inbox:I2", "inbox:I1"],
  );
  assert.deepEqual(cards[0], {
    kind: "reminder",
    id: "reminder:R2",
    title: "Reminder R2",
    tile: "2027-03-03T09:00:00Z",
    status: null,
    outcome: null,
    waiting_on: null,
    labels: [],
    refs: [],
    pending: false,
    attention: null,
    rank: null,
    ext: {},
    updated: "2027-03-03T09:00:00Z",
  });
  assert.equal(cards[3].kind, "inbox:github");
  assert.equal(cards[3].tile, "A summary");
  assert.equal(cards[3].status, "new");
  assert.equal(cards[2].tile, "");
});

test("plan:DB-2a-6 labels: the project name, the board's labels, and adding a second project replaces the first", () => {
  assert.equal(projectOf(["ci", "project:build"]), "build");
  assert.equal(projectOf(["ci"]), null);
  assert.deepEqual(
    boardLabels([
      {
        id: "todo",
        title: "To do",
        cards: [card("a", { labels: ["project:build", "ci"] })],
      },
      {
        id: "done",
        title: "Done",
        cards: [card("b", { labels: ["ci", "z"] })],
      },
    ]),
    ["ci", "project:build", "z"],
  );
  assert.deepEqual(labelChange(["project:build", "ci"], "project:ci"), {
    add_labels: ["project:ci"],
    remove_labels: ["project:build"],
    replaces: "build",
  });
  assert.deepEqual(labelChange(["ci"], "project:build"), {
    add_labels: ["project:build"],
    remove_labels: [],
    replaces: null,
  });
  assert.deepEqual(labelChange(["ci"], " docs "), {
    add_labels: ["docs"],
    remove_labels: [],
    replaces: null,
  });
  assert.equal(labelChange(["ci"], "ci"), null);
  assert.equal(labelChange(["ci"], "  "), null);
});
