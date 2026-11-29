import assert from "node:assert/strict";
import test from "node:test";
import {
  CronError,
  nextCronMatch,
  parseCron,
} from "../../../src/core/scheduler/index.js";

const NY = "America/New_York";
const NZ = "Pacific/Auckland";
const UTC = "UTC";

/** @type {Array<{ expr: string, tz: string, after: string, next: string, why: string }>} */
const MATCHES = [
  {
    expr: "* * * * *",
    tz: UTC,
    after: "2026-01-01T00:00:00Z",
    next: "2026-01-01T00:01:00Z",
    why: "every minute",
  },
  {
    expr: "* * * * *",
    tz: UTC,
    after: "2026-01-01T00:00:30Z",
    next: "2026-01-01T00:01:00Z",
    why: "seconds round up to the next minute",
  },
  {
    expr: "0 9 * * *",
    tz: UTC,
    after: "2026-01-31T10:00:00Z",
    next: "2026-02-01T09:00:00Z",
    why: "across a month end",
  },
  {
    expr: "0 0 1 1 *",
    tz: UTC,
    after: "2026-06-15T00:00:00Z",
    next: "2027-01-01T00:00:00Z",
    why: "across a year end",
  },
  {
    expr: "0 0 29 2 *",
    tz: UTC,
    after: "2026-03-01T00:00:00Z",
    next: "2028-02-29T00:00:00Z",
    why: "leap day waits for a leap year",
  },
  {
    expr: "0 0 31 * *",
    tz: UTC,
    after: "2026-04-01T00:00:00Z",
    next: "2026-05-31T00:00:00Z",
    why: "day 31 skips 30-day months",
  },
  {
    expr: "0 12 30 * *",
    tz: UTC,
    after: "2026-01-30T13:00:00Z",
    next: "2026-03-30T12:00:00Z",
    why: "day 30 skips February",
  },
  {
    expr: "*/15 * * * *",
    tz: UTC,
    after: "2026-01-01T00:07:00Z",
    next: "2026-01-01T00:15:00Z",
    why: "step over the full range",
  },
  {
    expr: "0 9-17/4 * * *",
    tz: UTC,
    after: "2026-01-01T10:00:00Z",
    next: "2026-01-01T13:00:00Z",
    why: "step over a range",
  },
  {
    expr: "0 9-17/4 * * *",
    tz: UTC,
    after: "2026-01-01T17:00:00Z",
    next: "2026-01-02T09:00:00Z",
    why: "step over a range wraps to the next day",
  },
  {
    expr: "5,10 0 1 1,7 *",
    tz: UTC,
    after: "2026-01-01T00:07:00Z",
    next: "2026-01-01T00:10:00Z",
    why: "lists",
  },
  {
    expr: "5,10 0 1 1,7 *",
    tz: UTC,
    after: "2026-01-01T00:10:00Z",
    next: "2026-07-01T00:05:00Z",
    why: "lists across months",
  },
  {
    expr: "0 8 * * mon-fri",
    tz: UTC,
    after: "2026-01-03T00:00:00Z",
    next: "2026-01-05T08:00:00Z",
    why: "day names skip the weekend",
  },
  {
    expr: "0 0 1 JUL *",
    tz: UTC,
    after: "2026-01-01T00:00:00Z",
    next: "2026-07-01T00:00:00Z",
    why: "month names, any case",
  },
  {
    expr: "0 0 * * 7",
    tz: UTC,
    after: "2026-01-01T00:00:00Z",
    next: "2026-01-04T00:00:00Z",
    why: "day of week 7 is Sunday",
  },
  {
    expr: "0 0 * * 0",
    tz: UTC,
    after: "2026-01-01T00:00:00Z",
    next: "2026-01-04T00:00:00Z",
    why: "day of week 0 is Sunday",
  },
  {
    expr: "0 0 13 * 5",
    tz: UTC,
    after: "2026-01-01T00:00:00Z",
    next: "2026-01-02T00:00:00Z",
    why: "restricted day of month and day of week match either",
  },
  {
    expr: "0 0 13 * *",
    tz: UTC,
    after: "2026-01-01T00:00:00Z",
    next: "2026-01-13T00:00:00Z",
    why: "day of month alone",
  },
  {
    expr: "0 9 * * *",
    tz: NZ,
    after: "2026-01-01T00:00:00Z",
    next: "2026-01-01T20:00:00Z",
    why: "evaluated in the time zone (NZDT +13)",
  },
  {
    expr: "0 9 * * *",
    tz: NZ,
    after: "2026-06-01T00:00:00Z",
    next: "2026-06-01T21:00:00Z",
    why: "evaluated in the time zone (NZST +12)",
  },
  {
    expr: "30 2 * * *",
    tz: NY,
    after: "2026-03-07T08:00:00Z",
    next: "2026-03-08T07:30:00Z",
    why: "a time in the spring-forward gap fires after the gap",
  },
  {
    expr: "*/30 * * * *",
    tz: NY,
    after: "2026-03-08T06:45:00Z",
    next: "2026-03-08T07:00:00Z",
    why: "steps resume after the gap without a duplicate",
  },
  {
    expr: "*/30 * * * *",
    tz: NY,
    after: "2026-03-08T07:00:00Z",
    next: "2026-03-08T07:30:00Z",
    why: "steps continue after the gap",
  },
  {
    expr: "30 1 * * *",
    tz: NY,
    after: "2026-11-01T04:00:00Z",
    next: "2026-11-01T05:30:00Z",
    why: "a repeated time fires at its first occurrence",
  },
  {
    expr: "30 1 * * *",
    tz: NY,
    after: "2026-11-01T05:30:00Z",
    next: "2026-11-02T06:30:00Z",
    why: "a repeated time does not fire twice",
  },
  {
    expr: "30 1 * * *",
    tz: NY,
    after: "2026-11-01T06:15:00Z",
    next: "2026-11-02T06:30:00Z",
    why: "inside the second occurrence, the next day",
  },
  {
    expr: "0 3 * * *",
    tz: NZ,
    after: "2026-09-26T12:00:00Z",
    next: "2026-09-26T14:00:00Z",
    why: "NZ spring forward: 03:00 NZDT exists",
  },
  {
    expr: "0 2 * * *",
    tz: NZ,
    after: "2026-04-04T12:00:00Z",
    next: "2026-04-04T13:00:00Z",
    why: "NZ fall back: 02:00 first occurrence",
  },
];

