// The page's hash routes (ux/README.md section 2 and 14).

/** Settings tabs (`#/settings/<tab>`). */
export const SETTINGS_TABS = Object.freeze([
  "policy",
  "host",
  "plugins",
  "credentials",
  "storage",
  "backup",
  "doctor",
  "board",
  "files",
  "proposals",
  "appearance",
]);

/** Routes without a parameter. */
const PLAIN = new Set([
  "board",
  "approvals",
  "outbox",
  "sessions",
  "needs-you",
  "setup",
]);
/** Routes with one parameter. */
const WITH_PARAM = new Set([
  "card",
  "action",
  "approvals",
  "settings",
  "proposal",
  "cmd",
  "mailbox",
  "attention",
]);

/**
 * @typedef {object} Route
 * @property {string} name `board`, `card`, ...
 * @property {string} param The id, tab or command; "" when the route has none.
 * @property {Record<string, string>} query
 * @property {boolean} unknown True when the hash names no route; the route
 *   is then the Board.
 */

/**
 * Reads a `location.hash`.
 * @param {string} hash
 * @returns {Route}
 */
export function parseRoute(hash) {
  const unknown = { name: "board", param: "", query: {}, unknown: true };
  const text = hash.startsWith("#") ? hash.slice(1) : hash;
  const q = text.indexOf("?");
  const path = q < 0 ? text : text.slice(0, q);
  /** @type {Record<string, string>} */
  const query = {};
  if (q >= 0) {
    for (const [key, value] of new URLSearchParams(text.slice(q + 1))) {
      query[key] = value;
    }
  }
  if (path === "" || path === "/") {
    return { name: "board", param: "", query, unknown: false };
  }
  if (!path.startsWith("/")) return unknown;
  const [name, ...rest] = path.slice(1).split("/");
  // The Inbox had a screen of its own; the board shows its items.
  if (name === "inbox" && rest.length === 0) {
    return { name: "board", param: "", query: {}, unknown: false };
  }
  if (PLAIN.has(name) && rest.length === 0) {
    return { name, param: "", query, unknown: false };
  }
  if (!WITH_PARAM.has(name) || rest.length !== 1 || rest[0] === "") {
    return unknown;
  }
  let param;
  try {
    param = decodeURIComponent(rest[0]);
  } catch {
    return unknown;
  }
  // The approval screen's addresses before it had its own.
  if (name === "action" || name === "proposal") {
    return {
      name: "approvals",
      param: `${name}:${param}`,
      query,
      unknown: false,
    };
  }
  if (name === "settings" && !SETTINGS_TABS.includes(param)) return unknown;
  return { name, param, query, unknown: false };
}
