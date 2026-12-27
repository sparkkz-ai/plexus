import { shortUlid } from "../ids/index.js";

/**
 * The events catalogue of `data/state.md` section 4: the event types,
 * their `data` fields, which renderers use them, and the rendered text.
 *
 * @typedef {object} EventInput
 * @property {string} type A catalogue type.
 * @property {string} actor
 * @property {string | null} [job]
 * @property {string | null} [run]
 * @property {string | null} [session]
 * @property {Record<string, unknown>} [data]
 *
 * @typedef {object} EventRecord An `events` row with `data` parsed.
 * @property {number} seq
 * @property {string} id
 * @property {number} ts
 * @property {string} type
 * @property {string} actor
 * @property {string | null} job
 * @property {string | null} run
 * @property {string | null} session
 * @property {Record<string, any>} data
 * @property {0 | 1} rendered
 *
 * @typedef {object} FieldRule
 * @property {"string" | "number" | "integer" | "boolean" | "array" | "object" | "any"} type
 * @property {boolean} [optional] The key may be absent or null.
 * @property {boolean} [nullable] The key is required but may be null.
 * @property {readonly string[]} [values] Allowed values of a string, or of each array item.
 *
 * @typedef {object} EventSpec
 * @property {Record<string, FieldRule>} fields
 * @property {readonly ("job" | "run" | "session")[]} envelope Envelope keys the type requires.
 * @property {(e: EventLike) => boolean} cardLog
 * @property {(e: EventLike) => boolean} journal
 * @property {((e: EventLike) => string) | null} text
 *
 * @typedef {object} EventLike
 * @property {string} type
 * @property {string | null | undefined} [job]
 * @property {string | null | undefined} [run]
 * @property {string | null | undefined} [session]
 * @property {Record<string, any>} data
 */

/** Characters kept of external text in a rendered line (state.md section 4). */
export const EXTERNAL_TEXT_LIMIT = 200;

export class EventError extends Error {
  /**
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(message, details = {}) {
    super(message);
    this.name = "EventError";
    /** An event the catalogue refuses is a server defect, not caller input. */
    this.code = "internal";
    this.details = details;
  }
}

/** @param {Partial<FieldRule>} [extra] @returns {FieldRule} */
const str = (extra = {}) => ({ type: "string", ...extra });
/** @param {FieldRule} rule @returns {FieldRule} */
const opt = (rule) => ({ ...rule, optional: true });
/** @param {FieldRule} rule @returns {FieldRule} */
const nul = (rule) => ({ ...rule, nullable: true });
/** @param {readonly string[]} values @returns {FieldRule} */
const oneOf = (values) => ({ type: "string", values });
const ANY = /** @type {FieldRule} */ ({ type: "any" });
const INT = /** @type {FieldRule} */ ({ type: "integer" });
const OBJ = /** @type {FieldRule} */ ({ type: "object" });
/** Revisions are document hashes or row counters. */
const REV = ANY;

const yes = () => true;
const no = () => false;
/** @param {EventLike} e */
const hasJob = (e) => set(e.job) || set(e.data.job);
const ACTION_SHOWN = new Set(["submitted", "sent", "failed", "rejected"]);
/** @param {EventLike} e */
const actionShown = (e) => ACTION_SHOWN.has(e.data.to);
/** @param {EventLike} e A yolo session's end (runs-sessions.md). */
const yoloEnded = (e) => e.data.mode === "yolo" && e.data.to === "ended";

/** @param {unknown} v */
function set(v) {
  return v !== undefined && v !== null;
}

/**
 * A value as rendered text: one line, newlines replaced by spaces. External
 * content is also cut to EXTERNAL_TEXT_LIMIT characters.
 * @param {unknown} value
 * @param {boolean} [external]
 */
function line(value, external = false) {
  const text = String(value ?? "").replace(/\r\n|\r|\n/g, " ");
  if (!external) return text;
  const chars = Array.from(text);
  return chars.length > EXTERNAL_TEXT_LIMIT
    ? chars.slice(0, EXTERNAL_TEXT_LIMIT).join("")
    : text;
}

/** @param {unknown} id */
function short(id) {
  return shortUlid(String(id ?? ""));
}

/** @param {unknown} list */
function joined(list) {
  return Array.isArray(list) ? list.map((v) => line(v)).join(", ") : line(list);
}

/** @param {unknown} error */
function errorText(error) {
  if (error && typeof error === "object") {
    const e = /** @type {any} */ (error);
    return line(e.code ?? e.message ?? JSON.stringify(e), true);
  }
  return line(error, true);
}

