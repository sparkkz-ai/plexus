import assert from "node:assert/strict";
import test from "node:test";
import { compactEntries } from "../../../src/core/render/index.js";
import { allEventRows } from "../events/helpers.js";
import {
  example,
  openCardHarness,
  sectionLines,
  withSection,
} from "./card-helpers.js";

const CREATED = "- 2027-02-19 16:02 created: Upgrade the build to Node 22";
const TODO_ACTIVE = "- 2027-02-19 16:05 status todo → active";
const HISTORY_DECISIONS =
  "# History: node22\n\n## Decisions\n\n- 2027-02-20 Upgrade in one PR rather than per package.\n";

/**
 * The node22 example card with ten Log entries: the two the example history
 * holds, then the card's own eight.
 */
async function tenEntryCard() {
  const job = await example("jobs/node22/job.md");
  const own = sectionLines(job, "Log");
  return {
    own,
    text: withSection(job, "Log", [CREATED, TODO_ACTIVE, ...own].join("\n")),
  };
}

/** @param {Awaited<ReturnType<typeof openCardHarness>>} h */
async function logNote(h, /** @type {string} */ text, job = "node22") {
  return h.event({ type: "job.log", job, data: { text } });
}

test("data:compaction-worked-example", async (t) => {
  const h = await openCardHarness(t, { start: "2027-03-03T11:30:00Z" });
  const { own, text } = await tenEntryCard();
  await h.put("jobs/node22/job.md", text);
  await h.event({
    type: "job.status",
    job: "node22",
    data: { from: "waiting", to: "active" },
  });
  await h.runner.run();
  // Line 11 is appended, the oldest line moves, the card again holds 10.
  assert.deepEqual(sectionLines(await h.read("jobs/node22/job.md"), "Log"), [
    TODO_ACTIVE,
    ...own,
    "- 2027-03-03 11:30 status waiting → active",
  ]);
  assert.equal(
    await h.read("jobs/node22/history.md"),
    `# History: node22\n\n## Log\n\n${CREATED}\n`,
  );
});

test("data:compaction-history-example appends after Decisions", async (t) => {
  const h = await openCardHarness(t, { start: "2027-03-03T11:30:00Z" });
  const { own, text } = await tenEntryCard();
  await h.put("jobs/node22/job.md", text);
  await h.put("jobs/node22/history.md", HISTORY_DECISIONS);
  await logNote(h, "one");
  await logNote(h, "two");
  await h.runner.run();
  assert.equal(
    await h.read("jobs/node22/history.md"),
    await example("jobs/node22/history.md"),
  );
  assert.deepEqual(sectionLines(await h.read("jobs/node22/job.md"), "Log"), [
    ...own,
    "- 2027-03-03 11:30 note: one",
    "- 2027-03-03 11:30 note: two",
  ]);
});

test("data:compaction-keeps-every-entry (S6)", async (t) => {
  const h = await openCardHarness(t, { start: "2027-03-03T00:00:00Z" });
  const { text } = await tenEntryCard();
  await h.put("jobs/node22/job.md", withSection(text, "Log", ""));
  /** @type {string[]} */
  const expected = [];
  for (let i = 0; i < 47; i++) {
    h.clock.set(Date.parse("2027-03-03T00:00:00Z") + i * 60_000);
    await logNote(h, `entry ${i}`);
    const { time } = { time: new Date(h.clock.nowMs()).toISOString() };
    expected.push(`- 2027-03-03 ${time.slice(11, 16)} note: entry ${i}`);
    // Render in uneven batches: some events one at a time, some together.
    if (i % 7 === 0 || i === 46) await h.runner.run();
  }
  const card = sectionLines(await h.read("jobs/node22/job.md"), "Log");
  const history = sectionLines(await h.read("jobs/node22/history.md"), "Log");
  assert.equal(card.length, 10);
  assert.deepEqual([...history, ...card], expected);
  // Retention may now delete the events; the files keep every entry.
  assert.ok(allEventRows(h.state).every((r) => r.rendered === 1));
});

test("data:compaction-hand-edit over the limit is compacted at the next append", async (t) => {
  const h = await openCardHarness(t, { start: "2027-03-03T12:00:00Z" });
  const { text } = await tenEntryCard();
  const extra = Array.from(
    { length: 4 },
    (_, i) => `- 2027-03-03 11:5${i} typed by hand ${i}`,
  );
  const all = [...sectionLines(text, "Log"), ...extra];
  await h.put("jobs/node22/job.md", withSection(text, "Log", all.join("\n")));
  await h.put("jobs/node22/history.md", HISTORY_DECISIONS);
  await logNote(h, "after");
  await h.runner.run();
  const card = sectionLines(await h.read("jobs/node22/job.md"), "Log");
  const history = sectionLines(await h.read("jobs/node22/history.md"), "Log");
  assert.equal(card.length, 10);
  assert.deepEqual(
    [...history, ...card],
    [...all, "- 2027-03-03 12:00 note: after"],
  );
  assert.match(
    String(await h.read("jobs/node22/history.md")),
    /^# History: node22\n\n## Decisions\n\n- 2027-02-20 .*\n\n## Log\n\n/,
  );
});

