/**
 * Five-field cron expressions (minute, hour, day of month, month, day of week),
 * evaluated in a time zone (config.md section 4).
 */

import { naiveToEpoch, wallNaive } from "./zone.js";

const MIN_MS = 60_000;
const DAY_MS = 86_400_000;
// Wider than any daylight-saving shift, so remapped gap times are never missed.
const SHIFT_MARGIN_MS = 3 * 60 * MIN_MS;
const SEARCH_DAYS = 366 * 9;

const MONTH_NAMES = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];
const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * @typedef {Object} Cron
 * @property {string} expr
 * @property {number[]} minutes
 * @property {number[]} hours
 * @property {Set<number>} daysOfMonth
 * @property {Set<number>} months
 * @property {Set<number>} daysOfWeek
 * @property {boolean} domAny
 * @property {boolean} dowAny
 */

/** A cron expression that cannot be parsed or never matches. */
export class CronError extends Error {
  /**
   * @param {string} message
   * @param {string} expr
   */
  constructor(message, expr) {
    super(`cron ${JSON.stringify(expr)}: ${message}`);
    this.name = "CronError";
    this.expr = expr;
  }
}

/**
 * @param {string} text
 * @param {{ name: string, min: number, max: number, names?: string[], namesFrom?: number }} f
 * @param {string} expr
 */
function parseField(text, f, expr) {
  /** @param {string} v */
  const value = (v) => {
    if (/^\d+$/.test(v)) {
      const n = Number(v);
      if (n < f.min || n > f.max) {
        throw new CronError(`${f.name} ${v} is out of range`, expr);
      }
      return n;
    }
    const i = f.names ? f.names.indexOf(v.toLowerCase()) : -1;
    if (i < 0) throw new CronError(`${f.name} ${v} is not valid`, expr);
    return i + (f.namesFrom ?? 0);
  };
  /** @type {Set<number>} */
  const out = new Set();
  for (const item of text.split(",")) {
    const m = /^([^/]+)(?:\/(\d+))?$/.exec(item);
    if (!m) throw new CronError(`${f.name} ${item} is not valid`, expr);
    const step = m[2] === undefined ? 1 : Number(m[2]);
    if (step < 1)
      throw new CronError(`${f.name} step must be at least 1`, expr);
    let lo;
    let hi;
    if (m[1] === "*") {
      lo = f.min;
      hi = f.max;
    } else {
      const parts = m[1].split("-");
      if (parts.length > 2) {
        throw new CronError(`${f.name} ${item} is not valid`, expr);
      }
      lo = value(parts[0]);
      hi =
        parts.length === 2 ? value(parts[1]) : m[2] === undefined ? lo : f.max;
      if (hi < lo) {
        throw new CronError(`${f.name} range ${m[1]} is reversed`, expr);
      }
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

/**
 * Parses a five-field cron expression. Fields take `*`, numbers, ranges `a-b`, steps `/n`
 * and comma lists; months and days of week also take three-letter English names. Day of
 * week 0 and 7 are Sunday. When both day fields are restricted, a day matching either runs.
 *
 * @param {string} expr
 * @returns {Cron}
 */
export function parseCron(expr) {
  if (typeof expr !== "string")
    throw new CronError("not a string", String(expr));
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5 || fields[0] === "") {
    throw new CronError("needs exactly five fields", expr);
  }
  const minutes = parseField(
    fields[0],
    { name: "minute", min: 0, max: 59 },
    expr,
  );
  const hours = parseField(fields[1], { name: "hour", min: 0, max: 23 }, expr);
  const dom = parseField(
    fields[2],
    { name: "day of month", min: 1, max: 31 },
    expr,
  );
  const months = parseField(
    fields[3],
    { name: "month", min: 1, max: 12, names: MONTH_NAMES, namesFrom: 1 },
    expr,
  );
  const dowRaw = parseField(
    fields[4],
    { name: "day of week", min: 0, max: 7, names: DAY_NAMES },
    expr,
  );
  const daysOfWeek = new Set([...dowRaw].map((d) => d % 7));
  const domAny = fields[2].startsWith("*");
  const dowAny = fields[4].startsWith("*");

  if (dowAny || domAny) {
    const possible = [...months].some((m) =>
      [...dom].some((d) => d <= MONTH_DAYS[m - 1]),
    );
    if (!possible) throw new CronError("never matches", expr);
  }

  return {
    expr,
    minutes: [...minutes].sort((a, b) => a - b),
    hours: [...hours].sort((a, b) => a - b),
    daysOfMonth: dom,
    months,
    daysOfWeek,
    domAny,
    dowAny,
  };
}

/**
 * @param {Cron} cron
 * @param {number} dayNaive
 */
function dayMatches(cron, dayNaive) {
  const d = new Date(dayNaive);
  if (!cron.months.has(d.getUTCMonth() + 1)) return false;
  const domOk = cron.daysOfMonth.has(d.getUTCDate());
  const dowOk = cron.daysOfWeek.has(d.getUTCDay());
  return cron.domAny || cron.dowAny ? domOk && dowOk : domOk || dowOk;
}

/**
 * The first instant strictly after `afterMs` whose local wall time in `timeZone` matches.
 * A wall time skipped by a forward shift fires the same distance past the shift; a wall
 * time repeated by a backward shift fires once, at its first occurrence.
 *
 * @param {Cron} cron
 * @param {number} afterMs
 * @param {string} timeZone
 * @returns {number | null} null when nothing matches within nine years
 */
export function nextCronMatch(cron, afterMs, timeZone) {
  const afterWall = wallNaive(afterMs, timeZone);
  const firstWall = afterWall - SHIFT_MARGIN_MS;
  const firstDay = firstWall - (((firstWall % DAY_MS) + DAY_MS) % DAY_MS);
  /** @type {number | null} */
  let best = null;
  let bestWall = 0;
  for (let i = 0; i <= SEARCH_DAYS; i++) {
    const day = firstDay + i * DAY_MS;
    if (best !== null && day > bestWall + SHIFT_MARGIN_MS) return best;
    if (!dayMatches(cron, day)) continue;
    for (const h of cron.hours) {
      for (const m of cron.minutes) {
        const wall = day + (h * 60 + m) * MIN_MS;
        if (wall < firstWall) continue;
        if (best !== null && wall > bestWall + SHIFT_MARGIN_MS) return best;
        const t = naiveToEpoch(wall, timeZone);
        if (t > afterMs && (best === null || t < best)) {
          if (best === null) bestWall = wall;
          best = t;
        }
      }
    }
  }
  return best;
}
