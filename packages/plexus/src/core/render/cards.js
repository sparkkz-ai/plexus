import path from "node:path";
import { eventText, usesCardLog } from "../events/index.js";
import { shortUlid } from "../ids/index.js";
import { parseDocument } from "../store/documents/index.js";
import {
  compactEntries,
  historyWithEntries,
  LOG_KEEP,
  newEntries,
  sectionEntries,
} from "./compaction.js";
import { localDayTime } from "./journal.js";
import { dayTime, zoneGetter } from "./time.js";

const CARD_KIND = "Job card";
const CHARTER_KIND = "Charter";
const HISTORY_KIND = "History";
const OPEN_STATES = new Set(["starting", "live", "lost"]);
/** Ended sessions a Sessions section lists (documents.md 3.4). */
export const ENDED_SESSIONS_SHOWN = 5;

/**
 * @typedef {import("../events/index.js").EventRecord} EventRecord
 * @typedef {import("../store/documents/kinds.js").KindOptions} KindOptions
 *
 * @typedef {object} SessionRow
 * @property {string} id
 * @property {string} role
 * @property {string | null} job
 * @property {string | null} run
 * @property {string} name
 * @property {string} host
 * @property {string} state
 * @property {number} created_at
 * @property {number | null} started_at
 * @property {number | null} ended_at
 *
 * @typedef {object} CardRendererOptions
 * @property {ReturnType<typeof import("../store/documents/index.js").createDocumentStore>} store
 * @property {import("../store/state/index.js").StateDb} state
 * @property {string} dataDir
 * @property {string | (() => string)} timezone The `timezone` setting, or a getter read at each render.
 * @property {(job: string) => KindOptions | undefined} [kindOptions] The job's resolved job type, for its sections.
 */

/** @param {unknown} v */
const oneLine = (v) => String(v ?? "").replace(/\r\n|\r|\n/g, " ");

/**
 * The card Log entry of an event: `- <date> <HH:MM> <text>`
 * (documents.md 3.3).
 * @param {EventRecord} event
 * @param {string} timezone
 */
export function logEntry(event, timezone) {
  return `- ${dayTime(event.ts, timezone)} ${eventText(event)}`;
}

/**
 * The job whose card Log an event goes to: its envelope `job` (SCR-021),
 * or `data.job` for an event whose writer did not copy it.
 * @param {EventRecord} event
 * @returns {string | null}
 */
function eventJob(event) {
  const job = event.job ?? event.data?.job;
  return typeof job === "string" && job !== "" ? job : null;
}

/**
 * One Sessions line (documents.md 3.4):
 * `- <role> <short id> <state>[ run <run-id>], <host> "<name>", <since or range>`.
 * @param {SessionRow} row
 * @param {string} timezone
 */
export function sessionLine(row, timezone) {
  const start = row.started_at ?? row.created_at;
  let when;
  if (row.state === "ended" && row.ended_at !== null) {
    const a = localDayTime(start, timezone);
    const b = localDayTime(row.ended_at, timezone);
    when =
      a.day === b.day
        ? `${a.day} ${a.time}–${b.time}`
        : `${a.day} ${a.time}–${b.day} ${b.time}`;
  } else {
    when = `since ${dayTime(start, timezone)}`;
  }
  const run = row.run ? ` run ${oneLine(row.run)}` : "";
  return `- ${row.role} ${shortUlid(row.id)} ${row.state}${run}, ${oneLine(row.host)} "${oneLine(row.name)}", ${when}`;
}

/**
 * Sessions to list, in order: open sessions newest first, then the five most
 * recently ended, newest first.
 * @param {SessionRow[]} rows
 * @returns {SessionRow[]}
 */
