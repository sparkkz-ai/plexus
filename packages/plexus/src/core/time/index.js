// Times and durations as Plexus writes and reads them.

/** @type {Map<string, Intl.DateTimeFormat>} */
const formatters = new Map();

/** @param {string} timezone */
function formatter(timezone) {
  let f = formatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone === "system" ? undefined : timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(timezone, f);
  }
  return f;
}

/** @param {number} n */
const two = (n) => String(n).padStart(2, "0");

/**
 * An instant as ISO 8601 with the offset of `timezone`, to the second
 * (documents.md 1.1): `2027-03-03T10:41:05+00:00`.
 * @param {number} ts Epoch milliseconds.
 * @param {string} timezone An IANA name or `system`.
 * @returns {string}
 */
export function isoWithOffset(ts, timezone) {
  const seconds = Math.floor(ts / 1000) * 1000;
  /** @type {Record<string, string>} */
  const p = {};
  for (const part of formatter(timezone).formatToParts(new Date(seconds))) {
    p[part.type] = part.value;
  }
  const local = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
    Number(p.second),
  );
  const offsetMin = Math.round((local - seconds) / 60_000);
  const sign = offsetMin < 0 ? "-" : "+";
  const abs = Math.abs(offsetMin);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${sign}${two(Math.floor(abs / 60))}:${two(abs % 60)}`;
}

/**
 * The local date and time of an instant in a zone (documents.md 1.1).
 * @param {number} ts Epoch milliseconds.
 * @param {string} timezone An IANA name or `system`.
 * @returns {{ day: string, time: string }} `YYYY-MM-DD` and `HH:MM`.
 */
export function localDayTime(ts, timezone) {
  /** @type {Record<string, string>} */
  const p = {};
  for (const part of formatter(timezone).formatToParts(new Date(ts))) {
    p[part.type] = part.value;
  }
  return {
    day: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}`,
  };
}

/**
 * `YYYY-MM-DD HH:MM` in `timezone`, as rendered lines show times
 * (documents.md 1.1).
 * @param {number} ts
 * @param {string} timezone
 */
export function dayTime(ts, timezone) {
  const { day, time } = localDayTime(ts, timezone);
  return `${day} ${time}`;
}

/**
 * @param {string | (() => string)} timezone
 * @returns {() => string}
 */
export function zoneGetter(timezone) {
  return typeof timezone === "function" ? timezone : () => timezone;
}

const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/**
 * Parses a duration (`<n>s`, `<n>m`, `<n>h`, `<n>d`) to milliseconds.
 *
 * @param {string} text
 * @returns {number}
 */
export function parseDuration(text) {
  const m = /^([1-9][0-9]*)(s|m|h|d)$/.exec(String(text));
  if (!m) throw new RangeError(`not a duration: ${JSON.stringify(text)}`);
  return Number(m[1]) * UNIT_MS[/** @type {keyof UNIT_MS} */ (m[2])];
}
