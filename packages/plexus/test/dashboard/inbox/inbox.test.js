// Unit tests for the page's time text (plan DB-4; ux/README.md "Times").

import assert from "node:assert/strict";
import test from "node:test";
import { timeText } from "../../../src/dashboard/shell/assets/time.js";

const NOW = new Date(2027, 2, 3, 12, 0, 0);
/** @param {number} ms */
const before = (ms) => new Date(NOW.getTime() - ms).toISOString();
const MIN = 60 * 1000;
const HOUR = 60 * MIN;

test("plan:DB-4-1 times are relative within 24 hours, then day and time, then day and year", () => {
  assert.equal(timeText(before(20 * 1000), NOW), "20 s ago");
  assert.equal(timeText(before(4 * MIN), NOW), "4 min ago");
  assert.equal(timeText(before(3 * HOUR), NOW), "3 h ago");
  const older = new Date(2027, 1, 14, 9, 5);
  assert.equal(timeText(older.toISOString(), NOW), "14 Feb 09:05");
  const lastYear = new Date(2026, 2, 3, 10, 41);
  assert.equal(timeText(lastYear.toISOString(), NOW), "3 Mar 2026");
});
