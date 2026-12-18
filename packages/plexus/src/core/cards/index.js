import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compileCustomSchema, validate } from "../schemas/index.js";

/**
 * Card models (`spec/ux/board.md` section 2; registry `$defs/CardModel`) and
 * board column placement (`board.md` sections 1.2 and 1.3). Pure functions:
 * callers pass the job documents and API views; nothing is read or written.
 *
 * @typedef {{system: string, kind: string, id: string, role: string}} Ref
 *
 * @typedef {object} CardModel
 * @property {string} kind
 * @property {string} id
 * @property {string} title
 * @property {string} tile
 * @property {string | null} status
 * @property {"completed" | "cancelled" | "dismissed" | null} outcome
 * @property {string | null} waiting_on
 * @property {string[]} labels
 * @property {Ref[]} refs
 * @property {boolean} pending
 * @property {string | null} attention
 * @property {string | null} rank
 * @property {string | null} rev
 * @property {Record<string, unknown>} ext
 * @property {string} updated
 * @property {string} [status_line] A job's `Status:` line of its Summary.
 * @property {string} [next_line] A job's `Next:` line of its Summary.
 * @property {string} [project] The id of the job's project, when it has one.
 *
 * @typedef {object} JobInput
 * @property {string} id Job id.
 * @property {import("../store/documents/parse.js").ParsedDocument} document Parsed `job.md`.
 * @property {string} updated Timestamp of the job's last change.
 * @property {string | null} [rev] The job's document revision.
 * @property {number} [pending] Unresolved request messages linked to the job.
 *
 * @typedef {object} ActionView Registry `$defs/Action` (fields used here).
 * @property {string} id
 * @property {string | null} job
 * @property {string} integration
 * @property {string} action
 * @property {string} summary
 * @property {string} state
 * @property {string | null} awaiting
 * @property {string} created
 * @property {string} updated
 *
 * @typedef {object} InboxItemView Registry `$defs/InboxItem`.
 * @property {string} id
 * @property {string} source
 * @property {string} [key]
 * @property {string | null} [kind]
 * @property {string | null} [url]
 * @property {string | null} [body]
 * @property {string | null} [job]
 * @property {string} [received]
 * @property {{at: string, text: string}[]} [events]
 * @property {string} title
 * @property {string | null} summary
 * @property {string} status
 * @property {Ref[]} refs
 * @property {string} updated
 *
 * @typedef {object} ReminderView Registry `$defs/Reminder`.
 * @property {string} id
 * @property {string} at
 * @property {string} text
 * @property {string | null} job
 * @property {string | null} done_at
 *
 * @typedef {object} ColumnMatch `board-config.schema.json` match.
 * @property {string[]} [status]
 * @property {string[]} [type]
 * @property {string[]} [labels_any]
 * @property {string[]} [labels_all]
 * @property {string[]} [ref_system]
 * @property {string[]} [ref_kind]
 *
 * @typedef {{id: string, title: string, match: ColumnMatch}} WorkColumn
 *
 * @typedef {{id: string, title: string, kind: "status" | "work", cards: CardModel[]}} BoardColumn
 *
 * @typedef {{id: string, title: string, match: ColumnMatch}} SectionConfig
 * @typedef {{id: string, title: string, collapsed?: boolean, sections: SectionConfig[]}} RowConfig
 * @typedef {{id: string, title: string, match: ColumnMatch, cards: CardModel[]}} BoardSection
 * @typedef {{id: string, title: string, collapsed: boolean, sections: BoardSection[]}} BoardRow
 */

/**
 * Derived display strings the spec does not define word for word. They are
 * provisional choices under spec change request SCR-033; change them here.
 */
export const CARD_TEXT = {
  /** @param {string} summary */
  approve: (summary) => `Approve: ${summary}`,
  /** @param {ActionView} action */
  actionTile: (action) => `${action.integration} ${action.action}`,
  /** @param {ReminderView} reminder */
  reminderTile: (reminder) => reminder.at,
};

/** Status columns in board order, with their fixed titles (board.md 1.2). */
export const STATUS_COLUMNS = Object.freeze([
  { id: "todo", title: "To do" },
  { id: "active", title: "Active" },
  { id: "waiting", title: "Waiting" },
  { id: "parked", title: "Parked" },
  { id: "done", title: "Done" },
]);

