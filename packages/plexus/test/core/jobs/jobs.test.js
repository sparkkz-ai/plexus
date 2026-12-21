import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import test from "node:test";
import { EVENT_TYPES } from "../../../src/core/events/index.js";
import { cardText, DONE_EXTRA, OPTS, openJobsHarness } from "./harness.js";

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

/**
 * Ids of the cards of one board column.
 * @param {any} board
 * @param {string} column
 */
function columnIds(board, column) {
  const c = board.columns.find((/** @type {any} */ x) => x.id === column);
  assert.ok(c, `column ${column}`);
  return c.cards.map((/** @type {any} */ card) => card.id);
}

const CORE_SECTIONS = [
  "Card",
  "Summary",
  "Where I am",
  "Next steps",
  "Decisions",
  "Sessions",
  "Log",
];

test("behaviour:JOB-01", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  const job = await h.ok("job.create", {
    id: "node23",
    title: "Upgrade the build to Node 23",
    labels: ["project:build"],
  });
  assert.equal(job.id, "node23");
  assert.equal(job.status, "todo");
  assert.equal(job.type, "task");
  assert.equal(job.archived, false);
  assert.deepEqual(Object.keys(job.sections), CORE_SECTIONS);

  const text = await h.w.read("jobs/node23/job.md");
  assert.ok(text);
  const front = await h.front("node23");
  assert.equal(front.status, "todo");
  assert.equal(front.title, "Upgrade the build to Node 23");
  assert.deepEqual(front.labels, ["project:build"]);
  assert.equal(front.created, "2027-03-03T10:02:00+00:00");
  const headings = [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(headings, CORE_SECTIONS);
  assert.ok((await fs.stat(h.w.abs("jobs/node23/notes"))).isDirectory());

  const events = h.events();
  assert.deepEqual(
    events.map((e) => [e.type, e.job, e.data]),
    [
      [
        "job.created",
        "node23",
        { title: "Upgrade the build to Node 23", type: "task" },
      ],
    ],
  );

  // Steps 5 and 6: the Log line is rendered and the card committed.
  await h.w.fire();
  assert.match(
    /** @type {string} */ (await h.w.read("jobs/node23/job.md")),
    /## Log\n\n- 2027-03-03 10:02 created: Upgrade the build to Node 23\n$/,
  );
  assert.equal(await h.w.status(), "");
});

test("behaviour:JOB-02", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  await h.put(
    "archive/2026/old-job/job.md",
    cardText({
      status: "done",
      title: "An old job",
      rank: "a",
      extra: DONE_EXTRA,
    }),
  );
  const rev = h.rev();
  refused(
    await h.call("job.create", { id: "old-job", title: "Again" }),
    "conflict",
  );
  assert.equal(h.rev(), rev);
  assert.equal(await h.w.read("jobs/old-job/job.md"), null);
});

test("behaviour:JOB-03", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  refused(
    await h.call("job.create", { id: "x1", title: "X", type: "no-such-type" }),
    "invalid",
  );
  assert.equal(h.rev(), 0);
  assert.equal(await h.w.read("jobs/x1/job.md"), null);
});

test("behaviour:JOB-04", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  await h.ok("job.create", { id: "a1", title: "A", status: "active" });
  const rev = h.rev();
  const before = await h.w.read("jobs/a1/job.md");
  refused(await h.call("job.move", { id: "a1", status: "waiting" }), "invalid");
  assert.equal(h.rev(), rev);
  assert.equal(await h.w.read("jobs/a1/job.md"), before);
  assert.equal((await h.front("a1")).status, "active");
});

