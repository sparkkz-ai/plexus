// Unit tests for the board's pure helpers (plan DB-2a; ux/board.md sections
// 1 and 2): job ids from titles, filters and the hash, the page's own
// filters, inbox cards and label changes.

import assert from "node:assert/strict";
import test from "node:test";
import {
  attentionCards,
  attentionRoute,
  attentionSeverity,
  attentionState,
  boardArgs,
  boardLabels,
  boardProjects,
  dismissedCards,
  filterHash,
  groupColumns,
  inboxCards,
  integrationHealth,
  jobIdFromTitle,
  labelChange,
  layoutColumns,
  orchestratedJobs,
  outboxFooter,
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

const NONE = {
  q: "",
  label: "",
  project: "",
  type: "",
  needs: false,
  pending: false,
};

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
  const f = readFilters({
    label: "ci",
    project: "build",
    needs: "1",
    q: "node",
  });
  assert.deepEqual(f, {
    q: "node",
    label: "ci",
    project: "build",
    type: "",
    needs: true,
    pending: false,
  });
  assert.equal(filterHash(f), "#/board?q=node&label=ci&project=build&needs=1");
  assert.equal(filterHash(readFilters({})), "#/board");
  assert.equal(
    filterHash({ ...NONE, q: "a b", type: "review", pending: true }),
    "#/board?q=a+b&type=review&pending=1",
  );
  assert.deepEqual(readFilters({ needs: "0", pending: "yes" }), NONE);
});

