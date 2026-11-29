import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { EVENT_TYPES, usesCardLog } from "../../../src/core/events/index.js";
import { journalEntry, logEntry } from "../../../src/core/render/index.js";
import {
  ACTION,
  allEventRows,
  ITEM,
  PROPOSAL,
  REMINDER,
} from "../events/helpers.js";
import {
  example,
  insertSession,
  ORCH_SESSION,
  openCardHarness,
  sectionLines,
  WORKER_SESSION,
  withSection,
} from "./card-helpers.js";

/**
 * One sample event per card Log case, with the Log line it renders at
 * 2027-03-03 10:02 UTC.
 * @type {[string, Record<string, any>, string][]}
 */
const CARD_LOG_CASES = [
  [
    "job.created",
    {
      type: "job.created",
      job: "node22",
      data: { title: "Upgrade the build to Node 22", type: "task" },
    },
    "created: Upgrade the build to Node 22",
  ],
  [
    "job.status",
    {
      type: "job.status",
      job: "node22",
      data: {
        from: "active",
        to: "waiting",
        waiting_on: "CI runner image from example-team",
      },
    },
    "status active → waiting: CI runner image from example-team",
  ],
  [
    "job.log",
    { type: "job.log", job: "node22", data: { text: "tried the beta image" } },
    "note: tried the beta image",
  ],
  [
    "job.restored",
    {
      type: "job.restored",
      job: "node22",
      data: { path: "archive/2027/node22" },
    },
    "restored from archive/2027/node22",
  ],
  [
    "run.created",
    { type: "run.created", job: "node22", run: "3", data: { tier: "default" } },
    "run 3 created",
  ],
  [
    "run.status",
    {
      type: "run.status",
      job: "node22",
      run: "3",
      data: { from: "running", to: "done" },
    },
    "run 3 done",
  ],
  [
    "session.started",
    {
      type: "session.started",
      job: "node22",
      run: "3",
      session: WORKER_SESSION,
      data: { role: "worker", host: "orca", name: "node22 run 3" },
    },
    "session 2N4H6CDE started (worker, run 3)",
  ],
  [
    "session.done",
    {
      type: "session.done",
      job: "node22",
      session: WORKER_SESSION,
      data: { run: "3" },
    },
    "session 2N4H6CDE done (run 3)",
  ],
  [
    "inbox.status",
    {
      type: "inbox.status",
      job: "node22",
      data: { item_id: ITEM, from: "new", to: "accepted", job: "node22" },
    },
    `inbox ${ITEM.slice(-8)} accepted`,
  ],
  [
    "action.state",
    {
      type: "action.state",
      job: "node22",
      data: {
        action_id: ACTION,
        integration: "github",
        action: "pr.create",
        from: "sending",
        to: "sent",
        url: "https://github.com/example-org/app/pull/413",
      },
    },
    "action 0B3D6F9H pr.create sent: https://github.com/example-org/app/pull/413",
  ],
  [
    "proposal.state",
    {
      type: "proposal.state",
      job: "node22",
      data: {
        proposal_id: PROPOSAL,
        name: "ci-triage",
        from: null,
        to: "proposed",
        tier: "custom",
        reason: "Add a fragment for CI log triage",
      },
    },
    "proposal ci-triage proposed: Add a fragment for CI log triage",
  ],
  [
    "reminder.state",
    {
      type: "reminder.state",
      job: "node22",
      data: { reminder_id: REMINDER, to: "created", text: "chase the image" },
    },
    "reminder created: chase the image",
  ],
];

/** A minimal valid card for job `id`, with an empty Log. */
function card(id = "node22", log = "") {
  return `---
type: task
status: active
title: Job ${id}
refs: []
labels: []
rank: a0V
created: 2027-03-02T09:14:00+00:00
ext: {}
---
## Card

Working.

## Sessions

## Log
${log === "" ? "" : `\n${log}\n`}`;
}

test("data:card-log covers every event type with a card Log target", () => {
  const covered = new Set(CARD_LOG_CASES.map(([type]) => type));
  for (const type of EVENT_TYPES) {
    const probe = {
      type,
      job: "node22",
      data: { to: "sent", job: "node22", change: "seen", exit: "failed" },
    };
    if (usesCardLog(probe)) {
      assert.ok(covered.has(type), `${type} has no card Log scenario`);
    }
  }
});