/** @param {unknown} refs @returns {Ref[]} */
function copyRefs(refs) {
  if (!Array.isArray(refs)) return [];
  return refs.map((r) => ({
    system: r.system,
    kind: r.kind,
    id: r.id,
    role: r.role,
  }));
}

/** @param {string | undefined} body */
function firstLine(body) {
  if (!body) return "";
  return body.split("\n", 1)[0].trim();
}

/** @param {ActionView} action */
function needsApproval(action) {
  return action.state === "submitted" && action.awaiting === "user";
}

/** The lines of a Summary the tile shows (`Status: ...`, `Next: ...`). */
export const SUMMARY_LINES = Object.freeze(["Status", "Next"]);
const MAX_LINE = 200;

/**
 * The optional `Status:` and `Next:` lines of a Summary body, one line each.
 * @param {string | undefined} body
 * @returns {{ Status?: string, Next?: string }}
 */
export function summaryLines(body) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const line of (body ?? "").split("\n")) {
    const m = /^(?:[-*]\s+)?(Status|Next):[ \t]*(\S.*)$/.exec(line.trim());
    if (m && !(m[1] in out)) out[m[1]] = m[2].trim().slice(0, MAX_LINE);
  }
  return out;
}

/**
 * A Summary body with its `Status:` or `Next:` line set; an empty `text`
 * removes the line. The rest of the Summary is kept.
 * @param {string} body
 * @param {"Status" | "Next"} name
 * @param {string} text One line.
 * @returns {string}
 */
export function withSummaryLine(body, name, text) {
  const mine = new RegExp(`^(?:[-*]\\s+)?${name}:`);
  const lines = body.split("\n");
  const at = lines.findIndex((l) => mine.test(l.trim()));
  const kept = lines.filter((l, i) => i === at || !mine.test(l.trim()));
  const line = text.trim() === "" ? null : `${name}: ${text.trim()}`;
  if (at !== -1) {
    const index = kept.indexOf(lines[at]);
    if (line === null) kept.splice(index, 1);
    else kept[index] = line;
  } else if (line !== null) {
    while (kept.length > 0 && kept.at(-1)?.trim() === "") kept.pop();
    kept.push(line);
  }
  return kept.join("\n").trim();
}

/**
 * Builds the card model of a job.
 * @param {JobInput} job
 * @param {{actions?: ActionView[]}} [context] Actions to derive `attention`.
 * @returns {CardModel}
 */
export function buildJobCard(job, context = {}) {
  const fm = /** @type {Record<string, any>} */ (
    job.document.frontMatter ?? {}
  );
  const card = job.document.sections.find((s) => s.name === "Card");
  const lines = summaryLines(
    job.document.sections.find((s) => s.name === "Summary")?.body,
  );
  const approvals = (context.actions ?? [])
    .filter((a) => a.job === job.id && needsApproval(a))
    .sort((a, b) =>
      a.created === b.created
        ? a.id < b.id
          ? -1
          : 1
        : a.created < b.created
          ? -1
          : 1,
    );
  return {
    kind: `job:${fm.type}`,
    id: `job:${job.id}`,
    title: fm.title,
    tile: firstLine(card?.body),
    status: fm.status,
    outcome: fm.status === "done" ? (fm.outcome ?? null) : null,
    waiting_on: fm.status === "waiting" ? (fm.waiting_on ?? null) : null,
    labels: [...(fm.labels ?? [])],
    refs: copyRefs(fm.refs),
    pending: (job.pending ?? 0) > 0,
    attention: approvals.length
      ? CARD_TEXT.approve(approvals[0].summary)
      : null,
    rank: fm.rank ?? null,
    rev: job.rev ?? null,
    ext: structuredClone(fm.ext ?? {}),
    updated: job.updated,
    ...(fm.project ? { project: fm.project } : {}),
    ...(lines.Status ? { status_line: lines.Status } : {}),
    ...(lines.Next ? { next_line: lines.Next } : {}),
  };
}

/**
 * Builds the card model of an inbox item.
 * @param {InboxItemView} item
 * @returns {CardModel}
 */
