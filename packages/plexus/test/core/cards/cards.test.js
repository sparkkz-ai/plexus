import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildActionCard,
  buildColumns,
  buildInboxCard,
  buildJobCard,
  buildReminderCard,
  buildRows,
  compareCards,
  DEFAULT_ROWS,
  matchesColumn,
  STATUS_COLUMNS,
  summaryLines,
  validateCardModel,
  withSummaryLine,
} from "../../../src/core/cards/index.js";
import {
  compileCustomSchema,
  validate,
} from "../../../src/core/schemas/index.js";
import { parseDocument } from "../../../src/core/store/documents/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../../../");

const uxSchema = JSON.parse(
  fs.readFileSync(
    path.join(
      REPO_ROOT,
      "packages/plexus/src/core/schemas/defs/ux/card-model.schema.json",
    ),
    "utf8",
  ),
);
const registry = JSON.parse(
  fs.readFileSync(
    path.join(REPO_ROOT, "packages/plexus/src/core/registry/registry.json"),
    "utf8",
  ),
);
const apiCardValidator = compileCustomSchema({
  $defs: registry.$defs,
  $ref: "#/$defs/CardModel",
});
const boardShowCard = registry.commands.find((c) => c.name === "board.show")
  .example.output.columns[0].cards[0];

/** @param {unknown} card */
function assertBothSchemas(card) {
  const ux = validate("card-model", card);
  assert.equal(ux.ok, true, `ux schema: ${JSON.stringify(ux.errors)}`);
  const api = apiCardValidator(card);
  assert.equal(api.ok, true, `api CardModel: ${JSON.stringify(api.errors)}`);
}

/**
 * @param {Record<string, string>} fm Front matter values, already YAML.
 * @param {string} card Text of the Card section.
 * @param {string} [summary] Text of the Summary section.
 */
function jobDocument(fm, card, summary = "Summary text.") {
  const text = [
    "---",
    ...Object.entries(fm).map(([k, v]) => `${k}: ${v}`),
    "---",
    "## Card",
    "",
    card,
    "",
    "## Summary",
    "",
    summary,
    "",
    "## Where I am",
    "",
    "## Next steps",
    "",
    "## Decisions",
    "",
    "## Sessions",
    "",
    "## Log",
    "",
  ].join("\n");
  return parseDocument(text, "Job card");
}

/**
 * @param {string} id
 * @param {Record<string, string>} [over]
 * @param {string} [card]
 * @param {string} [summary]
 */
function job(id, over = {}, card = "", summary) {
  return {
    id,
    document: jobDocument(
      {
        type: "task",
        status: "todo",
        title: `Job ${id}`,
        refs: "[]",
        labels: "[]",
        rank: "V",
        created: "2027-03-01T09:00:00+00:00",
        ext: "{}",
        ...over,
      },
      card,
      summary,
    ),
    updated: "2027-03-03T10:00:00+00:00",
    pending: 0,
  };
}

/** @param {Record<string, unknown>} [over] */
function action(over = {}) {
  return {
    id: "01JQ9C4RXT2M8B5K7Q3W1Z6Y0D",
    job: "node22",
    integration: "github",
    action: "pr.create",
    target: {},
    content: "",
    summary: "Open the PR for the Node 22 upgrade",
    content_sha256: "0".repeat(64),
    canonical: "{}",
    state: "submitted",
    policy: "ask",
    chat_approval: false,
    preview: null,
    awaiting: "user",
    approval: null,
    rejection: null,
    result: null,
    error: null,
    drafted_by: "session:01JQ9A0000000000000000000A",
    review_session: null,
    created: "2027-03-03T10:30:00+00:00",
    updated: "2027-03-03T10:35:00+00:00",
    rev: "1",
    ...over,
  };
}

// The two examples of card-model.schema.json and the board.show example card.

test("ux:card-model-example-0 job node22 with a pending approval", () => {
  const input = job(
    "node22",
    {
      status: "waiting",
      title: "Upgrade the build to Node 22",
      refs: "[{system: github, kind: pr, id: 'example-org/app#412', role: primary}]",
      labels: "[project:build]",
      waiting_on: "CI runner image",
      rank: "a0V",
    },
    "Waiting on the CI runner image",
  );
  input.updated = "2027-03-03T10:40:00+00:00";
  input.rev = "3f9a1c0b7d2e4a61";
  const actions = [
    action({ state: "draft", awaiting: null, summary: "Comment on #398" }),
    action(),
    action({ job: "other", summary: "Not this job" }),
  ];
  const card = buildJobCard(input, { actions });
  assert.deepEqual(card, uxSchema.examples[0]);
  assertBothSchemas(card);
});

