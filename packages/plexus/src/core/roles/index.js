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
  "inbox.accept": ["job_orchestrator", "orchestrator"],
  "inbox.dismiss": ["job_orchestrator", "orchestrator"],
  "inbox.restore": ["job_orchestrator", "orchestrator"],
});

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
