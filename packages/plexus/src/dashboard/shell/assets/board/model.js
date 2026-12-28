// Pure helpers for the board (ux/board.md sections 1 and 2): job ids from
// titles, the filters and the hash, the filters the page applies itself,
// the inbox and outbox columns' cards, and label changes.

import { mailboxRoute } from "../mailbox.js";
import { itemRoute, severity } from "../needs-you.js";
import { targetText } from "../outbox.js";

/**
 * @typedef {{ q: string, label: string, project: string, type: string, needs: boolean, pending: boolean }} Filters
 * @typedef {Record<string, any>} Card A card model.
 * @typedef {{ id: string, title: string, kind?: string, cards: Card[] }} Column
 */

const ID_MAX = 40;
const DAY_MS = 86_400_000;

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
    project: query.project ?? "",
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
  if (f.project) query.set("project", f.project);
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
  if (f.project) args.project = f.project;
  if (f.type) args.type = f.type;
  return args;
}

/**
 * The columns with the filters the page applies: Needs you and Pending on
 * every card, and text, label and type on inbox items, which `board.show`
 * does not return.
 * @template {{ id: string, kind?: string, cards: any[] }} C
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
    !f.project &&
    !f.type &&
    (!text ||
      String(c.title).toLowerCase().includes(text) ||
      String(c.tile ?? "")
        .toLowerCase()
        .includes(text));
  return columns.map((col) => ({
    ...col,
    // The For your attention row is never filtered away.
    cards:
      col.kind === "attention"
        ? col.cards
        : col.cards.filter(
            (c) =>
              keep(c) &&
              ((col.id !== "inbox" && !String(c.id).startsWith("inbox:")) ||
                keepInbox(c)),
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
    .map((i) => itemCard(i, i.updated));
  return [...due, ...fresh];
}

/**
 * @param {any} i An `inbox.list` item.
 * @param {string} updated
 * @returns {Card}
 */
const itemCard = (i, updated) => ({
  ...baseCard(updated),
  kind: `inbox:${i.source}`,
  id: `inbox:${i.id}`,
  title: i.title,
  tile: i.summary ?? "",
  status: i.status,
  refs: i.refs ?? [],
  url: i.url ?? null,
  key: i.key,
  itemKind: i.kind ?? null,
});

/** How long a dismissed item is shown: as long as a done job by default. */
const DISMISSED_DAYS = 14;

/**
 * The cards of the inbox items dismissed lately, dated when they were
 * dismissed: an item goes on changing at its source afterwards.
 * @param {any[]} items `inbox.list` items with status `dismissed`.
 * @param {number} nowMs
 * @returns {Card[]}
 */
export function dismissedCards(items, nowMs) {
  return items
    .map((i) => {
      const last = (i.events ?? []).findLast((/** @type {any} */ e) =>
        /^dismissed\b/.test(e.text),
      );
      return itemCard(i, last?.at ?? i.updated);
    })
    .filter((c) => Date.parse(c.updated) >= nowMs - DISMISSED_DAYS * DAY_MS);
}

/** The needs-you kinds of the Outbox section. */
const OUTBOX_KINDS = ["approval", "failed_send"];
/** The needs-you kinds of the Needs you section, in order. */
const NEEDS_KINDS = [
  "permission",
  "question",
  "proposal",
  "failed_delivery",
  "plugin",
  "schedule",
  "backup",
  "storage",
];

/** The id of the For your attention row and of its two columns. */
export const ATTENTION_ROW = "attention";
export const OUTBOX_COLUMN = "outbox";
export const NEEDS_COLUMN = "needs-you";

/**
 * What identifies a needs-you item: its kind and id, as the server's alerts
 * use (`core/needs-you/index.js` `itemKey`).
 * @param {{ kind: string, id: string | null }} item
 */
export const attentionKey = (item) => `${item.kind}:${item.id ?? ""}`;

/**
 * @param {string} text `Permission needed: <worker>: <command>`
 * @returns {{ worker: string, command: string }}
 */
function permissionText(text) {
  const m = /^Permission needed: (.*?): (.*)$/s.exec(text);
  return m
    ? { worker: m[1], command: m[2] }
    : { worker: "A worker", command: text };
}

/**
 * The route an item's tile opens.
 * @param {{ kind: string, id: string | null }} item
 */
export function attentionRoute(item) {
  const id = encodeURIComponent(item.id ?? "").replace(/%3A/gi, ":");
  switch (item.kind) {
    case "question":
    case "permission":
      return `#/attention/${id}`;
    case "failed_delivery":
      return mailboxRoute(item.id ?? "");
    default:
      return itemRoute(/** @type {any} */ (item)) ?? "#/board";
  }
}

