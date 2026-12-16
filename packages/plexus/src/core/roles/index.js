// Server-side role rules (behaviour `roles.md`, "Server-side role rules").
// Most cells of that table follow from the credential, the caller rules in
// `registry/restrictions.js` and the lease checks in the commands. What is
// left is here: the commands only an orchestrating role may call. Step 4 of
// `invoke` asks `roleRefusal`.

/**
 * Commands refused to a session whose role is not listed. The agent file
 * token names no role and is not limited here.
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const ROLE_ONLY = Object.freeze({
  "outbox.approveFromChat": ["job_orchestrator", "orchestrator"],
  "session.takeover": ["job_orchestrator", "orchestrator"],
  "state.set": ["orchestrator"],
  "inbox.accept": ["job_orchestrator", "orchestrator"],
  "inbox.dismiss": ["job_orchestrator", "orchestrator"],
  "inbox.restore": ["job_orchestrator", "orchestrator"],
});

/** Non-read commands a poll session may call. */
export const POLL_COMMANDS = new Set([
  "inbox.add",
  "cursor.set",
  "session.done",
]);

/** Commands that need a poll session's token from the agent credential. */
export const SOURCE_COMMANDS = new Set(["inbox.add", "cursor.set"]);

/** Non-read commands a reviewer session may call. */
export const REVIEWER_COMMANDS = new Set(["outbox.approve", "outbox.reject"]);

/**
 * Whether a session of `role` can ever call the command: the static part of
 * the server-side role rules, which `tools/list` uses to hide the rest.
 * Per-call checks (own run, lease holder, own source) still apply at call time.
 * @param {{ name: string, effect: string }} entry
 * @param {string} role
 */
export function roleMayCall(entry, role) {
  const read = entry.effect === "read";
  if (role === "poll" && !read && !POLL_COMMANDS.has(entry.name)) return false;
  if (role === "reviewer" && !read && !REVIEWER_COMMANDS.has(entry.name)) {
    return false;
  }
  if (SOURCE_COMMANDS.has(entry.name) && role !== "poll") return false;
  return roleRefusal(entry.name, role) === null;
}

/**
 * @param {string} command
 * @param {string | undefined} role The caller's session role.
 * @returns {string | null} Why the call is refused, or null.
 */
export function roleRefusal(command, role) {
  const allowed = ROLE_ONLY[command];
  if (allowed === undefined || role === undefined || allowed.includes(role)) {
    return null;
  }
  return `A ${role} session may not call ${command}.`;
}