export function buildInboxCard(item) {
  return {
    kind: `inbox:${item.source}`,
    id: `inbox:${item.id}`,
    title: item.title,
    tile: item.summary ?? "",
    status: item.status,
    outcome: null,
    waiting_on: null,
    labels: [],
    refs: copyRefs(item.refs),
    pending: false,
    attention: null,
    rank: null,
    rev: null,
    ext: {},
    updated: item.updated,
  };
}

/**
 * Builds the card model of an outward action.
 * @param {ActionView} action
 * @returns {CardModel}
 */
export function buildActionCard(action) {
  return {
    kind: `action:${action.integration}`,
    id: `action:${action.id}`,
    title: action.summary,
    tile: CARD_TEXT.actionTile(action),
    status: action.state,
    outcome: null,
    waiting_on: null,
    labels: [],
    refs: [],
    pending: false,
    attention: needsApproval(action) ? CARD_TEXT.approve(action.summary) : null,
    rank: null,
    rev: null,
    ext: {},
    updated: action.updated,
  };
}

/**
 * Builds the card model of a reminder.
 * @param {ReminderView} reminder
 * @returns {CardModel}
 */
export function buildReminderCard(reminder) {
  return {
    kind: "reminder",
    id: `reminder:${reminder.id}`,
    title: reminder.text,
    tile: CARD_TEXT.reminderTile(reminder),
    status: null,
    outcome: null,
    waiting_on: null,
    labels: [],
    refs: [],
    pending: false,
    attention: null,
    rank: null,
    rev: null,
    ext: {},
    updated: reminder.at,
  };
}

/** @param {string} kind */
function jobType(kind) {
  return kind.startsWith("job:") ? kind.slice(4) : null;
}

/**
 * True when every criterion of `match` holds for the card (board.md 1.3).
 * An absent criterion matches every card.
 * @param {CardModel} card
 * @param {ColumnMatch} match
 */
export function matchesColumn(card, match) {
  if (
    match.status &&
    !match.status.includes(/** @type {string} */ (card.status))
  )
    return false;
  if (match.type) {
    const type = jobType(card.kind);
    if (type === null || !match.type.includes(type)) return false;
  }
  if (
    match.labels_any &&
    !match.labels_any.some((l) => card.labels.includes(l))
  )
    return false;
  if (
    match.labels_all &&
    !match.labels_all.every((l) => card.labels.includes(l))
  )
    return false;
  if (
    match.ref_system &&
    !card.refs.some((r) => match.ref_system?.includes(r.system))
  )
    return false;
  if (
    match.ref_kind &&
    !card.refs.some((r) => match.ref_kind?.includes(r.kind))
  )
    return false;
  return true;
}

/**
 * Board order: rank ascending, compared byte by byte; ties by card id
 * (data README 5.3). A null rank sorts after every rank.
 * @param {CardModel} a
 * @param {CardModel} b
 */
