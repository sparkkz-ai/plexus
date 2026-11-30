// Times as ux/README.md section 1 shows them: relative within 24 hours,
// then day and time, then day and year for an earlier year. Local time zone.

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** @param {number} n */
const two = (n) => String(n).padStart(2, "0");

/**
 * "10:52" in local time.
 * @param {string} iso
 */
export function clockText(iso) {
  const d = new Date(iso);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * "4 min ago", "3 Mar 10:41" or "3 Mar 2026".
 * @param {string} iso
 * @param {Date} [now]
 */
export function timeText(iso, now = new Date()) {
  const d = new Date(iso);
  const s = Math.max(0, Math.floor((now.getTime() - d.getTime()) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const day = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  if (d.getFullYear() !== now.getFullYear()) {
    return `${day} ${d.getFullYear()}`;
  }
  return `${day} ${clockText(iso)}`;
}