test("data:compaction-idempotent re-run moves nothing twice", async (t) => {
  const h = await openCardHarness(t, { start: "2027-03-03T11:30:00Z" });
  const { text } = await tenEntryCard();
  await h.put("jobs/node22/job.md", text);
  await h.put("jobs/node22/history.md", HISTORY_DECISIONS);
  for (let i = 0; i < 5; i++) await logNote(h, `n${i}`);
  await h.runner.run();
  const card = await h.read("jobs/node22/job.md");
  const history = await h.read("jobs/node22/history.md");

  await t.test("crash after the files but before rendered = 1", async () => {
    h.state.db.exec("UPDATE events SET rendered = 0");
    await h.reopen();
    await h.runner.run();
    assert.equal(await h.read("jobs/node22/job.md"), card);
    assert.equal(await h.read("jobs/node22/history.md"), history);
  });

  await t.test("crash between history.md and job.md", async () => {
    // history.md has the moved entries; job.md is still the old card.
    await h.put("jobs/node22/job.md", text);
    h.state.db.exec("UPDATE events SET rendered = 0");
    await h.reopen();
    await h.runner.run();
    assert.equal(await h.read("jobs/node22/job.md"), card);
    assert.equal(await h.read("jobs/node22/history.md"), history);
  });
});

test("data:compaction-split keeps the newest entries and, for Decisions, the byte limit", () => {
  const entries = Array.from({ length: 12 }, (_, i) => `- e${i}`);
  assert.deepEqual(compactEntries(entries, { keep: 10 }), {
    kept: entries.slice(2),
    moved: entries.slice(0, 2),
  });
  assert.deepEqual(compactEntries(entries.slice(0, 3), { keep: 10 }), {
    kept: entries.slice(0, 3),
    moved: [],
  });
  const long = Array.from(
    { length: 5 },
    (_, i) => `- 2027-03-0${i + 1} ${"x".repeat(1100)}`,
  );
  const split = compactEntries(long, { keep: 20, maxBytes: 4096 });
  assert.equal(split.kept.length, 3);
  assert.deepEqual(split.moved, long.slice(0, 2));
  // One entry over the byte limit stays: compaction never empties a section.
  const one = compactEntries([`- ${"y".repeat(5000)}`], {
    keep: 20,
    maxBytes: 4096,
  });
  assert.equal(one.kept.length, 1);
  assert.equal(one.moved.length, 0);
});

test("data:render-rerun-idempotent-cards", async (t) => {
  /** @param {Awaited<ReturnType<typeof openCardHarness>>} h */
  const seed = async (h) => {
    const { text } = await tenEntryCard();
    await h.put("jobs/node22/job.md", text);
    for (let i = 0; i < 3; i++) await logNote(h, `r${i}`);
    await h.event({
      type: "run.status",
      job: "node22",
      run: "3",
      data: { from: "running", to: "done" },
    });
  };
  const ref = await openCardHarness(t, { start: "2027-03-03T11:40:00Z" });
  await seed(ref);
  await ref.runner.run();
  const expectedCard = await ref.read("jobs/node22/job.md");
  const expectedHistory = await ref.read("jobs/node22/history.md");

  await t.test("crash after step 3: nothing rendered", async (t) => {
    const h = await openCardHarness(t, { start: "2027-03-03T11:40:00Z" });
    await seed(h);
    await h.reopen();
    await h.runner.run();
    await h.runner.run();
    assert.equal(await h.read("jobs/node22/job.md"), expectedCard);
    assert.equal(await h.read("jobs/node22/history.md"), expectedHistory);
  });

  await t.test("crash during step 4: some lines already written", async (t) => {
    const h = await openCardHarness(t, { start: "2027-03-03T11:40:00Z" });
    await seed(h);
    const { text } = await tenEntryCard();
    const lines = sectionLines(text, "Log");
    await h.put(
      "jobs/node22/job.md",
      withSection(
        text,
        "Log",
        [...lines.slice(1), "- 2027-03-03 11:40 note: r0"].join("\n"),
      ),
    );
    await h.put(
      "jobs/node22/history.md",
      `# History: node22\n\n## Log\n\n${lines[0]}\n`,
    );
    await h.reopen();
    await h.runner.run();
    assert.equal(await h.read("jobs/node22/job.md"), expectedCard);
    assert.equal(await h.read("jobs/node22/history.md"), expectedHistory);
  });

  await t.test(
    "two identical lines in the same minute within the last 20 entries collapse",
    async (t) => {
      // Accepted behaviour of the state.md section 3 rule: the renderer
      // cannot tell a repeat from a re-render.
      const h = await openCardHarness(t, { start: "2027-03-03T11:40:00Z" });
      const { text } = await tenEntryCard();
      await h.put("jobs/node22/job.md", text);
      await logNote(h, "same");
      await logNote(h, "same");
      h.clock.set("2027-03-03T11:41:00Z");
      await logNote(h, "same");
      await h.runner.run();
      const log = sectionLines(await h.read("jobs/node22/job.md"), "Log");
      assert.deepEqual(log.slice(-2), [
        "- 2027-03-03 11:40 note: same",
        "- 2027-03-03 11:41 note: same",
      ]);
    },
  );
});