/**
 * @param {Record<string, FieldRule>} fields
 * @param {Partial<Omit<EventSpec, "fields">>} rest
 * @returns {EventSpec}
 */
function spec(fields, rest) {
  return {
    fields,
    envelope: rest.envelope ?? [],
    cardLog: rest.cardLog ?? no,
    journal: rest.journal ?? no,
    text: rest.text ?? null,
  };
}

const JOB = /** @type {const} */ (["job"]);
const RUN = /** @type {const} */ (["job", "run"]);
const SESSION = /** @type {const} */ (["session"]);

/** @type {Readonly<Record<string, EventSpec>>} */
export const EVENT_CATALOGUE = Object.freeze({
  "job.created": spec(
    { title: str(), type: str() },
    {
      envelope: JOB,
      cardLog: yes,
      journal: yes,
      text: (e) => `created: ${line(e.data.title)}`,
    },
  ),
  "job.status": spec(
    {
      from: str(),
      to: str(),
      outcome: opt(str()),
      waiting_on: opt(str()),
    },
    {
      envelope: JOB,
      cardLog: yes,
      journal: yes,
      text: (e) => {
        let text = `status ${line(e.data.from)} → ${line(e.data.to)}`;
        if (set(e.data.waiting_on)) text += `: ${line(e.data.waiting_on)}`;
        else if (set(e.data.outcome)) text += ` (${line(e.data.outcome)})`;
        return text;
      },
    },
  ),
  "job.updated": spec(
    {
      fields: {
        type: "array",
        values: [
          "title",
          "labels",
          "refs",
          "project",
          "rank",
          "fields",
          "type",
        ],
      },
    },
    { envelope: JOB },
  ),
  "job.section": spec({ section: str() }, { envelope: JOB }),
  "job.charter": spec(
    { rev: REV },
    { envelope: JOB, journal: yes, text: () => "charter changed" },
  ),
  "job.log": spec(
    { text: str() },
    {
      envelope: JOB,
      cardLog: yes,
      journal: yes,
      text: (e) => `note: ${line(e.data.text)}`,
    },
  ),
  "job.decision": spec(
    { text: str() },
    {
      envelope: JOB,
      journal: yes,
      text: (e) => `decision: ${line(e.data.text)}`,
    },
  ),
  "job.archived": spec(
    { path: str() },
    {
      envelope: JOB,
      journal: yes,
      text: (e) => `archived to ${line(e.data.path)}`,
    },
  ),
  "job.restored": spec(
    { path: str() },
    {
      envelope: JOB,
      cardLog: yes,
      journal: yes,
      text: (e) => `restored from ${line(e.data.path)}`,
    },
  ),
  "run.created": spec(
    { tier: str() },
    {
      envelope: RUN,
      cardLog: yes,
      journal: yes,
      text: (e) => `run ${line(e.run)} created`,
    },
  ),
  "run.status": spec(
    { from: str(), to: str() },
    {
      envelope: RUN,
      cardLog: yes,
      journal: yes,
      text: (e) => `run ${line(e.run)} ${line(e.data.to)}`,
    },
  ),
  "session.started": spec(
    { role: str(), host: str(), name: str(), mode: opt(oneOf(["yolo"])) },
    {
      envelope: SESSION,
      // A quick question leaves no trace on the card.
      cardLog: (e) => e.data.role !== "quick",
      journal: (e) => e.data.role !== "quick",
      text: (e) => {
        if (e.data.mode === "yolo") {
          return `yolo session ${short(e.session)} started (run ${line(e.run)})`;
        }
        const role = line(e.data.role);
        const detail =
          e.data.role === "worker" && set(e.run)
            ? `${role}, run ${line(e.run)}`
            : role;
        return `session ${short(e.session)} started (${detail})`;
      },
    },
  ),
  "session.state": spec(
    {
      from: str(),
      to: str(),
      reason: opt(str()),
      mode: opt(oneOf(["yolo"])),
    },
    {
      envelope: SESSION,
      cardLog: yoloEnded,
      journal: (e) => e.data.to === "lost" || yoloEnded(e),
      text: (e) =>
        yoloEnded(e)
          ? `yolo session ${short(e.session)} ended`
          : `session ${short(e.session)} ${line(e.data.to)}`,
    },
  ),
  "session.done": spec(
    { run: opt(str()) },
    {
      envelope: SESSION,
      cardLog: yes,
      journal: yes,
      text: (e) =>
        set(e.data.run)
          ? `session ${short(e.session)} done (run ${line(e.data.run)})`
          : `session ${short(e.session)} done`,
    },
  ),
  "lease.changed": spec(
    { role: str(), from_session: nul(str()), to_session: str() },
    {
      journal: yes,
      text: (e) =>
        `${line(e.data.role)} lease → session ${short(e.data.to_session)}`,
    },
  ),
  "message.created": spec(
    { message_id: str(), mailbox: str(), kind: str() },
    {},
  ),
  "message.acked": spec({ mailbox: str(), acked_seq: INT }, {}),
  "delivery.failed": spec(
    {
      message_id: str(),
      mailbox: str(),
      kind: str(),
      attempt: INT,
      error: ANY,
    },
    {
      journal: yes,
      text: (e) =>
        `wake for ${line(e.data.kind)} to ${line(e.data.mailbox)} failed: ${errorText(e.data.error)}`,
    },
  ),
  "inbox.item": spec(
    {
      item_id: str(),
      change: oneOf(["seen", "changed", "left_set", "returned"]),
      title: str(),
    },
    {
      journal: (e) => e.data.change === "seen",
      text: (e) =>
        `inbox ${short(e.data.item_id)} new: ${line(e.data.title, true)}`,
    },
  ),
  "inbox.status": spec(
    { item_id: str(), from: str(), to: str(), job: opt(str()) },
    {
      cardLog: hasJob,
      journal: yes,
      text: (e) => `inbox ${short(e.data.item_id)} ${line(e.data.to)}`,
    },
  ),
  "action.state": spec(
    {
      action_id: str(),
      integration: str(),
      action: str(),
      from: nul(str()),
      to: str(),
      policy: opt(str()),
      awaiting: opt(str()),
      url: opt(str()),
      error: opt(ANY),
    },
    {
      cardLog: actionShown,
      journal: actionShown,
      text: (e) => {
        const d = e.data;
        let text = `action ${short(d.action_id)} ${line(d.action)} ${line(d.to)}`;
        if (d.to === "submitted" && set(d.policy))
          text += ` (${line(d.policy)})`;
        if (d.to === "sent" && set(d.url)) text += `: ${line(d.url, true)}`;
        if (d.to === "failed" && set(d.error))
          text += `: ${errorText(d.error)}`;
        return text;
      },
    },
  ),
  // outlet is null in old events for a change of reviewers alone.
  "policy.changed": spec(
    { outlet: nul(str()), before: ANY, after: ANY },
    {
      journal: yes,
      text: (e) =>
        e.data.outlet === null
          ? "send policy changed"
          : `send policy ${line(e.data.outlet)} changed`,
    },
  ),
  "state.changed": spec(
    { rev: REV },
    { journal: yes, text: () => "STATE.md updated" },
  ),
  "secret.changed": spec(
    { name: str(), op: oneOf(["set", "deleted"]) },
    {
      journal: yes,
      text: (e) => `secret ${line(e.data.name)} ${line(e.data.op)}`,
    },
  ),
  "auth.changed": spec(
    {
      credential: oneOf(["agent", "user"]),
      op: oneOf(["rotated", "signed_out"]),
      count: opt(INT),
    },
    {
      journal: yes,
      text: (e) => `${line(e.data.credential)} credential ${line(e.data.op)}`,
    },
  ),
  "config.changed": spec(
    { file: str(), keys: { type: "array" } },
    {
      journal: yes,
      text: (e) =>
        `config ${line(e.data.file)} changed: ${joined(e.data.keys)}`,
    },
  ),
  "proposal.state": spec(
    {
      proposal_id: str(),
      name: str(),
      from: nul(str()),
      to: str(),
      tier: str(),
      reason: str(),
      commit: opt(str()),
    },
    {
      cardLog: yes,
      journal: yes,
      text: (e) =>
        `proposal ${line(e.data.name)} ${line(e.data.to)}: ${line(e.data.reason)}`,
    },
  ),
  "plugin.state": spec(
    {
      plugin: str(),
      state: oneOf(["enabled", "disabled", "crashed", "restarted"]),
      reason: opt(str()),
    },
    {
      journal: yes,
      text: (e) => `plugin ${line(e.data.plugin)} ${line(e.data.state)}`,
    },
  ),
  "package.changed": spec(
    {
      package: str(),
      op: oneOf(["added", "removed", "updated"]),
      version: opt(str()),
    },
    {
      journal: yes,
      text: (e) => `package ${line(e.data.package)} ${line(e.data.op)}`,
    },
  ),
  "reminder.state": spec(
    { reminder_id: str(), to: oneOf(["created", "done"]), text: str() },
    {
      cardLog: hasJob,
      journal: yes,
      text: (e) => `reminder ${line(e.data.to)}: ${line(e.data.text)}`,
    },
  ),
  "schedule.run": spec(
    {
      entry: str(),
      exit: str(),
      reason: opt(str()),
      duration_ms: INT,
      error: opt(ANY),
      failures: opt(INT),
      first_failed_at: opt(INT),
      recovered_after: opt(INT),
    },
    {
      journal: (e) =>
        e.data.recovered_after > 0 ||
        ((e.data.exit === "failed" || e.data.exit === "timeout") &&
          (e.data.failures ?? 1) === 1),
      text: (e) =>
        e.data.recovered_after > 0
          ? `schedule ${line(e.data.entry)} recovered after ${line(e.data.recovered_after)} failures`
          : `schedule ${line(e.data.entry)} ${line(e.data.exit)}`,
    },
  ),
  "history.compacted": spec(
    { paths: { type: "array" }, commits_rewritten: INT },
    {
      journal: yes,
      text: (e) => `history compacted: ${joined(e.data.paths)}`,
    },
  ),
  "backup.created": spec(
    { dir: str(), attachments: ANY },
    { journal: yes, text: (e) => `backup written to ${line(e.data.dir)}` },
  ),
  "migration.applied": spec(
    { step: str(), from: ANY, to: ANY },
    {
      journal: yes,
      text: (e) =>
        `migration ${line(e.data.step)} applied (format ${line(e.data.from)} → ${line(e.data.to)})`,
    },
  ),
  "retention.run": spec({ deleted: OBJ }, {}),
  "doc.external_edit": spec({ path: str(), rev: REV }, {}),
  "git.commit_failed": spec(
    { repo: oneOf(["data", "config"]), error: ANY },
    {
      journal: yes,
      text: (e) =>
        `git commit failed (${line(e.data.repo)}): ${errorText(e.data.error)}`,
    },
  ),
});

