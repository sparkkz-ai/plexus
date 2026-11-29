import path from "node:path";
import {
  prepareDocument,
  serialiseFrontMatter,
} from "../store/documents/index.js";
import { isoWithOffset, zoneGetter } from "./time.js";

const KIND = "Action snapshot";

/**
 * @typedef {import("../events/index.js").EventRecord} EventRecord
 *
 * @typedef {object} ActionRow An `actions` row as SQLite returns it.
 * @property {string} id
 * @property {string | null} job
 * @property {string} integration
 * @property {string} action
 * @property {string} target JSON text.
 * @property {string} content JSON text.
 * @property {string} summary
 * @property {string} state
 * @property {string | null} policy
 * @property {string | null} awaiting
 * @property {number} chat_approval
 * @property {string | null} reviewer
 * @property {string} content_sha256
 * @property {string} drafted_by
 * @property {number} created_at
 * @property {number | null} submitted_at
 * @property {number | null} sent_at
 * @property {string | null} approval JSON text.
 * @property {string | null} rejection JSON text.
 * @property {string | null} result JSON text.
 * @property {string | null} error JSON text.
 * @property {number} attempts
 *
 * @typedef {object} ActionLogRow
 * @property {number} at
 * @property {string | null} from_state
 * @property {string} to_state
 * @property {string} actor
 * @property {string} data JSON text.
 *
 * @typedef {object} SnapshotRendererOptions
 * @property {ReturnType<typeof import("../store/documents/index.js").createDocumentStore>} store
 * @property {import("../store/state/index.js").StateDb} state
 * @property {string} dataDir
 * @property {string | (() => string)} timezone
 */

/**
 * The snapshot path below the data folder: `actions/<yyyy-mm>/<id>.md`, the
 * month of creation in UTC (documents.md section 9).
 * @param {string} id
 * @param {number} createdAt Epoch milliseconds.
 */
export function snapshotPath(id, createdAt) {
  const d = new Date(createdAt);
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `actions/${d.getUTCFullYear()}-${month}/${id}.md`;
}

/**
 * @param {unknown} value
 * @returns {unknown} The value with object keys sorted, recursively.
 */
function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const key of Object.keys(value).sort()) {
    out[key] = sortKeys(/** @type {Record<string, unknown>} */ (value)[key]);
  }
  return out;
}

/**
 * @param {string | null} text
 * @returns {any}
 */
const json = (text) => (text === null ? null : JSON.parse(text));

/**
 * A stored record whose `at` may be epoch milliseconds, with `at` as a
 * document time.
 * @param {Record<string, unknown> | null} record
 * @param {string} timezone
 */
function withDocumentTime(record, timezone) {
  if (!record || typeof record.at !== "number") return record;
  return { ...record, at: isoWithOffset(record.at, timezone) };
}

/**
 * The snapshot front matter: the `actions` row and its `actions_log` rows
 * (documents.md section 9). Optional keys are written only when set;
 * `chat_approval` only when true.
 * @param {ActionRow} row
 * @param {ActionLogRow[]} log Oldest first.
 * @param {string} timezone
 * @returns {Record<string, unknown>}
 */
export function snapshotFrontMatter(row, log, timezone) {
  const time = (/** @type {number} */ ms) => isoWithOffset(ms, timezone);
  /** @type {Record<string, unknown>} */
  const fm = {
    job: row.job ?? null,
    integration: row.integration,
    action: row.action,
    target: json(row.target),
    summary: row.summary,
    state: row.state,
  };
  if (row.policy !== null) fm.policy = row.policy;
  if (row.awaiting !== null) fm.awaiting = row.awaiting;
  if (Number(row.chat_approval) === 1) fm.chat_approval = true;
  if (row.reviewer !== null) fm.reviewer = row.reviewer;
  fm.content_sha256 = row.content_sha256;
  fm.drafted_by = row.drafted_by;
  fm.created = time(Number(row.created_at));
  if (row.submitted_at !== null) fm.submitted = time(Number(row.submitted_at));
  if (row.sent_at !== null) fm.sent = time(Number(row.sent_at));
  fm.approval = withDocumentTime(json(row.approval), timezone);
  if (row.rejection !== null) {
    fm.rejection = withDocumentTime(json(row.rejection), timezone);
  }
  fm.result = json(row.result);
  fm.error = json(row.error);
  fm.attempts = Number(row.attempts);
  fm.log = log.map((entry) => {
    /** @type {Record<string, unknown>} */
    const item = { at: time(Number(entry.at)) };
    if (entry.from_state !== null) item.from = entry.from_state;
    item.to = entry.to_state;
    item.actor = entry.actor;
    const note = json(entry.data)?.note;
    if (typeof note === "string") item.note = note;
    return item;
  });
  return fm;
}