test("ux:card-model-example-1 inbox item from github", () => {
  const card = buildInboxCard({
    id: "01JQ9B7K3M5N8P2Q4R6S0T1V3W",
    source: "github",
    key: "pr:example-org/app#418",
    kind: "review_request",
    title: "Review requested: Add retry to uploader",
    url: "https://github.com/example-org/app/pull/418",
    summary: "example-org/app#418 from octo-dev",
    body: null,
    status: "new",
    job: null,
    refs: [
      {
        system: "github",
        kind: "pr",
        id: "example-org/app#418",
        role: "related",
      },
    ],
    received: "2027-03-03T09:12:00+00:00",
    updated: "2027-03-03T09:12:00+00:00",
    events: [],
  });
  assert.deepEqual(card, uxSchema.examples[1]);
  assertBothSchemas(card);
});

test("ux:card-model-example-2 board.show example card", () => {
  const input = job(
    "node22",
    {
      status: "waiting",
      title: "Upgrade the build to Node 22",
      labels: "[project:build]",
      waiting_on: "CI runner image",
      rank: "a0V",
    },
    "Waiting on the CI runner image\nsecond line is not the tile",
  );
  input.updated = "2027-03-03T10:40:00+00:00";
  input.rev = "3f9a1c0b7d2e4a61";
  const card = buildJobCard(input);
  assert.deepEqual(card, boardShowCard);
  assertBothSchemas(card);
});

test("plan:DS-8-1 job card: done job, type kind, pending count, ext and refs", () => {
  const input = job("ship-it", {
    type: "review",
    status: "done",
    outcome: "completed",
    closed: "2027-03-03T11:00:00+00:00",
    labels: "[project:ci, urgent]",
    refs: "[{system: github, kind: issue, id: 'o/r#1', role: tracked}]",
    ext: "{integration-github: {checks: 3}}",
  });
  input.pending = 2;
  input.rev = "0123456789abcdef";
  const card = buildJobCard(input);
  assert.equal(card.kind, "job:review");
  assert.equal(card.id, "job:ship-it");
  assert.equal(card.title, "Job ship-it");
  assert.equal(card.tile, "");
  assert.equal(card.status, "done");
  assert.equal(card.outcome, "completed");
  assert.equal(card.waiting_on, null);
  assert.deepEqual(card.labels, ["project:ci", "urgent"]);
  assert.deepEqual(card.refs, [
    { system: "github", kind: "issue", id: "o/r#1", role: "tracked" },
  ]);
  assert.equal(card.pending, true);
  assert.equal(card.attention, null);
  assert.equal(card.rank, "V");
  assert.equal(card.rev, "0123456789abcdef");
  assert.deepEqual(card.ext, { "integration-github": { checks: 3 } });
  assert.equal(card.updated, "2027-03-03T10:00:00+00:00");
  assertBothSchemas(card);
});

test("plan:DS-8-2 inbox card: kind from source, null summary gives empty tile", () => {
  const card = buildInboxCard({
    id: "01JQ9B7K3M5N8P2Q4R6S0T1V3X",
    source: "acme-pack/mail",
    key: "m1",
    kind: null,
    title: "A message",
    url: null,
    summary: null,
    body: "text",
    status: "dismissed",
    job: null,
    refs: [],
    received: "2027-03-03T09:00:00+00:00",
    updated: "2027-03-03T09:30:00+00:00",
    events: [],
  });
  assert.equal(card.kind, "inbox:acme-pack/mail");
  assert.equal(card.id, "inbox:01JQ9B7K3M5N8P2Q4R6S0T1V3X");
  assert.equal(card.tile, "");
  assert.equal(card.status, "dismissed");
  assert.equal(card.rank, null);
  assert.equal(card.rev, null);
  assert.equal(card.pending, false);
  assert.equal(card.attention, null);
  assert.equal(card.updated, "2027-03-03T09:30:00+00:00");
  assertBothSchemas(card);
});