/** Every catalogue type, in catalogue order. */
export const EVENT_TYPES = Object.freeze(Object.keys(EVENT_CATALOGUE));

/**
 * @param {string} type
 * @returns {EventSpec}
 */
export function eventSpec(type) {
  const found = Object.hasOwn(EVENT_CATALOGUE, type)
    ? EVENT_CATALOGUE[type]
    : undefined;
  if (!found) {
    throw new EventError(`Unknown event type: ${type}.`, { type });
  }
  return found;
}

/**
 * @param {unknown} value
 * @param {FieldRule} rule
 */
function matches(value, rule) {
  switch (rule.type) {
    case "any":
      return value !== undefined;
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return (
        value !== null && typeof value === "object" && !Array.isArray(value)
      );
  }
  return false;
}

/**
 * Checks an event against the catalogue. Throws `EventError`.
 * @param {EventInput} input
 */
export function validateEvent(input) {
  const s = eventSpec(input.type);
  const fail = (/** @type {string} */ why) => {
    throw new EventError(`${input.type}: ${why}.`, { type: input.type });
  };
  if (typeof input.actor !== "string" || input.actor === "") {
    fail("actor must be a non-empty string");
  }
  for (const key of /** @type {const} */ (["job", "run", "session"])) {
    const v = input[key];
    if (set(v) && (typeof v !== "string" || v === "")) {
      fail(`${key} must be a non-empty string`);
    }
  }
  for (const key of s.envelope) {
    if (!set(input[key])) fail(`${key} is required`);
  }
  const data = input.data ?? {};
  if (!matches(data, { type: "object" })) fail("data must be an object");
  for (const key of Object.keys(data)) {
    if (!Object.hasOwn(s.fields, key)) fail(`unknown data key ${key}`);
  }
  for (const [key, rule] of Object.entries(s.fields)) {
    const value = data[key];
    if (!set(value)) {
      if (rule.optional) continue;
      if (rule.nullable && value === null) continue;
      fail(`data.${key} is required`);
    }
    if (!matches(value, rule)) fail(`data.${key} must be ${rule.type}`);
    if (rule.values) {
      const items = Array.isArray(value) ? value : [value];
      for (const item of items) {
        if (!rule.values.includes(/** @type {string} */ (item))) {
          fail(`data.${key} has a value outside ${rule.values.join(", ")}`);
        }
      }
    }
  }
}

