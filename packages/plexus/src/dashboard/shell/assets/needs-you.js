// Needs-you items (ux/README.md section 3.1): page order, severity, the
// banner, where each item opens and its inline action.

/**
 * @typedef {object} NeedsYouItem An item of `board.show`'s `needs_you`.
 * @property {string} kind
 * @property {string | null} id
 * @property {string} text
 * @property {string | null} command
 */

/** Page order. */
const ORDER = [
  "approval",
  "failed_send",
  "proposal",
  "question",
  "permission",
  "failed_delivery",
  "plugin",
  "schedule",
  "backup",
  "storage",
];

const ERRORS = new Set([
  "failed_send",
  "failed_delivery",
  "plugin",
  "schedule",
]);

/** @param {string} kind @returns {"error" | "warn"} */
export function severity(kind) {
  return ERRORS.has(kind) ? "error" : "warn";
}

/**
 * The items in page order.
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
 * The hash an item opens, or null for a `question` or `permission` (the
 * chat panel).
 * @param {NeedsYouItem} item
 * @returns {string | null}
 */
export function itemRoute(item) {
  const id = encodeURIComponent(item.id ?? "");
  switch (item.kind) {
    case "approval":
      return `#/approvals/action:${id}`;
    case "failed_send":
      return `#/action/${id}`;
    case "proposal":
      return `#/approvals/proposal:${id}`;
    case "failed_delivery":
      return "#/sessions";
    case "plugin":
      return "#/settings/plugins";
    case "schedule":
      return "#/settings/plugins";
    case "backup":
      return "#/settings/backup";
    case "storage":
      return "#/settings/storage";
    default:
      return null;
  }
}

/** The heading of each kind's group on the Needs-you page. */
const TITLES = /** @type {Record<string, string>} */ ({
  approval: "Approvals",
  failed_send: "Failed sends",
  proposal: "Config proposals",
  question: "Questions",
  permission: "Permissions",
  failed_delivery: "Overdue messages",
  plugin: "Plugins",
  schedule: "Failing schedules",
  backup: "Backup",
  storage: "Storage",
});

/**
 * The items grouped by kind, in page order.
 * @param {NeedsYouItem[]} items
 * @returns {{ kind: string, title: string, items: NeedsYouItem[] }[]}
 */
export function groupItems(items) {
  /** @type {{ kind: string, title: string, items: NeedsYouItem[] }[]} */
  const groups = [];
  for (const item of sortItems(items)) {
    const last = groups.at(-1);
    if (last?.kind === item.kind) last.items.push(item);
    else {
      groups.push({
        kind: item.kind,
        title: TITLES[item.kind] ?? item.kind,
        items: [item],
      });
    }
  }
  return groups;
}

/**
 * The label of an item's link to its target: "Review" where the target is
 * where the user decides, else "Open".
 * @param {string} kind
 */
export function openLabel(kind) {
  if (kind === "failed_send") return "Review and retry";
  return kind === "approval" || kind === "proposal" ? "Review" : "Open";
}

/**
 * The inline action of an item, or null: Reply for a question or a
 * permission (the page adds Dismiss, and Deny… on a permission), Restart or
 * Enable for a plugin (its `command`), Back up now for a backup.
 * @param {NeedsYouItem} item
 * @returns {{ label: string, command: string | null } | null}
 */
export function inlineAction(item) {
  switch (item.kind) {
    case "question":
    case "permission":
      return { label: "Reply", command: null };
    case "plugin":
      if (item.command === "plugin.restart") {
        return { label: "Restart", command: "plugin.restart" };
      }
      if (item.command === "plugin.enable") {
        return { label: "Enable", command: "plugin.enable" };
      }
      return null;
    case "backup":
      return { label: "Back up now", command: "backup.create" };
    default:
      return null;
  }
}