test("behaviour:JOB-29", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  const res = await h.ok("job.create", {
    id: "w1",
    title: "W",
    status: "waiting",
    waiting_on: "CI runner image",
  });
  assert.equal(res.status, "waiting");
  assert.equal(res.waiting_on, "CI runner image");
  const front = await h.front("w1");
  assert.equal(front.status, "waiting");
  assert.equal(front.waiting_on, "CI runner image");
  const rev = h.rev();
  refused(
    await h.call("job.create", { id: "w2", title: "W", status: "waiting" }),
    "invalid",
  );
  refused(
    await h.call("job.create", { id: "w3", title: "W", waiting_on: "x" }),
    "invalid",
  );
  refused(
    await h.call("job.create", {
      id: "w4",
      title: "W",
      status: "active",
      waiting_on: "x",
    }),
    "invalid",
  );
  assert.equal(h.rev(), rev);
  for (const id of ["w2", "w3", "w4"]) {
    assert.equal(await h.w.read(`jobs/${id}/job.md`), null);
  }
});

test("behaviour:JOB-05", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  assert.equal(
    (await h.front("node22")).waiting_on,
    "CI runner image from example-team",
  );
  const res = await h.ok("job.move", { id: "node22", status: "active" });
  assert.equal(res.status, "active");
  assert.equal("waiting_on" in res, false);
  const front = await h.front("node22");
  assert.equal(front.status, "active");
  assert.equal("waiting_on" in front, false);
  const status = h.events().filter((e) => e.type === "job.status");
  assert.deepEqual(
    status.map((e) => [e.job, e.data]),
    [["node22", { from: "waiting", to: "active" }]],
  );
});

test("behaviour:JOB-06", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  await h.ok("job.create", { id: "a1", title: "A", status: "active" });
  refused(await h.call("job.move", { id: "a1", status: "done" }), "invalid");
  assert.equal((await h.front("a1")).status, "active");

  h.w.clock.set("2027-03-04T08:30:15.000Z");
  const res = await h.ok("job.move", {
    id: "a1",
    status: "done",
    outcome: "cancelled",
  });
  assert.equal(res.outcome, "cancelled");
  const front = await h.front("a1");
  assert.equal(front.status, "done");
  assert.equal(front.outcome, "cancelled");
  assert.equal(front.closed, "2027-03-04T08:30:15+00:00");
  const status = h.events().filter((e) => e.type === "job.status");
  assert.deepEqual(status.at(-1)?.data, {
    from: "active",
    to: "done",
    outcome: "cancelled",
  });
});

test("behaviour:JOB-06 dismissed", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  await h.ok("job.create", { id: "a1", title: "A", status: "todo" });
  refused(
    await h.call("job.move", { id: "a1", status: "done", outcome: "ignored" }),
    "usage",
  );
  assert.equal((await h.front("a1")).status, "todo");
  const res = await h.ok("job.move", {
    id: "a1",
    status: "done",
    outcome: "dismissed",
  });
  assert.equal(res.outcome, "dismissed");
  assert.equal((await h.front("a1")).outcome, "dismissed");
});

test("behaviour:JOB-07", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  await h.put(
    "jobs/d1/job.md",
    cardText({ status: "done", title: "D", rank: "b", extra: DONE_EXTRA }),
  );
  const res = await h.ok("job.move", { id: "d1", status: "todo" });
  assert.equal(res.status, "todo");
  const front = await h.front("d1");
  assert.equal(front.status, "todo");
  assert.equal("outcome" in front, false);
  assert.equal("closed" in front, false);
});

test("behaviour:JOB-17", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  for (const id of ["a", "b", "c"]) {
    await h.ok("job.create", { id, title: `Job ${id}` });
  }
  await h.ok("job.move", { id: "c", before: "b" });
  const list = await h.ok("job.list", { status: ["todo"] });
  assert.deepEqual(
    list.items.map((/** @type {any} */ j) => j.id),
    ["a", "c", "b"],
  );
  const board = await h.ok("board.show", {});
  assert.deepEqual(columnIds(board, "todo"), ["job:a", "job:c", "job:b"]);

  // after: the job sorts directly after X.
  await h.ok("job.move", { id: "a", after: "b" });
  const again = await h.ok("job.list", { status: ["todo"] });
  assert.deepEqual(
    again.items.map((/** @type {any} */ j) => j.id),
    ["c", "b", "a"],
  );
});

