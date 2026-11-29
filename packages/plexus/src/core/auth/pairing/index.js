// Browser pairing (behaviour `auth.md`, API `http.md` section 5): one-time
// codes kept in memory, and the `browser_sessions` rows a used code creates.
// Codes and cookie values never reach a result other than their own, an
// event or a log line; only their SHA-256 is kept.

import { hashesEqual, sha256Hex } from "../tokens.js";

/** A pairing code's lifetime. */
export const CODE_TTL_MS = 60000;

/** A browser session's lifetime after its last use (sliding). */
export const BROWSER_TTL_MS = 30 * 86400000;

/**
 * @typedef {object} PairingOptions
 * @property {{ writeTransaction: import("../../store/state/index.js").StateDb["writeTransaction"] }} state
 * @property {{ nowMs(): number }} clock
 * @property {(size: number) => Buffer} randomBytes
 * @property {() => number} port The port the pairing link names.
 */

/**
 * @param {PairingOptions} options
 */
export function createPairing(options) {
  const { state, clock } = options;
  /** SHA-256 of each live code, and its expiry. @type {Map<string, number>} */
  const codes = new Map();

  const fresh = () => options.randomBytes(32).toString("base64url");

  return {
    /**
     * A new code; the link and its expiry in milliseconds.
     * @returns {{ url: string, expiresMs: number }}
     */
    issue() {
      const now = clock.nowMs();
      for (const [hash, expires] of codes) {
        if (expires <= now) codes.delete(hash);
      }
      const code = fresh();
      const expiresMs = now + CODE_TTL_MS;
      codes.set(sha256Hex(code), expiresMs);
      return {
        url: `http://127.0.0.1:${options.port()}/pair?code=${code}`,
        expiresMs,
      };
    },

    /**
     * Uses a code: when it is live, deletes it, creates a browser session
     * and resolves with the new cookie value; otherwise resolves with null.
     * @param {string} code
     * @param {string} [userAgent]
     * @returns {Promise<string | null>}
     */
    async redeem(code, userAgent) {
      const now = clock.nowMs();
      const hash = sha256Hex(code);
      /** @type {string | null} */
      let found = null;
      for (const known of codes.keys()) {
        if (hashesEqual(hash, known)) found = known;
      }
      if (found === null) return null;
      const expires = /** @type {number} */ (codes.get(found));
      codes.delete(found);
      if (expires <= now) return null;
      const cookie = fresh();
      await state.writeTransaction((tx) => {
        tx.db
          .prepare(
            "INSERT INTO browser_sessions (id_sha256, created_at, last_seen_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)",
          )
          .run(
            sha256Hex(cookie),
            now,
            now,
            now + BROWSER_TTL_MS,
            userAgent ?? null,
          );
      });
      return cookie;
    },
  };
}