test("plan:DS-8-3 action card: tile, state and approval attention", () => {
  const submitted = buildActionCard(action());
  assert.deepEqual(submitted, {
    kind: "action:github",
    id: "action:01JQ9C4RXT2M8B5K7Q3W1Z6Y0D",
    title: "Open the PR for the Node 22 upgrade",
    tile: "github pr.create",
    status: "submitted",
    outcome: null,
    waiting_on: null,
    labels: [],
    refs: [],
    pending: false,
    attention: "Approve: Open the PR for the Node 22 upgrade",
    rank: null,
    rev: null,
    ext: {},
    updated: "2027-03-03T10:35:00+00:00",
  });
  assertBothSchemas(submitted);
  const inReview = buildActionCard(action({ awaiting: "reviewer" }));
  assert.equal(inReview.attention, null);
  const sent = buildActionCard(action({ state: "sent", awaiting: null }));
  assert.equal(sent.status, "sent");
  assert.equal(sent.attention, null);
  assertBothSchemas(sent);
});

test("plan:DS-8-4 reminder card: text, due time, no status", () => {
  const card = buildReminderCard({
    id: "01JQ9D0000000000000000000R",
    at: "2027-03-05T09:00:00+00:00",
    text: "Check the runner image",
    job: "node22",
    done_at: null,
  });
  assert.deepEqual(card, {
    kind: "reminder",
    id: "reminder:01JQ9D0000000000000000000R",
    title: "Check the runner image",
    tile: "2027-03-05T09:00:00+00:00",
    status: null,
    outcome: null,
    waiting_on: null,
    labels: [],
    refs: [],
    pending: false,
    attention: null,
    rank: null,
    rev: null,
    ext: {},
    updated: "2027-03-05T09:00:00+00:00",
  });
  assertBothSchemas(card);
});

const workedColumns = [
  {
    id: "reviews",
    title: "Reviews",
    match: { type: ["review"], status: ["todo", "active"] },
  },
  {
    id: "build",
    title: "Build work",
    match: { status: ["active"], labels_all: ["project:build"] },
  },
];

test("plan:DS-8-5 column matching per board.md 1.3 worked example and criteria", () => {
  const node22 = buildJobCard(
    job("node22", { status: "active", labels: "[project:build]" }),
  );
  assert.equal(matchesColumn(node22, workedColumns[0].match), false);
  assert.equal(matchesColumn(node22, workedColumns[1].match), true);
  const waiting = buildJobCard(
    job("node22", {
      status: "waiting",
      waiting_on: "x",
      labels: "[project:build]",
    }),
  );
  assert.equal(matchesColumn(waiting, workedColumns[1].match), false);
  const review = buildJobCard(job("rev", { type: "review" }));
  assert.equal(matchesColumn(review, workedColumns[0].match), true);

  const card = buildJobCard(
    job("c", {
      labels: "[a, b]",
      refs: "[{system: github, kind: pr, id: 'o/r#2', role: primary}]",
    }),
  );
  assert.equal(matchesColumn(card, {}), true);
  assert.equal(matchesColumn(card, { labels_any: ["x", "b"] }), true);
  assert.equal(matchesColumn(card, { labels_any: ["x"] }), false);
  assert.equal(matchesColumn(card, { labels_all: ["a", "b"] }), true);
  assert.equal(matchesColumn(card, { labels_all: ["a", "x"] }), false);
  assert.equal(matchesColumn(card, { ref_system: ["jira", "github"] }), true);
  assert.equal(matchesColumn(card, { ref_system: ["jira"] }), false);
  assert.equal(matchesColumn(card, { ref_kind: ["pr"] }), true);
  assert.equal(matchesColumn(card, { ref_kind: ["issue"] }), false);
  assert.equal(
    matchesColumn(card, { ref_kind: ["pr"], labels_any: ["x"] }),
    false,
  );
  assert.equal(matchesColumn(card, { type: ["task"] }), true);
});