/**
 * The whole snapshot text. The body is `content` verbatim when it is a JSON
 * string, else a fenced `json` block, two-space indentation, keys sorted.
 * @param {ActionRow} row
 * @param {ActionLogRow[]} log
 * @param {string} timezone
 * @returns {string}
 */
export function snapshotText(row, log, timezone) {
  const content = json(row.content);
  const body =
    typeof content === "string"
      ? content
      : `\`\`\`json\n${JSON.stringify(sortKeys(content), null, 2)}\n\`\`\`\n`;
  const fm = serialiseFrontMatter(
    snapshotFrontMatter(row, log, timezone),
    KIND,
  );
  return prepareDocument(`---\n${fm}---\n${body}`, KIND);
}

/**
 * The action snapshot renderer: rewrites `actions/<yyyy-mm>/<id>.md` whole
 * from the rows for every `action.state` event it is given. The runner
 * hands it the transitions that have a card Log or journal line; the write
 * path hands it the others directly.
 * @param {SnapshotRendererOptions} options
 */
export function createSnapshotRenderer(options) {
  const { store, state, dataDir } = options;
  const zone = zoneGetter(options.timezone);

  /**
   * @param {string[]} ids
   * @returns {{ row: ActionRow, log: ActionLogRow[] }[]}
   */
  function readActions(ids) {
    const reader = state.openReader();
    try {
      const getRow = reader.db.prepare("SELECT * FROM actions WHERE id = ?");
      const getLog = reader.db.prepare(
        "SELECT * FROM actions_log WHERE action_id = ? ORDER BY seq",
      );
      /** @type {{ row: ActionRow, log: ActionLogRow[] }[]} */
      const out = [];
      for (const id of ids) {
        const row = /** @type {ActionRow | undefined} */ (getRow.get(id));
        if (!row) continue;
        out.push({
          row,
          log: /** @type {ActionLogRow[]} */ (
            /** @type {unknown} */ (getLog.all(id))
          ),
        });
      }
      return out;
    } finally {
      reader.close();
    }
  }

  /**
   * Writes the snapshots of the given actions that differ from their rows.
   * With `invalid`, an action whose snapshot fails its schema is added to it
   * and skipped instead of failing the call.
   * @param {string[]} ids
   * @param {Set<string>} [invalid]
   * @returns {Promise<string[]>} The paths written.
   */
  async function writeSnapshots(ids, invalid) {
    const timezone = zone();
    /** @type {string[]} */
    const written = [];
    for (const { row, log } of readActions(ids)) {
      const rel = snapshotPath(row.id, Number(row.created_at));
      const file = path.join(dataDir, ...rel.split("/"));
      try {
        const text = snapshotText(row, log, timezone);
        const current = await store.read(file);
        if (current?.text === text) continue;
        await store.write(file, text, KIND);
      } catch (err) {
        if (!invalid || /** @type {any} */ (err)?.code !== "invalid") throw err;
        invalid.add(row.id);
        continue;
      }
      written.push(file);
    }
    return written;
  }

  return {
    name: "snapshots",
    /** @param {EventRecord} event */
    applies(event) {
      return event.type === "action.state";
    },
    /**
     * Rewrites the snapshots of the actions the events name. An action whose
     * snapshot fails validation (`invalid`) holds its events; the other
     * actions still render.
     * @param {EventRecord[]} events
     * @returns {Promise<{ held: number[] }>}
     */
    async render(events) {
      const mine = events.filter((e) => e.type === "action.state");
      const ids = [...new Set(mine.map((e) => String(e.data.action_id)))];
      /** @type {Set<string>} */
      const invalid = new Set();
      await writeSnapshots(ids, invalid);
      return {
        held: mine
          .filter((e) => invalid.has(String(e.data.action_id)))
          .map((e) => e.seq),
      };
    },
    /**
     * Rewrites one action's snapshot when it differs from the rows.
     * @param {string} id
     * @returns {Promise<string | null>} The path written, or null.
     */
    async writeSnapshot(id) {
      const [file] = await writeSnapshots([id]);
      return file ?? null;
    },
    /**
     * Rewrites every action snapshot that differs from its rows, as at
     * start-up (state.md section 3).
     * @returns {Promise<string[]>} The paths written.
     */
    async repairSnapshots() {
      const reader = state.openReader();
      let ids;
      try {
        ids = reader.db
          .prepare("SELECT id FROM actions ORDER BY created_at, id")
          .all()
          .map((r) => String(r.id));
      } finally {
        reader.close();
      }
      return writeSnapshots(ids);
    },
  };
}