test("api:R5", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  /**
   * @param {string} name
   * @param {unknown} input
   * @param {string[]} types
   */
  async function expectTypes(name, input, types) {
    const before = h.rev();
    const seq = h.lastSeq();
    const res = await h.call(name, input, "agent");
    assert.equal(res.ok, true, `${name}: ${JSON.stringify(res)}`);
    assert.equal(res.rev, h.rev(), name);
    assert.ok(h.rev() > before, name);
    const got = h.events(seq).map((e) => e.type);
    assert.deepEqual(got, types, name);
    for (const type of got) assert.ok(EVENT_TYPES.includes(type), type);
    for (const e of h.events(seq)) assert.match(e.actor, /^session:/);
  }
  await expectTypes("job.create", { id: "r1", title: "R" }, ["job.created"]);
  await expectTypes("job.create", { id: "r2", title: "R2" }, ["job.created"]);
  await expectTypes("job.move", { id: "r1", status: "active" }, [
    "job.status",
    "job.updated",
  ]);
  await expectTypes("job.move", { id: "r1", add_labels: ["x"] }, [
    "job.updated",
  ]);
  await expectTypes("job.move", { id: "r2", status: "active", after: "r1" }, [
    "job.status",
    "job.updated",
  ]);
  // Read commands append nothing and leave the rev alone.
  const rev = h.rev();
  for (const [name, input] of /** @type {const} */ ([
    ["board.show", {}],
    ["job.list", {}],
    ["job.show", { id: "r1" }],
  ])) {
    const res = await h.call(name, input, "reviewer");
    assert.equal(res.ok, true, `${name}: ${JSON.stringify(res)}`);
    assert.equal(res.rev, rev);
  }
  assert.equal(h.rev(), rev);
});

test("api:V3", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  for (let i = 0; i < 119; i++) {
    const id = `job-${String(i).padStart(3, "0")}`;
    await h.put(
      `jobs/${id}/job.md`,
      cardText({
        status: "todo",
        title: id,
        rank: `b${i % 7 === 0 ? "" : "V"}`,
      }),
    );
  }
  /** @type {string[]} */
  const seen = [];
  /** @type {string | null} */
  let cursor = null;
  let pages = 0;
  do {
    /** @type {any} */
    const page = await h.ok("job.list", {
      limit: 50,
      ...(cursor === null ? {} : { cursor }),
    });
    pages += 1;
    for (const j of page.items) seen.push(j.id);
    cursor = page.next_cursor;
  } while (cursor !== null && pages < 10);
  assert.equal(pages, 3);
  assert.equal(seen.length, 120);
  assert.equal(new Set(seen).size, 120);
});

test("api:V4", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  const first = await h.ok("job.list", { limit: 1 });
  assert.equal(first.items.length, 1);
  refused(await h.call("job.list", { cursor: "not a cursor" }), "usage");
});

test("api:V5", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  await h.ok("job.create", { id: "v5", title: "First" });
  const text = await h.w.read("jobs/v5/job.md");
  refused(
    await h.call("job.create", { id: "v5", title: "Second" }),
    "conflict",
  );
  assert.equal(await h.w.read("jobs/v5/job.md"), text);
  const list = await h.ok("job.list", {});
  assert.equal(
    list.items.filter((/** @type {any} */ j) => j.id === "v5").length,
    1,
  );
  assert.equal(h.events().filter((e) => e.type === "job.created").length, 1);
});

test("api:V10", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  const first = await h.ok("job.show", { id: "node22" });
  const text = /** @type {string} */ (await h.w.read("jobs/node22/job.md"));
  const edited = text.replace("## Where I am\n\n", "## Where I am\n\nEdited. ");
  await h.put("jobs/node22/job.md", edited);
  const second = await h.ok("job.show", { id: "node22" });
  assert.notEqual(second.rev, first.rev);
  assert.equal(
    second.rev,
    createHash("sha256").update(edited).digest("hex").slice(0, 16),
  );
});

