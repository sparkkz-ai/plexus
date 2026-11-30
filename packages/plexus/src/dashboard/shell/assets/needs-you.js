// Needs-you items (ux/README.md section 3.1): drawer order, severity, the
// banner and where each item opens.

/**
 * @typedef {object} NeedsYouItem An item of `board.show`'s `needs_you`.
 * @property {string} kind
 * @property {string | null} id
 * @property {string} text
 * @property {string | null} command
 */

/** Drawer order. */
const ORDER = [
  "approval",
  "failed_send",
  "proposal",
  "question",
  "failed_delivery",
  "plugin",
  "backup",
  "storage",
];

const ERRORS = new Set(["failed_send", "failed_delivery", "plugin"]);

/** @param {string} kind @returns {"error" | "warn"} */
export function severity(kind) {
  return ERRORS.has(kind) ? "error" : "warn";
}

/**
 * The items in drawer order.
 * @param {NeedsYouItem[]} items
 * @returns {NeedsYouItem[]}
 */
export function sortItems(items) {
  const rank = (/** @type {string} */ kind) => {
    const at = ORDER.indexOf(kind);
    return at < 0 ? ORDER.length : at;
  };
  return [...items].sort((a, b) => rank(a.kind) - rank(b.kind));
}

/**
 * The header flag: the number of items and the worst severity.
 * @param {NeedsYouItem[]} items
 * @returns {{ count: number, severity: "error" | "warn" | null }}
 */
export function flagState(items) {
  if (items.length === 0) return { count: 0, severity: null };
  const error = items.some((i) => severity(i.kind) === "error");
  return { count: items.length, severity: error ? "error" : "warn" };
}

/**
 * The banner item: `storage` before `backup`, at most one, and none when
 * that item is dismissed for today.
 * @param {NeedsYouItem[]} items
 * @param {(kind: string) => boolean} dismissed
 * @returns {NeedsYouItem | null}
 */
export function bannerItem(items, dismissed) {
  const item =
    items.find((i) => i.kind === "storage") ??
    items.find((i) => i.kind === "backup");
  if (!item || dismissed(item.kind)) return null;
  return item;
}

/** The `localStorage` key of a banner dismissal. @param {string} kind */
export function dismissKey(kind) {
  return `px.banner.${kind}`;
}

/** The local date `YYYY-MM-DD`, the value a dismissal stores. @param {Date} date */
export function today(date) {
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * The hash an item opens, or null for a `question` (the chat panel).
 * @param {NeedsYouItem} item
 * @returns {string | null}
 */
export function itemRoute(item) {
  const id = encodeURIComponent(item.id ?? "");
  switch (item.kind) {
    case "approval":
    case "failed_send":
      return `#/action/${id}`;
    case "proposal":
      return `#/proposal/${id}`;
    case "failed_delivery":
      return "#/sessions";
    case "plugin":
      return "#/settings/plugins";
    case "backup":
      return "#/settings/backup";
    case "storage":
      return "#/settings/storage";
    default:
      return null;
  }
}
