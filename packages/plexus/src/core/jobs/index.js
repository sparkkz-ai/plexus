// Jobs: the board and the job commands (api `commands/jobs.md`, behaviour
// `jobs.md`).

import { boardShow } from "./board.js";
import { createJobCommands } from "./commands.js";
import { createEditCommands } from "./edit.js";
import { createRefCommands } from "./refs.js";
import { createReminderCommands } from "./reminders.js";
import { createTypeCommands } from "./types.js";

export { coreJobTypes, findJob, loadJob, loadJobs } from "../records/jobs.js";
export { runArchive } from "./archive.js";
export { createProjectCommands } from "./project.js";
export { byRank, placeAt } from "./rank.js";

/**
 * @typedef {import("../records/jobs.js").JobsDeps} JobsDeps
 * @typedef {import("../records/jobs.js").JobType} JobType
 */

/** The commands `createJobHandlers` answers. */
export const JOB_COMMANDS = Object.freeze([
  "board.show",
  "job.list",
  "job.show",
  "job.create",
  "job.move",
  "job.setFields",
  "job.setSection",
  "job.log",
  "job.decide",
  "job.addFile",
  "job.removeFile",
  "job.setCharter",
  "ref.parse",
  "ref.get",
  "reminder.add",
  "reminder.list",
  "reminder.done",
  "jobType.list",
]);

/** The project commands, which `createHandlers` wires to the table's `ref.get` and `mail.send`. */
export const PROJECT_COMMANDS = Object.freeze(["project.refresh"]);

/**
 * Handlers for the board, job, ref, reminder and job type commands.
 * @param {JobsDeps} deps
 * @returns {Record<string, import("../server/handlers.js").Handler>}
 */
export function createJobHandlers(deps) {
  return {
    "board.show": boardShow(deps),
    ...createJobCommands(deps),
    ...createEditCommands(deps),
    ...createRefCommands(deps),
    ...createReminderCommands(deps),
    ...createTypeCommands(deps),
  };
}
