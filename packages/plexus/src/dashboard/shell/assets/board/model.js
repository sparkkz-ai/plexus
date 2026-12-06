// Pure helpers for the board (ux/board.md sections 1 and 2): job ids from
// titles, the filters and the hash, the filters the page applies itself,
// the inbox and outbox columns' cards, and label changes.

import { needsYou, targetText } from "../outbox.js";

/**
 * @typedef {{ q: string, label: string, type: string, needs: boolean, pending: boolean }} Filters
 * @typedef {Record<string, any>} Card A card model.
 * @typedef {{ id: string, title: string, kind?: string, cards: Card[] }} Column
 */

const ID_MAX = 40;
const DAY_MS = 86_400_000;
const PROJECT = "project:";

/**
 * The job id the New job form suggests for a title (section 1.7).
 * @param {string} title
 */
export function jobIdFromTitle(title) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, ID_MAX)
    .replace(/-+$/, "");
}

/**
 * The filters of a `#/board` query (section 1.5).
 * @param {Record<string, string>} query
 * @returns {Filters}
 */
export function readFilters(query) {
  return {
    q: query.q ?? "",
    label: query.label ?? "",
    type: query.type ?? "",
    needs: query.needs === "1",
    pending: query.pending === "1",
  };
}

/**
 * The hash that holds these filters.
 * @param {Filters} f
 */
export function filterHash(f) {
  const query = new URLSearchParams();
  if (f.q) query.set("q", f.q);
  if (f.label) query.set("label", f.label);
  if (f.type) query.set("type", f.type);
  if (f.needs) query.set("needs", "1");
  if (f.pending) query.set("pending", "1");
  const text = query.toString().replace(/%3A/gi, ":");
  return text ? `#/board?${text}` : "#/board";
}

/**
 * The `board.show` args for these filters.
 * @param {Filters} f
 */
export function boardArgs(f) {
  /** @type {Record<string, string>} */
  const args = {};
  if (f.q) args.text = f.q;
  if (f.label) args.label = f.label;
  if (f.type) args.type = f.type;
  return args;
}

/**
 * The columns with the filters the page applies: Needs you and Pending on
 * every card, and text, label and type on the inbox, which `board.show`
 * does not return.
 * @template {{ id: string, cards: any[] }} C
 * @param {C[]} columns
 * @param {Filters} f
 * @returns {C[]}
 */
export function shownColumns(columns, f) {
  const text = f.q.toLowerCase();
  /** @param {Card} c */
  const keep = (c) =>
    (!f.needs || c.attention != null) && (!f.pending || c.pending === true);
  /** @param {Card} c */
  const keepInbox = (c) =>
    !f.label &&
    !f.type &&
    (!text ||
      String(c.title).toLowerCase().includes(text) ||
      String(c.tile ?? "")
        .toLowerCase()
        .includes(text));
  return columns.map((col) => ({
    ...col,
    cards: col.cards.filter(
      (c) => keep(c) && (!["inbox", "outbox"].includes(col.id) || keepInbox(c)),
    ),
  }));
}

/** @param {string} updated @returns {Card} */
const baseCard = (updated) => ({
  status: null,
  outcome: null,
  waiting_on: null,
  labels: [],
  refs: [],
  pending: false,
  attention: null,
  rank: null,
  ext: {},
  updated,
});

/**
 * The Inbox column's cards (sections 1.2 and 2): reminders not linked to a
 * job and due within 24 hours, by `at`, then new inbox items, newest first.
 * @param {any[]} items `inbox.list` items with status `new`.
 * @param {any[]} reminders `reminder.list` items not done.
 * @param {number} nowMs
 * @returns {Card[]}
 */
export function inboxCards(items, reminders, nowMs) {
  const due = reminders
    .filter((r) => r.job == null && Date.parse(r.at) <= nowMs + DAY_MS)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map((r) => ({
      ...baseCard(r.at),
      kind: "reminder",
      id: `reminder:${r.id}`,
      title: r.text,
      tile: r.at,
    }));
  const fresh = [...items]
    .sort((a, b) => Date.parse(b.received) - Date.parse(a.received))
    .map((i) => ({
      ...baseCard(i.updated),
      kind: `inbox:${i.source}`,
      id: `inbox:${i.id}`,
      title: i.title,
      tile: i.summary ?? "",
      status: i.status,
      refs: i.refs ?? [],
      url: i.url ?? null,
      key: i.key,
      itemKind: i.kind ?? null,
    }));
  return [...due, ...fresh];
}

