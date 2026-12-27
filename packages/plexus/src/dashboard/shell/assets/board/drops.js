// Drops and the Move menu of the full board (ux/board.md section 1.4): what
// a tile dropped on a column does, as `job.move` args, a prompt, or the
// Accept form, and the reason a column refuses it. Pure; `board.js` runs it.

import { stepTarget } from "../moves.js";
import { ATTENTION_ROW, endOutcome, groupColumns } from "./model.js";

/**
 * @typedef {{ id: string, title: string, status: string | null, outcome?: string | null, kind?: string, project?: string, labels?: string[], refs?: { system: string, kind: string }[] }} Card
 * @typedef {{ id: string, title: string, row?: string, kind?: string, project?: string, match?: Record<string, string[]>, cards: Card[] }} Column
 * @typedef {{ id: string, title?: string, match?: Record<string, string[]> }} WorkColumn
 *   A work column of the `board.columns` config.
 * @typedef {import("../moves.js").Target} Target
 * @typedef {{ refused: string }} Refused
 * @typedef {{ accept: { item: string, status: string, labels: string[], type?: string, project?: string } }} Accept
 * @typedef {{ dismiss: string }} Dismiss The inbox item to dismiss.
 * @typedef {{ args: Record<string, any>, prompt: "waiting" | "done" | null,
 *   project: { set: string } | { clear: true } | null,
 *   columns: Column[], column: string, position: number, total: number }} Move
 *   `project` is a `job.setFields` change made with the `job.move` (board.md 1.4).
 */

export const RULE_TEXT =
  "This column is filled by a rule; edit the card to match it";
export const INBOX_TEXT = "Only new items and due reminders show in the Inbox";
const ATTENTION_TEXT = "The For your attention row shows what waits for you";
const NOT_MATCHED = "The card does not match this column's rule";
const UNPLACED_TEXT =
  "These jobs match no section; edit the card or the board rows";
const ACCEPT_FIRST = "Accept the item into To do, Active or Parked first";
const NOT_A_JOB = "This is not a job yet: accept it, or drop it on Dismissed";
const NOT_MOVABLE = "This card does not move";
const REVIEW_TEXT = "A review stays in Reviews; it cannot be in a project";
const PROJECT_TEXT = "A project cannot be in a project";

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
 * The type a drop on a section gives the job, or null for no change. A
 * section that selects by type gives its first type (none when the job has
 * one of them). A section with no type rule makes a job of a type that other
 * sections select by `task`, when it takes active jobs (Tasks) or when the
 * job would be placed back in a typed section; Pending, Parked and Done keep
 * the type.
 * @param {Card} card
 * @param {string} type
 * @param {Column} to
 * @param {Record<string, string[]>} match
 * @param {Column[]} columns
 * @returns {string | null}
 */
function typeFor(card, type, to, match, columns) {
  if (match.type) return match.type.includes(type) ? null : match.type[0];
  const typed = columns.filter(
    (c) => c.id !== to.id && c.kind === "section" && c.match?.type,
  );
  if (!typed.some((c) => c.match?.type?.includes(type))) return null;
  const status =
    match.status && !match.status.includes(String(card.status ?? "todo"))
      ? match.status[0]
      : String(card.status ?? "todo");
  const reclaimed = typed.some(
    (c) =>
      c.match?.type?.includes(type) &&
      (!c.match.status || c.match.status.includes(status)) &&
      columns.indexOf(c) < columns.indexOf(to),
  );
  return match.status?.includes("active") || reclaimed ? "task" : null;
}

/**
 * The status a job takes in a column, or a refusal.
 * @param {Card} card
 * @param {Column} to
 * @param {WorkColumn[]} work
 * @param {Column[]} columns
 * @returns {{ status: string, label: string | null, type?: string } | Refused}
 */
