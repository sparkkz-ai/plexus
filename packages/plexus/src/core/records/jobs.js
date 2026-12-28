// Reading jobs: where their folders are, loading and parsing cards, and the
// API views `JobSummary` and `Job` (registry `$defs`).

import fs from "node:fs/promises";
import path from "node:path";
import { parseDocument } from "../store/documents/index.js";
import { isoWithOffset } from "../time/index.js";
import { jobRuns, summaryOf as runSummaryOf } from "./runs.js";
import { toSession } from "./sessions.js";

export const CARD_KIND = "Job card";

/**
 * @typedef {import("../store/documents/kinds.js").KindOptions} KindOptions
 * @typedef {import("../store/documents/parse.js").ParsedDocument} ParsedDocument
 *
 * @typedef {object} JobType A resolved job type (`job-type.schema.json`).
 * @property {string} name
 * @property {Record<string, unknown>} [fields]
 * @property {{ name: string, mode: string, limit?: number, keep?: number }[]} [sections]
 *
 * @typedef {object} JobsDeps What the job commands read and write through.
 * @property {ReturnType<typeof import("../store/documents/index.js").createDocumentStore>} store
 * @property {import("../store/state/index.js").StateDb} state
 * @property {string} dataDir
 * @property {{ nowMs(): number }} clock
 * @property {() => Record<string, any>} [settings] Effective settings
 *   (config.md); `SETTINGS_DEFAULTS` when absent.
 * @property {(name: string) => JobType | undefined} [jobTypes] The layer
 *   resolver's job types; only the core type `task` when absent.
 * @property {() => (JobType & { layer?: string })[]} [listJobTypes] Every job
 *   type of the layer resolver, for `jobType.list`; only `task` when absent.
 * @property {PluginCaller} [plugins] The plugin supervisor, for the refs
 *   commands; no integrations when absent.
 * @property {(message: string, error: unknown) => void} [log] Server log.
 *
 * @typedef {object} PluginCaller
 * @property {() => string[]} ids
 * @property {(id: string) => { interface: string, state: string }} info
 * @property {(id: string, method: string, params: Record<string, unknown>) => Promise<Record<string, any>>} call
 * @property {(id: string) => Record<string, unknown>} [capabilities] The
 *   `capabilities` a plugin's last `describe` returned.
 *
 * @typedef {object} JobPlace Where a job's folder is.
 * @property {string} id
 * @property {string} dir Absolute folder.
 * @property {string} file Absolute path of `job.md`.
 * @property {boolean} archived
 *
 * @typedef {JobPlace & { text: string, rev: string, doc: ParsedDocument, front: Record<string, any> }} LoadedJob
 */

/** The job type core ships (`job-type.schema.json`: "Core ships task"). */
const TASK = Object.freeze({ name: "task", title: "Task" });

/** @param {string} name @returns {JobType | undefined} */
export function coreJobTypes(name) {
  return name === TASK.name ? TASK : undefined;
}

/**
 * Kind options of a job type, for parsing and writing its card.
 * @param {JobType | undefined} type
 * @returns {KindOptions | undefined}
 */
export function kindOptionsOf(type) {
  return type?.sections ? { jobType: { sections: type.sections } } : undefined;
}

/** @param {string} p */
async function isFile(p) {
  try {
    return (await fs.stat(p)).isFile();
  } catch (err) {
    if (/** @type {any} */ (err)?.code === "ENOENT") return false;
    throw err;
  }
}

/**
 * Names of the sub-folders of a folder; none when it does not exist.
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
async function subFolders(dir) {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch (err) {
    if (/** @type {any} */ (err)?.code === "ENOENT") return [];
    throw err;
  }
}

/**
 * Names of the regular files in a folder, sorted; none when it does not exist.
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
export async function fileNames(dir) {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile())
      .map((e) => e.name)
      .sort();
  } catch (err) {
    if (/** @type {any} */ (err)?.code === "ENOENT") return [];
    throw err;
  }
}

/**
 * @param {string} dataDir
 * @param {string} id
 * @returns {JobPlace}
 */
export function livePlace(dataDir, id) {
  const dir = path.join(dataDir, "jobs", id);
  return { id, dir, file: path.join(dir, "job.md"), archived: false };
}

/**
 * Finds a job in `jobs/` or `archive/<yyyy>/`; null when neither holds it.
 * @param {string} dataDir
 * @param {string} id
 * @returns {Promise<JobPlace | null>}
 */
export async function findJob(dataDir, id) {
  const live = livePlace(dataDir, id);
  if (await isFile(live.file)) return live;
  const archive = path.join(dataDir, "archive");
  for (const year of await subFolders(archive)) {
    const dir = path.join(archive, year, id);
    const file = path.join(dir, "job.md");
    if (await isFile(file)) return { id, dir, file, archived: true };
  }
  return null;
}

/**
 * Every job folder holding a `job.md`: live jobs, then archived ones when
 * asked for.
 * @param {string} dataDir
 * @param {{ archived?: boolean }} [opts]
 * @returns {Promise<JobPlace[]>}
 */
