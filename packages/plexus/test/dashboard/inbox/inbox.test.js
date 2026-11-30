// Unit tests for the inbox list's pure helpers and the page's time text
// (plan DB-4; ux/inbox-outbox.md section 1, ux/README.md "Times").

import assert from "node:assert/strict";
import test from "node:test";
import {
  ageText,
  emptyNewText,
  filterInbox,
  lastPoll,
  sortInbox,
} from "../../../src/dashboard/shell/assets/inbox.js";
import { timeText } from "../../../src/dashboard/shell/assets/time.js";

const NOW = new Date(2027, 2, 3, 12, 0, 0);
/** @param {number} ms */
const before = (ms) => new Date(NOW.getTime() - ms).toISOString();
const MIN = 60 * 1000;
const HOUR = 60 * MIN;

/**
 * @param {Record<string, any>} over
 */
function item(over) {
  return {
    id: "01JQ9D00000000000000000001",
    source: "github",
    key: "k",
    kind: null,
    title: "An item",
    url: null,
    summary: null,
    status: "new",
    job: null,
    refs: [],
    received: before(HOUR),
    updated: before(HOUR),
    events: [],
    ...over,
  };
}

/**
 * @param {string} id
 * @param {string | null} lastRun
 */
function schedule(id, lastRun) {
  return {
    id,
    every: "15m",
    cron: null,
    working_hours: false,
    running: false,
    last_run: lastRun,
    last_exit: lastRun ? "ok" : null,
    last_reason: null,
    last_duration_ms: null,
    next_run: null,
  };
}

test("plan:DB-4-1 times are relative within 24 hours, then day and time, then day and year", () => {
  assert.equal(timeText(before(20 * 1000), NOW), "20 s ago");
  assert.equal(timeText(before(4 * MIN), NOW), "4 min ago");
  assert.equal(timeText(before(3 * HOUR), NOW), "3 h ago");
  const older = new Date(2027, 1, 14, 9, 5);
  assert.equal(timeText(older.toISOString(), NOW), "14 Feb 09:05");
  const lastYear = new Date(2026, 2, 3, 10, 41);
  assert.equal(timeText(lastYear.toISOString(), NOW), "3 Mar 2026");
});

test("plan:DB-4-2 inbox rows are newest updated first, and the filter matches title, source, ref and job", () => {
  const a = item({ id: "A", title: "Old one", updated: before(3 * HOUR) });
  const b = item({
    id: "B",
    title: "Fresh",
    updated: before(MIN),
    refs: [
      {
        system: "github",
        kind: "pr",
        id: "example-org/app#418",
        role: "primary",
      },
    ],
  });
  const c = item({
    id: "C",
    title: "Middle",
    source: "jira",
    updated: before(HOUR),
    job: "parser-flake",
  });
  const sorted = sortInbox([a, b, c]);
  const ids = (/** @type {{ id: string }[]} */ list) => list.map((i) => i.id);
  assert.deepEqual(ids(sorted), ["B", "C", "A"]);
  assert.deepEqual(ids(filterInbox(sorted, "")), ["B", "C", "A"]);
  assert.deepEqual(ids(filterInbox(sorted, "old")), ["A"]);
  assert.deepEqual(ids(filterInbox(sorted, "JIRA")), ["C"]);
  assert.deepEqual(ids(filterInbox(sorted, "app#418")), ["B"]);
  assert.deepEqual(ids(filterInbox(sorted, "parser")), ["C"]);
});

test("plan:DB-4-3 the age is the received time, or 'updated …' when the item was updated later", () => {
  assert.equal(
    ageText(
      item({ received: before(12 * MIN), updated: before(12 * MIN) }),
      NOW,
    ),
    "12 min ago",
  );
  assert.equal(
    ageText(
      item({ received: before(2 * HOUR), updated: before(5 * MIN) }),
      NOW,
    ),
    "updated 5 min ago",
  );
});

test("plan:DB-4-4 the empty New tab names the most recent poll or source run", () => {
  const schedules = [
    schedule("core:backup", before(MIN)),
    schedule("poll:integration-fake", before(12 * MIN)),
    schedule("source:pkg/feed", before(2 * HOUR)),
    schedule("poll:other", null),
  ];
  assert.equal(lastPoll(schedules), before(12 * MIN));
  assert.equal(
    emptyNewText(schedules, NOW),
    "Nothing new. Polls last ran 12 min ago.",
  );
  assert.equal(lastPoll([schedule("core:backup", before(MIN))]), null);
  assert.equal(emptyNewText([], NOW), "Nothing new.");
});