test("plan:DS-8-6 buildColumns places each job once: first work column, else status", () => {
  const cards = [
    buildJobCard(
      job("node22", {
        status: "active",
        labels: "[project:build]",
        rank: "b",
      }),
    ),
    buildJobCard(
      job("both", {
        type: "review",
        status: "active",
        labels: "[project:build]",
        rank: "c",
      }),
    ),
    buildJobCard(
      job("waits", {
        status: "waiting",
        waiting_on: "x",
        labels: "[project:build]",
      }),
    ),
    buildJobCard(job("plain", { status: "parked" })),
    buildJobCard(
      job("fin", {
        status: "done",
        outcome: "cancelled",
        closed: "2027-03-03T11:00:00+00:00",
        rank: "z",
      }),
    ),
  ];
  const columns = buildColumns(cards, workedColumns);
  assert.deepEqual(
    columns.map((c) => [c.id, c.title, c.kind]),
    [
      ["reviews", "Reviews", "work"],
      ["build", "Build work", "work"],
      ["todo", "To do", "status"],
      ["active", "Active", "status"],
      ["waiting", "Waiting", "status"],
      ["parked", "Parked", "status"],
      ["done", "Done", "status"],
    ],
  );
  const ids = Object.fromEntries(
    columns.map((c) => [c.id, c.cards.map((k) => k.id)]),
  );
  assert.deepEqual(ids, {
    reviews: ["job:both"],
    build: ["job:node22"],
    todo: [],
    active: [],
    waiting: ["job:waits"],
    parked: ["job:plain"],
    done: ["job:fin"],
  });
  assert.deepEqual(
    STATUS_COLUMNS.map((c) => c.id),
    ["todo", "active", "waiting", "parked", "done"],
  );
  assert.deepEqual(
    buildColumns(cards).map((c) => c.id),
    ["todo", "active", "waiting", "parked", "done"],
  );
});

test("plan:BD1-rows buildRows places each job in the first matching section of the default rows", () => {
  const card = (/** @type {string} */ id, /** @type {any} */ extra) =>
    buildJobCard(job(id, extra));
  const cards = [
    card("a-fyi", { type: "fyi", status: "todo" }),
    card("a-alert", { type: "alert", status: "todo" }),
    card("a-review", { type: "review", status: "todo" }),
    card("t-todo", { status: "todo" }),
    card("t-ticket", { type: "ticket", status: "active" }),
    card("t-task", { status: "active" }),
    card("t-fyi-active", { type: "fyi", status: "active" }),
    card("w", { status: "waiting", waiting_on: "x" }),
    card("p", { status: "parked" }),
    card("d", {
      status: "done",
      outcome: "completed",
      closed: "2027-03-03T11:00:00+00:00",
    }),
  ];
  const rows = buildRows(cards);
  assert.deepEqual(
    rows.map((r) => [r.id, r.collapsed, r.sections.map((s) => s.id)]),
    [
      ["incoming", false, ["fyi", "alerts", "reviews"]],
      ["progress", false, ["tickets", "tasks"]],
      ["todo", false, ["todo", "pending"]],
      ["done", true, ["done", "parked"]],
    ],
  );
  const bySection = Object.fromEntries(
    rows.flatMap((r) =>
      r.sections.map((s) => [s.id, s.cards.map((c) => c.id)]),
    ),
  );
  assert.deepEqual(bySection, {
    fyi: ["job:a-fyi"],
    alerts: ["job:a-alert"],
    reviews: ["job:a-review"],
    tickets: ["job:t-ticket"],
    tasks: ["job:t-fyi-active", "job:t-task"],
    todo: ["job:t-todo"],
    pending: ["job:w"],
    done: ["job:d"],
    parked: ["job:p"],
  });
  const total = rows.flatMap((r) => r.sections).flatMap((s) => s.cards);
  assert.equal(total.length, cards.length, "each job is in one section");
  assert.deepEqual(buildRows(cards, []), rows, "empty rows mean the default");
  assert.deepEqual(buildRows(cards, DEFAULT_ROWS), rows);
});