const INVALID = [
  "",
  "* * * *",
  "* * * * * *",
  "60 * * * *",
  "* 24 * * *",
  "* * 0 * *",
  "* * 32 * *",
  "* * * 0 *",
  "* * * 13 *",
  "* * * * 8",
  "*/0 * * * *",
  "5-1 * * * *",
  "a * * * *",
  "1,,2 * * * *",
  "-1 * * * *",
  "@daily",
  "? * * * *",
  "0 0 30 2 *",
  "0 0 31 4,6,9,11 *",
  "0 0 * * mon-",
];

MATCHES.forEach((c, i) => {
  test(`plan:SC-1a-cron-${i + 1} ${c.expr} in ${c.tz}: ${c.why}`, () => {
    const cron = parseCron(c.expr);
    const next = nextCronMatch(cron, Date.parse(c.after), c.tz);
    assert.equal(
      new Date(/** @type {number} */ (next)).toISOString(),
      new Date(c.next).toISOString(),
    );
  });
});

INVALID.forEach((expr, i) => {
  test(`plan:SC-1a-cron-${MATCHES.length + i + 1} refuses ${JSON.stringify(expr)}`, () => {
    assert.throws(() => parseCron(expr), CronError);
  });
});

test(`plan:SC-1a-cron-${MATCHES.length + INVALID.length + 1} next match is strictly after the given time`, () => {
  const cron = parseCron("0 9 * * *");
  const at = Date.parse("2026-01-05T09:00:00Z");
  assert.equal(
    nextCronMatch(cron, at, UTC),
    Date.parse("2026-01-06T09:00:00Z"),
  );
  assert.equal(nextCronMatch(cron, at - 1, UTC), at);
});