/**
 * The For your attention row's cards, from `board.show` `needs_you` (section
 * 1.2): the Outbox section's approvals and failed sends in the server's
 * order, oldest first, and the Needs you section's other kinds in the order
 * of `NEEDS_KINDS`. An action's tile adds the target and the job of its
 * `outbox.list` row, and the footer counts the actions in review and sending.
 * @param {{ kind: string, id: string | null, text: string, command?: string | null }[]} needs `needs_you`.
 * @param {{ actions: any[], messages: Map<string, any>, nowIso: string }} details
 *   `outbox.list` rows; question messages by id.
 * @returns {{ outbox: Card[], needs: Card[] }}
 */
export function attentionCards(needs, { actions, messages, nowIso }) {
  const byAction = new Map(actions.map((a) => [a.id, a]));
  /** @param {any} item @returns {Card} */
  const base = (item) => ({
    ...baseCard(nowIso),
    key: attentionKey(item),
    item,
    severity: severity(item.kind),
    title: item.text,
  });
  /** @param {any} item @param {string} label @returns {Card} */
  const action = (item, label) => {
    const a = byAction.get(item.id);
    return {
      ...base(item),
      kind: a ? `action:${a.integration}` : "action",
      id: `action:${item.id}`,
      title: a?.summary ?? item.text,
      attention: label,
      updated: a?.updated ?? nowIso,
      tile: a
        ? [
            `${a.integration} ${a.action}`,
            targetText(a),
            a.job ?? "",
            a.policy ? `policy ${a.policy}` : "",
          ]
            .filter(Boolean)
            .join(" · ")
        : "",
    };
  };
  const outbox = needs
    .filter((i) => OUTBOX_KINDS.includes(i.kind))
    .map((i) => {
      if (i.kind === "failed_send") {
        const a = byAction.get(i.id);
        return action(i, `Failed: ${a?.error?.code ?? "send failed"}`);
      }
      return action(i, "Approve");
    });
  const rank = (/** @type {string} */ kind) => NEEDS_KINDS.indexOf(kind);
  const others = needs
    .filter((i) => NEEDS_KINDS.includes(i.kind))
    .map((item, at) => ({ item, at }))
    .sort((a, b) => rank(a.item.kind) - rank(b.item.kind) || a.at - b.at)
    .map(({ item }) => item);
  const needsCards = others.map((item) => {
    const card = base(item);
    const m = item.id ? messages.get(item.id) : undefined;
    const from = m ? [m.from, m.job].filter(Boolean).join(" · ") : "";
    switch (item.kind) {
      case "permission": {
        const p = permissionText(item.text);
        return {
          ...card,
          kind: "attention:permission",
          id: `permission:${item.id}`,
          attention: "Permission needed",
          title: `${p.worker} wants to run:`,
          tile: p.command,
          mono: true,
        };
      }
      case "question":
        return {
          ...card,
          kind: "attention:question",
          id: `question:${item.id}`,
          attention: "Question",
          title: m?.subject || item.text,
          tile: from,
          updated: m?.created ?? nowIso,
        };
      case "proposal":
        return {
          ...card,
          kind: "attention:proposal",
          id: `proposal:${item.id}`,
          attention: "Config proposal",
          title: item.text.replace(/^Review proposal /, ""),
        };
      case "failed_delivery":
        return {
          ...card,
          kind: "attention:failed_delivery",
          id: `mailbox:${item.id}`,
          attention: "Overdue messages",
          title: item.id ?? "",
          tile: item.text,
        };
      case "plugin":
        return {
          ...card,
          kind: "attention:plugin",
          id: `plugin:${item.id}`,
          attention: "Plugin",
          title: item.text,
        };
      case "schedule":
        return {
          ...card,
          kind: "attention:schedule",
          id: `schedule:${item.id}`,
          attention: "Failing schedule",
          title: item.text,
        };
      default:
        return {
          ...card,
          kind: `attention:${item.kind}`,
          id: item.kind,
          attention: item.kind === "backup" ? "Backup" : "Storage",
          title: item.text,
        };
    }
  });
  return { outbox, needs: needsCards };
}

/**
 * The count under the Outbox section: actions being sent. Submitted actions
 * are tiles, not counted.
 * @param {any[]} actions `outbox.list` rows.
 * @returns {{ sending: number }}
 */
export function outboxFooter(actions) {
  return {
    sending: actions.filter((a) => a.state === "sending").length,
  };
}