test("plan:DB-2a-3 text, label, project and type go to board.show; empty ones are left out", () => {
  assert.deepEqual(
    boardArgs({
      q: "node",
      label: "ci",
      project: "build",
      type: "task",
      needs: true,
      pending: true,
    }),
    { text: "node", label: "ci", project: "build", type: "task" },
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
  assert.deepEqual(ids(shownColumns(columns, { ...NONE, project: "build" })), [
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

test("plan:DB-2a-6 labels: the open projects, the board's labels, and a project: label is a plain label", () => {
  assert.deepEqual(
    boardProjects([
      {
        id: "todo",
        title: "To do",
        cards: [
          card("p2", { kind: "job:project", status: "todo" }),
          card("p1", { kind: "job:project", status: "active" }),
          card("t", { kind: "job:task", project: "p1" }),
        ],
      },
      {
        id: "done",
        title: "Done",
        cards: [card("p0", { kind: "job:project", status: "done" })],
      },
    ]),
    ["p1", "p2"],
  );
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
  });
  assert.deepEqual(labelChange(["ci"], " docs "), { add_labels: ["docs"] });
  assert.equal(labelChange(["ci"], "ci"), null);
  assert.equal(labelChange(["ci"], "  "), null);
});

const NO_ATTENTION = { outbox: [], needs: [] };

test("ui:layoutColumns tags each section with its row, puts the For your attention row first and the To triage strip at the top of the first board row", () => {
  const OUTCOMES = ["completed", "completed", "cancelled", "dismissed"];
  const section = (/** @type {string} */ id, /** @type {number} */ n) => ({
    id,
    title: id,
    match: ["todo", "done"].includes(id) ? { status: [id] } : { type: [id] },
    cards: Array.from({ length: n }, (_, i) =>
      card(
        `${id}${i}`,
        id === "done" ? { status: id, outcome: OUTCOMES[i] } : {},
      ),
    ),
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
  const cols = layoutColumns(
    result,
    [card("raw")],
    { outbox: [card("act")], needs: [] },
    { sending: 2 },
  );
  assert.deepEqual(
    cols.map((c) => [c.row, c.id, c.kind]),
    [
      ["attention", "outbox", "attention"],
      ["attention", "needs-you", "attention"],
      ["incoming", "inbox", "inbox"],
      ["incoming", "fyi", "section"],
      ["incoming", "alert", "section"],
      ["todo", "todo", "section"],
      ["ends", "end:completed", "section"],
      ["ends", "end:cancelled", "section"],
      ["ends", "end:dismissed", "section"],
      ["ends", "end:parked", "section"],
    ],
  );
  assert.deepEqual(cols[0].footer, { sending: 2 });
  assert.deepEqual(
    cols.filter((c) => c.newJob).map((c) => c.id),
    ["todo"],
    "the + belongs to the first plain todo section",
  );
  const groups = groupColumns(cols);
  assert.deepEqual(
    groups.map((g) => [g.id, g.collapsed, g.columns.map((c) => c.id), g.cards]),
    [
      ["attention", false, ["outbox", "needs-you"], 1],
      ["incoming", false, ["inbox", "fyi", "alert"], 1 + 1 + 2],
      ["todo", false, ["todo"], 3],
      [
        "ends",
        false,
        ["end:completed", "end:cancelled", "end:dismissed", "end:parked"],
        4,
      ],
    ],
  );
  assert.deepEqual(
    layoutColumns({ rows: result.rows.slice(0, 1) }, [], NO_ATTENTION).map(
      (c) => c.id,
    ),
    [
      "outbox",
      "needs-you",
      "inbox",
      "fyi",
      "alert",
      "end:completed",
      "end:cancelled",
      "end:dismissed",
      "end:parked",
    ],
    "the row is first even on a board without a done row",
  );
});

test("ui:integration health reads the plugin state and its poll schedule, and leaves out the integrations that are off", () => {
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
      ["slack", true],
    ],
  );
  assert.match(out[0].text, /^Jira checked \d\d:\d\d$/);
  assert.equal(out[1].text, "Slack not checked yet");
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

/** @param {string} kind @param {string | null} id @param {string} [text] */
const need = (kind, id, text = `${kind} item`) => ({
  kind,
  id,
  text,
  command: null,
});

test("ui:attentionCards puts approvals and failed sends in Outbox and the other kinds in Needs you, in order, with action fields from outbox.list", () => {
  const action = {
    id: "A1",
    integration: "github",
    action: "push",
    target: { repo: "example-org/app" },
    job: "plexus-dev",
    policy: "ask",
    summary: "Push iter/x",
    state: "submitted",
    awaiting: "user",
    preview: null,
    updated: "2027-03-03T10:00:00Z",
  };
  const failed = {
    ...action,
    id: "F1",
    state: "failed",
    awaiting: null,
    policy: null,
    error: { code: "http_error", reason: "boom" },
  };
  const cards = attentionCards(
    [
      need("storage", null),
      need("question", "Q1", "Which branch?"),
      need("approval", "A1", "Approve github push: Push iter/x"),
      need("failed_send", "F1"),
      need("proposal", "P1", "Review proposal p-1: reason"),
      need(
        "permission",
        "M1",
        "Permission needed: plexus-dev-60: gh run view 1",
      ),
      need("approval", "A2"),
      need("plugin", "jira"),
      need("failed_delivery", "role:orchestrator"),
      need("backup", null),
    ],
    {
      actions: [action, failed],
      messages: new Map([
        [
          "Q1",
          {
            id: "Q1",
            from: "session:S1",
            job: "plexus-dev",
            subject: "Branch?",
            created: "2027-03-03T09:00:00Z",
          },
        ],
      ]),
      nowIso: "2027-03-03T12:00:00Z",
    },
  );
  assert.deepEqual(
    cards.outbox.map((c) => [c.id, c.attention, c.title]),
    [
      ["action:A1", "Approve", "Push iter/x"],
      ["action:F1", "Failed: http_error", "Push iter/x"],
      ["action:A2", "Approve", "approval item"],
    ],
    "the server's order within the section",
  );
  assert.equal(
    cards.outbox[0].tile,
    "github push · example-org/app · plexus-dev · policy ask",
  );
  assert.deepEqual(
    cards.needs.map((c) => [c.id, c.attention]),
    [
      ["permission:M1", "Permission needed"],
      ["question:Q1", "Question"],
      ["proposal:P1", "Config proposal"],
      ["mailbox:role:orchestrator", "Overdue messages"],
      ["plugin:jira", "Plugin"],
      ["backup", "Backup"],
      ["storage", "Storage"],
    ],
  );
  const [permission, question, proposal] = cards.needs;
  assert.equal(permission.title, "plexus-dev-60 wants to run:");
  assert.equal(permission.tile, "gh run view 1");
  assert.equal(permission.mono, true);
  assert.equal(question.title, "Branch?");
  assert.equal(question.tile, "session:S1 · plexus-dev");
  assert.equal(proposal.title, "p-1: reason");
  assert.equal(cards.needs[3].severity, "error");
  assert.equal(question.severity, "warn");
});

test("ui:attentionCards draws tiles without outbox.list rows", () => {
  const cards = attentionCards(
    [
      need("approval", "A1", "Approve github push: Push"),
      need("failed_send", "F1"),
    ],
    { actions: [], messages: new Map(), nowIso: "2027-03-03T12:00:00Z" },
  );
  assert.deepEqual(
    cards.outbox.map((c) => [c.id, c.attention, c.tile]),
    [
      ["action:A1", "Approve", ""],
      ["action:F1", "Failed: send failed", ""],
    ],
  );
});

test("ui:outboxFooter counts the actions being sent, not those waiting for the user", () => {
  const a = (
    /** @type {string} */ state,
    /** @type {string | null} */ awaiting,
  ) => ({ state, awaiting });
  assert.deepEqual(
    outboxFooter([
      a("submitted", "user"),
      a("sending", null),
      a("failed", null),
    ]),
    { sending: 1 },
  );
});

test("ui:attentionState opens on a new item key, closes with the last item and keeps a manual choice otherwise", () => {
  let st = attentionState({ open: false, seen: null }, []);
  assert.equal(st.open, false, "empty: collapsed");
  st = attentionState(st, ["question:Q1"]);
  assert.equal(st.open, true, "a new key opens");
  st = attentionState({ ...st, open: false }, ["question:Q1"]);
  assert.equal(st.open, false, "the same keys keep the user's collapse");
  st = attentionState(st, ["question:Q1", "approval:A1"]);
  assert.equal(st.open, true, "another key opens it again");
  st = attentionState(st, ["approval:A1"]);
  assert.equal(st.open, true, "an item going away does not change it");
  st = attentionState(st, []);
  assert.equal(st.open, false, "the last item going collapses it");
  st = attentionState(st, ["approval:A1"]);
  assert.equal(st.open, true, "a key seen before the row emptied is new again");
  assert.equal(attentionState({ open: false, seen: null }, ["x:1"]).open, true);
});

test("ui:attentionSeverity is error when any card is an error, else warn, idle when empty", () => {
  assert.equal(attentionSeverity([]), "idle");
  assert.equal(attentionSeverity([{ severity: "warn" }]), "warn");
  assert.equal(
    attentionSeverity([{ severity: "warn" }, { severity: "error" }]),
    "error",
  );
});

test("ui:attentionRoute opens each kind's own popup or view", () => {
  assert.equal(attentionRoute(need("approval", "A1")), "#/approvals/action:A1");
  assert.equal(
    attentionRoute(need("failed_send", "A1")),
    "#/approvals/action:A1",
  );
  assert.equal(attentionRoute(need("question", "Q1")), "#/attention/Q1");
  assert.equal(attentionRoute(need("permission", "Q1")), "#/attention/Q1");
  assert.equal(
    attentionRoute(need("proposal", "p-1")),
    "#/approvals/proposal:p-1",
  );
  assert.equal(
    attentionRoute(need("failed_delivery", "role:orchestrator")),
    "#/mailbox/role%3Aorchestrator",
  );
  assert.equal(attentionRoute(need("plugin", "jira")), "#/settings/plugins");
});

test("iter:INBOX-TRAY-1 items dismissed in the last 14 days join the Dismissed zone by when they were dismissed, among its jobs, and only text filters keep them", () => {
  const now = Date.parse("2027-03-20T10:00:00Z");
  const item = (
    /** @type {string} */ id,
    /** @type {string} */ dismissed,
    updated = dismissed,
  ) => ({
    id,
    source: "github",
    key: id,
    kind: "pr",
    title: `Item ${id}`,
    url: null,
    summary: null,
    status: "dismissed",
    refs: [],
    received: "2027-01-01T10:00:00Z",
    updated,
    events: [
      { at: "2027-01-02T10:00:00Z", text: "dismissed: noise" },
      { at: "2027-01-03T10:00:00Z", text: "returned to the set" },
      { at: dismissed, text: "dismissed" },
      { at: updated, text: "left the set" },
    ],
  });
  const dismissed = dismissedCards(
    [
      // Changed at its source since; it stays where its dismissal put it.
      item("A", "2027-03-10T10:00:00Z", "2027-03-20T09:00:00Z"),
      item("B", "2027-03-19T10:00:00Z"),
      item("C", "2027-03-05T10:00:00Z", "2027-03-20T09:00:00Z"),
    ],
    now,
  );
  assert.deepEqual(
    dismissed.map((c) => [c.id, c.updated]),
    [
      ["inbox:A", "2027-03-10T10:00:00Z"],
      ["inbox:B", "2027-03-19T10:00:00Z"],
    ],
  );
  const done = (/** @type {string} */ id, /** @type {string} */ outcome) =>
    card(id, { status: "done", outcome, updated: "2027-03-15T23:00:00+13:00" });
  const cols = layoutColumns(
    {
      rows: [
        {
          id: "done",
          title: "Done",
          collapsed: true,
          sections: [
            {
              id: "done",
              title: "Done",
              kind: "section",
              match: { status: ["done"] },
              cards: [done("x", "dismissed"), done("y", "completed")],
            },
          ],
        },
      ],
    },
    [],
    NO_ATTENTION,
    undefined,
    undefined,
    dismissed,
  );
  const ids = (/** @type {any[]} */ of, /** @type {string} */ id) =>
    of
      .find((c) => c.id === id)
      .cards.map((/** @type {any} */ c) => String(c.id).replace("job:", ""));
  assert.deepEqual(ids(cols, "end:dismissed"), ["inbox:B", "x", "inbox:A"]);
  assert.deepEqual(ids(cols, "end:completed"), ["y"]);
  const none = {
    q: "",
    label: "",
    type: "",
    project: "",
    needs: false,
    pending: false,
  };
  assert.deepEqual(
    ids(shownColumns(cols, { ...none, q: "item b" }), "end:dismissed").filter(
      (/** @type {string} */ id) => id.startsWith("inbox:"),
    ),
    ["inbox:B"],
  );
  assert.deepEqual(
    ids(shownColumns(cols, { ...none, type: "task" }), "end:dismissed"),
    ["x"],
  );
});
