import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { appendEvent } from "../../../src/core/events/index.js";
import {
  createJournalRenderer,
  createRenderRunner,
  JOURNAL_DEDUP_WINDOW,
} from "../../../src/core/render/index.js";
import {
  ACTION,
  allEventRows,
  ITEM,
  openHarness,
  PROPOSAL,
  SESSION,
} from "../events/helpers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLE_JOURNAL = path.resolve(
  __dirname,
  "../../../../../spec/data/examples/journal/2027-03-03.md",
);

/**
 * The events behind spec/data/examples/journal/2027-03-03.md, each with the
 * time it happens.
 * @type {[string, Record<string, unknown>][]}
 */
const EXAMPLE_DAY = [
  [
    "2027-03-03T10:02:00Z",
    { type: "run.created", job: "node22", run: "3", data: { tier: "default" } },
  ],
  [
    "2027-03-03T10:02:30Z",
    {
      type: "session.started",
      job: "node22",
      run: "3",
      session: SESSION,
      data: { role: "worker", host: "claude-code", name: "node22 run 3" },
    },
  ],
  [
    "2027-03-03T10:39:10Z",
    {
      type: "action.state",
      job: "node22",
      data: {
        action_id: ACTION,
        integration: "github",
        action: "pr.create",
        from: "draft",
        to: "submitted",
        policy: "ask",
        awaiting: "user",
      },
    },
  ],
  [
    "2027-03-03T10:40:00Z",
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
  ],
  [
    "2027-03-03T10:41:05Z",
    {
      type: "run.status",
      job: "node22",
      run: "3",
      data: { from: "running", to: "done" },
    },
  ],
  [
    "2027-03-03T10:45:12Z",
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
  ],
  [
    "2027-03-03T11:02:00Z",
    {
      type: "job.status",
      job: "node22",
      data: {
        from: "active",
        to: "waiting",
        waiting_on: "CI runner image from example-team",
      },
    },
  ],
  [
    "2027-03-03T11:15:00Z",
    {
      type: "proposal.state",
      job: "node22",
      data: {
        proposal_id: PROPOSAL,
        name: "ci-triage",
        from: "proposed",
        to: "applied",
        tier: "custom",
        reason: "Add a fragment for CI log triage",
        commit: "4be1c0d",
      },
    },
  ],
  [
    "2027-03-03T11:30:00Z",
    {
      type: "inbox.item",
      data: {
        item_id: ITEM,
        change: "seen",
        title: "Review requested: example-org/lib#77",
      },
    },
  ],
];

/**
 * Appends the example day, one transaction per event, without rendering.
 * @param {Awaited<ReturnType<typeof openHarness>>} h
 */
async function appendExampleDay(h) {
  for (const [at, ev] of EXAMPLE_DAY) {
    h.clock.set(at);
    await h.state.writeTransaction((tx) =>
      appendEvent(tx, /** @type {any} */ ({ actor: "user", ...ev })),
    );
  }
}

/**
 * @param {Awaited<ReturnType<typeof openHarness>>} h
 * @param {string} text
 */
async function log(h, text, job = "node22") {
  return h.state.writeTransaction((tx) =>
    appendEvent(tx, { type: "job.log", actor: "user", job, data: { text } }),
  );
}

test("data:journal-format", async (t) => {
  const h = await openHarness(t);
  await appendExampleDay(h);
  await h.runner.run();
  const expected = await fs.readFile(EXAMPLE_JOURNAL, "utf8");
  assert.equal(await h.readJournal("2027-03-03"), expected);
  assert.ok(allEventRows(h.state).every((r) => r.rendered === 1));
});

