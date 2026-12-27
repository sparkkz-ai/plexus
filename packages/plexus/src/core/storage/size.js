// The size report (behaviour `storage.md`, data `operations.md` section 3.3):
// `core:size-report`, `storage.report` and the doctor `size` finding.

import fs from "node:fs/promises";
import path from "node:path";
import { settingsOf, timezoneOf } from "../records/jobs.js";
import { isoWithOffset } from "../time/index.js";

/**
 * @typedef {import("../records/jobs.js").JobsDeps} JobsDeps
 * @typedef {{ git: number, attachments: number, database: number, logs: number, other: number }} Areas
 * @typedef {{ at: string, bytes: Areas, total: number }} SizeReport
 */

export const SIZE_REPORT_ENTRY = "core:size-report";
export const SIZE_FIX =
  "Lower retention, or compact history from the dashboard";
/** The unit of `storage.warn_size_gb`, as `board.show` reads it. */
const GB = 1e9;
const REUSE_MS = 10 * 60_000;
const DATABASE_FILES = new Set(["state.db", "state.db-wal", "state.db-shm"]);

/**
 * The area a data-folder file belongs to.
 * @param {string[]} parts Path segments relative to the data folder.
 * @returns {keyof Areas}
 */
function areaOf(parts) {
  if (parts[0] === ".git") return "git";
  if (parts[0] === ".plexus") {
    if (parts.length === 2 && DATABASE_FILES.has(parts[1])) return "database";
    if (parts[1] === "backups") return "database";
    if (parts[1] === "logs") return "logs";
    return "other";
  }
  if (parts[0] === "jobs" || parts[0] === "archive") {
    const i = parts.indexOf("runs");
    if (i > 0 && parts[i + 2] === "attachments" && parts.length > i + 3) {
      return "attachments";
    }
  }
  return "other";
}

/**
 * Bytes in the data folder by area, not following links.
 * @param {string} dataDir
 * @returns {Promise<Areas>}
 */
export async function measureSize(dataDir) {
  /** @type {Areas} */
  const bytes = { git: 0, attachments: 0, database: 0, logs: 0, other: 0 };
  /** @param {string} dir @param {string[]} parts */
  async function walk(dir, parts) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      const next = [...parts, e.name];
      if (e.isDirectory()) await walk(abs, next);
      else if (e.isFile()) {
        const st = await fs.lstat(abs).catch(() => null);
        if (st) bytes[areaOf(next)] += st.size;
      }
    }
  }
  await walk(dataDir, []);
  return bytes;
}

/** @param {Areas} bytes */
const totalOf = (bytes) => Object.values(bytes).reduce((a, b) => a + b, 0);

/** @param {Record<string, any>} settings */
export const thresholdOf = (settings) =>
  Math.round((settings.storage?.warn_size_gb ?? 2) * GB);

/**
 * Runs `core:size-report` once: measures and stores `meta.last_size_report`.
 * @param {JobsDeps} deps
 * @returns {Promise<SizeReport>}
 */
export async function runSizeReport(deps) {
  const bytes = await measureSize(deps.dataDir);
  /** @type {SizeReport} */
  const report = {
    at: isoWithOffset(deps.clock.nowMs(), timezoneOf(deps)),
    bytes,
    total: totalOf(bytes),
  };
  await deps.state.writeTransaction((tx) => {
    tx.db
      .prepare(
        `INSERT INTO meta (key, value) VALUES ('last_size_report', ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .run(JSON.stringify(report));
  });
  return report;
}

/**
 * The stored report when it is under 10 minutes old.
 * @param {JobsDeps} deps
 * @returns {SizeReport | null}
 */
function recentReport(deps) {
  const row = /** @type {{ value: string } | undefined} */ (
    deps.state.db
      .prepare("SELECT value FROM meta WHERE key = 'last_size_report'")
      .get()
  );
  if (!row) return null;
  try {
    const report = JSON.parse(row.value);
    const age = deps.clock.nowMs() - Date.parse(report.at);
    return age >= 0 && age < REUSE_MS ? report : null;
  } catch {
    return null;
  }
}

/** @param {number} n */
function human(n) {
  if (n >= GB) return `${(n / GB).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)} KB`;
  return `${n} B`;
}

/**
 * The doctor `size` finding for a report, or null under the threshold.
 * @param {SizeReport} report
 * @param {Record<string, any>} settings
 */
export function sizeFinding(report, settings) {
  if (!(report.total > thresholdOf(settings))) return null;
  const areas = Object.entries(report.bytes)
    .map(([name, n]) => `${name} ${human(n)}`)
    .join(", ");
  return {
    check: "size",
    severity: "warn",
    message: `The data folder holds ${human(report.total)}, above storage.warn_size_gb: ${areas}.`,
    fix: SIZE_FIX,
  };
}

/** The commands this module answers. */
export const STORAGE_COMMANDS = Object.freeze(["storage.report"]);

/**
 * The `storage.report` handler.
 * @param {JobsDeps} deps
 */
export function createStorageHandlers(deps) {
  return {
    "storage.report": async () => {
      const report = recentReport(deps) ?? (await runSizeReport(deps));
      const threshold = thresholdOf(settingsOf(deps));
      const { git, attachments, database, logs } = report.bytes;
      return {
        areas: { git, attachments, database, logs },
        total: report.total,
        threshold,
        warn: report.total > threshold,
      };
    },
  };
}
