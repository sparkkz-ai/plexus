// Run folders and `run.json` (data `documents.md` section 6): where a run
// lives, reading and writing its record, the `RunSummary` view, and the
// listing of a job's runs.

import fs from "node:fs/promises";
import path from "node:path";
import { isoWithOffset } from "../render/time.js";
import { validate } from "../schemas/index.js";

export const RUN_RECORD_KIND = "Run record";

/** `run.json` keys in schema order (documents.md 6.3). */
const RECORD_KEYS = [
  "job",
  "run",
  "status",
  "tier",
  "session",
  "parent",
  "continues",
  "placement",
  "created",
  "started",
  "ended",
];

/** `RunSummary` keys (registry `$defs/RunSummary`). */
const SUMMARY_KEYS = [
  "job",
  "run",
  "status",
  "tier",
  "session",
  "parent",
  "created",
  "started",
  "ended",
];

/**
 * @typedef {object} RunRecord The content of `run.json`.
 * @property {string} job
 * @property {string} run
 * @property {"planned" | "running" | "done" | "partial" | "failed" | "abandoned"} status
 * @property {string} tier
 * @property {string | null} session
 * @property {string | null} parent
 * @property {string} [continues]
 * @property {Record<string, string> | null} placement Null until the run has
 *   started (SCR-066).
 * @property {string} created
 * @property {string | null} started
 * @property {string | null} ended
 *
 * @typedef {object} RunPlace
 * @property {string} dir Absolute run folder.
 * @property {string} record Absolute path of `run.json`.
 * @property {string} brief Absolute path of `brief.md`.
 * @property {string} report Absolute path of `report.md`.
 *
 * @typedef {{ read(file: string): Promise<{ text: string } | null> }} Reader
 */

/**
 * @param {string} jobDir Absolute job folder.
 * @param {string} run
 * @returns {RunPlace}
 */
export function runPlace(jobDir, run) {
  const dir = path.join(jobDir, "runs", run);
  return {
    dir,
    record: path.join(dir, "run.json"),
    brief: path.join(dir, "brief.md"),
    report: path.join(dir, "report.md"),
  };
}

/**
 * The parts of a run id: its series ("" for none) and number.
 * @param {string} run
 * @returns {{ series: string, n: number } | null}
 */
export function parseRunId(run) {
  const m = /^(?:(.+)-)?([1-9][0-9]*)$/.exec(run);
  return m ? { series: m[1] ?? "", n: Number(m[2]) } : null;
}

/**
 * Names of the run folders of a job; none when it has no `runs/`.
 * @param {string} jobDir
 * @returns {Promise<string[]>}
 */
async function runIds(jobDir) {
  try {
    const entries = await fs.readdir(path.join(jobDir, "runs"), {
      withFileTypes: true,
    });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch (err) {
    if (/** @type {any} */ (err)?.code === "ENOENT") return [];
    throw err;
  }
}

/**
 * The next run id of a series (data README section 4).
 * @param {string} jobDir
 * @param {string | undefined} series
 */
export async function nextRunId(jobDir, series) {
  let high = 0;
  for (const id of await runIds(jobDir)) {
    const p = parseRunId(id);
    if (p && p.series === (series ?? "")) high = Math.max(high, p.n);
  }
  return series ? `${series}-${high + 1}` : String(high + 1);
}

/**
 * Reads a run's record; null when the run does not exist.
 * @param {Reader} store
 * @param {RunPlace} place
 * @returns {Promise<RunRecord | null>}
 */
export async function readRecord(store, place) {
  const read = await store.read(place.record);
  return read ? JSON.parse(read.text) : null;
}

/**
 * Checks a record against `run.schema.json`, with SCR-066's rule that
 * `placement` is null until the run has started.
 * @param {Record<string, unknown>} record
 */
function checkRecord(record) {
  const value =
    record.placement === null && record.started === null
      ? { ...record, placement: { kind: "folder", path: "-" } }
      : record;
  const result = validate("run", value);
  if (!result.ok) {
    const e = result.errors[0];
    throw new Error(`run.json ${e.pointer || "/"}: ${e.message}`);
  }
}

/**
 * `run.json` text: two-space JSON, keys in schema order (documents.md 6.3).
 * @param {RunRecord} record
 */
export function recordText(record) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const key of RECORD_KEYS) {
    const value = /** @type {any} */ (record)[key];
    if (value !== undefined) out[key] = value;
  }
  checkRecord(out);
  return `${JSON.stringify(out, null, 2)}\n`;
}

/**
 * @param {RunRecord} record
 * @returns {Record<string, unknown>}
 */
export function summaryOf(record) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const key of SUMMARY_KEYS) out[key] = /** @type {any} */ (record)[key];
  return out;
}

/**
 * Now as a document time (documents.md 1.1).
 * @param {{ nowMs(): number }} clock
 * @param {string} timezone
 */
export function now(clock, timezone) {
  return isoWithOffset(clock.nowMs(), timezone);
}

/**
 * Every run record of a job, skipping folders without a readable record.
 * @param {Reader} store
 * @param {string} jobDir
 * @returns {Promise<RunRecord[]>}
 */
export async function jobRuns(store, jobDir) {
  /** @type {RunRecord[]} */
  const out = [];
  for (const id of await runIds(jobDir)) {
    try {
      const record = await readRecord(store, runPlace(jobDir, id));
      if (record) out.push(record);
    } catch {
      // A hand-broken run.json; doctor reports it.
    }
  }
  return out;
}

/**
 * Files below a folder, as `/`-separated paths relative to it; none when it
 * does not exist.
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
export async function filesBelow(dir) {
  /** @type {string[]} */
  const out = [];
  /** @param {string} sub */
  const walk = async (sub) => {
    let entries;
    try {
      entries = await fs.readdir(path.join(dir, sub), { withFileTypes: true });
    } catch (err) {
      if (/** @type {any} */ (err)?.code === "ENOENT") return;
      throw err;
    }
    for (const e of entries) {
      const rel = sub ? `${sub}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(rel);
      else if (e.isFile()) out.push(rel);
    }
  };
  await walk("");
  return out.sort();
}