for (const [type, ev, text] of CARD_LOG_CASES) {
  test(`data:card-log-${type}`, async (t) => {
    const h = await openCardHarness(t);
    await h.put("jobs/node22/job.md", card());
    await h.event(ev);
    await h.runner.run();
    assert.deepEqual(sectionLines(await h.read("jobs/node22/job.md"), "Log"), [
      `- 2027-03-03 10:02 ${text}`,
    ]);
    // The journal still renders beside the card.
    assert.match(String(await h.read("journal/2027-03-03.md")), /10:02/);
  });
}

test("data:card-log-action.state only for submitted, sent, failed and rejected", async (t) => {
  const h = await openCardHarness(t);
  await h.put("jobs/node22/job.md", card());
  const base = {
    action_id: ACTION,
    integration: "github",
    action: "pr.create",
  };
  /** @type {[string | null, string, Record<string, unknown>][]} */
  const steps = [
    [null, "draft", {}],
    ["draft", "submitted", { policy: "ask", awaiting: "user" }],
    ["submitted", "rejected", {}],
    ["rejected", "draft", {}],
    ["draft", "submitted", { policy: "auto" }],
    ["submitted", "sending", {}],
    ["sending", "failed", { error: { code: "timeout", reason: "slow" } }],
    ["failed", "discarded", {}],
  ];
  for (const [from, to, extra] of steps) {
    await h.event({
      type: "action.state",
      job: "node22",
      data: { ...base, from, to, ...extra },
    });
  }
  await h.runner.run();
  assert.deepEqual(sectionLines(await h.read("jobs/node22/job.md"), "Log"), [
    "- 2027-03-03 10:02 action 0B3D6F9H pr.create submitted (ask)",
    "- 2027-03-03 10:02 action 0B3D6F9H pr.create rejected",
    "- 2027-03-03 10:02 action 0B3D6F9H pr.create submitted (auto)",
    "- 2027-03-03 10:02 action 0B3D6F9H pr.create failed: timeout",
  ]);
});

test("data:card-log events without a card Log target leave the card alone", async (t) => {
  const h = await openCardHarness(t);
  const before = card();
  await h.put("jobs/node22/job.md", before);
  await h.event({
    type: "job.decision",
    job: "node22",
    data: { text: "pin the lockfile" },
  });
  await h.event({
    type: "inbox.status",
    data: { item_id: ITEM, from: "new", to: "dismissed" },
  });
  await h.event({
    type: "reminder.state",
    data: { reminder_id: REMINDER, to: "created", text: "no job" },
  });
  await h.runner.run();
  assert.equal(await h.read("jobs/node22/job.md"), before);
});

test("data:card-log a job without a card is skipped and the event still renders", async (t) => {
  const h = await openCardHarness(t);
  await h.event({ type: "job.log", job: "gone", data: { text: "orphan" } });
  const result = await h.runner.run();
  assert.equal(result.rendered, 1);
  assert.equal(await h.read("jobs/gone/job.md"), null);
  assert.match(String(await h.read("journal/2027-03-03.md")), /gone: note/);
});

test("data:card-log keeps the rest of the card byte for byte and uses the timezone", async (t) => {
  const h = await openCardHarness(t, {
    timezone: "Pacific/Auckland",
    start: "2027-03-03T11:02:00Z",
  });
  const text = await example("jobs/node22/job.md");
  await h.put("jobs/node22/job.md", text);
  await h.event({ type: "job.log", job: "node22", data: { text: "x" } });
  await h.runner.run();
  // 11:02 UTC is 00:02 on 4 March in NZDT (UTC+13).
  assert.equal(
    await h.read("jobs/node22/job.md"),
    `${text}- 2027-03-04 00:02 note: x\n`,
  );
  assert.equal(
    logEntry(
      /** @type {any} */ ({
        type: "job.log",
        ts: Date.parse("2027-03-03T11:02:00Z"),
        data: { text: "x" },
      }),
      "UTC",
    ),
    "- 2027-03-03 11:02 note: x",
  );
});