test("api:V11", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  await h.ok("job.create", { id: "t1", title: "T1" });
  await h.ok("job.create", { id: "t2", title: "T2" });
  await h.ok("job.create", { id: "x", title: "X", status: "active" });
  const rev = h.rev();
  // node22 is waiting, not in the todo column.
  refused(
    await h.call("job.move", { id: "x", status: "todo", before: "node22" }),
    "invalid",
  );
  assert.equal(h.rev(), rev);
  assert.equal((await h.front("x")).status, "active");
  await h.ok("job.move", { id: "x", status: "todo", before: "t2" });
  const list = await h.ok("job.list", { status: ["todo"] });
  assert.deepEqual(
    list.items.map((/** @type {any} */ j) => j.id),
    ["t1", "x", "t2"],
  );
});

test(
  "plan:RG-5a-1 job.show returns the card, notes and one note",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    await h.put("jobs/node22/notes/ci-images.md", "Runner images.\n");
    const job = await h.ok("job.show", { id: "node22", note: "ci-images.md" });
    assert.equal(job.id, "node22");
    assert.equal(job.status, "waiting");
    assert.equal(job.waiting_on, "CI runner image from example-team");
    assert.equal(job.rank, "a0V");
    assert.equal(job.archived, false);
    assert.equal(job.pending, 0);
    assert.deepEqual(job.labels, ["project:build"]);
    assert.equal(job.refs.length, 2);
    assert.deepEqual(job.fields, {});
    assert.deepEqual(job.ext, {});
    assert.equal(
      job.sections.Card,
      "PR #412 open; waiting for the CI runner image.",
    );
    assert.deepEqual(Object.keys(job.sections), CORE_SECTIONS);
    assert.equal(job.charter, null);
    assert.deepEqual(job.notes, ["ci-images.md"]);
    assert.deepEqual(job.note, {
      name: "ci-images.md",
      text: "Runner images.\n",
    });
    assert.deepEqual(job.runs, []);
    assert.deepEqual(job.sessions, []);
    assert.equal(
      job.rev,
      createHash("sha256")
        .update(/** @type {string} */ (await h.w.read("jobs/node22/job.md")))
        .digest("hex")
        .slice(0, 16),
    );

    refused(await h.call("job.show", { id: "nope" }), "not_found");
    refused(
      await h.call("job.show", { id: "node22", note: "missing.md" }),
      "not_found",
    );

    // An archived job is found, marked archived.
    await h.put(
      "archive/2026/old-job/job.md",
      cardText({ status: "done", title: "Old", rank: "a", extra: DONE_EXTRA }),
    );
    const old = await h.ok("job.show", { id: "old-job" });
    assert.equal(old.archived, true);
    assert.equal(old.outcome, "completed");
  },
);