function landing(card, to, work, columns) {
  if (to.id === "inbox") return { refused: INBOX_TEXT };
  if (to.kind === "attention") return { refused: ATTENTION_TEXT };
  if (to.id === "unplaced") return { refused: UNPLACED_TEXT };
  if (to.kind === "section") {
    const match = to.match ?? {};
    const type = String(card.kind ?? "").replace(/^job:/, "");
    if (to.project && type === "review") return { refused: REVIEW_TEXT };
    if (to.project && type === "project") return { refused: PROJECT_TEXT };
    const newType = to.project ? null : typeFor(card, type, to, match, columns);
    if (!meetsOthers({ ...card, kind: `job:${newType ?? type}` }, match)) {
      return { refused: NOT_MATCHED };
    }
    const status = String(card.status ?? "todo");
    return {
      status:
        match.status && !match.status.includes(status)
          ? match.status[0]
          : status,
      label: columnLabel(match),
      ...(newType ? { type: newType } : {}),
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
 * @returns {Move | Accept | Dismiss | Refused | null}
 */
export function planDrop(columns, work, cardId, target) {
  const from = locate(columns, cardId);
  const to = columns.find((c) => c.id === target.column);
  if (!from || !to) return null;
  const { card } = from;
  if (cardId.startsWith("inbox:")) {
    if (to.id === from.column.id) return null;
    const outcome = endOutcome(to.id);
    if (outcome === "dismissed") {
      return { dismiss: cardId.slice("inbox:".length) };
    }
    if (outcome) return { refused: NOT_A_JOB };
    const land = landing(
      {
        ...card,
        status: "todo",
        kind: `job:${matchOf(to, work)?.type?.[0] ?? "task"}`,
      },
      to,
      work,
      columns,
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
        ...(to.project ? { project: to.project } : {}),
      },
    };
  }
  if (!cardId.startsWith("job:")) return { refused: NOT_MOVABLE };
  const same = from.column.id === to.id;
  const end = to.id.startsWith("end:");
  if (same && (end || from.index === target.index)) return null;
  const land = landing(card, to, work, columns);
  if ("refused" in land) return land;

  const labels = card.labels ?? [];
  const fromMatch = matchOf(from.column, work);
  const fromLabel = ["work", "section"].includes(from.column.kind ?? "")
    ? columnLabel(fromMatch)
    : null;
  /** @type {Record<string, any>} */
  const args = { id: slug(cardId) };
  if (land.status !== card.status) args.status = land.status;
  const outcome = endOutcome(to.id);
  if (outcome) {
    args.status = "done";
    args.outcome = outcome;
  }
  if (land.type && !same) args.type = land.type;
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
  /** @type {Move["project"]} */
  const project = to.project
    ? card.project === to.project
      ? null
      : { set: to.project }
    : from.column.project
      ? { clear: /** @type {const} */ (true) }
      : null;
  const prompt =
    args.status === "waiting"
      ? "waiting"
      : args.status === "done" && !outcome
        ? "done"
        : null;

  const next = columns.map((c) => ({
    ...c,
    cards: c.cards.filter((x) => x.id !== cardId),
  }));
  const list = /** @type {Column} */ (next.find((c) => c.id === to.id)).cards;
  const index = Math.max(0, Math.min(target.index, list.length));
  if (prompt !== "done" && !end) {
    const after = list.slice(index).find((c) => c.status === land.status);
    const before = list
      .slice(0, index)
      .reverse()
      .find((c) => c.status === land.status);
    if (after) args.before = slug(after.id);
    else if (before) args.after = slug(before.id);
  }
  if (Object.keys(args).length === 1 && !project) return null;
  const { project: _from, ...bare } = card;
  list.splice(index, 0, {
    ...(project && "clear" in project ? bare : card),
    status: land.status,
    outcome,
    labels: nextLabels,
    ...(project && "set" in project ? { project: project.set } : {}),
    ...(args.type ? { kind: `job:${args.type}` } : {}),
  });
  return {
    args,
    prompt,
    project,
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
 * What a drop on a column will do beyond moving, for its tooltip, or null.
 * @param {Column[]} columns
 * @param {WorkColumn[]} work
 * @param {string} cardId
 * @param {string} columnId
 */
export function dropHint(columns, work, cardId, columnId) {
  const to = columns.find((c) => c.id === columnId);
  if (!to || !cardId.startsWith("job:")) return null;
  const plan = planDrop(columns, work, cardId, {
    column: columnId,
    index: to.cards.length,
  });
  const type = plan && "args" in plan ? plan.args.type : null;
  return type ? `Drop to make this ${article(type)} ${type}` : null;
}

/** @param {string} word */
const article = (word) => (/^[aeiou]/i.test(word) ? "an" : "a");

/**
 * The places of the card menu: the rows of the board with the sections that
 * take the job, the section it is in marked by a null target, and the steps
 * within that section.
 * @param {Column[]} columns
 * @param {WorkColumn[]} work
 * @param {string} cardId
 * @returns {{ rows: { title: string, items: { label: string, target: Target | null }[] }[],
 *   order: { label: string, target: Target }[] }}
 */
export function boardMenu(columns, work, cardId) {
  const from = locate(columns, cardId);
  if (!from || !cardId.startsWith("job:")) return { rows: [], order: [] };
  const rows = groupColumns(columns)
    .filter((row) => row.id !== ATTENTION_ROW)
    .map((row) => ({
      title: row.title,
      items: row.columns.flatMap((/** @type {Column} */ c) => {
        if (c.id === from.column.id) return [{ label: c.title, target: null }];
        const target = { column: c.id, index: c.cards.length };
        const plan = planDrop(columns, work, cardId, target);
        return plan && !("refused" in plan) ? [{ label: c.title, target }] : [];
      }),
    }))
    .filter((row) => row.items.some((i) => i.target));
  /** @type {{ label: string, target: Target }[]} */
  const order = [];
  if (from.column.id.startsWith("end:")) return { rows, order };
  for (const [label, step] of [
    ["To the top", "top"],
    ["Up", "up"],
    ["Down", "down"],
    ["To the bottom", "bottom"],
  ]) {
    const target = stepTarget(columns, cardId, step);
    if (target) order.push({ label, target });
  }
  return { rows, order };
}

/**
 * The `job.move` args that undo a move, and the project to set back.
 * @param {Column[]} before The columns before the move.
 * @param {Move} plan
 * @param {Card & { waiting_on?: string | null }} card As it was.
 * @returns {{ args: Record<string, any>, project: string | null | undefined }}
 */
export function undoMove(before, plan, card) {
  const { args: done } = plan;
  /** @type {Record<string, any>} */
  const args = { id: done.id };
  if (done.status) {
    args.status = card.status;
    if (card.status === "waiting") args.waiting_on = card.waiting_on;
    if (card.status === "done") args.outcome = card.outcome ?? "completed";
  }
  if (done.type) args.type = String(card.kind).replace(/^job:/, "");
  if (done.add_labels) args.remove_labels = done.add_labels;
  if (done.remove_labels) args.add_labels = done.remove_labels;
  const from = locate(before, card.id);
  if (from && !from.column.id.startsWith("end:")) {
    // Next to a neighbour that has not moved since.
    const alike = from.column.cards.filter(
      (c) => c.id !== card.id && c.status === card.status,
    );
    const next = from.column.cards
      .slice(from.index + 1)
      .find((c) => alike.includes(c));
    const prev = alike[alike.length - 1];
    if (next) args.before = slug(next.id);
    else if (prev) args.after = slug(prev.id);
  }
  return { args, project: plan.project ? (card.project ?? null) : undefined };
}
