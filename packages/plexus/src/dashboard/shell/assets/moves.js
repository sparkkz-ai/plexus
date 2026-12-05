// Card moves for the shell's board (ux/README.md sections 6 and 12;
// board.md section 1.4): the `job.move` args of a move, the optimistic
// columns, and the moves the Move menu and Alt+arrows offer. Only the
// plain status columns take a move here; Waiting, Done, work columns and
// Inbox need the full board's prompts (DB-2b).

/**
 * @typedef {{ id: string, title: string, status: string }} Card
 * @typedef {{ id: string, title: string, kind?: string, newJob?: boolean, cards: Card[] }} Column
 * @typedef {{ column: string, index: number }} Target `index` counts the
 *   cards of the target column without the moved card.
 */

/** Columns that take a move without a prompt. */
export const MOVABLE = ["todo", "active", "parked"];

/**
 * The status a column stands for in the arrow-key steps to the next column:
 * a status column's id, or the one status a section's rule names.
 * @param {Column & { match?: Record<string, string[]> }} column
 * @returns {string | null}
 */
function stepStatus(column) {
  if (column.kind !== "section") return column.id;
  const status = column.match?.status;
  return status?.length === 1 ? status[0] : null;
}

/** @param {string} cardId */
const slug = (cardId) => cardId.replace(/^job:/, "");

/**
 * @param {Column[]} columns
 * @param {string} cardId
 */
function locate(columns, cardId) {
  for (const column of columns) {
    const index = column.cards.findIndex((c) => c.id === cardId);
    if (index >= 0) return { column, index };
  }
  return null;
}

/**
 * Plans a move: the `job.move` args, the columns as they will look, and
 * the card's new place. Null when the move is not allowed or changes
 * nothing.
 * @param {Column[]} columns
 * @param {string} cardId
 * @param {Target} target
 */
export function planMove(columns, cardId, target) {
  const from = locate(columns, cardId);
  const to = columns.find((c) => c.id === target.column);
  if (!from || !to || !MOVABLE.includes(to.id)) return null;
  if (!cardId.startsWith("job:")) return null;
  const same = from.column.id === to.id;
  if (same && from.index === target.index) return null;
  const moved = { ...from.column.cards[from.index], status: to.id };
  const next = columns.map((c) => ({
    ...c,
    cards: c.cards.filter((card) => card.id !== cardId),
  }));
  const list = /** @type {Column} */ (next.find((c) => c.id === to.id)).cards;
  const index = Math.max(0, Math.min(target.index, list.length));
  /** @type {Record<string, string>} */
  const args = { id: slug(cardId) };
  if (!same) args.status = to.id;
  if (index < list.length) args.before = slug(list[index].id);
  else if (index > 0) args.after = slug(list[index - 1].id);
  list.splice(index, 0, moved);
  return {
    args,
    columns: next,
    column: to.title,
    position: index + 1,
    total: list.length,
  };
}

/**
 * The target of a step: `up`, `down`, `top`, `bottom` within the column,
 * `prev` or `next` to the nearest movable column on that side (its end).
 * @param {Column[]} columns
 * @param {string} cardId
 * @param {string} step
 * @param {(column: Column) => boolean} [accepts] Whether a column takes the
 *   card; the steps `prev` and `next` skip the ones that do not.
 * @returns {Target | null}
 */
export function stepTarget(columns, cardId, step, accepts) {
  const from = locate(columns, cardId);
  if (!from) return null;
  const last = from.column.cards.length - 1;
  const within = /** @type {Record<string, number>} */ ({
    up: from.index - 1,
    down: from.index + 1,
    top: 0,
    bottom: last,
  });
  if (step in within) {
    const index = within[step];
    if (index < 0 || index > last || index === from.index) return null;
    return { column: from.column.id, index };
  }
  const at = columns.indexOf(from.column);
  const side = step === "next" ? 1 : step === "prev" ? -1 : 0;
  if (side === 0) return null;
  for (let i = at + side; i >= 0 && i < columns.length; i += side) {
    if (
      MOVABLE.includes(stepStatus(columns[i]) ?? "") &&
      (!accepts || accepts(columns[i]))
    ) {
      return { column: columns[i].id, index: columns[i].cards.length };
    }
  }
  return null;
}

/**
 * The Move menu's moves for a card.
 * @param {Column[]} columns
 * @param {string} cardId
 * @returns {{ label: string, target: Target }[]}
 */
export function menuMoves(columns, cardId) {
  const from = locate(columns, cardId);
  if (!from) return [];
  /** @type {{ label: string, target: Target }[]} */
  const out = [];
  for (const c of columns) {
    if (c === from.column || !MOVABLE.includes(c.id)) continue;
    out.push({
      label: `Move to ${c.title}`,
      target: { column: c.id, index: c.cards.length },
    });
  }
  for (const [label, step] of [
    ["Move to top", "top"],
    ["Move up", "up"],
    ["Move down", "down"],
    ["Move to bottom", "bottom"],
  ]) {
    const target = stepTarget(columns, cardId, step);
    if (target) out.push({ label, target });
  }
  return out;
}
