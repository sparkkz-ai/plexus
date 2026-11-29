/**
 * Time-zone arithmetic with Intl only, and the working-hours window (config.md section 3).
 */

const DAY_MS = 86_400_000;
const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/**
 * @typedef {{ days: string[], start: string, end: string }} WorkingHours
 * @typedef {{ year: number, month: number, day: number, hour: number, minute: number }} WallTime
 */

/** @type {Map<string, Intl.DateTimeFormat>} */
const formatters = new Map();

/** @param {string} timeZone */
function formatter(timeZone) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/**
 * Resolves the `timezone` setting to an IANA name. `system` is the zone of this machine.
 *
 * @param {string} timeZone
 * @returns {string}
 */
export function resolveTimeZone(timeZone) {
  if (timeZone === "system") {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone;
  }
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions()
      .timeZone;
  } catch {
    throw new RangeError(`unknown time zone: ${timeZone}`);
  }
}

/**
 * @param {number} ms
 * @param {string} timeZone
 * @returns {WallTime & { second: number }}
 */
function wallFields(ms, timeZone) {
  /** @type {Record<string, number>} */
  const out = {};
  for (const p of formatter(timeZone).formatToParts(ms)) {
    if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  return {
    year: out.year,
    month: out.month,
    day: out.day,
    hour: out.hour === 24 ? 0 : out.hour,
    minute: out.minute,
    second: out.second,
  };
}

/**
 * Local wall time of an instant, as the epoch ms of that wall time read as UTC.
 *
 * @param {number} ms
 * @param {string} timeZone
 */
export function wallNaive(ms, timeZone) {
  const f = wallFields(ms, timeZone);
  return Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute, f.second);
}

/**
 * @param {number} ms
 * @param {string} timeZone
 */
function offsetAt(ms, timeZone) {
  const whole = Math.floor(ms / 1000) * 1000;
  return wallNaive(whole, timeZone) - whole;
}

/**
 * The instant of a local wall time (given as epoch ms of that wall time read as UTC).
 * A time repeated by a backward shift resolves to its first occurrence; a time skipped
 * by a forward shift resolves to the same distance past the shift.
 *
 * @param {number} naive
 * @param {string} timeZone
 */
export function naiveToEpoch(naive, timeZone) {
  const before = offsetAt(naive - DAY_MS, timeZone);
  const after = offsetAt(naive + DAY_MS, timeZone);
  let best = null;
  for (const o of [before, after]) {
    const t = naive - o;
    if (offsetAt(t, timeZone) === o && (best === null || t < best)) best = t;
  }
  return best ?? naive - before;
}

/**
 * @param {string} hhmm
 */
function minutesOf(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

/**
 * The working period that starts on the local day `dayNaive` (midnight, read as UTC), or null.
 * An `end` not after `start` spans midnight into the next day.
 *
 * @param {number} dayNaive
 * @param {WorkingHours} wh
 * @param {string} timeZone
 * @returns {[number, number] | null}
 */
function periodOn(dayNaive, wh, timeZone) {
  const weekday = DAY_NAMES[new Date(dayNaive).getUTCDay()];
  if (!wh.days.includes(weekday)) return null;
  const s = minutesOf(wh.start);
  let e = minutesOf(wh.end);
  if (e <= s) e += 24 * 60;
  return [
    naiveToEpoch(dayNaive + s * 60_000, timeZone),
    naiveToEpoch(dayNaive + e * 60_000, timeZone),
  ];
}

/**
 * @param {number} ms
 * @param {string} timeZone
 */
function localMidnight(ms, timeZone) {
  const n = wallNaive(ms, timeZone);
  return n - (((n % DAY_MS) + DAY_MS) % DAY_MS);
}

/**
 * Whether an instant is inside working hours. `null` working hours mean always inside.
 *
 * @param {number} ms
 * @param {WorkingHours | null} wh
 * @param {string} timeZone
 */
export function isInWorkingHours(ms, wh, timeZone) {
  if (!wh) return true;
  const today = localMidnight(ms, timeZone);
  for (const day of [today - DAY_MS, today]) {
    const p = periodOn(day, wh, timeZone);
    if (p && p[0] <= ms && ms < p[1]) return true;
  }
  return false;
}

/**
 * The first working period start at or after `ms`. `null` working hours return `ms`.
 *
 * @param {number} ms
 * @param {WorkingHours | null} wh
 * @param {string} timeZone
 * @returns {number}
 */
export function nextPeriodStart(ms, wh, timeZone) {
  if (!wh) return ms;
  const today = localMidnight(ms, timeZone);
  for (let k = -1; k <= 8; k++) {
    const p = periodOn(today + k * DAY_MS, wh, timeZone);
    if (p && p[0] >= ms) return p[0];
  }
  throw new RangeError("working_hours has no days");
}
