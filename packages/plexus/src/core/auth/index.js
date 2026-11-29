// Credentials (API README section 2, behaviour `auth.md`): the credential
// source `invoke` authenticates with, `auth.whoami`, `auth.rotate`,
// `auth.signOut` and `auth.pairingLink`, and browser pairing. Token values never reach a result, event, error or log line.

import { knownSecrets } from "../secrets/redact.js";
import { USER_TOKEN } from "../secrets/store.js";
import { sessionView } from "../sessions/view.js";
import {
  defaultExecFile,
  ensureAgentToken,
  readAgentToken,
  writeAgentToken,
} from "./agent-file.js";
import { BROWSER_TTL_MS, createPairing } from "./pairing/index.js";
import { hashesEqual, mintToken, PREFIX, sha256Hex } from "./tokens.js";

export {
  agentTokenPath,
  ensureAgentToken,
  readAgentToken,
  writeAgentToken,
} from "./agent-file.js";
export { BROWSER_TTL_MS, CODE_TTL_MS } from "./pairing/index.js";
export { hashesEqual, mintToken, PREFIX, sha256Hex } from "./tokens.js";

/** The commands this module handles. */
export const AUTH_COMMANDS = Object.freeze([
  "auth.whoami",
  "auth.rotate",
  "auth.signOut",
  "auth.pairingLink",
]);

/**
 * @typedef {import("../registry/credentials.js").Identity} Identity
 * @typedef {import("../registry/credentials.js").CredentialSource} CredentialSource
 * @typedef {import("../registry/handlers.js").Handler} Handler
 * @typedef {import("../registry/handlers.js").HandlerContext} HandlerContext
 *
 * @typedef {Identity & { browser?: string }} UserIdentity A cookie caller
 *   also carries `browser`, the SHA-256 of its cookie (its row key).
 *
 * @typedef {object} AuthOptions
 * @property {string} dataDir
 * @property {Pick<import("../store/state/index.js").StateDb, "db" | "writeTransaction">} state
 * @property {Pick<import("../secrets/store.js").SecretStore, "get" | "set">} secrets
 * @property {{ nowMs(): number }} clock
 * @property {(size: number) => Buffer} randomBytes
 * @property {NodeJS.Platform} [platform]
 * @property {import("./agent-file.js").ExecFile} [execFile]
 * @property {(cookie: string) => UserIdentity | null | Promise<UserIdentity | null>} [cookie]
 *   Authenticates the `plexus_session` cookie. The default looks up an
 *   unexpired `browser_sessions` row and slides its expiry.
 * @property {() => number} [port] The server's port, for pairing links;
 *   7420 by default.
 * @property {(session: string) => string | null} [pollSource] The agent-run
 *   source a poll session's schedule entry runs (step 4); null by default.
 * @property {() => Record<string, any>} [settings] Effective settings; their
 *   `timezone` dates the `auth.whoami` Session, as the session commands do.
 */

/**
 * A document timestamp: to the second, with an offset.
 * @param {number} ms
 */
function timestamp(ms) {
  return `${new Date(ms).toISOString().slice(0, 19)}+00:00`;
}

/** @param {number | bigint} n */
const count = (n) => Number(n);

/**
 * @param {AuthOptions} options
 */