test(
  "plan:RG-5a-2 board.show places, filters and orders cards",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    await h.put(
      "jobs/p1/job.md",
      cardText({
        status: "parked",
        title: "Parked one",
        rank: "c",
        labels: ["area:docs"],
      }),
    );
    await h.put(
      "jobs/d1/job.md",
      cardText({
        status: "done",
        title: "Done one",
        rank: "d",
        extra: DONE_EXTRA,
      }),
    );
    await h.put(
      "archive/2026/old-job/job.md",
      cardText({ status: "done", title: "Old", rank: "a", extra: DONE_EXTRA }),
    );
    h.settings.board.columns = [
      { id: "docs", title: "Docs", match: { labels_any: ["area:docs"] } },
    ];
    const board = await h.ok("board.show", {});
    assert.deepEqual(
      board.columns.map((/** @type {any} */ c) => [c.id, c.kind]),
      [
        ["docs", "work"],
        ["todo", "status"],
        ["active", "status"],
        ["waiting", "status"],
        ["parked", "status"],
        ["done", "status"],
      ],
    );
    assert.deepEqual(columnIds(board, "docs"), ["job:p1"]);
    assert.deepEqual(columnIds(board, "parked"), []);
    assert.deepEqual(columnIds(board, "waiting"), ["job:node22"]);
    // Archived jobs are not shown.
    assert.deepEqual(columnIds(board, "done"), ["job:d1"]);
    const card = board.columns[3].cards[0];
    assert.equal(card.kind, "job:task");
    assert.equal(card.tile, "PR #412 open; waiting for the CI runner image.");
    assert.equal(card.waiting_on, "CI runner image from example-team");
    assert.equal(typeof board.rev, "number");
    assert.ok(Array.isArray(board.needs_you));
    assert.deepEqual(board.contributions, []);
    assert.equal(typeof board.backup.warn, "boolean");
    assert.equal(typeof board.storage.total, "number");

    // Filters apply to columns only.
    const byLabel = await h.ok("board.show", { label: "project:build" });
    assert.deepEqual(
      byLabel.columns.flatMap((/** @type {any} */ c) =>
        c.cards.map((/** @type {any} */ x) => x.id),
      ),
      ["job:node22"],
    );
    const byText = await h.ok("board.show", { text: "DONE ONE" });
    assert.deepEqual(
      byText.columns.flatMap((/** @type {any} */ c) =>
        c.cards.map((/** @type {any} */ x) => x.id),
      ),
      ["job:d1"],
    );
    const byType = await h.ok("board.show", { type: "other" });
    assert.equal(
      byType.columns.flatMap((/** @type {any} */ c) => c.cards).length,
      0,
    );
  },
);

test(
  "plan:board-show-lean agent board.show has no done cards and no rows unless include_done",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    await h.put(
      "jobs/d1/job.md",
      cardText({
        status: "done",
        title: "Done one",
        rank: "d",
        extra: DONE_EXTRA,
      }),
    );
    const full = await h.ok("board.show", {});
    assert.deepEqual(columnIds(full, "done"), ["job:d1"]);
    assert.ok(Array.isArray(full.rows));
    assert.equal(full.done_count, 1);

    for (const who of /** @type {const} */ (["agent", "reviewer"])) {
      const lean = await h.ok("board.show", {}, who);
      assert.deepEqual(columnIds(lean, "done"), []);
      assert.deepEqual(columnIds(lean, "waiting"), ["job:node22"]);
      assert.equal("rows" in lean, false);
      assert.equal(lean.done_count, 1);
    }

    const withDone = await h.ok("board.show", { include_done: true }, "agent");
    assert.deepEqual(columnIds(withDone, "done"), ["job:d1"]);
    assert.equal("rows" in withDone, false);
    assert.equal(withDone.done_count, 1);
  },
);

test(
  "plan:BD1-rows board.show returns rows with sections: the default rows, then board.rows, with board.columns left to columns",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    await h.put(
      "jobs/f1/job.md",
      cardText({ type: "fyi", status: "todo", title: "A message", rank: "e" }),
    );
    const sections = (/** @type {any} */ board) =>
      Object.fromEntries(
        board.rows.flatMap((/** @type {any} */ r) =>
          r.sections.map((/** @type {any} */ s) => [
            s.id,
            s.cards.map((/** @type {any} */ c) => c.id),
          ]),
        ),
      );
    const board = await h.ok("board.show", {});
    assert.deepEqual(
      board.rows.map((/** @type {any} */ r) => r.id),
      ["incoming", "progress", "todo", "done"],
    );
    assert.deepEqual(sections(board).fyi, ["job:f1"]);
    assert.deepEqual(sections(board).pending, ["job:node22"]);
    const placed = Object.values(sections(board)).flat();
    assert.equal(placed.length, new Set(placed).size, "one section per job");

    h.settings.board.columns = [
      { id: "docs", title: "Docs", match: { type: ["fyi"] } },
    ];
    h.settings.board.rows = [
      {
        id: "only",
        title: "Only",
        sections: [{ id: "all", title: "All", match: { status: ["waiting"] } }],
      },
    ];
    const custom = await h.ok("board.show", {});
    assert.deepEqual(
      custom.rows.map((/** @type {any} */ r) => r.id),
      ["only"],
    );
    assert.deepEqual(sections(custom), {
      all: ["job:node22"],
      unplaced: ["job:f1"],
    });
    assert.deepEqual(columnIds(custom, "docs"), ["job:f1"]);
  },
);

