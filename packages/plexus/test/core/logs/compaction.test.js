import assert from "node:assert/strict";
import test from "node:test";
import { compactEntries } from "../../../src/core/logs/compaction.js";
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
  await h.writeLogs();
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
  await h.writeLogs();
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
    // Write in uneven batches: some events one at a time, some together.
    if (i % 7 === 0 || i === 46) await h.writeLogs();
  }
  const card = sectionLines(await h.read("jobs/node22/job.md"), "Log");
  const history = sectionLines(await h.read("jobs/node22/history.md"), "Log");
  assert.equal(card.length, 10);
  assert.deepEqual([...history, ...card], expected);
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
  await h.writeLogs();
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