/**
 * @param {EventLike} event
 * @returns {boolean} The event has a card Log entry.
 */
export function usesCardLog(event) {
  return eventSpec(event.type).cardLog(event);
}

/**
 * @param {EventLike} event
 * @returns {boolean} The event has a journal entry.
 */
export function usesJournal(event) {
  return eventSpec(event.type).journal(event);
}

/**
 * A renderer of state.md section 3 step 4 uses the event: the card Log, the
 * journal, the card and charter Sessions (every `session.*` event) or the
 * action snapshot (every `action.state` event).
 * @param {EventLike} event
 * @returns {boolean} The event is inserted with `rendered = 0`.
 */
export function needsRendering(event) {
  return (
    usesCardLog(event) ||
    usesJournal(event) ||
    event.type.startsWith("session.") ||
    event.type === "action.state"
  );
}

/**
 * The rendered text of an event, after the date or time prefix; null for a
 * type that has none.
 * @param {EventLike} event
 * @returns {string | null}
 */
export function eventText(event) {
  const text = eventSpec(event.type).text;
  return text ? text(event) : null;
}

/**
 * Appends one `events` row inside a write transaction (state.md section 3,
 * step 3). The row's id and time come from the transaction.
 * @param {{ db: import("node:sqlite").DatabaseSync, nowMs: number, nextId: () => string }} tx
 * @param {EventInput} input
 * @returns {EventRecord}
 */