test("plan:BD1-rows custom rows: first section wins, a repeated id is dropped, an unmatched job goes to Other", () => {
  const cards = [
    buildJobCard(job("x", { status: "active", labels: "[project:build]" })),
    buildJobCard(job("y", { status: "active" })),
    buildJobCard(
      job("z", {
        status: "done",
        outcome: "completed",
        closed: "2027-03-03T11:00:00+00:00",
      }),
    ),
  ];
  const rows = buildRows(cards, [
    {
      id: "one",
      title: "One",
      sections: [
        {
          id: "build",
          title: "Build",
          match: { labels_all: ["project:build"] },
        },
        { id: "build", title: "Again", match: { status: ["active"] } },
      ],
    },
    {
      id: "two",
      title: "Two",
      collapsed: true,
      sections: [
        { id: "doing", title: "Doing", match: { status: ["active"] } },
      ],
    },
  ]);
  assert.deepEqual(
    rows.map((r) => r.sections.map((s) => [s.id, s.cards.map((c) => c.id)])),
    [
      [["build", ["job:x"]]],
      [
        ["doing", ["job:y"]],
        ["unplaced", ["job:z"]],
      ],
    ],
  );
  assert.equal(rows[1].collapsed, true);
});

test("plan:DS-8-7 ranking: rank ascending by byte order, ties by job id", () => {
  const ranks = [
    ["d", "a0W"],
    ["b", "a0VV"],
    ["e", "Z"],
    ["a", "a0V"],
    ["c", "a0VV"],
    ["f", "'9'"],
  ];
  const cards = ranks.map(([id, rank]) => buildJobCard(job(id, { rank })));
  const sorted = [...cards].sort(compareCards).map((c) => c.id);
  assert.deepEqual(sorted, [
    "job:f",
    "job:e",
    "job:a",
    "job:b",
    "job:c",
    "job:d",
  ]);
  const columns = buildColumns(cards, []);
  assert.deepEqual(
    columns.find((c) => c.id === "todo")?.cards.map((c) => c.id),
    sorted,
  );
});

test("plan:DS-8-8 job attention uses the earliest approval of that job only", () => {
  const actions = [
    action({
      id: "01JQ9C4RXT2M8B5K7Q3W1Z6Y0E",
      summary: "Later",
      created: "2027-03-03T10:50:00+00:00",
    }),
    action({
      id: "01JQ9C4RXT2M8B5K7Q3W1Z6Y0F",
      summary: "Earlier",
      created: "2027-03-03T10:10:00+00:00",
    }),
    action({
      job: "other",
      summary: "Other",
      created: "2027-03-03T09:00:00+00:00",
    }),
    action({
      state: "failed",
      awaiting: null,
      summary: "Failed",
      created: "2027-03-03T09:00:00+00:00",
    }),
  ];
  const card = buildJobCard(job("node22"), { actions });
  assert.equal(card.attention, "Approve: Earlier");
  const none = buildJobCard(job("node22"), {
    actions: [action({ awaiting: "reviewer" })],
  });
  assert.equal(none.attention, null);
});

test("plan:DS-8-9 validateCardModel checks both schemas", () => {
  const card = buildJobCard(job("x"));
  assert.deepEqual(validateCardModel(card), { ok: true, errors: [] });
  const res = validateCardModel({ ...card, extra: 1 });
  assert.equal(res.ok, false);
  assert.ok(res.errors.length > 0);
  const { updated: _updated, ...missing } = card;
  assert.equal(validateCardModel(missing).ok, false);
});

test("plan:UI6-status Status and Next lines of the Summary are read, set and removed, and the job card carries them", () => {
  const body =
    "What it is.\n- Status: waiting on CI\nNext: merge\nStatus: second ignored";
  assert.deepEqual(summaryLines(body), {
    Status: "waiting on CI",
    Next: "merge",
  });
  assert.deepEqual(summaryLines("Plain summary."), {});
  assert.equal(
    withSummaryLine(body, "Status", "CI green"),
    "What it is.\nStatus: CI green\nNext: merge",
  );
  assert.equal(
    withSummaryLine("Plain.", "Next", "ship it"),
    "Plain.\nNext: ship it",
  );
  assert.equal(withSummaryLine("Plain.\nNext: x", "Next", ""), "Plain.");
  assert.equal(withSummaryLine("", "Status", "go"), "Status: go");

  const noLines = buildJobCard(job("no-lines"));
  assert.equal("status_line" in noLines, false);
  assert.equal("next_line" in noLines, false);
  const withLines = buildJobCard(
    job("with-lines", {}, "", "About it.\nStatus: CI green\nNext: merge"),
  );
  assert.equal(withLines.status_line, "CI green");
  assert.equal(withLines.next_line, "merge");
  assertBothSchemas(withLines);
});