test("data:card-log one card per job, in seq order", async (t) => {
  const h = await openCardHarness(t);
  await h.put("jobs/alpha/job.md", card("alpha"));
  await h.put("jobs/beta/job.md", card("beta"));
  await h.event({ type: "job.log", job: "alpha", data: { text: "a1" } });
  await h.event({ type: "job.log", job: "beta", data: { text: "b1" } });
  h.clock.set("2027-03-03T10:05:00Z");
  await h.event({ type: "job.log", job: "alpha", data: { text: "a2" } });
  await h.runner.run();
  assert.deepEqual(sectionLines(await h.read("jobs/alpha/job.md"), "Log"), [
    "- 2027-03-03 10:02 note: a1",
    "- 2027-03-03 10:05 note: a2",
  ]);
  assert.deepEqual(sectionLines(await h.read("jobs/beta/job.md"), "Log"), [
    "- 2027-03-03 10:02 note: b1",
  ]);
});

test("data:card-sessions-example renders the node22 Sessions sections", async (t) => {
  const h = await openCardHarness(t);
  const job = await example("jobs/node22/job.md");
  const charter = await example("jobs/node22/charter.md");
  await h.put("jobs/node22/job.md", withSection(job, "Sessions", ""));
  await h.put("jobs/node22/charter.md", withSection(charter, "Sessions", ""));
  await insertSession(h, {
    id: ORCH_SESSION,
    role: "job_orchestrator",
    job: "node22",
    name: "node22",
    state: "live",
    created: "2027-03-02T09:20:00Z",
  });
  await insertSession(h, {
    id: WORKER_SESSION,
    role: "worker",
    job: "node22",
    run: "3",
    name: "node22 run 3",
    state: "ended",
    created: "2027-03-03T10:02:30Z",
    ended: "2027-03-03T10:41:05Z",
  });
  await h.renderers.cards.renderSessions("node22");
  assert.equal(await h.read("jobs/node22/job.md"), job);
  assert.equal(await h.read("jobs/node22/charter.md"), charter);
});

test("data:card-sessions-order open newest first, then the five most recently ended", async (t) => {
  const h = await openCardHarness(t);
  await h.put("jobs/node22/job.md", card());
  const id = (/** @type {number} */ n) =>
    `01JQ9C4RXT2M8B5K7Q2N4H${String(n).padStart(4, "0")}`;
  await insertSession(h, {
    id: id(1),
    role: "worker",
    job: "node22",
    run: "1",
    name: "w1",
    state: "live",
    created: "2027-03-01T08:00:00Z",
  });
  await insertSession(h, {
    id: id(2),
    role: "job_orchestrator",
    job: "node22",
    name: "jo",
    state: "lost",
    created: "2027-03-02T08:00:00Z",
  });
  await insertSession(h, {
    id: id(3),
    role: "worker",
    job: "node22",
    run: "2",
    name: "w3",
    state: "starting",
    created: "2027-03-03T09:00:00Z",
  });
  for (let n = 4; n <= 10; n++) {
    await insertSession(h, {
      id: id(n),
      role: "worker",
      job: "node22",
      run: String(n),
      name: `w${n}`,
      state: "ended",
      created: `2027-02-0${n - 3}T23:00:00Z`,
      ended: `2027-02-0${n - 2}T01:15:00Z`,
    });
  }
  // A session of another job is not listed.
  await insertSession(h, {
    id: id(11),
    role: "worker",
    job: "other",
    run: "1",
    name: "elsewhere",
    state: "live",
    created: "2027-03-03T09:00:00Z",
  });
  await h.renderers.cards.renderSessions("node22");
  assert.deepEqual(
    sectionLines(await h.read("jobs/node22/job.md"), "Sessions"),
    [
      '- worker 2N4H0003 starting run 2, orca "w3", since 2027-03-03 09:00',
      '- job_orchestrator 2N4H0002 lost, orca "jo", since 2027-03-02 08:00',
      '- worker 2N4H0001 live run 1, orca "w1", since 2027-03-01 08:00',
      '- worker 2N4H0010 ended run 10, orca "w10", 2027-02-07 23:00–2027-02-08 01:15',
      '- worker 2N4H0009 ended run 9, orca "w9", 2027-02-06 23:00–2027-02-07 01:15',
      '- worker 2N4H0008 ended run 8, orca "w8", 2027-02-05 23:00–2027-02-06 01:15',
      '- worker 2N4H0007 ended run 7, orca "w7", 2027-02-04 23:00–2027-02-05 01:15',
      '- worker 2N4H0006 ended run 6, orca "w6", 2027-02-03 23:00–2027-02-04 01:15',
    ],
  );
});

