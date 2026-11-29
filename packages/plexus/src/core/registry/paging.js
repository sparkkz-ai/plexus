// Pagination cursors (API README section 4.5). A cursor encodes the command
// and the last item's sort key, so it is opaque, deterministic and valid
// across restarts.

import { REGISTRY } from "./load.js";

/**
 * @typedef {(string | number)[]} SortKey
 *
 * @typedef {object} Page What a paginated command's handler gets as
 *   `ctx.page`.
 * @property {number} limit
 * @property {SortKey | null} after The sort key of the last item already
 *   returned; null on the first page.
 */

/** The page size when `limit` is omitted. */
export const DEFAULT_LIMIT = /** @type {{ default: number }} */ (
  REGISTRY.$defs.Limit
).default;

/**
 * @param {string} command
 * @param {SortKey} key
 * @returns {string}
 */
export function encodeCursor(command, key) {
  return Buffer.from(JSON.stringify([command, ...key]), "utf8").toString(
    "base64url",
  );
}

/**
 * The sort key a cursor encodes, or null when it is malformed or made by
 * another command.
 * @param {string} command
 * @param {string} cursor
 * @returns {SortKey | null}
 */
export function decodeCursor(command, cursor) {
  if (typeof cursor !== "string" || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
    return null;
  }
  let value;
  try {
    value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (
    !Array.isArray(value) ||
    value.length < 2 ||
    value[0] !== command ||
    encodeCursor(command, value.slice(1)) !== cursor
  ) {
    return null;
  }
  const key = value.slice(1);
  const ok = key.every((k) => typeof k === "string" || Number.isSafeInteger(k));
  return ok ? key : null;
}

/**
 * Orders sort keys element by element: numbers numerically, strings by
 * code unit.
 * @param {SortKey} a
 * @param {SortKey} b
 */
export function compareKeys(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] === b[i]) continue;
    if (typeof a[i] === "number" && typeof b[i] === "number") {
      return /** @type {number} */ (a[i]) - /** @type {number} */ (b[i]);
    }
    return String(a[i]) < String(b[i]) ? -1 : 1;
  }
  return a.length - b.length;
}

/**
 * One page of `items`, which are sorted by `keyOf` in `compareKeys` order:
 * the first `page.limit` items after `page.after`.
 * @template T
 * @param {string} command
 * @param {Page} page
 * @param {readonly T[]} items
 * @param {(item: T) => SortKey} keyOf
 * @returns {{ items: T[], next_cursor: string | null }}
 */
export function paginate(command, page, items, keyOf) {
  const after = page.after;
  const rest =
    after === null
      ? items
      : items.filter((item) => compareKeys(keyOf(item), after) > 0);
  const out = rest.slice(0, page.limit);
  const last = out.at(-1);
  return {
    items: out,
    next_cursor:
      rest.length > out.length && last !== undefined
        ? encodeCursor(command, keyOf(last))
        : null,
  };
}