test("data:journal-timezone-day-boundary", async (t) => {
  await t.test("Pacific/Auckland", async (t) => {
    // NZDT is UTC+13 in March 2027.
    const h = await openHarness(t, {
      timezone: "Pacific/Auckland",
      start: "2027-03-03T10:59:00Z",
    });
    await log(h, "before midnight");
    h.clock.set("2027-03-03T11:00:00Z");
    await log(h, "after midnight");
    await h.runner.run();
    assert.equal(
      await h.readJournal("2027-03-03"),
      "# 2027-03-03\n\n- 23:59 node22: note: before midnight\n",
    );
    assert.equal(
      await h.readJournal("2027-03-04"),
      "# 2027-03-04\n\n- 00:00 node22: note: after midnight\n",
    );
  });

  await t.test("America/New_York", async (t) => {
    const h = await openHarness(t, {
      timezone: "America/New_York",
      start: "2027-03-04T04:30:00Z",
    });
    await log(h, "late evening");
    await h.runner.run();
    assert.equal(
      await h.readJournal("2027-03-03"),
      "# 2027-03-03\n\n- 23:30 node22: note: late evening\n",
    );
    assert.equal(await h.readJournal("2027-03-04"), null);
  });

  await t.test("the zone is read at render time", async (t) => {
    let zone = "UTC";
    const h = await openHarness(t, {
      timezone: () => zone,
      start: "2027-03-03T23:30:00Z",
    });
    await log(h, "one");
    zone = "Pacific/Auckland";
    await h.runner.run();
    assert.equal(await h.readJournal("2027-03-03"), null);
    assert.equal(
      await h.readJournal("2027-03-04"),
      "# 2027-03-04\n\n- 12:30 node22: note: one\n",
    );
  });

  await t.test("system", async (t) => {
    const h = await openHarness(t, { timezone: "system" });
    await log(h, "local");
    await h.runner.run();
    const files = await fs.readdir(path.join(h.folders.dataDir, "journal"));
    assert.equal(files.length, 1);
    assert.match(files[0], /^\d{4}-\d{2}-\d{2}\.md$/);
    const text = await fs.readFile(
      path.join(h.folders.dataDir, "journal", files[0]),
      "utf8",
    );
    assert.match(
      text,
      /^# \d{4}-\d{2}-\d{2}\n\n- \d{2}:\d{2} node22: note: local\n$/,
    );
  });
});

test("data:journal-append-only", async (t) => {
  const h = await openHarness(t);
  await log(h, "first");
  await h.runner.run();
  const first = await h.readJournal("2027-03-03");
  assert.equal(first, "# 2027-03-03\n\n- 10:02 node22: note: first\n");

  // A hand edit to earlier lines stays; new entries go after it.
  const edited = `${first}- 10:05 plexus: written by hand\n`;
  await fs.writeFile(h.journalPath("2027-03-03"), edited);
  h.clock.set("2027-03-03T10:10:00Z");
  await log(h, "second");
  await h.runner.run();
  const second = await h.readJournal("2027-03-03");
  assert.equal(second, `${edited}- 10:10 node22: note: second\n`);

  // CRLF from an editor is read as LF; the earlier text is kept.
  await fs.writeFile(
    h.journalPath("2027-03-03"),
    String(second).replace(/\n/g, "\r\n"),
  );
  h.clock.set("2027-03-03T10:20:00Z");
  await log(h, "third");
  await h.runner.run();
  assert.equal(
    await h.readJournal("2027-03-03"),
    `${second}- 10:20 node22: note: third\n`,
  );

  // A file without a final newline still gets the entry on its own line.
  await fs.writeFile(
    h.journalPath("2027-03-03"),
    "# 2027-03-03\n\n- 09:00 plexus: kept",
  );
  h.clock.set("2027-03-03T10:30:00Z");
  await log(h, "fourth");
  await h.runner.run();
  assert.equal(
    await h.readJournal("2027-03-03"),
    "# 2027-03-03\n\n- 09:00 plexus: kept\n- 10:30 node22: note: fourth\n",
  );
});

