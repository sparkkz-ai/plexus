// Drops and the Move menu of the full board (ux/board.md section 1.4): what
// a tile dropped on a column does, as `job.move` args, a prompt, or the
// Accept form, and the reason a column refuses it. Pure; `board.js` runs it.

import { stepTarget } from "../moves.js";

/**
 * @typedef {{ id: string, title: string, status: string | null, kind?: string, labels?: string[], refs?: { system: string, kind: string }[] }} Card
 * @typedef {{ id: string, title: string, kind?: string, match?: Record<string, string[]>, cards: Card[] }} Column
 * @typedef {{ id: string, title?: string, match?: Record<string, string[]> }} WorkColumn
 *   A work column of the `board.columns` config.
 * @typedef {import("../moves.js").Target} Target
 * @typedef {{ refused: string }} Refused
 * @typedef {{ accept: { item: string, status: string, labels: string[], type?: string } }} Accept
 * @typedef {{ args: Record<string, any>, prompt: "waiting" | "done" | null,
 *   columns: Column[], column: string, position: number, total: number }} Move
 */

export const RULE_TEXT =
  "This column is filled by a rule; edit the card to match it";
export const INBOX_TEXT = "Only new items and due reminders show in the Inbox";
const OUTBOX_TEXT = "The Outbox row shows actions waiting for you";
const NOT_MATCHED = "The card does not match this column's rule";
const UNPLACED_TEXT =
  "These jobs match no section; edit the card or the board rows";
const ACCEPT_FIRST = "Accept the item into To do, Active or Parked first";
const NOT_MOVABLE = "This card does not move";

/** @param {string} cardId */
const slug = (cardId) => cardId.replace(/^job:/, "");

/**
 * The label of a label column: its one label criterion with one label.
 * @param {Record<string, string[]> | undefined} match
 * @returns {string | null}
 */
export function columnLabel(match) {
  if (!match) return null;
  const keys = ["labels_all", "labels_any"].filter((k) => k in match);
  if (keys.length !== 1) return null;
  const labels = match[keys[0]];
  return Array.isArray(labels) && labels.length === 1 ? labels[0] : null;
}

/**
 * Whether a card meets the criteria of a match other than status and labels.
 * @param {Card} card
 * @param {Record<string, string[]>} match
 */
function meetsOthers(card, match) {
  const type = String(card.kind ?? "").replace(/^job:/, "");
  const refs = card.refs ?? [];
  if (match.type && !match.type.includes(type)) return false;
  if (
    match.ref_system &&
    !refs.some((r) => match.ref_system.includes(r.system))
  )
    return false;
  if (match.ref_kind && !refs.some((r) => match.ref_kind.includes(r.kind)))
    return false;
  return true;
}

/**
 * @param {Column[]} columns
 * @param {string} cardId
 */
function locate(columns, cardId) {
  for (const column of columns) {
    const index = column.cards.findIndex((c) => c.id === cardId);
    if (index >= 0) return { column, index, card: column.cards[index] };
  }
  return null;
}

/**
 * The rule of a column: a section carries its `match`; a work column of
 * `board.columns` is looked up.
 * @param {Column} column
 * @param {WorkColumn[]} work
 */
function matchOf(column, work) {
  return column.match ?? work.find((w) => w.id === column.id)?.match;
}

/**
 * The status a job takes in a column, or a refusal.
 * @param {Card} card
 * @param {Column} to
 * @param {WorkColumn[]} work
 * @returns {{ status: string, label: string | null } | Refused}
 */
function landing(card, to, work) {
  if (to.id === "inbox") return { refused: INBOX_TEXT };
  if (to.id === "outbox") return { refused: OUTBOX_TEXT };
  if (to.id === "unplaced") return { refused: UNPLACED_TEXT };
  if (to.kind === "section") {
    const match = to.match ?? {};
    const type = String(card.kind ?? "").replace(/^job:/, "");
    if (match.type && !match.type.includes(type)) {
      return {
        refused: `${to.title} only takes ${match.type.join(" or ")} jobs`,
      };
    }
    if (!meetsOthers(card, match)) return { refused: NOT_MATCHED };
    const status = String(card.status ?? "todo");
    return {
      status:
        match.status && !match.status.includes(status)
          ? match.status[0]
          : status,
      label: columnLabel(match),
    };
  }
  if (to.kind !== "work") return { status: to.id, label: null };
  const match = work.find((w) => w.id === to.id)?.match;
  const label = columnLabel(match);
  if (!match || !label) return { refused: RULE_TEXT };
  if (!meetsOthers(card, match)) return { refused: NOT_MATCHED };
  const status = String(card.status ?? "todo");
  return {
    status:
      match.status && !match.status.includes(status) ? match.status[0] : status,
    label,
  };
}