/**
 * The Outbox row's cards: the outward actions that wait for the user, and
 * the failed ones, newest first.
 * @param {any[]} items `outbox.list` items.
 * @returns {Card[]}
 */
export function outboxCards(items) {
  return items
    .filter((a) => needsYou(a) || a.state === "failed")
    .sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated))
    .map((a) => ({
      ...baseCard(a.updated),
      kind: `action:${a.integration}`,
      id: `action:${a.id}`,
      title: a.summary,
      tile: [`${a.integration} ${a.action}`, targetText(a)]
        .filter(Boolean)
        .join(" · "),
      attention: a.state === "failed" ? "Failed" : "Needs you",
    }));
}

/**
 * The project name of a label list, without the prefix; null for none.
 * @param {string[]} labels
 */
export function projectOf(labels) {
  const p = labels.find((l) => l.startsWith(PROJECT));
  return p ? p.slice(PROJECT.length) : null;
}

/**
 * Every label on the board, sorted.
 * @param {Column[]} columns
 */
export function boardLabels(columns) {
  /** @type {Set<string>} */
  const set = new Set();
  for (const col of columns) {
    for (const c of col.cards) for (const l of c.labels ?? []) set.add(l);
  }
  return [...set].sort();
}

/**
 * The `job.setFields` label change that adds a label (section 1.6). A
 * second project replaces the first; `replaces` names it so the page can
 * ask first. Null when there is nothing to add.
 * @param {string[]} labels
 * @param {string} label
 */
export function labelChange(labels, label) {
  const add = label.trim();
  if (!add || labels.includes(add)) return null;
  const old = add.startsWith(PROJECT)
    ? labels.filter((l) => l.startsWith(PROJECT))
    : [];
  return {
    add_labels: [add],
    remove_labels: old,
    replaces: old.length > 0 ? projectOf(old) : null,
  };
}

/** Id of the row the page adds for the Outbox. */
export const OUTBOX_ROW = "outbox";

/**
 * The rows of a `board.show` result, or rows made from its status and work
 * columns when it has none (a server without `rows`): Incoming (the work
 * columns), In progress, To do, Done.
 * @param {Record<string, any> | undefined} result
 * @returns {any[]}
 */
function rowsOf(result) {
  if (Array.isArray(result?.rows)) return result.rows;
  /** @type {Column[]} */
  const cols = result?.columns ?? [];
  const status = new Set(["todo", "active", "waiting", "parked", "done"]);
  /** @type {[string, string, (c: Column) => boolean, boolean][]} */
  const groups = [
    ["incoming", "Incoming", (c) => !status.has(c.id), false],
    [
      "progress",
      "In progress",
      (c) => ["active", "waiting"].includes(c.id),
      false,
    ],
    ["todo", "To do", (c) => ["todo", "parked"].includes(c.id), false],
    ["done", "Done", (c) => c.id === "done", true],
  ];
  return groups.map(([id, title, take, collapsed]) => ({
    id,
    title,
    collapsed,
    sections: cols.filter(take),
  }));
}

/**
 * The page's flat list of columns, each tagged with its row: the sections
 * of the rows in order, the Inbox as the "To triage" strip at the top of the
 * first row, and the Outbox as a row of its own before the row `done` (else
 * last). A section's `kind` is `section`.
 * @param {Record<string, any> | undefined} result A `board.show` result.
 * @param {Card[]} inbox Cards of `inboxCards`.
 * @param {Card[]} outbox Cards of `outboxCards`.
 * @returns {(Column & { row: string, rowTitle: string, rowCollapsed: boolean, newJob?: boolean })[]}
 */
