import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { EVENT_TYPES, usesCardLog } from "../../../src/core/events/index.js";
import { logEntry } from "../../../src/core/logs/index.js";
import { ACTION, ITEM, PROPOSAL, REMINDER } from "../events/helpers.js";
import {
  example,
  insertSession,
  openCardHarness,
  sectionLines,
  WORKER_SESSION,
} from "./card-helpers.js";

/**
 * One sample event per card Log case, with its Log line at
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
    await h.writeLogs();
    assert.deepEqual(sectionLines(await h.read("jobs/node22/job.md"), "Log"), [
      `- 2027-03-03 10:02 ${text}`,
    ]);
    // The journal has its line beside the card.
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
  await h.writeLogs();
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
  await h.writeLogs();
  assert.equal(await h.read("jobs/node22/job.md"), before);
});

test("data:card-log a job without a card is skipped; the journal has its line", async (t) => {
  const h = await openCardHarness(t);
  await h.event({ type: "job.log", job: "gone", data: { text: "orphan" } });
  await h.writeLogs();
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
  await h.writeLogs();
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
  await h.writeLogs();
  assert.deepEqual(sectionLines(await h.read("jobs/alpha/job.md"), "Log"), [
    "- 2027-03-03 10:02 note: a1",
    "- 2027-03-03 10:05 note: a2",
  ]);
  assert.deepEqual(sectionLines(await h.read("jobs/beta/job.md"), "Log"), [
    "- 2027-03-03 10:02 note: b1",
  ]);
});

test("data:card-log a card that cannot be written loses its line, nothing else", async (t) => {
  const h = await openCardHarness(t);
  const older = Array.from(
    { length: 10 },
    (_, i) => `- 2027-03-02 09:${i + 10} note: c${i}`,
  );
  // Hand edits: no front matter; a Card section over its 160-character
  // limit, so the card parses but no write of it passes; a folder.
  const broken = "## Card\n\nNo front matter.\n";
  const long = card("long", older.join("\n")).replace(
    "Working.",
    "x".repeat(200),
  );
  await h.put("jobs/bad/job.md", broken);
  await h.put("jobs/long/job.md", long);
  await fs.mkdir(h.abs("jobs/folder/job.md"), { recursive: true });
  await h.put("jobs/alpha/job.md", card("alpha"));
  for (const job of ["bad", "long", "folder", "alpha"]) {
    await h.event({ type: "job.log", job, data: { text: "x" } });
  }
  await h.writeLogs();

  assert.equal(await h.read("jobs/bad/job.md"), broken);
  assert.equal(await h.read("jobs/long/job.md"), long);
  // Nothing moved to history from a card that keeps its entries.
  assert.equal(await h.read("jobs/long/history.md"), null);
  assert.deepEqual(sectionLines(await h.read("jobs/alpha/job.md"), "Log"), [
    "- 2027-03-03 10:02 note: x",
  ]);
  assert.equal(
    await h.read("journal/2027-03-03.md"),
    `# 2027-03-03\n\n${["bad", "long", "folder", "alpha"]
      .map((job) => `- 10:02 ${job}: note: x\n`)
      .join("")}`,
  );
  assert.deepEqual(
    h.logged.map((m) => /the log of (\w+) failed/.exec(m)?.[1]),
    ["bad", "long", "folder"],
  );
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
  await h.writeLogs();
  assert.deepEqual(sectionLines(await h.read("jobs/node22/job.md"), "Log"), [
    logEntry(ev, "UTC"),
  ]);
});