/**
 * The row's open state after a draw. It opens when an item key appears that
 * the last draw did not have, closes when there are no items, and else
 * stays as the user left it. The first draw opens it when there are items.
 * @param {{ open: boolean, seen: Set<string> | null }} prev
 * @param {string[]} keys The keys of the items now.
 * @returns {{ open: boolean, seen: Set<string> }}
 */
export function attentionState(prev, keys) {
  const seen = new Set(keys);
  if (keys.length === 0) return { open: false, seen };
  if (prev.seen === null) return { open: true, seen };
  const fresh = keys.some(
    (k) => !(/** @type {Set<string>} */ (prev.seen).has(k)),
  );
  return { open: fresh ? true : prev.open, seen };
}

/** The bar's state: `error`, `warn` or `idle`. @param {Card[]} cards */
export function attentionSeverity(cards) {
  if (cards.length === 0) return "idle";
  return cards.some((c) => c.severity === "error") ? "error" : "warn";
}

/**
 * The ids of the open projects on the board: the cards of kind `job:project`
 * that are not done, sorted.
 * @param {Column[]} columns
 * @returns {string[]}
 */
export function boardProjects(columns) {
  /** @type {Set<string>} */
  const set = new Set();
  for (const col of columns) {
    for (const c of col.cards) {
      if (c.kind === "job:project" && c.status !== "done") {
        set.add(String(c.id).replace(/^job:/, ""));
      }
    }
  }
  return [...set].sort();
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
 * The `job.setFields` label change that adds a label (section 1.6). Null
 * when there is nothing to add.
 * @param {string[]} labels
 * @param {string} label
 */
export function labelChange(labels, label) {
  const add = label.trim();
  if (!add || labels.includes(add)) return null;
  return { add_labels: [add] };
}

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

/** The statuses a project row shows, as its sections (section 1.2). */
export const PROJECT_SECTIONS = [
  { status: "active", title: "Active" },
  { status: "waiting", title: "Waiting" },
  { status: "todo", title: "To do" },
];

/** The id of a project row, and of its section for a status. @param {string} project */
export const projectRowId = (project) => `project:${project}`;
/** @param {string} project @param {string} status */
export const projectSectionId = (project, status) =>
  `project:${project}:${status}`;

/**
 * Moves the cards of open projects out of the rows of `board.show` and into
 * a row of their own per project, placed after the row `progress` (else
 * after the first row). A card goes in a project row when its `project` is
 * an open project job on the board and its status is active, waiting or todo;
 * the project's own card is replaced by the row's bar. Other cards (done,
 * parked, or a project the board does not hold) stay where the section
 * rules put them (section 1.2).
 * @param {any[]} rows
 * @param {Map<string, boolean>} [needs] Projects whose in-flight data
 *   (`job.show` `in_flight`) says something needs the user.
 * @returns {any[]}
 */
export function withProjectRows(rows, needs = new Map()) {
  /** @type {Map<string, Card>} */
  const projects = new Map();
  for (const row of rows) {
    for (const s of row.sections) {
      for (const c of s.cards ?? []) {
        if (c.kind === "job:project" && c.status !== "done") {
          projects.set(String(c.id).replace(/^job:/, ""), c);
        }
      }
    }
  }
  if (projects.size === 0) return rows;
  const shown = new Set(PROJECT_SECTIONS.map((s) => s.status));
  /** @type {Map<string, Card[]>} */
  const members = new Map([...projects.keys()].map((id) => [id, []]));
  /** @param {Card} c */
  const taken = (c) =>
    (c.kind === "job:project" && projects.has(String(c.id).slice(4))) ||
    (typeof c.project === "string" &&
      members.has(c.project) &&
      shown.has(String(c.status)));
  const stripped = rows.map((row) => ({
    ...row,
    sections: row.sections.map((/** @type {any} */ s) => {
      for (const c of s.cards ?? []) {
        if (taken(c) && c.kind !== "job:project") {
          /** @type {Card[]} */ (members.get(c.project)).push(c);
        }
      }
      return {
        ...s,
        cards: (s.cards ?? []).filter((/** @type {Card} */ c) => !taken(c)),
      };
    }),
  }));
  const rank = (/** @type {Card} */ a, /** @type {Card} */ b) =>
    a.rank === b.rank
      ? a.id < b.id
        ? -1
        : 1
      : a.rank === null
        ? 1
        : b.rank === null
          ? -1
          : a.rank < b.rank
            ? -1
            : 1;
  const projectRows = [...projects.entries()]
    .sort(([, a], [, b]) => rank(a, b))
    .map(([id, card]) => {
      const mine = members.get(id) ?? [];
      return {
        id: projectRowId(id),
        title: card.title,
        collapsed: false,
        project: {
          id,
          card,
          topLine: String(card.status_line || card.tile || ""),
          needsYou:
            needs.get(id) === true ||
            mine.some((c) => c.attention != null || c.pending === true),
        },
        sections: PROJECT_SECTIONS.map(({ status, title }) => ({
          id: projectSectionId(id, status),
          title,
          project: id,
          match: { status: [status] },
          cards: mine.filter((c) => c.status === status).sort(rank),
        })),
      };
    });
  const at = stripped.findIndex((r) => r.id === "progress");
  const after = at >= 0 ? at + 1 : Math.min(1, stripped.length);
  return [
    ...stripped.slice(0, after),
    ...projectRows,
    ...stripped.slice(after),
  ];
}

/** The row of the zones a card is finished or parked in, and those zones. */
export const ENDS_ROW = "ends";
export const ENDS = /** @type {const} */ ([
  { id: "end:completed", title: "Completed", status: "done" },
  { id: "end:cancelled", title: "Cancelled", status: "done" },
  { id: "end:dismissed", title: "Dismissed", status: "done" },
  { id: "end:parked", title: "Parked", status: "parked" },
]);

/** The outcome a zone gives, or null for Parked. @param {string} id */
export const endOutcome = (id) =>
  id === "end:parked" || !id.startsWith("end:") ? null : id.slice(4);

/** Whether a section only holds done or parked cards. @param {any} s */
const isEnd = (s) =>
  s.kind === "status"
    ? s.id === "done" || s.id === "parked"
    : Object.keys(s.match ?? {}).join() === "status" &&
      s.match.status.every((/** @type {string} */ x) =>
        ["done", "parked"].includes(x),
      );

/**
 * Takes the sections that only hold done or parked cards out of the rows, as
 * the bar at the bottom of the board shows those cards.
 * @param {any[]} rows
 * @param {Card[]} dismissed Cards of `dismissedCards`.
 * @returns {{ rows: any[], ends: any[] }}
 */
function takeEnds(rows, dismissed) {
  /** @type {Card[]} */
  const cards = [...dismissed];
  const kept = rows.map((row) => {
    const taken = row.sections.filter(isEnd);
    if (taken.length === 0) return row;
    for (const s of taken) cards.push(...(s.cards ?? []));
    const sections = row.sections.filter((/** @type {any} */ s) => !isEnd(s));
    // What is left of a row made only for these is the jobs with no section.
    const other = sections.every((/** @type {any} */ s) => s.id === "unplaced");
    return {
      ...row,
      sections,
      ...(other ? { title: "Other", collapsed: false } : {}),
    };
  });
  /** @param {Card} c */
  const endOf = (c) =>
    String(c.id).startsWith("inbox:")
      ? "end:dismissed"
      : c.status === "parked"
        ? "end:parked"
        : ENDS.some((e) => e.id === `end:${c.outcome}`)
          ? `end:${c.outcome}`
          : "end:completed";
  return {
    rows: kept.filter((r) => r.sections.length > 0),
    ends: ENDS.map(({ id, title, status }) => ({
      id,
      title,
      kind: "section",
      row: ENDS_ROW,
      rowTitle: "Finish or park",
      rowCollapsed: false,
      match: { status: [status] },
      cards: cards
        .filter((c) => endOf(c) === id)
        .sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated)),
    })),
  };
}