export function layoutColumns(result, inbox, outbox) {
  const rows = rowsOf(result).filter((r) => r.sections.length > 0);
  /** @type {any[]} */
  const out = [];
  const outboxAt = rows.findIndex((/** @type {any} */ r) => r.id === "done");
  const outboxColumn = {
    id: "outbox",
    title: "Outbox",
    kind: "outbox",
    row: OUTBOX_ROW,
    rowTitle: "Outbox",
    rowCollapsed: false,
    cards: outbox,
  };
  let newJob = true;
  rows.forEach((/** @type {any} */ row, /** @type {number} */ index) => {
    if (index === (outboxAt >= 0 ? outboxAt : rows.length))
      out.push(outboxColumn);
    if (index === 0) {
      out.push({
        id: "inbox",
        title: "To triage",
        kind: "inbox",
        row: row.id,
        rowTitle: row.title,
        rowCollapsed: row.collapsed === true,
        cards: inbox,
      });
    }
    for (const section of row.sections) {
      const match = section.match ?? {};
      const plainTodo =
        newJob &&
        (section.kind === "status"
          ? section.id === "todo"
          : Array.isArray(match.status) &&
            match.status.includes("todo") &&
            !match.type &&
            !match.labels_any &&
            !match.labels_all);
      if (plainTodo) newJob = false;
      out.push({
        ...section,
        kind: section.kind ?? "section",
        row: row.id,
        rowTitle: row.title,
        rowCollapsed: row.collapsed === true,
        ...(plainTodo ? { newJob: true } : {}),
      });
    }
  });
  if (outboxAt < 0 || rows.length === 0) out.push(outboxColumn);
  return out;
}

/**
 * The rows of the page, in order: each with its columns (sections) and the
 * number of cards in them. A column keeps the order it has in `columns`.
 * @param {(Column & { row?: string, rowTitle?: string, rowCollapsed?: boolean })[]} columns
 * @returns {{ id: string, title: string, collapsed: boolean, columns: any[], cards: number }[]}
 */
export function groupColumns(columns) {
  /** @type {Map<string, { id: string, title: string, collapsed: boolean, columns: any[], cards: number }>} */
  const rows = new Map();
  for (const col of columns) {
    const id = col.row ?? "board";
    let row = rows.get(id);
    if (!row) {
      row = {
        id,
        title: col.rowTitle ?? "Board",
        collapsed: col.rowCollapsed === true,
        columns: [],
        cards: 0,
      };
      rows.set(id, row);
    }
    row.columns.push(col);
    row.cards += col.cards.length;
  }
  return [...rows.values()];
}

/**
 * The integration health strip: one entry per integration plugin, from the
 * plugin's state and its poll schedule (`poll:<plugin id>`).
 * @param {{ id: string, interface: string, state: string }[]} plugins
 * @param {{ id: string, last_run: string | null, last_exit: string | null, last_reason?: string | null, last_error?: string | null }[]} schedules
 * @returns {{ id: string, text: string, ok: boolean, error?: string }[]}
 */
export function integrationHealth(plugins, schedules) {
  return plugins
    .filter((p) => p.interface === "integration")
    .map((p) => {
      const poll = schedules.find((s) => s.id === `poll:${p.id}`);
      if (p.state === "disabled") {
        return { id: p.id, text: `${p.id}: disabled`, ok: false };
      }
      if (p.state === "failed") {
        return { id: p.id, text: `${p.id}: failed`, ok: false };
      }
      if (!poll?.last_run || !poll.last_exit) {
        return { id: p.id, text: `${p.id}: ${p.state}`, ok: true };
      }
      const at = new Date(poll.last_run);
      const time = Number.isNaN(at.getTime())
        ? ""
        : ` ${at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}`;
      const ok = poll.last_exit === "ok";
      const error = ok ? "" : (poll.last_error ?? poll.last_reason ?? "");
      return {
        id: p.id,
        text: `${p.id}: ${poll.last_exit}${time}`,
        ok,
        ...(error ? { error: error.slice(0, 300) } : {}),
      };
    });
}

/**
 * The ids of the jobs that have a live job orchestrator session.
 * @param {{ role: string, state: string, job: string | null }[]} sessions
 * @returns {Set<string>}
 */
export function orchestratedJobs(sessions) {
  return new Set(
    sessions
      .filter((s) => s.role === "job_orchestrator" && s.state === "live")
      .map((s) => s.job)
      .filter((j) => typeof j === "string"),
  );
}