test(
  "plan:RG-5a-3 board.show derives needs-you items from state",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    const now = h.w.clock.nowMs();
    h.w.state.db
      .prepare(
        `INSERT INTO actions (id, job, integration, action, target, content, summary, state,
         policy, awaiting, content_sha256, drafted_by, created_at, updated_at, submitted_at, snapshot_path)
       VALUES (?, 'node22', 'github', 'pr.create', '{}', '{}', 'Open the PR', 'submitted',
         'ask', 'user', ?, 'user', ?, ?, ?, 'actions/2027-03/x.md')`,
      )
      .run("01JQ9C4RXT2M8B5K7Q3W1Z6Y0D", "0".repeat(64), now, now, now);
    const board = await h.ok("board.show", {});
    const approval = board.needs_you.find(
      (/** @type {any} */ n) => n.kind === "approval",
    );
    assert.deepEqual(approval, {
      kind: "approval",
      id: "01JQ9C4RXT2M8B5K7Q3W1Z6Y0D",
      text: "Approve github pr.create: Open the PR",
      command: "outbox.approve",
    });
    // No backup yet: the backup item and warning.
    assert.deepEqual(board.backup, { last: null, warn: true, dir: null });
    assert.ok(
      board.needs_you.some((/** @type {any} */ n) => n.kind === "backup"),
    );
    // The job card shows the approval as its attention.
    const card = board.columns.find(
      (/** @type {any} */ c) => c.id === "waiting",
    ).cards[0];
    assert.equal(card.attention, "Approve: Open the PR");

    // A recent backup clears the item.
    h.w.state.db
      .prepare("INSERT INTO meta (key, value) VALUES ('last_backup_at', ?)")
      .run(String(now - 86_400_000));
    const later = await h.ok("board.show", {});
    assert.deepEqual(later.backup, {
      last: "2027-03-02T10:02:00+00:00",
      warn: false,
      dir: null,
    });
    assert.ok(
      !later.needs_you.some((/** @type {any} */ n) => n.kind === "backup"),
    );
  },
);

test(
  "plan:RG-5a-4 job.list filters and orders by column then rank",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    await h.put(
      "jobs/p1/job.md",
      cardText({
        status: "parked",
        title: "P",
        rank: "0V",
        labels: ["area:docs"],
      }),
    );
    await h.put(
      "jobs/t1/job.md",
      cardText({ status: "todo", title: "T", rank: "z" }),
    );
    await h.put(
      "archive/2026/old-job/job.md",
      cardText({ status: "done", title: "Old", rank: "a", extra: DONE_EXTRA }),
    );
    const ids = async (/** @type {any} */ input) =>
      (await h.ok("job.list", input)).items.map((/** @type {any} */ j) => j.id);
    assert.deepEqual(await ids({}), ["t1", "node22", "p1"]);
    assert.deepEqual(await ids({ archived: true }), [
      "t1",
      "node22",
      "p1",
      "old-job",
    ]);
    assert.deepEqual(await ids({ status: ["parked", "todo"] }), ["t1", "p1"]);
    assert.deepEqual(await ids({ label: "area:docs" }), ["p1"]);
    assert.deepEqual(await ids({ type: "task" }), ["t1", "node22", "p1"]);
    assert.deepEqual(await ids({ ref: "github:pr:example-org/app#412" }), [
      "node22",
    ]);
    const summary = (await h.ok("job.list", { status: ["waiting"] })).items[0];
    assert.deepEqual(Object.keys(summary).sort(), [
      "archived",
      "created",
      "id",
      "labels",
      "pending",
      "rank",
      "refs",
      "rev",
      "status",
      "title",
      "type",
      "updated",
      "waiting_on",
    ]);
  },
);

