// Unit tests for the board's pure helpers (plan DB-2a; ux/board.md sections
// 1 and 2): job ids from titles, filters and the hash, the page's own
// filters, inbox cards and label changes.

import assert from "node:assert/strict";
import test from "node:test";
import {
  boardArgs,
  boardLabels,
  filterHash,
  groupColumns,
  inboxCards,
  integrationHealth,
  jobIdFromTitle,
  labelChange,
  layoutColumns,
  orchestratedJobs,
  outboxCards,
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

test("ui:layoutColumns tags each section with its row, puts the To triage strip first and the Outbox before the done row", () => {
  const section = (/** @type {string} */ id, /** @type {number} */ n) => ({
    id,
    title: id,
    match: id === "todo" ? { status: ["todo"] } : { type: [id] },
    cards: Array.from({ length: n }, (_, i) => card(`${id}${i}`)),
  });
  const result = {
    rows: [
      {
        id: "incoming",
        title: "Incoming",
        collapsed: false,
        sections: [section("fyi", 1), section("alert", 2)],
      },
      {
        id: "todo",
        title: "To do",
        collapsed: false,
        sections: [section("todo", 3)],
      },
      {
        id: "done",
        title: "Done / Parked",
        collapsed: true,
        sections: [section("done", 4)],
      },
    ],
  };
  const cols = layoutColumns(result, [card("raw")], [card("act")]);
  assert.deepEqual(
    cols.map((c) => [c.row, c.id, c.kind]),
    [
      ["incoming", "inbox", "inbox"],
      ["incoming", "fyi", "section"],
      ["incoming", "alert", "section"],
      ["todo", "todo", "section"],
      ["outbox", "outbox", "outbox"],
      ["done", "done", "section"],
    ],
  );
  assert.deepEqual(
    cols.filter((c) => c.newJob).map((c) => c.id),
    ["todo"],
    "the + belongs to the first plain todo section",
  );
  const groups = groupColumns(cols);
  assert.deepEqual(
    groups.map((g) => [g.id, g.collapsed, g.columns.map((c) => c.id), g.cards]),
    [
      ["incoming", false, ["inbox", "fyi", "alert"], 1 + 1 + 2],
      ["todo", false, ["todo"], 3],
      ["outbox", false, ["outbox"], 1],
      ["done", true, ["done"], 4],
    ],
  );
  assert.deepEqual(
    layoutColumns({ rows: result.rows.slice(0, 1) }, [], []).map((c) => c.id),
    ["inbox", "fyi", "alert", "outbox"],
    "without a done row the Outbox is last",
  );
});

test("ui:integration health reads the plugin state and its poll schedule", () => {
  const plugins = [
    { id: "jira", interface: "integration", state: "ready" },
    { id: "gmail", interface: "integration", state: "disabled" },
    { id: "slack", interface: "integration", state: "ready" },
    { id: "fake-host", interface: "host", state: "ready" },
  ];
  const schedules = [
    { id: "poll:jira", last_run: "2027-03-03T10:04:00Z", last_exit: "ok" },
    { id: "poll:slack", last_run: null, last_exit: null },
  ];
  const out = integrationHealth(plugins, schedules);
  assert.deepEqual(
    out.map((x) => [x.id, x.ok]),
    [
      ["jira", true],
      ["gmail", false],
      ["slack", true],
    ],
  );
  assert.match(out[0].text, /^jira: ok \d\d:\d\d$/);
  assert.equal(out[1].text, "gmail: disabled");
  assert.equal(out[2].text, "slack: ready");
});

test("ui:integration health carries a failed poll's last_error, else its reason", () => {
  const plugins = [
    { id: "slack", interface: "integration", state: "ready" },
    { id: "jira", interface: "integration", state: "ready" },
  ];
  const out = integrationHealth(plugins, [
    {
      id: "poll:slack",
      last_run: "2027-03-03T10:04:00Z",
      last_exit: "failed",
      last_reason: null,
      last_error: "timeout: poll did not answer in time",
    },
    {
      id: "poll:jira",
      last_run: "2027-03-03T10:04:00Z",
      last_exit: "skipped",
      last_reason: "outside working hours",
    },
  ]);
  assert.equal(out[0].error, "timeout: poll did not answer in time");
  assert.equal(out[1].error, "outside working hours");
});

test("ui:only live job orchestrator sessions mark their jobs", () => {
  const set = orchestratedJobs([
    { role: "job_orchestrator", state: "live", job: "a" },
    { role: "job_orchestrator", state: "ended", job: "b" },
    { role: "worker", state: "live", job: "c" },
    { role: "job_orchestrator", state: "live", job: null },
  ]);
  assert.deepEqual([...set], ["a"]);
});

test("ui:outboxCards keeps the actions that wait for the user and the failed ones, newest first", () => {
  const action = (/** @type {string} */ id, /** @type {any} */ extra) => ({
    id,
    integration: "jira",
    action: "comment",
    target: { key: "BF-1" },
    summary: `Summary ${id}`,
    state: "submitted",
    awaiting: "user",
    preview: null,
    updated: `2027-03-03T10:0${id}:00Z`,
    ...extra,
  });
  const cards = outboxCards([
    action("1", {}),
    action("2", { state: "failed", awaiting: null }),
    action("3", { awaiting: "reviewer" }),
    action("4", { state: "sent", awaiting: null }),
  ]);
  assert.deepEqual(
    cards.map((c) => [c.id, c.attention, c.tile]),
    [
      ["action:2", "Failed", "jira comment · BF-1"],
      ["action:1", "Needs you", "jira comment · BF-1"],
    ],
  );
});