export async function listPlaces(dataDir, opts = {}) {
  /** @type {JobPlace[]} */
  const out = [];
  for (const id of await subFolders(path.join(dataDir, "jobs"))) {
    const place = livePlace(dataDir, id);
    if (await isFile(place.file)) out.push(place);
  }
  if (opts.archived) {
    const archive = path.join(dataDir, "archive");
    for (const year of await subFolders(archive)) {
      for (const id of await subFolders(path.join(archive, year))) {
        const dir = path.join(archive, year, id);
        const file = path.join(dir, "job.md");
        if (await isFile(file)) out.push({ id, dir, file, archived: true });
      }
    }
  }
  return out;
}

/**
 * Reads and parses a job card, with its job type's sections when the type
 * declares any.
 * @param {JobsDeps} deps
 * @param {JobPlace} place
 * @returns {Promise<LoadedJob | null>} Null when the file is gone.
 */
export async function loadJob(deps, place) {
  const read = await deps.store.read(place.file);
  if (!read) return null;
  let doc = parseDocument(read.text, CARD_KIND);
  const front = /** @type {Record<string, any>} */ (doc.frontMatter ?? {});
  const opts = kindOptionsOf((deps.jobTypes ?? coreJobTypes)(front.type));
  if (opts) doc = parseDocument(read.text, CARD_KIND, opts);
  return {
    ...place,
    text: read.text,
    rev: read.rev,
    doc,
    front: /** @type {Record<string, any>} */ (doc.frontMatter ?? {}),
  };
}

/**
 * The open project a job belongs to: the id in its `project` key when that
 * names a live job of type `project` that is not done; null otherwise (no
 * key, or a done or archived project: the job is then an ordinary card).
 * @param {JobsDeps} deps
 * @param {string} id
 * @returns {Promise<string | null>}
 */
export async function openProjectOf(deps, id) {
  const place = await findJob(deps.dataDir, id);
  const job = place ? await loadJob(deps, place) : null;
  const key = job?.front.project;
  if (typeof key !== "string" || key === "") return null;
  const target = await findJob(deps.dataDir, key);
  if (!target || target.archived) return null;
  const project = await loadJob(deps, target);
  return project?.front.type === "project" && project.front.status !== "done"
    ? key
    : null;
}

/**
 * The project whose send policy applies to a job: the job itself when it is
 * a project, else its open project, or null.
 * @param {JobsDeps} deps
 * @param {string} id
 * @returns {Promise<string | null>}
 */
export async function policyProjectOf(deps, id) {
  const place = await findJob(deps.dataDir, id);
  const job = place ? await loadJob(deps, place) : null;
  return job?.front.type === "project" ? id : openProjectOf(deps, id);
}

/**
 * The job whose orchestrator receives news about a job: its open project, or
 * the job itself (behaviour `runs-sessions.md`, orchestrator box).
 * @param {JobsDeps} deps
 * @param {string} id
 * @returns {Promise<string>}
 */
export async function orchestratorJobOf(deps, id) {
  return (await openProjectOf(deps, id)) ?? id;
}

/**
 * The ids of the open jobs whose `project` key is `project`, sorted.
 * @param {JobsDeps} deps
 * @param {string} project
 * @returns {Promise<string[]>}
 */
export async function projectTasksOf(deps, project) {
  return (await loadJobs(deps))
    .filter((j) => j.front.project === project && j.front.status !== "done")
    .map((j) => j.id)
    .sort();
}

/**
 * Loads every job, skipping cards that no longer parse (a hand edit broke
 * them; `doctor` reports those).
 * @param {JobsDeps} deps
 * @param {{ archived?: boolean }} [opts]
 * @returns {Promise<LoadedJob[]>}
 */
export async function loadJobs(deps, opts = {}) {
  /** @type {LoadedJob[]} */
  const out = [];
  for (const place of await listPlaces(deps.dataDir, opts)) {
    try {
      const job = await loadJob(deps, place);
      if (job) out.push(job);
    } catch (err) {
      if (/** @type {any} */ (err)?.code !== "invalid") throw err;
    }
  }
  return out;
}

/**
 * Per-job state from the database: unresolved requests and the time of the
 * last event.
 * @param {JobsDeps} deps
 * @returns {{ pending: Map<string, number>, lastEvent: Map<string, number> }}
 */
export function jobStats(deps) {
  const db = deps.state.db;
  /** @type {Map<string, number>} */
  const pending = new Map();
  for (const row of db
    .prepare(
      // A question to a session counts only while that session can answer it,
      // and one to a quick session leaves no trace on the card.
      `SELECT m.job, COUNT(*) AS n FROM messages m
       LEFT JOIN sessions s ON m.mailbox = 'session:' || s.id
       WHERE m.kind = 'request' AND m.resolved_at IS NULL AND m.job IS NOT NULL
         AND (m.mailbox NOT LIKE 'session:%'
              OR (s.state IN ('starting', 'live') AND s.role <> 'quick'))
       GROUP BY m.job`,
    )
    .all()) {
    pending.set(String(row.job), Number(row.n));
  }
  /** @type {Map<string, number>} */
  const lastEvent = new Map();
  for (const row of db
    .prepare(
      "SELECT job, MAX(ts) AS ts FROM events WHERE job IS NOT NULL GROUP BY job",
    )
    .all()) {
    lastEvent.set(String(row.job), Number(row.ts));
  }
  return { pending, lastEvent };
}