test(
  "plan:RG-5a-5 job.move labels, repeats and usage errors",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    const res = await h.ok("job.move", {
      id: "node22",
      add_labels: ["area:ci"],
      remove_labels: ["project:build"],
    });
    assert.deepEqual(res.labels, ["area:ci"]);
    assert.deepEqual(
      h.events().map((e) => [e.type, e.data]),
      [["job.updated", { fields: ["labels"] }]],
    );

    // A repeat changes nothing and appends nothing.
    const rev = h.rev();
    const text = await h.w.read("jobs/node22/job.md");
    await h.ok("job.move", { id: "node22", add_labels: ["area:ci"] });
    await h.ok("job.move", { id: "node22", status: "waiting" });
    assert.equal(h.rev(), rev);
    assert.equal(await h.w.read("jobs/node22/job.md"), text);

    // Reordering within waiting needs no new waiting_on.
    await h.ok("job.create", { id: "w2", title: "W2", status: "active" });
    await h.ok("job.move", {
      id: "w2",
      status: "waiting",
      waiting_on: "Review",
    });
    await h.ok("job.move", { id: "w2", before: "node22" });
    assert.equal((await h.front("w2")).waiting_on, "Review");

    refused(
      await h.call("job.move", { id: "node22", before: "w2", after: "w2" }),
      "usage",
    );
    refused(await h.call("job.move", { id: "node22" }), "usage");
    refused(
      await h.call("job.move", { id: "nope", status: "todo" }),
      "not_found",
    );
    refused(
      await h.call("job.move", { id: "node22", before: "nope" }),
      "not_found",
    );
    refused(
      await h.call("job.move", {
        id: "node22",
        status: "active",
        outcome: "completed",
      }),
      "invalid",
    );
    refused(
      await h.call("job.move", { id: "w2", status: "active", waiting_on: "x" }),
      "invalid",
    );
    refused(
      await h.call("job.create", { id: "dd", title: "D", status: "done" }),
      "invalid",
    );
  },
);

test(
  "plan:RG-5a-6 job.move with a stale expect_rev is refused",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    const { rev: old } = await h.ok("job.show", { id: "node22" });
    await h.ok("job.move", { id: "node22", add_labels: ["area:ci"] });
    const { rev: current } = await h.ok("job.show", { id: "node22" });
    const text = await h.w.read("jobs/node22/job.md");
    const res = await h.call("job.move", {
      id: "node22",
      status: "active",
      expect_rev: old,
    });
    refused(res, "conflict");
    assert.equal(res.error.details.current_rev, current);
    assert.equal(await h.w.read("jobs/node22/job.md"), text);
    await h.ok("job.move", {
      id: "node22",
      status: "active",
      expect_rev: current,
    });
  },
);

test(
  "plan:RG-5a-7 new jobs rank last and ranks rebalance when too long",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    const first = await h.ok("job.create", { id: "n1", title: "N1" });
    assert.equal(first.rank, "n");
    const long = "z".repeat(64);
    await h.put(
      "jobs/l1/job.md",
      cardText({ status: "todo", title: "L", rank: long }),
    );
    const next = await h.ok("job.create", { id: "n2", title: "N2" });
    assert.ok(next.rank.length <= 3, next.rank);
    const list = await h.ok("job.list", {});
    const ranks = list.items.map((/** @type {any} */ j) => [j.id, j.rank]);
    assert.deepEqual(
      ranks.map((/** @type {any} */ r) => r[0]),
      ["n1", "l1", "n2", "node22"],
    );
    for (const [, rank] of ranks) assert.ok(rank.length <= 3, rank);
    const all = [...ranks.map((/** @type {any} */ r) => r[1])];
    // node22 (a0V) < n1 < l1 < n2 in the one global order.
    const byRank = [...ranks].sort((a, b) => (a[1] < b[1] ? -1 : 1));
    assert.deepEqual(
      byRank.map((r) => r[0]),
      ["node22", "n1", "l1", "n2"],
    );
    assert.equal(new Set(all).size, 4);
  },
);