/**
 * The page's flat list of columns, each tagged with its row: the sections
 * of the rows in order, the Inbox as the "To triage" strip at the top of the
 * first row, and last the zones of `ENDS`. A section's `kind` is `section`. A project's row carries `project`
 * (`withProjectRows`).
 * @param {Record<string, any> | undefined} result A `board.show` result.
 * @param {Card[]} inbox Cards of `inboxCards`.
 * @param {{ outbox: Card[], needs: Card[] }} attention Cards of `attentionCards`.
 * @param {{ sending: number, error?: string | null }} [footer]
 *   The Outbox section's footer.
 * @param {Map<string, boolean>} [projectNeeds] See `withProjectRows`.
 * @param {Card[]} [dismissed] Cards of `dismissedCards`.
 * @returns {(Column & { row: string, rowTitle: string, rowCollapsed: boolean, newJob?: boolean, footer?: { sending: number, error?: string | null } })[]}
 */
export function layoutColumns(
  result,
  inbox,
  attention,
  footer,
  projectNeeds = new Map(),
  dismissed = [],
) {
  const { rows, ends } = takeEnds(
    withProjectRows(
      rowsOf(result).filter((r) => r.sections.length > 0),
      projectNeeds,
    ),
    dismissed,
  );
  /** @type {any[]} */
  const out = [];
  const total = attention.outbox.length + attention.needs.length;
  const attentionColumn = (
    /** @type {string} */ id,
    /** @type {string} */ title,
    /** @type {Card[]} */ cards,
  ) => ({
    id,
    title,
    kind: "attention",
    row: ATTENTION_ROW,
    rowTitle: "For your attention",
    rowCollapsed: total === 0,
    cards,
  });
  out.push(
    {
      ...attentionColumn(OUTBOX_COLUMN, "Outbox", attention.outbox),
      ...(footer ? { footer } : {}),
    },
    attentionColumn(NEEDS_COLUMN, "Needs you", attention.needs),
  );
  let newJob = true;
  rows.forEach((/** @type {any} */ row, /** @type {number} */ index) => {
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
        !section.project &&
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
        ...(row.project ? { rowProject: row.project } : {}),
        ...(plainTodo ? { newJob: true } : {}),
      });
    }
  });
  out.push(...ends);
  return out;
}