export function createAuth(options) {
  const { dataDir, state, secrets, clock } = options;
  const fileDeps = {
    platform: options.platform ?? process.platform,
    execFile: options.execFile ?? defaultExecFile,
    randomBytes: options.randomBytes,
  };
  const db = () => state.db;

  // Hashes of the two unbound tokens, loaded on first use and replaced by
  // `auth.rotate`. A missing token is not cached, so one created later counts.
  /** @type {string | null} */
  let fileHash = null;
  /** @type {string | null} */
  let userHash = null;

  async function currentFileHash() {
    if (fileHash === null) {
      const token = await readAgentToken(dataDir);
      if (token !== null) {
        knownSecrets.add(token);
        fileHash = sha256Hex(token);
      }
    }
    return fileHash;
  }

  async function currentUserHash() {
    if (userHash === null) {
      const token = await secrets.get(USER_TOKEN);
      if (token) {
        knownSecrets.add(token);
        userHash = sha256Hex(token);
      }
    }
    return userHash;
  }

  /**
   * A session or reviewer token. An ended session's token is revoked; any
   * other state authenticates, and step 4 refuses one not starting or live.
   * @param {string} hash
   * @param {"agent" | "reviewer"} credential
   * @returns {Identity | null}
   */
  function bySession(hash, credential) {
    const row = /** @type {any} */ (
      db()
        .prepare(
          "SELECT id, role, credential, state, token_sha256 FROM sessions WHERE token_sha256 = ?",
        )
        .get(hash)
    );
    if (
      !row ||
      row.credential !== credential ||
      row.state === "ended" ||
      !hashesEqual(hash, row.token_sha256)
    ) {
      return null;
    }
    return { credential, session: row.id, role: row.role };
  }

  /**
   * An unexpired browser session. Each use moves its expiry to 30 days
   * ahead; the update is queued, not awaited, so a request never waits
   * behind another command's write.
   * @param {string} cookie
   * @returns {UserIdentity | null}
   */
  function byBrowser(cookie) {
    const hash = sha256Hex(cookie);
    const now = clock.nowMs();
    const row = /** @type {any} */ (
      db()
        .prepare(
          "SELECT id_sha256 FROM browser_sessions WHERE id_sha256 = ? AND expires_at > ?",
        )
        .get(hash, now)
    );
    if (!row || !hashesEqual(hash, row.id_sha256)) return null;
    state
      .writeTransaction((tx) => {
        tx.db
          .prepare(
            "UPDATE browser_sessions SET last_seen_at = max(last_seen_at, ?), expires_at = max(expires_at, ?) WHERE id_sha256 = ?",
          )
          .run(now, now + BROWSER_TTL_MS, row.id_sha256);
      })
      // A lost update only shortens the session; the next request redoes it.
      .catch(() => {});
    return { credential: "user", browser: row.id_sha256 };
  }
  const pairing = createPairing({
    state,
    clock,
    randomBytes: options.randomBytes,
    port: options.port ?? (() => 7420),
  });
  const cookieAuth = options.cookie ?? byBrowser;

  /** @type {CredentialSource} */
  const credentials = {
    async authenticate(presented) {
      const token = presented?.token;
      if (typeof token === "string") {
        const hash = sha256Hex(token);
        if (token.startsWith(PREFIX.user)) {
          return hashesEqual(hash, await currentUserHash())
            ? { credential: "user" }
            : null;
        }
        if (token.startsWith(PREFIX.agent)) {
          if (hashesEqual(hash, await currentFileHash())) {
            return { credential: "agent" };
          }
          return bySession(hash, "agent");
        }
        if (token.startsWith(PREFIX.reviewer)) {
          return bySession(hash, "reviewer");
        }
        return null;
      }
      if (typeof presented?.cookie === "string") {
        return cookieAuth(presented.cookie);
      }
      return null;
    },
    session(id) {
      const row = /** @type {any} */ (
        db().prepare("SELECT state FROM sessions WHERE id = ?").get(id)
      );
      if (!row) return null;
      return { state: row.state, source: options.pollSource?.(id) ?? null };
    },
  };

  /**
   * Records `auth.changed` and resolves with `result`.
   * @param {HandlerContext} ctx
   * @param {Record<string, unknown>} data
   * @param {unknown} result
   * @param {(db: import("node:sqlite").DatabaseSync) => void} [rows]
   */
  const changed = (ctx, data, result, rows) =>
    ctx.write({
      detail: String(data.credential),
      rows: (tx) => {
        rows?.(tx.db);
        return {
          result,
          events: [
            {
              type: "auth.changed",
              actor: /** @type {string} */ (ctx.actor),
              data,
            },
          ],
        };
      },
    });

  /** @type {Record<string, Handler>} */
  const commands = {
    "auth.whoami"(_args, ctx) {
      return {
        credential: ctx.caller.credential,
        session:
          ctx.caller.session === undefined
            ? null
            : sessionView(db(), ctx.caller.session, {
                nowMs: clock.nowMs(),
                timezone: options.settings
                  ? (options.settings().timezone ?? "system")
                  : undefined,
              }),
        client: ctx.caller.client,
      };
    },

    /** @param {{ credential: "agent" | "user" }} args @param {HandlerContext} ctx */
    async "auth.rotate"(args, ctx) {
      const result = {
        credential: args.credential,
        at: timestamp(clock.nowMs()),
      };
      if (args.credential === "agent") {
        const token = await writeAgentToken(dataDir, fileDeps);
        knownSecrets.add(token);
        fileHash = sha256Hex(token);
        return changed(ctx, { credential: "agent", op: "rotated" }, result);
      }
      const token = mintToken(PREFIX.user, options.randomBytes);
      knownSecrets.add(token);
      await secrets.set(USER_TOKEN, token);
      userHash = sha256Hex(token);
      return changed(ctx, { credential: "user", op: "rotated" }, result, (d) =>
        d.prepare("DELETE FROM browser_sessions").run(),
      );
    },

    "auth.pairingLink"() {
      const { url, expiresMs } = pairing.issue();
      return { url, expires_at: timestamp(expiresMs) };
    },

    /** @param {{ all?: boolean }} args @param {HandlerContext} ctx */
    async "auth.signOut"(args, ctx) {
      const browser = /** @type {UserIdentity} */ (ctx.caller).browser;
      return ctx.write({
        detail: "user",
        rows: (tx) => {
          let n = 0;
          if (args.all) {
            n = count(
              tx.db.prepare("DELETE FROM browser_sessions").run().changes,
            );
          } else if (browser !== undefined) {
            n = count(
              tx.db
                .prepare("DELETE FROM browser_sessions WHERE id_sha256 = ?")
                .run(browser).changes,
            );
          }
          return {
            result: { signed_out: n },
            events: [
              {
                type: "auth.changed",
                actor: /** @type {string} */ (ctx.actor),
                data: { credential: "user", op: "signed_out", count: n },
              },
            ],
          };
        },
      });
    },
  };

  return {
    credentials,
    commands,
    /** For `GET /pair`: uses a code and creates a browser session. */
    pairing: { redeem: pairing.redeem },
    /** Start-up: creates the file token when it is missing. */
    ensureAgentToken: () => ensureAgentToken(dataDir, fileDeps),
  };
}
