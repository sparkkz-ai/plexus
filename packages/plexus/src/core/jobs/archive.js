// The archive rule: `core:archive` moves done jobs past
// `jobs.archive_after_days` to `archive/<yyyy>/<id>/` (behaviour `jobs.md`,
// data README section 5.1).

import path from "node:path";
import { dayTime } from "../render/time.js";
import { loadJobs, settingsOf, timezoneOf } from "./read.js";

/**
 * @typedef {import("./read.js").JobsDeps} JobsDeps
 * @typedef {import("./read.js").LoadedJob} LoadedJob
 */

const ENTRY = "core:archive";
const ACTOR = `schedule:${ENTRY}`;
const DAY_MS = 86_400_000;

/**
 * The data-folder path of a job folder, with `/` separators.
 * @param {JobsDeps} deps
 * @param {string} dir
 */
export function dataPath(deps, dir) {
  return path.relative(deps.dataDir, dir).split(path.sep).join("/");
}

/**
 * Whether the job has a session that is not ended, an open action or a
 * proposed config proposal.
 * @param {JobsDeps} deps
 * @param {string} id
 */
function busy(deps, id) {
  const db = deps.state.db;
  return [
    "SELECT 1 FROM sessions WHERE job = ? AND state <> 'ended' LIMIT 1",
    "SELECT 1 FROM actions WHERE job = ? AND state NOT IN ('sent', 'discarded') LIMIT 1",
    "SELECT 1 FROM proposals WHERE job = ? AND state = 'proposed' LIMIT 1",
  ].some((sql) => db.prepare(sql).get(id) !== undefined);
}

/**
 * Runs `core:archive` once: one command and one commit per archived job.
 * A job whose move fails is logged and left in place.
 * @param {JobsDeps} deps
 * @param {{ run: (cmd: import("../store/write.js").WriteCommand) => Promise<unknown> }} writePath
 * @returns {Promise<string[]>} Ids of the jobs archived.
 */
export async function runArchive(deps, writePath) {
  const days = settingsOf(deps).jobs?.archive_after_days ?? 14;
  const cutoff = deps.clock.nowMs() - days * DAY_MS;
  const tz = timezoneOf(deps);
  /** @type {string[]} */
  const archived = [];
  for (const job of await loadJobs(deps)) {
    const closed = Date.parse(job.front.closed);
    if (job.front.status !== "done" || !(closed < cutoff)) continue;
    if (busy(deps, job.id)) continue;
    const year = dayTime(closed, tz).slice(0, 4);
    const to = path.join(deps.dataDir, "archive", year, job.id);
    const rel = dataPath(deps, to);
    try {
      await writePath.run({
        command: ENTRY,
        schedule: ENTRY,
        actor: ACTOR,
        job: job.id,
        detail: rel,
        async documents(docs) {
          await docs.move(job.dir, to);
        },
        rows: () => ({
          events: [
            {
              type: "job.archived",
              actor: ACTOR,
              job: job.id,
              data: { path: rel },
            },
          ],
        }),
      });
      archived.push(job.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      (deps.log ?? ((m) => process.stderr.write(`${m}\n`)))(
        `${ENTRY}: archiving ${job.id} failed: ${message}`,
        err,
      );
    }
  }
  return archived;
}