export function compareCards(a, b) {
  if (a.rank !== b.rank) {
    if (a.rank === null) return 1;
    if (b.rank === null) return -1;
    return a.rank < b.rank ? -1 : 1;
  }
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/**
 * Places job cards in columns: work columns in config order, then the status
 * columns. Each card goes in the first work column it matches, else in its
 * status column. Cards in each column are in rank order.
 * @param {CardModel[]} cards Job cards (archived jobs already left out).
 * @param {WorkColumn[]} [workColumns] Settings key `board.columns`.
 * @returns {BoardColumn[]}
 */
export function buildColumns(cards, workColumns = []) {
  /** @type {BoardColumn[]} */
  const work = workColumns.map((c) => ({
    id: c.id,
    title: c.title,
    kind: "work",
    cards: [],
  }));
  /** @type {BoardColumn[]} */
  const status = STATUS_COLUMNS.map((c) => ({
    id: c.id,
    title: c.title,
    kind: "status",
    cards: [],
  }));
  for (const card of cards) {
    const i = workColumns.findIndex((c) => matchesColumn(card, c.match ?? {}));
    const target = i >= 0 ? work[i] : status.find((c) => c.id === card.status);
    if (!target) throw new RangeError(`Card ${card.id} has no column`);
    target.cards.push(card);
  }
  const columns = [...work, ...status];
  for (const c of columns) c.cards.sort(compareCards);
  return columns;
}

/**
 * The rows of the board when the setting `board.rows` is absent: Incoming
 * (triaged jobs by type), In progress, To do with Pending, and a collapsed
 * Done / Parked. A job goes in the first section, in row order, that matches
 * it, so the To do section holds the todo jobs Incoming did not claim.
 * @type {readonly RowConfig[]}
 */
export const DEFAULT_ROWS = Object.freeze([
  {
    id: "incoming",
    title: "Incoming",
    sections: [
      { id: "fyi", title: "FYI", match: { status: ["todo"], type: ["fyi"] } },
      {
        id: "alerts",
        title: "Alerts",
        match: { status: ["todo"], type: ["alert"] },
      },
      {
        id: "reviews",
        title: "Reviews",
        match: { status: ["todo"], type: ["review"] },
      },
    ],
  },
  {
    id: "progress",
    title: "In progress",
    sections: [
      {
        id: "tickets",
        title: "Tickets",
        match: { status: ["active"], type: ["ticket"] },
      },
      { id: "tasks", title: "Tasks", match: { status: ["active"] } },
    ],
  },
  {
    id: "todo",
    title: "To do",
    sections: [
      { id: "todo", title: "To do", match: { status: ["todo"] } },
      { id: "pending", title: "Pending", match: { status: ["waiting"] } },
    ],
  },
  {
    id: "done",
    title: "Done / Parked",
    collapsed: true,
    sections: [
      { id: "done", title: "Done", match: { status: ["done"] } },
      { id: "parked", title: "Parked", match: { status: ["parked"] } },
    ],
  },
]);

/** Id of the section that takes a job no configured section matches. */
export const UNPLACED_SECTION = "unplaced";

/**
 * Places job cards in the rows of the board (`board.rows`): each card goes
 * in the first section, in row and section order, whose `match` holds for
 * it; a section id used twice keeps its first. A card no section matches
 * goes in an `unplaced` section added to the last row, so no job is hidden.
 * Cards in each section are in rank order.
 * @param {CardModel[]} cards Job cards (archived jobs already left out).
 * @param {readonly RowConfig[]} [rows] Settings key `board.rows`; the
 *   default rows when absent or empty.
 * @returns {BoardRow[]}
 */
export function buildRows(cards, rows) {
  if (!rows?.length) rows = DEFAULT_ROWS;
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {BoardRow[]} */
  const out = rows.map((row) => ({
    id: row.id,
    title: row.title,
    collapsed: row.collapsed === true,
    sections: row.sections
      .filter((s) => !seen.has(s.id) && seen.add(s.id))
      .map((s) => ({
        id: s.id,
        title: s.title,
        match: s.match ?? {},
        cards: [],
      })),
  }));
  const all = out.flatMap((row) => row.sections);
  /** @type {CardModel[]} */
  const unplaced = [];
  for (const card of cards) {
    const target = all.find((s) => matchesColumn(card, s.match));
    if (target) target.cards.push(card);
    else unplaced.push(card);
  }
  if (unplaced.length > 0 && out.length > 0) {
    out[out.length - 1].sections.push({
      id: UNPLACED_SECTION,
      title: "Other",
      match: {},
      cards: unplaced,
    });
  }
  for (const s of out.flatMap((row) => row.sections))
    s.cards.sort(compareCards);
  return out;
}

const REGISTRY_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "registry",
  "registry.json",
);

/** @type {((value: unknown) => import("../schemas/index.js").ValidationResult) | null} */
let apiValidator = null;

/**
 * Validates a card model against the UX schema and the registry `CardModel`.
 * @param {unknown} card
 * @returns {import("../schemas/index.js").ValidationResult}
 */
export function validateCardModel(card) {
  if (!apiValidator) {
    const registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, "utf8"));
    apiValidator = compileCustomSchema({
      $defs: registry.$defs,
      $ref: "#/$defs/CardModel",
    });
  }
  const ux = validate("card-model", card);
  const api = apiValidator(card);
  return { ok: ux.ok && api.ok, errors: [...ux.errors, ...api.errors] };
}