/** @param {JobsDeps} deps */
export function settingsOf(deps) {
  return deps.settings?.() ?? {};
}

/** @param {{ system: string, kind: string, id: string }} r */
export const refKey = (r) => `${r.system}:${r.kind}:${r.id}`;

/**
 * Writes to the server log, or stderr without one.
 * @param {JobsDeps} deps
 * @param {string} message
 * @param {unknown} [error]
 */
export function logOf(deps, message, error = null) {
  (deps.log ?? ((m) => process.stderr.write(`${m}\n`)))(message, error);
}

/** @param {JobsDeps} deps */
export function timezoneOf(deps) {
  return settingsOf(deps).timezone ?? "system";
}

/**
 * The job's last change: its last event, or its creation when later.
 * @param {JobsDeps} deps
 * @param {LoadedJob} job
 * @param {number | undefined} lastEvent
 */
export function updatedOf(deps, job, lastEvent) {
  const created = Date.parse(job.front.created);
  if (lastEvent === undefined || lastEvent <= created) return job.front.created;
  return isoWithOffset(lastEvent, timezoneOf(deps));
}

/**
 * Registry `JobSummary`.
 * @param {LoadedJob} job
 * @param {{ updated: string, pending: number }} extra
 */
export function summaryOf(job, extra) {
  const fm = job.front;
  return {
    id: job.id,
    type: fm.type,
    status: fm.status,
    ...(fm.outcome === undefined ? {} : { outcome: fm.outcome }),
    title: fm.title,
    labels: [...(fm.labels ?? [])],
    ...(fm.project === undefined ? {} : { project: fm.project }),
    refs: (fm.refs ?? []).map((/** @type {any} */ r) => ({
      system: r.system,
      kind: r.kind,
      id: r.id,
      role: r.role,
    })),
    ...(fm.waiting_on === undefined ? {} : { waiting_on: fm.waiting_on }),
    rank: fm.rank,
    created: fm.created,
    updated: extra.updated,
    pending: extra.pending,
    archived: job.archived,
    rev: job.rev,
  };
}

/**
 * The summary of one job, with its state from the database.
 * @param {JobsDeps} deps
 * @param {LoadedJob} job
 */
export function summarise(deps, job) {
  const { pending, lastEvent } = jobStats(deps);
  return summaryOf(job, {
    updated: updatedOf(deps, job, lastEvent.get(job.id)),
    pending: pending.get(job.id) ?? 0,
  });
}

/**
 * Registry `Job`: the summary plus fields, ext, sections, charter, notes,
 * runs, sessions and the note asked for.
 * @param {JobsDeps} deps
 * @param {LoadedJob} job
 * @param {{ name: string, text: string } | null} note
 */
export async function jobView(deps, job, note) {
  /** @type {Record<string, string>} */
  const sections = {};
  for (const s of job.doc.sections) sections[s.name] = s.body;
  const charter = await deps.store.read(path.join(job.dir, "charter.md"));
  return {
    ...summarise(deps, job),
    fields: structuredClone(job.front.fields ?? {}),
    ext: structuredClone(job.front.ext ?? {}),
    sections,
    charter: charter ? charter.text : null,
    notes: await fileNames(path.join(job.dir, "notes")),
    runs: await runsOf(deps, job),
    sessions: sessionsOf(deps, job.id),
    note,
  };
}

/**
 * The job's `RunSummary` list, newest first as `run.list` orders it.
 * @param {JobsDeps} deps
 * @param {LoadedJob} job
 */
async function runsOf(deps, job) {
  /** @param {{ run: string, created: string }} r */
  const key = (r) => [
    -Date.parse(r.created),
    -Number(/[0-9]+$/.exec(r.run)?.[0] ?? 0),
    r.run,
  ];
  const runs = (await jobRuns(deps.store, job.dir)).map((r) => ({
    r,
    k: key(r),
  }));
  runs.sort((a, b) => {
    for (let i = 0; i < a.k.length; i++) {
      if (a.k[i] !== b.k[i]) return a.k[i] < b.k[i] ? -1 : 1;
    }
    return 0;
  });
  return runs.map((x) => runSummaryOf(x.r));
}

/**
 * The job's `Session` list, newest first as `session.list` orders it.
 * @param {JobsDeps} deps
 * @param {string} id
 */
function sessionsOf(deps, id) {
  const db = deps.state.db;
  const rows = db
    .prepare(
      "SELECT * FROM sessions WHERE job = ? ORDER BY created_at DESC, rowid DESC",
    )
    .all(id);
  const options = { timezone: timezoneOf(deps), nowMs: deps.clock.nowMs() };
  return rows.map((r) => toSession(db, /** @type {any} */ (r), options));
}
