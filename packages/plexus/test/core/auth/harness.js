// Set-up for the credential tests: `invoke` over the real handler table with
// the real credential source, a temporary data folder and write path, an
// in-memory secret store and deterministic random bytes.

import { createAuth } from "../../../src/core/auth/index.js";
import { sha256Hex } from "../../../src/core/auth/tokens.js";
import {
  createHandlers,
  createInvoke,
} from "../../../src/core/registry/index.js";
import { createIdGenerator } from "../../helpers/index.js";
import { fakePackages, fakeSupervisor, LOADED } from "../registry/harness.js";
import { openWriteHarness } from "../store/write/harness.js";

export const OPTS = { timeout: 60000 };

/** A token with a known prefix that matches nothing (`api:C4`). */
export const UNKNOWN_AGENT = `pxa_${"Z".repeat(43)}`;

/**
 * An in-memory secret store in the shape of `createSecretStore`.
 * @returns {import("../../../src/core/secrets/store.js").SecretStore & { items: Map<string, string> }}
 */
export function memorySecrets() {
  /** @type {Map<string, string>} */
  const items = new Map();
  return {
    items,
    backend: "keychain",
    async get(account) {
      return items.get(account) ?? null;
    },
    async set(account, value) {
      items.set(account, value);
    },
    async delete(account) {
      items.delete(account);
    },
    async has(account) {
      return items.has(account);
    },
    async status(account) {
      return { present: items.has(account), backend: "keychain" };
    },
  };
}

/** Distinct, deterministic random bytes on every call. */
export function countingBytes() {
  let n = 0;
  return (/** @type {number} */ size) => {
    n += 1;
    const buf = Buffer.alloc(size);
    for (let i = 0; i < size; i++) buf[i] = (n * 31 + i * 7) % 256;
    return buf;
  };
}

/**
 * @param {import("node:test").TestContext} t
 * @param {object} [options]
 * @param {NodeJS.Platform} [options.platform]
 * @param {(file: string, args: string[]) => Promise<{ stdout: string }>} [options.execFile]
 */
export async function openAuthHarness(t, options = {}) {
  const w = await openWriteHarness(t);
  const idGen = createIdGenerator({ clock: w.clock, seed: 8000000 });
  const secrets = memorySecrets();
  const auth = createAuth({
    dataDir: w.dataDir,
    state: w.state,
    secrets,
    clock: w.clock,
    randomBytes: countingBytes(),
    platform: options.platform ?? process.platform,
    execFile: options.execFile,
  });
  await auth.ensureAgentToken();
  const handlers = createHandlers({
    registry: LOADED,
    supervisor: fakeSupervisor({}),
    packages: fakePackages(),
    auth: auth.commands,
  });
  /** @type {{ message: string, error: unknown }[]} */
  const logged = [];
  const invoke = createInvoke({
    registry: LOADED,
    credentials: auth.credentials,
    handlers,
    state: w.state,
    writePath: w.wp,
    ids: () => idGen.next(),
    log: (message, error) => logged.push({ message, error }),
  });

  let row = 0;
  /**
   * Inserts a session row whose token hash is that of `token`.
   * @param {object} s
   * @param {string} s.token
   * @param {string} [s.role]
   * @param {string} [s.state]
   */
  const addSession = (s) => {
    const id = idGen.next();
    const role = s.role ?? "orchestrator";
    const reviewer = role === "reviewer";
    row += 1;
    w.state.db
      .prepare(
        `INSERT INTO sessions (id, role, job, run, name, host, runtime, report_to, credential, token_sha256, reviewer, action_id, state, created_at, ended_at)
         VALUES (?, ?, ?, ?, ?, 'host-fake', 'runtime-fake', 'user', ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        role,
        role === "worker" ? "node22" : null,
        role === "worker" ? "9" : null,
        `s${row}`,
        reviewer ? "reviewer" : "agent",
        sha256Hex(s.token),
        reviewer ? "reviewer-a" : null,
        reviewer ? idGen.next() : null,
        s.state ?? "live",
        w.clock.nowMs(),
        s.state === "ended" ? w.clock.nowMs() : null,
      );
    return id;
  };
  /** @param {string} id @param {string} state */
  const setState = (id, state) => {
    w.state.db
      .prepare("UPDATE sessions SET state = ?, ended_at = ? WHERE id = ?")
      .run(state, state === "ended" ? w.clock.nowMs() : null, id);
  };
  /**
   * A signed-in browser; returns its cookie value.
   * @param {string} cookie
   */
  const addBrowser = (cookie) => {
    const now = w.clock.nowMs();
    w.state.db
      .prepare(
        "INSERT INTO browser_sessions (id_sha256, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?)",
      )
      .run(sha256Hex(cookie), now, now, now + 30 * 86400000);
    return cookie;
  };

  return {
    w,
    auth,
    secrets,
    logged,
    addSession,
    setState,
    addBrowser,
    /**
     * @param {string} name
     * @param {unknown} input
     * @param {{ token?: string, cookie?: string, client?: string }} [cred]
     * @returns {Promise<any>}
     */
    call(name, input, cred = {}) {
      const entry = LOADED.get(name);
      return invoke(name, input, {
        transport: entry?.transport[0] ?? "http",
        .../** @type {any} */ (cred),
      });
    },
    /** @returns {any[]} */
    events: () =>
      w
        .all("SELECT type, actor, data FROM events ORDER BY seq")
        .map((e) => ({ ...e, data: JSON.parse(e.data) })),
  };
}
