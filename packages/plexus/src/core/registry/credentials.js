// The credential source: how `invoke` authenticates a caller (step 2) and
// reads the standing of the caller's session (step 4). SV-2 implements it
// with real tokens; until then the server uses `createTestCredentialSource`.

/**
 * @typedef {import("./load.js").CredentialKind} CredentialKind
 * @typedef {"orchestrator" | "job_orchestrator" | "worker" | "poll" | "reviewer"} Role
 * @typedef {"dashboard" | "tray" | "cli" | "mcp" | "other"} Client
 *
 * @typedef {object} Presented What a request presents (API README 2.2).
 * @property {string} [token] The bearer token.
 * @property {string} [cookie] The `plexus_session` cookie value.
 *
 * @typedef {object} Identity What a credential identifies (2.3), before
 *   `client` is added. `session` and `role` are set for a session token and a
 *   reviewer token only.
 * @property {CredentialKind} credential
 * @property {string} [session]
 * @property {Role} [role]
 *
 * @typedef {Identity & { client: Client }} Caller The caller (2.3).
 *
 * @typedef {object} SessionStanding What step 4 needs about a session.
 * @property {string} state The session's state (`starting`, `live`, `lost`, ...).
 * @property {string | null} [source] For a poll session, the agent-run
 *   source id (`<package>/<source>`) its schedule entry runs.
 *
 * @typedef {object} CredentialSource
 * @property {(presented: Presented) => Identity | null | Promise<Identity | null>} authenticate
 *   Step 2. Null when no valid credential was presented.
 * @property {(session: string) => SessionStanding | null | Promise<SessionStanding | null>} session
 *   Step 4. Null for an unknown session.
 */

/**
 * A credential source over fixed tables, for tests and for the server until
 * SV-2. The maps are read on every call, so a test may change them.
 * @param {object} tables
 * @param {Map<string, Identity>} [tables.tokens] Bearer token to identity.
 * @param {Map<string, Identity>} [tables.cookies] Cookie value to identity.
 * @param {Map<string, SessionStanding>} [tables.sessions] Session id to standing.
 * @returns {CredentialSource}
 */
export function createTestCredentialSource(tables = {}) {
  const tokens = tables.tokens ?? new Map();
  const cookies = tables.cookies ?? new Map();
  const sessions = tables.sessions ?? new Map();
  return {
    authenticate(presented) {
      const found =
        (typeof presented?.token === "string" && tokens.get(presented.token)) ||
        (typeof presented?.cookie === "string" &&
          cookies.get(presented.cookie)) ||
        null;
      return found ? { ...found } : null;
    },
    session(id) {
      const found = sessions.get(id);
      return found ? { ...found } : null;
    },
  };
}
