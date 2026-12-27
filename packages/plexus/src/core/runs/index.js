// Runs: the run commands and start-up step R7 (api `commands/runs.md`,
// behaviour `runs-sessions.md`, data `documents.md` section 6).

import { createRunCommands } from "./commands.js";

export { RUN_RECORD_KIND } from "../records/runs.js";
export { abandonedRuns } from "./recovery.js";

/** The commands `createRunHandlers` answers. */
export const RUN_COMMANDS = Object.freeze([
  "run.create",
  "run.list",
  "run.show",
  "run.report",
  "run.abandon",
]);

/**
 * Handlers for the run commands. They use the job commands' store, clock and
 * settings.
 * @param {import("../records/jobs.js").JobsDeps} deps
 * @returns {Record<string, import("../server/handlers.js").Handler>}
 */
export function createRunHandlers(deps) {
  return createRunCommands(deps);
}