test("data:card-sessions-events session events re-render the section", async (t) => {
  const h = await openCardHarness(t);
  await h.put("jobs/node22/job.md", card());
  await insertSession(h, {
    id: WORKER_SESSION,
    role: "worker",
    job: "node22",
    run: "3",
    name: "node22 run 3",
    state: "starting",
    created: "2027-03-03T10:02:00Z",
  });
  await h.event({
    type: "session.started",
    job: "node22",
    run: "3",
    session: WORKER_SESSION,
    data: { role: "worker", host: "orca", name: "node22 run 3" },
  });
  await h.runner.run();
  const first = await h.read("jobs/node22/job.md");
  assert.deepEqual(sectionLines(first, "Sessions"), [
    '- worker 2N4H6CDE starting run 3, orca "node22 run 3", since 2027-03-03 10:02',
  ]);

  // session.state to ended has no journal or card Log line, but the
  // Sessions renderer uses it, so it is inserted rendered = 0 and reaches
  // the renderer through the runner (state.md 3, steps 3 and 4). The job
  // comes from the row.
  h.clock.set("2027-03-03T10:41:00Z");
  await h.exec(
    "UPDATE sessions SET state = 'ended', ended_at = ? WHERE id = ?",
    h.clock.nowMs(),
    WORKER_SESSION,
  );
  const ended = await h.event({
    type: "session.state",
    session: WORKER_SESSION,
    data: { from: "live", to: "ended" },
  });
  assert.equal(ended.rendered, 0);
  await h.runner.run();
  assert.deepEqual(
    sectionLines(await h.read("jobs/node22/job.md"), "Sessions"),
    [
      '- worker 2N4H6CDE ended run 3, orca "node22 run 3", 2027-03-03 10:02–10:41',
    ],
  );
  assert.deepEqual(sectionLines(await h.read("jobs/node22/job.md"), "Log"), [
    "- 2027-03-03 10:02 session 2N4H6CDE started (worker, run 3)",
  ]);
});

test("data:card-sessions-hand-edit is overwritten at the next render", async (t) => {
  const h = await openCardHarness(t);
  await h.put(
    "jobs/node22/job.md",
    withSection(card(), "Sessions", "- typed by hand"),
  );
  await h.renderers.cards.renderSessions("node22");
  assert.deepEqual(
    sectionLines(await h.read("jobs/node22/job.md"), "Sessions"),
    [],
  );
  assert.match(
    String(await h.read("jobs/node22/job.md")),
    /## Sessions\n\n## Log/,
  );
});

test("data:charter-sessions-only job orchestrators, and no charter is created", async (t) => {
  const h = await openCardHarness(t);
  await h.put("jobs/node22/job.md", card());
  await h.put("jobs/other/job.md", card("other"));
  const charter = await example("jobs/node22/charter.md");
  await h.put("jobs/node22/charter.md", withSection(charter, "Sessions", ""));
  await insertSession(h, {
    id: ORCH_SESSION,
    role: "job_orchestrator",
    job: "node22",
    name: "node22",
    state: "ended",
    created: "2027-03-02T09:20:00Z",
    ended: "2027-03-02T17:00:00Z",
  });
  await insertSession(h, {
    id: WORKER_SESSION,
    role: "worker",
    job: "node22",
    run: "3",
    name: "node22 run 3",
    state: "live",
    created: "2027-03-03T10:02:30Z",
  });
  await h.renderers.cards.renderSessions("node22");
  await h.renderers.cards.renderSessions("other");
  assert.deepEqual(
    sectionLines(await h.read("jobs/node22/charter.md"), "Sessions"),
    [
      '- job_orchestrator 3QZ1A9GF ended, orca "node22", 2027-03-02 09:20–17:00',
    ],
  );
  assert.equal(await h.read("jobs/other/charter.md"), null);
});