/**
 * The rows of the page, in order: each with its columns (sections) and the
 * number of cards in them. A column keeps the order it has in `columns`.
 * @param {(Column & { row?: string, rowTitle?: string, rowCollapsed?: boolean, rowProject?: any })[]} columns
 * @returns {{ id: string, title: string, collapsed: boolean, columns: any[], cards: number, project?: any }[]}
 */
export function groupColumns(columns) {
  /** @type {Map<string, { id: string, title: string, collapsed: boolean, columns: any[], cards: number, project?: any }>} */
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
        ...(col.rowProject ? { project: col.rowProject } : {}),
      };
      rows.set(id, row);
    }
    row.columns.push(col);
    row.cards += col.cards.length;
  }
  return [...rows.values()];
}

/** @param {string} id A plugin id. */
function integrationName(id) {
  const name = id.replace(/^integration-/, "");
  return name === "github"
    ? "GitHub"
    : name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * The integration health strip: one entry per integration plugin, from the
 * plugin's state and its poll schedule (`poll:<plugin id>`). One that is
 * switched off has none.
 * @param {{ id: string, interface: string, state: string }[]} plugins
 * @param {{ id: string, last_run: string | null, last_exit: string | null, last_reason?: string | null, last_error?: string | null }[]} schedules
 * @returns {{ id: string, text: string, ok: boolean, error?: string }[]}
 */
export function integrationHealth(plugins, schedules) {
  return plugins
    .filter((p) => p.interface === "integration" && p.state !== "disabled")
    .map((p) => {
      const poll = schedules.find((s) => s.id === `poll:${p.id}`);
      if (p.state === "failed") {
        return { id: p.id, text: `${integrationName(p.id)} failed`, ok: false };
      }
      if (!poll?.last_run || !poll.last_exit) {
        return {
          id: p.id,
          text: `${integrationName(p.id)} not checked yet`,
          ok: true,
        };
      }
      const at = new Date(poll.last_run);
      const time = Number.isNaN(at.getTime())
        ? ""
        : ` ${at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}`;
      const ok = poll.last_exit === "ok";
      const error = ok ? "" : (poll.last_error ?? poll.last_reason ?? "");
      return {
        id: p.id,
        text: `${integrationName(p.id)} ${ok ? "checked" : "check failed"}${time}`,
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

/**
 * The live sessions of a job the user can go to (ux/board.md 1.8): each
 * worker (labelled by its run) and the job orchestrator, workers first by
 * run number.
 * @param {{ id: string, role: string, state: string, job: string | null, run?: string | null, name?: string }[]} sessions
 * @param {string} job
 * @returns {{ id: string, label: string, question?: true }[]}
 */
export function focusTargets(sessions, job) {
  const mine = sessions.filter((s) => s.job === job && s.state === "live");
  const workers = mine
    .filter((s) => s.role === "worker")
    .sort((a, b) => Number(a.run) - Number(b.run))
    .map((s) => ({
      id: s.id,
      label: s.run ? `Worker of run ${s.run}` : "Worker",
    }));
  const orchestrators = mine
    .filter((s) => s.role === "job_orchestrator")
    .map((s) => ({ id: s.id, label: "Job orchestrator" }));
  const questions = mine
    .filter((s) => s.role === "quick")
    .map((s) => ({
      id: s.id,
      label: `Question ${s.name ?? ""}`.trim(),
      question: /** @type {const} */ (true),
    }));
  return [...workers, ...orchestrators, ...questions];
}