export function appendEvent(tx, input) {
  validateEvent(input);
  const data = input.data ?? {};
  /** @type {EventLike} */
  const like = {
    type: input.type,
    job: input.job ?? null,
    run: input.run ?? null,
    session: input.session ?? null,
    data,
  };
  const rendered = needsRendering(like) ? 0 : 1;
  const id = tx.nextId();
  const result = tx.db
    .prepare(
      "INSERT INTO events (id, ts, type, actor, job, run, session, data, rendered) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      id,
      tx.nowMs,
      input.type,
      input.actor,
      like.job ?? null,
      like.run ?? null,
      like.session ?? null,
      JSON.stringify(data),
      rendered,
    );
  return {
    seq: Number(result.lastInsertRowid),
    id,
    ts: tx.nowMs,
    type: input.type,
    actor: input.actor,
    job: like.job ?? null,
    run: like.run ?? null,
    session: like.session ?? null,
    data,
    rendered,
  };
}

/**
 * Appends several events in order.
 * @param {Parameters<typeof appendEvent>[0]} tx
 * @param {EventInput[]} inputs
 * @returns {EventRecord[]}
 */
export function appendEvents(tx, inputs) {
  for (const input of inputs) validateEvent(input);
  return inputs.map((input) => appendEvent(tx, input));
}

/**
 * @param {Record<string, any>} row
 * @returns {EventRecord}
 */
export function eventFromRow(row) {
  return {
    seq: Number(row.seq),
    id: row.id,
    ts: Number(row.ts),
    type: row.type,
    actor: row.actor,
    job: row.job ?? null,
    run: row.run ?? null,
    session: row.session ?? null,
    data: JSON.parse(row.data),
    rendered: Number(row.rendered) === 1 ? 1 : 0,
  };
}

/**
 * Events with `rendered = 0`, in `seq` order.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {{ limit?: number, afterSeq?: number }} [options]
 * @returns {EventRecord[]}
 */
export function listUnrendered(db, options = {}) {
  const limit = options.limit ?? -1;
  const after = options.afterSeq ?? 0;
  const rows = db
    .prepare(
      "SELECT * FROM events WHERE rendered = 0 AND seq > ? ORDER BY seq LIMIT ?",
    )
    .all(after, limit);
  return rows.map(eventFromRow);
}

const MARK_CHUNK = 500;

/**
 * Sets `rendered = 1` on the given events.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {number[]} seqs
 * @returns {number} Rows changed.
 */
export function markRendered(db, seqs) {
  let changed = 0;
  for (let i = 0; i < seqs.length; i += MARK_CHUNK) {
    const chunk = seqs.slice(i, i + MARK_CHUNK);
    const marks = chunk.map(() => "?").join(", ");
    const result = db
      .prepare(
        `UPDATE events SET rendered = 1 WHERE rendered = 0 AND seq IN (${marks})`,
      )
      .run(...chunk);
    changed += Number(result.changes);
  }
  return changed;
}