test("data:render-invalid-card-holds-only-its-job", async (t) => {
  const h = await openCardHarness(t);
  await h.put("jobs/alpha/job.md", card("alpha"));
  // A hand edit left bad's card without front matter (documents.md 7).
  const broken = "## Card\n\nNo front matter.\n";
  await h.put("jobs/bad/job.md", broken);
  const alpha = Array.from(
    { length: 25 },
    (_, i) => `a${String(i + 1).padStart(2, "0")}`,
  );
  /** @type {string[]} */
  const journal = [];
  for (const [i, text] of alpha.entries()) {
    await h.event({ type: "job.log", job: "alpha", data: { text } });
    journal.push(`- 10:02 alpha: note: ${text}`);
    if (i === 4 || i === 20) {
      const b = i === 4 ? "b1" : "b2";
      await h.event({ type: "job.log", job: "bad", data: { text: b } });
      journal.push(`- 10:02 bad: note: ${b}`);
    }
  }
  const alphaLog = async () => [
    ...sectionLines(await h.read("jobs/alpha/history.md"), "Log"),
    ...sectionLines(await h.read("jobs/alpha/job.md"), "Log"),
  ];
  const expectedAlpha = alpha.map((a) => `- 2027-03-03 10:02 note: ${a}`);
  const journalText = `# 2027-03-03\n\n${journal.join("\n")}\n`;
  const unrendered = () =>
    allEventRows(h.state)
      .filter((r) => r.rendered === 0)
      .map((r) => JSON.parse(r.data).text);

  await h.runner.run();
  await h.runner.run();
  assert.deepEqual(await alphaLog(), expectedAlpha);
  assert.equal(await h.read("journal/2027-03-03.md"), journalText);
  assert.deepEqual(unrendered(), ["b1", "b2"]);
  assert.equal(await h.read("jobs/bad/job.md"), broken);

  // Fixing the card renders bad's held entries once, in order, and the
  // journal does not get them again.
  await h.put("jobs/bad/job.md", card("bad"));
  await h.runner.run();
  assert.deepEqual(sectionLines(await h.read("jobs/bad/job.md"), "Log"), [
    "- 2027-03-03 10:02 note: b1",
    "- 2027-03-03 10:02 note: b2",
  ]);
  assert.deepEqual(await alphaLog(), expectedAlpha);
  assert.equal(await h.read("journal/2027-03-03.md"), journalText);
  assert.deepEqual(unrendered(), []);
});

test("data:render-invalid-card other errors still fail the run", async (t) => {
  const h = await openCardHarness(t);
  // A folder where the card should be cannot be read: not an invalid file,
  // so the renderer fails and the batch stays unrendered.
  await fs.mkdir(h.abs("jobs/alpha/job.md"), { recursive: true });
  await h.event({ type: "job.log", job: "alpha", data: { text: "a1" } });
  await assert.rejects(h.runner.run(), (err) => {
    assert.notEqual(/** @type {any} */ (err).code, "invalid");
    return true;
  });
  assert.equal(allEventRows(h.state)[0].rendered, 0);
  assert.equal(await h.read("journal/2027-03-03.md"), null);
});

test("data:render-invalid-charter-holds-only-its-sessions", async (t) => {
  const h = await openCardHarness(t);
  await h.put("jobs/alpha/job.md", card("alpha"));
  // A hand edit left the charter without front matter (documents.md 7).
  await h.put("jobs/alpha/charter.md", "garbage\n");
  await insertSession(h, {
    id: ORCH_SESSION,
    role: "job_orchestrator",
    job: "alpha",
    name: "alpha",
    state: "live",
    created: "2027-03-03T10:02:00Z",
  });
  const events = [
    await h.event({
      type: "session.started",
      job: "alpha",
      session: ORCH_SESSION,
      data: { role: "job_orchestrator", host: "orca", name: "alpha" },
    }),
  ];
  for (let i = 1; i <= 25; i++) {
    const text = `a${String(i).padStart(2, "0")}`;
    events.push(
      await h.event({ type: "job.log", job: "alpha", data: { text } }),
    );
  }
  const expectedLog = events.map((e) => logEntry(e, "UTC"));
  const expectedJournal = `# 2027-03-03\n\n${events
    .map((e) => journalEntry(e, "UTC").line)
    .join("\n")}\n`;
  const sessionLines = [
    '- job_orchestrator 3QZ1A9GF live, orca "alpha", since 2027-03-03 10:02',
  ];
  const log = async () => [
    ...sectionLines(await h.read("jobs/alpha/history.md"), "Log"),
    ...sectionLines(await h.read("jobs/alpha/job.md"), "Log"),
  ];
  const unrendered = () =>
    allEventRows(h.state)
      .filter((r) => r.rendered === 0)
      .map((r) => r.seq);

  await h.runner.run();
  await h.runner.run();
  await h.runner.run();
  assert.deepEqual(await log(), expectedLog);
  assert.deepEqual(
    sectionLines(await h.read("jobs/alpha/job.md"), "Sessions"),
    sessionLines,
  );
  assert.equal(await h.read("journal/2027-03-03.md"), expectedJournal);
  assert.deepEqual(unrendered(), [events[0].seq]);
  assert.equal(await h.read("jobs/alpha/charter.md"), "garbage\n");

  // Fixing the charter renders its Sessions; the Log and journal are not
  // touched again.
  const history = await h.read("jobs/alpha/history.md");
  const cardLog = sectionLines(await h.read("jobs/alpha/job.md"), "Log");
  const charter = await example("jobs/node22/charter.md");
  await h.put("jobs/alpha/charter.md", withSection(charter, "Sessions", ""));
  await h.runner.run();
  assert.deepEqual(
    sectionLines(await h.read("jobs/alpha/charter.md"), "Sessions"),
    sessionLines,
  );
  assert.equal(await h.read("jobs/alpha/history.md"), history);
  assert.deepEqual(
    sectionLines(await h.read("jobs/alpha/job.md"), "Log"),
    cardLog,
  );
  assert.equal(await h.read("journal/2027-03-03.md"), expectedJournal);
  assert.deepEqual(unrendered(), []);
});

