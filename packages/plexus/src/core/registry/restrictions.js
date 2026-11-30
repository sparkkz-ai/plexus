// Caller restrictions, step 4 of `invoke` (API README section 2.4).

import { roleRefusal } from "../roles/index.js";

/**
 * @typedef {import("./load.js").CommandEntry} CommandEntry
 * @typedef {import("./credentials.js").Caller} Caller
 * @typedef {import("./credentials.js").CredentialSource} CredentialSource
 */

/** Session states whose token is accepted. */
const ACTIVE = new Set(["starting", "live"]);

/** Non-read commands a poll session may call. */
const POLL_COMMANDS = new Set(["inbox.add", "cursor.set", "session.done"]);

/** Commands that need a poll session's token from the agent credential. */
const SOURCE_COMMANDS = new Set(["inbox.add", "cursor.set"]);

/** Non-read commands a reviewer session may call. */
const REVIEWER_COMMANDS = new Set(["outbox.approve", "outbox.reject"]);

/**
 * Commands that act on the caller's session, with the arg that, when given,
 * names another target instead.
 * @type {ReadonlyMap<string, string | null>}
 */
const OWN_SESSION = new Map([
  ["session.done", "session"],
  ["session.takeover", null],
  ["state.set", null],
  ["outbox.approveFromChat", null],
  ["mail.read", "box"],
  ["mail.ack", "box"],
]);

/**
 * @param {unknown} input
 * @param {string} key
 */
function has(input, key) {
  return (
    input !== null &&
    typeof input === "object" &&
    !Array.isArray(input) &&
    Object.hasOwn(input, key) &&
    /** @type {Record<string, unknown>} */ (input)[key] !== undefined
  );
}

/**
 * Step 4. Runs before the input is validated, so it reads the input
 * defensively.
 * @param {CommandEntry} entry
 * @param {unknown} input
 * @param {Caller} caller
 * @param {CredentialSource} credentials
 * @returns {Promise<string | null>} Why the call is refused, or null.
 */
export async function checkRestrictions(entry, input, caller, credentials) {
  const name = entry.name;
  /** @type {import("./credentials.js").SessionStanding | null} */
  let standing = null;
  if (caller.session !== undefined) {
    standing = await credentials.session(caller.session);
    if (!standing || !ACTIVE.has(standing.state)) {
      return `Session ${caller.session} is ${standing ? standing.state : "unknown"}; only a starting or live session may call commands.`;
    }
  }
  const read = entry.effect === "read";
  if (caller.role === "poll" && !read && !POLL_COMMANDS.has(name)) {
    return `A poll session may not call ${name}.`;
  }
  if (caller.role === "reviewer" && !read && !REVIEWER_COMMANDS.has(name)) {
    return `A reviewer session may not call ${name}.`;
  }
  const byRole = roleRefusal(name, caller.role);
  if (byRole !== null) return byRole;
  // Behaviour roles.md: a session reads only its own role's text.
  if (name === "role.show" && caller.session !== undefined) {
    const role = has(input, "role") ? /** @type {any} */ (input).role : null;
    if (role !== caller.role)
      return `A ${caller.role} session may read only its own role.`;
  }
  if (caller.credential !== "agent") return null;
  if (SOURCE_COMMANDS.has(name)) {
    if (caller.role !== "poll") {
      return `${name} needs the session token of a poll session.`;
    }
    const source = has(input, "source")
      ? /** @type {Record<string, unknown>} */ (input).source
      : undefined;
    if (!standing?.source || source !== standing.source) {
      return `This poll session may only call ${name} for its own source.`;
    }
  }
  if (OWN_SESSION.has(name) && caller.session === undefined) {
    const other = OWN_SESSION.get(name);
    if (!other || !has(input, other)) {
      return `${name} acts on the caller's session and needs a session token.`;
    }
  }
  return null;
}