/**
 * Plans a drop of a card on a column at an index (counted without the
 * card). Null when nothing would change.
 * @param {Column[]} columns
 * @param {WorkColumn[]} work
 * @param {string} cardId
 * @param {Target} target
 * @returns {Move | Accept | Refused | null}
 */
export function planDrop(columns, work, cardId, target) {
  const from = locate(columns, cardId);
  const to = columns.find((c) => c.id === target.column);
  if (!from || !to) return null;
  const { card } = from;
  if (cardId.startsWith("inbox:")) {
    if (to.id === from.column.id) return null;
    const land = landing(
      {
        ...card,
        status: "todo",
        kind: `job:${matchOf(to, work)?.type?.[0] ?? "task"}`,
      },
      to,
      work,
    );
    if ("refused" in land) return land;
    if (!["todo", "active", "parked"].includes(land.status))
      return { refused: ACCEPT_FIRST };
    return {
      accept: {
        item: cardId.slice("inbox:".length),
        status: land.status,
        labels: land.label ? [land.label] : [],
        ...(to.kind === "section" && matchOf(to, work)?.type?.[0]
          ? { type: matchOf(to, work)?.type?.[0] }
          : {}),
      },
    };
  }
  if (!cardId.startsWith("job:")) return { refused: NOT_MOVABLE };
  const same = from.column.id === to.id;
  if (same && from.index === target.index) return null;
  const land = landing(card, to, work);
  if ("refused" in land) return land;

  const labels = card.labels ?? [];
  const fromMatch = matchOf(from.column, work);
  const fromLabel = ["work", "section"].includes(from.column.kind ?? "")
    ? columnLabel(fromMatch)
    : null;
  /** @type {Record<string, any>} */
  const args = { id: slug(cardId) };
  if (land.status !== card.status) args.status = land.status;
  let nextLabels = labels;
  if (!same) {
    if (land.label && !labels.includes(land.label)) {
      args.add_labels = [land.label];
      nextLabels = [...nextLabels, land.label];
    }
    if (fromLabel && fromLabel !== land.label && labels.includes(fromLabel)) {
      args.remove_labels = [fromLabel];
      nextLabels = nextLabels.filter((l) => l !== fromLabel);
    }
  }
  const prompt =
    args.status === "waiting"
      ? "waiting"
      : args.status === "done"
        ? "done"
        : null;

  const next = columns.map((c) => ({
    ...c,
    cards: c.cards.filter((x) => x.id !== cardId),
  }));
  const list = /** @type {Column} */ (next.find((c) => c.id === to.id)).cards;
  const index = Math.max(0, Math.min(target.index, list.length));
  if (prompt !== "done") {
    const after = list.slice(index).find((c) => c.status === land.status);
    const before = list
      .slice(0, index)
      .reverse()
      .find((c) => c.status === land.status);
    if (after) args.before = slug(after.id);
    else if (before) args.after = slug(before.id);
  }
  if (Object.keys(args).length === 1) return null;
  list.splice(index, 0, { ...card, status: land.status, labels: nextLabels });
  return {
    args,
    prompt,
    columns: next,
    column: to.title,
    position: index + 1,
    total: list.length,
  };
}

/**
 * Why a column refuses a card, or null when it takes it.
 * @param {Column[]} columns
 * @param {WorkColumn[]} work
 * @param {string} cardId
 * @param {string} columnId
 */
export function dropReason(columns, work, cardId, columnId) {
  const from = locate(columns, cardId);
  if (from?.column.id === columnId) {
    return cardId.startsWith("job:") ? null : NOT_MOVABLE;
  }
  const to = columns.find((c) => c.id === columnId);
  const plan = to
    ? planDrop(columns, work, cardId, {
        column: columnId,
        index: to.cards.length,
      })
    : null;
  return plan && "refused" in plan ? plan.refused : null;
}

/**
 * The Move menu's moves for a job: each column that takes it, then the
 * steps within its column.
 * @param {Column[]} columns
 * @param {WorkColumn[]} work
 * @param {string} cardId
 * @returns {{ label: string, target: Target, group: "column" | "order" }[]}
 */
export function boardMenu(columns, work, cardId) {
  const from = locate(columns, cardId);
  if (!from || !cardId.startsWith("job:")) return [];
  /** @type {{ label: string, target: Target, group: "column" | "order" }[]} */
  const out = [];
  for (const c of columns) {
    if (c === from.column) continue;
    const target = { column: c.id, index: c.cards.length };
    const plan = planDrop(columns, work, cardId, target);
    if (plan && !("refused" in plan))
      out.push({ label: `Move to ${c.title}`, target, group: "column" });
  }
  for (const [label, step] of [
    ["Move to top", "top"],
    ["Move up", "up"],
    ["Move down", "down"],
    ["Move to bottom", "bottom"],
  ]) {
    const target = stepTarget(columns, cardId, step);
    if (target) out.push({ label, target, group: "order" });
  }
  return out;
}
