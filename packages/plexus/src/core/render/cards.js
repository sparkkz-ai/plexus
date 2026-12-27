import path from "node:path";
import { eventText, usesCardLog } from "../events/index.js";
import { shortUlid } from "../ids/index.js";
import {
  parseDocument,
  prepareDocument,
  setSection,
} from "../store/documents/index.js";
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
 * The job an event goes to: its envelope `job` (SCR-021), or `data.job` for
 * an event whose writer did not copy it, or for a `session.*` event the job
 * of its `sessions` row.
 * @param {EventRecord} event
 * @param {Map<string, string | null>} sessionJob From `sessionJobs`.
 * @returns {string | null}
 */
function eventJob(event, sessionJob) {
  const job =
    event.job ??
    event.data?.job ??
    (event.type.startsWith("session.") && event.session
      ? sessionJob.get(event.session)
      : null);
  return typeof job === "string" && job !== "" ? job : null;
}

/**
 * @template T
 * @param {import("../store/state/index.js").StateDb} state
 * @param {(db: import("node:sqlite").DatabaseSync) => T} fn
 * @returns {T}
 */
function withReader(state, fn) {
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
 * The `sessions` row job of each `session.*` event without an envelope job.
 * @param {import("../store/state/index.js").StateDb} state
 * @param {EventRecord[]} events
 * @returns {Map<string, string | null>} Session id to job.
 */
function sessionJobs(state, events) {
  /** @type {Map<string, string | null>} */
  const out = new Map();
  const lookups = events.filter(
    (e) => e.type.startsWith("session.") && !e.job && e.session,
  );
  if (lookups.length === 0) return out;
  withReader(state, (db) => {
    const get = db.prepare("SELECT job FROM sessions WHERE id = ?");
    for (const e of lookups) {
      const id = /** @type {string} */ (e.session);
      const row = /** @type {{ job: string | null } | undefined} */ (
        get.get(id)
      );
      out.set(id, row?.job ?? null);
    }
  });
  return out;
}

/**
 * Renders each job's events with `fn`. A job whose file fails its schema,
 * grammar or a limit (`invalid`, documents.md 7) holds that job's events, so
 * they render once the file is fixed; other jobs still render, and any
 * other error fails the call.
 * @param {Map<string, number[]>} jobs Job to the seqs of its events.
 * @param {(job: string) => Promise<void>} fn
 * @returns {Promise<{ held: number[] }>}
 */
async function renderJobs(jobs, fn) {
  /** @type {number[]} */
  const held = [];
  for (const [job, seqs] of jobs) {
    try {
      await fn(job);
    } catch (err) {
      if (/** @type {any} */ (err)?.code !== "invalid") throw err;
      held.push(...seqs);
    }
  }
  return { held };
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
 * The Sessions renderer: the card Sessions section and the charter Sessions
 * section (documents.md 3.4, 5), re-rendered from the `sessions` rows for
 * every `session.*` event (state.md section 3, step 3).
 * @param {CardRendererOptions} options
 */
export function createSessionsRenderer(options) {
  const { store, state, dataDir } = options;
  const zone = zoneGetter(options.timezone);
  const kindOptions = options.kindOptions ?? (() => undefined);
  const jobFile = (/** @type {string} */ job, /** @type {string} */ name) =>
    path.join(dataDir, "jobs", job, name);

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
        withReader(state, (db) =>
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
    await writeSessions(
      jobFile(job, "job.md"),
      CARD_KIND,
      lines(rows.filter((r) => r.role !== "quick")),
      ko,
    );
    await writeSessions(
      jobFile(job, "charter.md"),
      CHARTER_KIND,
      lines(rows.filter((r) => r.role === "job_orchestrator")),
      undefined,
    );
  }

  return {
    name: "sessions",
    /** @param {EventRecord} event */
    applies(event) {
      return event.type.startsWith("session.");
    },
    /**
     * Re-renders the Sessions sections of each job the events name. A job
     * whose card or charter is `invalid` holds its `session.*` events.
     * @param {EventRecord[]} events
     * @returns {Promise<{ held: number[] }>}
     */
    async render(events) {
      const sessionJob = sessionJobs(state, events);
      /** @type {Map<string, number[]>} */
      const jobs = new Map();
      for (const event of events) {
        if (!event.type.startsWith("session.")) continue;
        const job = eventJob(event, sessionJob);
        if (job) jobs.set(job, [...(jobs.get(job) ?? []), event.seq]);
      }
      return renderJobs(jobs, renderSessions);
    },
    renderSessions,
  };
}

/**
 * The card renderer: the card Log (documents.md 3.3) with compaction to
 * `history.md` (section 4). Sessions sections are the Sessions renderer's;
 * `renderSessions` is kept here for callers that render them directly.
 *
 * The runner hands it events with `rendered = 0`.
 * @param {CardRendererOptions} options
 */
export function createCardRenderer(options) {
  const { store, state, dataDir } = options;
  const zone = zoneGetter(options.timezone);
  const kindOptions = options.kindOptions ?? (() => undefined);
  const jobFile = (/** @type {string} */ job, /** @type {string} */ name) =>
    path.join(dataDir, "jobs", job, name);
  const sessions = createSessionsRenderer(options);

  /**
   * Appends Log lines to a job's card, then compacts the Log into
   * `history.md`. A line among the last 20 entries of the job's Log (history
   * and card together) is skipped. A job without a card is skipped. The new
   * card is checked before `history.md` is written, so a card no write can
   * pass leaves both files alone.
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
    const body = kept.join("\n");
    prepareDocument(
      setSection(card.text, CARD_KIND, "Log", body, ko),
      CARD_KIND,
      ko,
    );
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
    await store.setSection(cardPath, CARD_KIND, "Log", body, {
      expectRev: card.rev,
      kindOptions: ko,
    });
  }

  return {
    name: "cards",
    applies: usesCardLog,
    /**
     * Appends each job's card Log entries. A job whose card or history is
     * `invalid` holds all of its card Log events, so its Log keeps its order
     * once the file is fixed; the other jobs still render.
     * @param {EventRecord[]} events
     * @returns {Promise<{ held: number[] }>}
     */
    async render(events) {
      const timezone = zone();
      const sessionJob = sessionJobs(state, events);
      /** @type {Map<string, { lines: string[], seqs: number[] }>} */
      const work = new Map();
      for (const event of events) {
        if (!usesCardLog(event)) continue;
        const job = eventJob(event, sessionJob);
        if (!job) continue;
        const w = work.get(job) ?? { lines: [], seqs: [] };
        w.lines.push(logEntry(event, timezone));
        w.seqs.push(event.seq);
        work.set(job, w);
      }
      return renderJobs(
        new Map([...work].map(([job, w]) => [job, w.seqs])),
        (job) => appendLog(job, /** @type {any} */ (work.get(job)).lines),
      );
    },
    appendLog,
    renderSessions: sessions.renderSessions,
  };
}
