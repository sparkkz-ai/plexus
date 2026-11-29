// Jobs: the board and the job commands (api `commands/jobs.md`, behaviour
// `jobs.md`).

import { boardShow } from "./board.js";
import { createJobCommands } from "./commands.js";

export { byRank, placeAt } from "./rank.js";
export { coreJobTypes, findJob, loadJob, loadJobs } from "./read.js";

/**
 * @typedef {import("./read.js").JobsDeps} JobsDeps
 * @typedef {import("./read.js").JobType} JobType
 */

/** The commands `createJobHandlers` answers. */
export const JOB_COMMANDS = Object.freeze([
  "board.show",
  "job.list",
  "job.show",
  "job.create",
  "job.move",
]);

/**
 * Handlers for `board.show`, `job.list`, `job.show`, `job.create` and
 * `job.move`.
 * @param {JobsDeps} deps
 * @returns {Record<string, import("../registry/handlers.js").Handler>}
 */
export function createJobHandlers(deps) {
  return { "board.show": boardShow(deps), ...createJobCommands(deps) };
}