export function listedSessions(rows) {
  const started = (/** @type {SessionRow} */ r) => r.started_at ?? r.created_at;
  const newest =
    (/** @type {(r: SessionRow) => number} */ key) =>
    (/** @type {SessionRow} */ a, /** @type {SessionRow} */ b) =>
      key(b) - key(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
  const open = rows.filter((r) => OPEN_STATES.has(r.state));
  const ended = rows.filter((r) => r.state === "ended");
  return [
    ...open.sort(newest(started)),
    ...ended
      .sort(newest((r) => r.ended_at ?? 0))
      .slice(0, ENDED_SESSIONS_SHOWN),
  ];
}

/**
 * The card renderer: the card Log (documents.md 3.3) with compaction to
 * `history.md` (section 4), the card Sessions section and the charter
 * Sessions section (3.4, 5).
 *
 * The runner hands it events with `rendered = 0`. A session or action event
 * that has neither a card Log nor a journal line is inserted rendered, so
 * the write path calls `render` (or `renderSessions`) with it directly.
 * @param {CardRendererOptions} options
 */
export function createCardRenderer(options) {
  const { store, state, dataDir } = options;
  const zone = zoneGetter(options.timezone);
  const kindOptions = options.kindOptions ?? (() => undefined);
  const jobFile = (/** @type {string} */ job, /** @type {string} */ name) =>
    path.join(dataDir, "jobs", job, name);

  /**
   * @template T
   * @param {(db: import("node:sqlite").DatabaseSync) => T} fn
   * @returns {T}
   */
  function withReader(fn) {
    // A separate connection sees only committed rows, and does not wait for
    // the write queue the caller may be running in.
    const reader = state.openReader();
    try {
      return fn(reader.db);
    } finally {
      reader.close();
    }
  }

  /**
   * Appends Log lines to a job's card, then compacts the Log into
   * `history.md`. A line among the last 20 entries of the job's Log (history
   * and card together) is skipped. A job without a card is skipped.
   * @param {string} job
   * @param {string[]} lines
   */
  async function appendLog(job, lines) {
    const cardPath = jobFile(job, "job.md");
    const card = await store.read(cardPath);
    if (!card) return;
    const ko = kindOptions(job);
    const cardLog = sectionEntries(
      parseDocument(card.text, CARD_KIND, ko),
      "Log",
    );
    const historyPath = jobFile(job, "history.md");
    const history = await store.read(historyPath);
    const historyLog = history
      ? sectionEntries(parseDocument(history.text, HISTORY_KIND, ko), "Log")
      : [];
    const added = newEntries([...historyLog, ...cardLog], lines);
    if (added.length === 0) return;
    const { kept, moved } = compactEntries([...cardLog, ...added], {
      keep: LOG_KEEP,
    });
    if (moved.length > 0) {
      const next = historyWithEntries(
        history?.text ?? null,
        job,
        "Log",
        moved,
        ko,
      );
      if (next !== null) {
        await store.write(historyPath, next, HISTORY_KIND, {
          expectRev: history?.rev ?? null,
          kindOptions: ko,
        });
      }
    }
    await store.setSection(cardPath, CARD_KIND, "Log", kept.join("\n"), {
      expectRev: card.rev,
      kindOptions: ko,
    });
  }

  /**
   * Writes one generated section when its body differs.
   * @param {string} file
   * @param {string} kind
   * @param {string[]} lines
   * @param {KindOptions | undefined} ko
   */
  async function writeSessions(file, kind, lines, ko) {
    const current = await store.read(file);
    if (!current) return;
    const doc = parseDocument(current.text, kind, ko);
    const body = lines.join("\n");
    const section = doc.sections.find((s) => s.name === "Sessions");
    if (section && section.body === body) return;
    await store.setSection(file, kind, "Sessions", body, {
      expectRev: current.rev,
      kindOptions: ko,
    });
  }

  /**
   * Re-renders the Sessions sections of a job's card and, when it exists,
   * its charter, from the `sessions` rows.
   * @param {string} job
   */
  async function renderSessions(job) {
    const rows = /** @type {SessionRow[]} */ (
      /** @type {unknown} */ (
        withReader((db) =>
          db.prepare("SELECT * FROM sessions WHERE job = ?").all(job),
        )
      )
    ).map((r) => ({
      ...r,
      created_at: Number(r.created_at),
      started_at: r.started_at === null ? null : Number(r.started_at),
      ended_at: r.ended_at === null ? null : Number(r.ended_at),
    }));
    const timezone = zone();
    const ko = kindOptions(job);
    const lines = (/** @type {SessionRow[]} */ list) =>
      listedSessions(list).map((r) => sessionLine(r, timezone));
    await writeSessions(jobFile(job, "job.md"), CARD_KIND, lines(rows), ko);
    await writeSessions(
      jobFile(job, "charter.md"),
      CHARTER_KIND,
      lines(rows.filter((r) => r.role === "job_orchestrator")),
      undefined,
    );
  }

  return {
    name: "cards",
    /** @param {EventRecord} event */
    applies(event) {
      return usesCardLog(event) || event.type.startsWith("session.");
    },
    /** @param {EventRecord[]} events */
    async render(events) {
      const timezone = zone();
      /** @type {Map<string, string[]>} */
      const logs = new Map();
      /** @type {Set<string>} */
      const sessionJobs = new Set();
      /** @type {string[]} */
      const sessionIds = [];
      for (const event of events) {
        if (usesCardLog(event)) {
          const job = eventJob(event);
          if (job) {
            const lines = logs.get(job) ?? [];
            lines.push(logEntry(event, timezone));
            logs.set(job, lines);
          }
        }
        if (event.type.startsWith("session.")) {
          if (event.job) sessionJobs.add(event.job);
          else if (event.session) sessionIds.push(event.session);
        }
      }
      for (const [job, lines] of logs) await appendLog(job, lines);
      if (sessionIds.length > 0) {
        withReader((db) => {
          const get = db.prepare("SELECT job FROM sessions WHERE id = ?");
          for (const id of sessionIds) {
            const row = /** @type {{ job: string | null } | undefined} */ (
              get.get(id)
            );
            if (row?.job) sessionJobs.add(row.job);
          }
        });
      }
      for (const job of sessionJobs) await renderSessions(job);
    },
    appendLog,
    renderSessions,
  };
}