test("data:render-rerun-idempotent", async (t) => {
  // Reference: render in step 4 as normal.
  const ref = await openHarness(t);
  await appendExampleDay(ref);
  await ref.runner.run();
  const expected = await ref.readJournal("2027-03-03");
  assert.ok(expected);

  await t.test("crash after step 3: rendered = 0, no file", async (t) => {
    const h = await openHarness(t);
    await appendExampleDay(h);
    assert.ok(allEventRows(h.state).some((r) => r.rendered === 0));
    assert.equal(await h.readJournal("2027-03-03"), null);
    await h.reopen();
    await h.runner.run();
    assert.equal(await h.readJournal("2027-03-03"), expected);
    assert.ok(allEventRows(h.state).every((r) => r.rendered === 1));
    // A second run has nothing left to do.
    await h.runner.run();
    assert.equal(await h.readJournal("2027-03-03"), expected);
  });

  await t.test("crash during step 4: some lines already written", async (t) => {
    const h = await openHarness(t);
    await appendExampleDay(h);
    const lines = String(expected).split("\n");
    // The renderer had written the preamble and the first four entries.
    await fs.mkdir(path.dirname(h.journalPath("2027-03-03")), {
      recursive: true,
    });
    await fs.writeFile(
      h.journalPath("2027-03-03"),
      `${lines.slice(0, 6).join("\n")}\n`,
    );
    await h.reopen();
    await h.runner.run();
    assert.equal(await h.readJournal("2027-03-03"), expected);
  });

  await t.test("crash after the files but before rendered = 1", async (t) => {
    const h = await openHarness(t);
    await appendExampleDay(h);
    await h.runner.run();
    h.state.db.exec("UPDATE events SET rendered = 0");
    await h.reopen();
    await h.runner.run();
    assert.equal(await h.readJournal("2027-03-03"), expected);
  });

  await t.test(
    `an entry older than the last ${JOURNAL_DEDUP_WINDOW} is not looked at`,
    async (t) => {
      assert.equal(JOURNAL_DEDUP_WINDOW, 20);
      const h = await openHarness(t);
      await log(h, "repeat");
      for (let i = 0; i < JOURNAL_DEDUP_WINDOW; i++) {
        await log(h, `filler ${i}`);
      }
      await h.runner.run();
      await log(h, "repeat");
      await h.runner.run();
      const text = String(await h.readJournal("2027-03-03"));
      assert.equal(text.split("- 10:02 node22: note: repeat\n").length - 1, 2);
    },
  );
});

test("data:render-seq-order", async (t) => {
  const h = await openHarness(t, { start: "2027-03-03T10:30:00Z" });
  await log(h, "first by seq");
  // A later transaction with an earlier clock reading still renders after.
  h.clock.set("2027-03-03T10:05:00Z");
  await h.state.writeTransaction((tx) => {
    appendEvent(tx, {
      type: "job.log",
      actor: "user",
      job: "alpha",
      data: { text: "second by seq" },
    });
    appendEvent(tx, {
      type: "job.updated",
      actor: "user",
      job: "alpha",
      data: { fields: ["rank"] },
    });
    appendEvent(tx, {
      type: "job.log",
      actor: "user",
      job: "beta",
      data: { text: "third by seq" },
    });
  });

  /** @type {number[]} */
  const seen = [];
  h.runner.register({
    name: "recorder",
    applies: () => true,
    async render(events) {
      for (const e of events) seen.push(e.seq);
    },
  });
  await h.runner.run();

  assert.equal(
    await h.readJournal("2027-03-03"),
    "# 2027-03-03\n\n" +
      "- 10:30 node22: note: first by seq\n" +
      "- 10:05 alpha: note: second by seq\n" +
      "- 10:05 beta: note: third by seq\n",
  );
  const seqs = allEventRows(h.state)
    .filter((r) => r.rendered === 0 || r.type === "job.log")
    .map((r) => r.seq);
  assert.deepEqual(
    seen,
    [...seen].sort((a, b) => a - b),
  );
  assert.ok(seqs.every((s) => seen.includes(s)));

  // Overlapping runs render each event once.
  h.clock.set("2027-03-03T10:40:00Z");
  await log(h, "x");
  await log(h, "y");
  await Promise.all([h.runner.run(), h.runner.run()]);
  const text = String(await h.readJournal("2027-03-03"));
  assert.ok(
    text.endsWith("- 10:40 node22: note: x\n- 10:40 node22: note: y\n"),
  );
});

test("data:render-seq-order renderer failure leaves events unrendered", async (t) => {
  const h = await openHarness(t);
  const runner = createRenderRunner({
    state: h.state,
    renderers: [
      createJournalRenderer({
        store: h.store,
        dataDir: h.folders.dataDir,
        timezone: "UTC",
      }),
      {
        name: "broken",
        applies: () => true,
        async render() {
          throw new Error("disk gone");
        },
      },
    ],
  });
  await log(h, "kept for later");
  await assert.rejects(runner.run(), /disk gone/);
  assert.equal(allEventRows(h.state)[0].rendered, 0);
  await h.runner.run();
  assert.equal(
    await h.readJournal("2027-03-03"),
    "# 2027-03-03\n\n- 10:02 node22: note: kept for later\n",
  );
});