test("data:render-invalid-card over a limit writes no history", async (t) => {
  const h = await openCardHarness(t);
  const older = Array.from(
    { length: 10 },
    (_, i) =>
      `- 2027-03-02 09:${String(i + 10)} note: c${String(i + 1).padStart(2, "0")}`,
  );
  // A hand edit made the Card section longer than its 160-character limit
  // (documents.md 1.5): the card parses, but no write of it can pass.
  const long = card("alpha", older.join("\n")).replace(
    "Working.",
    "x".repeat(200),
  );
  await h.put("jobs/alpha/job.md", long);
  /** @type {string[]} */
  const added = [];
  for (let i = 1; i <= 25; i++) {
    const text = `a${String(i).padStart(2, "0")}`;
    await h.event({ type: "job.log", job: "alpha", data: { text } });
    added.push(`- 2027-03-03 10:02 note: ${text}`);
  }
  const unrendered = () =>
    allEventRows(h.state).filter((r) => r.rendered === 0).length;

  await h.runner.run();
  await h.runner.run();
  await h.runner.run();
  assert.equal(await h.read("jobs/alpha/history.md"), null);
  assert.equal(await h.read("jobs/alpha/job.md"), long);
  assert.equal(unrendered(), 25);
  const journal = await h.read("journal/2027-03-03.md");
  assert.equal(String(journal).split("\n").length, 25 + 3);

  await h.put("jobs/alpha/job.md", card("alpha", older.join("\n")));
  await h.runner.run();
  assert.deepEqual(
    [
      ...sectionLines(await h.read("jobs/alpha/history.md"), "Log"),
      ...sectionLines(await h.read("jobs/alpha/job.md"), "Log"),
    ],
    [...older, ...added],
  );
  assert.equal(await h.read("journal/2027-03-03.md"), journal);
  assert.equal(unrendered(), 0);
});

test("data:card-log session events without a job use the session row", async (t) => {
  const h = await openCardHarness(t);
  await h.put("jobs/node22/job.md", card());
  await insertSession(h, {
    id: WORKER_SESSION,
    role: "worker",
    job: "node22",
    run: "3",
    name: "node22 run 3",
    state: "live",
    created: "2027-03-03T10:02:00Z",
  });
  const ev = await h.event({
    type: "session.started",
    session: WORKER_SESSION,
    data: { role: "worker", host: "orca", name: "node22 run 3" },
  });
  await h.runner.run();
  assert.deepEqual(sectionLines(await h.read("jobs/node22/job.md"), "Log"), [
    logEntry(ev, "UTC"),
  ]);
  assert.deepEqual(
    sectionLines(await h.read("jobs/node22/job.md"), "Sessions"),
    [
      '- worker 2N4H6CDE live run 3, orca "node22 run 3", since 2027-03-03 10:02',
    ],
  );
});
