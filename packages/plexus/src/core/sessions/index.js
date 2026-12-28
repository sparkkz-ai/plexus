// The session registry (api `commands/sessions.md`, behaviour
// `runs-sessions.md`): the session commands, reconciliation and the
// `Session` view.

import { ASK_COMMANDS, createAskCommands } from "./ask.ts";
import {
  createSessionCommands as createStartCommands,
  SESSION_COMMANDS as START_COMMANDS,
} from "./commands.js";
import { createLifecycleCommands, LIFECYCLE_COMMANDS } from "./lifecycle.js";

export {
  leaseOf,
  OVERDUE_AFTER_MS,
  sessionView,
  toSession,
} from "../records/sessions.js";
export { expireStarting } from "./commands.js";
export { createSessionReconciler, createWorktreeSweep } from "./lifecycle.js";

/** The commands `createSessionCommands` answers. */
export const SESSION_COMMANDS = Object.freeze([
  ...START_COMMANDS,
  ...ASK_COMMANDS,
  ...LIFECYCLE_COMMANDS,
]);

/**
 * @param {import("./commands.js").SessionsDeps} deps
 * @returns {Record<string, import("../server/handlers.js").Handler>}
 */
export function createSessionCommands(deps) {
  return {
    ...createStartCommands(deps),
    ...createAskCommands(deps),
    ...createLifecycleCommands(deps),
  };
}
