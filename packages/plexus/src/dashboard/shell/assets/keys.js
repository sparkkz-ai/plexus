// Keyboard shortcuts (ux/README.md section 12.1). `globalAction` reads the
// page-wide keys, `tileAction` the keys of a focused board tile. Neither
// has a single-key approve.

/**
 * @typedef {object} Key
 * @property {string} key
 * @property {boolean} altKey
 * @property {boolean} ctrlKey
 * @property {boolean} metaKey
 * @property {boolean} inText Focus is in a text field.
 */

/** The list `?` shows. */
export const SHORTCUTS = [
  ["g b, g i, g o, g s", "Go to Board, Inbox, Outbox, Sessions"],
  ["/", "Focus the board filter"],
  ["c", "Toggle the chat panel"],
  ["n", "Open the needs-you drawer"],
  ["Arrow keys", "Move focus between tiles"],
  ["Enter", "Open the focused tile's popup or the focused row"],
  ["m", "Open the focused tile's Move menu"],
  ["Alt+↑ / Alt+↓", "Move the focused card up or down one place"],
  ["Alt+← / Alt+→", "Move the focused card to the previous or next column"],
  ["e", "Open the focused card's file"],
  ["Esc", "Close the top dialog, popup, drawer or panel"],
  [
    "Ctrl+Enter / Cmd+Enter",
    "Send in the chat panel; save the section being edited",
  ],
  ["?", "List the shortcuts"],
];

const GO = /** @type {Record<string, string>} */ ({
  b: "go:board",
  i: "go:inbox",
  o: "go:outbox",
  s: "go:sessions",
});
const SINGLE = /** @type {Record<string, string>} */ ({
  "/": "filter",
  c: "chat",
  n: "needs-you",
  "?": "help",
});

/**
 * @param {string | null} pending `g` after a `g` press, else null.
 * @param {Key} e
 * @returns {{ action: string | null, pending: string | null }}
 */
export function globalAction(pending, e) {
  if (e.inText || e.altKey || e.ctrlKey || e.metaKey) {
    return { action: null, pending: null };
  }
  if (pending === "g") return { action: GO[e.key] ?? null, pending: null };
  if (e.key === "g") return { action: null, pending: "g" };
  return { action: SINGLE[e.key] ?? null, pending: null };
}

const ARROWS = /** @type {Record<string, [string, string]>} */ ({
  ArrowUp: ["focus:up", "move:up"],
  ArrowDown: ["focus:down", "move:down"],
  ArrowLeft: ["focus:left", "move:prev"],
  ArrowRight: ["focus:right", "move:next"],
});

/**
 * @param {Key} e
 * @returns {string | null}
 */
export function tileAction(e) {
  if (e.inText || e.ctrlKey || e.metaKey) return null;
  const arrow = ARROWS[e.key];
  if (arrow) return arrow[e.altKey ? 1 : 0];
  if (e.altKey) return null;
  if (e.key === "Enter") return "open";
  if (e.key === "m") return "menu";
  if (e.key === "e") return "file";
  return null;
}

/**
 * Whether an element takes text, so shortcuts stay off.
 * @param {EventTarget | null} el
 */
export function isTextField(el) {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag !== "INPUT") return false;
  const type = /** @type {HTMLInputElement} */ (el).type;
  return !["button", "checkbox", "radio", "submit", "reset"].includes(type);
}
