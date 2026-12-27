// Set-up for the config proposal tests: the session harness (real `invoke`,
// credentials and write path) with the proposal commands over the real core
// layer, and helpers that write proposal folders and insert sessions.

import fs from "node:fs/promises";
import path from "node:path";
import { loadLayers } from "../../../src/core/assembler/assembly.js";
import { mintToken, PREFIX, sha256Hex } from "../../../src/core/auth/tokens.js";
import { createProposalCommands } from "../../../src/core/proposals/index.js";
import { openSessionsHarness } from "../sessions/harness.js";

export { OPTS } from "../sessions/harness.js";

let extra = 0;

/**
 * @param {import("node:test").TestContext} t
 */
export async function openProposalsHarness(t) {
  const h = /** @type {any} */ (await openSessionsHarness(t));
  /** @type {Record<string, any>} */
  const plexus = { proposals: { custom: "ask" } };
  const log = (/** @type {string} */ message, /** @type {unknown} */ error) =>
    h.logged.push({ message, error });
  Object.assign(
    h.handlers,
    createProposalCommands({
      dataDir: h.w.dataDir,
      configDir: h.w.configDir,
      state: h.w.state,
      settings: h.sessions.settings,
      plexus: () => plexus,
      setPlexus: (/** @type {Record<string, any>} */ next) => {
        for (const k of Object.keys(plexus)) delete plexus[k];
        Object.assign(plexus, next);
      },
      layers: () => loadLayers({ configDir: h.w.configDir, packages: [], log }),
      packageIds: () => ["example-team-pack"],
      clock: h.w.clock,
      commits: { flush: () => h.w.wp.flush(), enabled: () => true },
    }),
  );
  return Object.assign(h, {
    plexus,
    /**
     * Writes `content` at `rel` in the data folder.
     * @param {string} rel @param {string | Buffer} content
     */
    async put(rel, content) {
      const file = path.join(h.w.dataDir, ...rel.split("/"));
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, content);
      return file;
    },
    /**
     * Writes `content` at `rel` in the config folder.
     * @param {string} rel @param {string} content
     */
    async putConfig(rel, content) {
      const file = path.join(h.w.configDir, ...rel.split("/"));
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, content);
      return file;
    },
    /**
     * A live session inserted as if started, with its token.
     * @param {string} role
     * @param {string | null} job
     * @param {string | null} [run]
     */
    session(role, job, run = null) {
      extra += 1;
      const id = `01JQP0000000000000000${String(extra).padStart(5, "0")}`;
      const token = mintToken(PREFIX.agent, (n) =>
        Buffer.alloc(n, (60 + extra) % 256),
      );
      const at = h.w.clock.nowMs();
      h.w.state.db
        .prepare(
          `INSERT INTO sessions (id, role, job, run, name, host, runtime, host_ref, report_to, credential,
             token_sha256, state, created_at, started_at, last_seen_at)
           VALUES (?, ?, ?, ?, ?, 'host-fake', 'runtime-fake', ?, 'user', 'agent', ?, 'live', ?, ?, ?)`,
        )
        .run(
          id,
          role,
          job,
          run,
          `prop-${extra}`,
          JSON.stringify({ host: "fake", id: `h-prop-${extra}`, name: "x" }),
          sha256Hex(token),
          at,
          at,
          at,
        );
      return { id, token };
    },
    /**
     * The config repository's commits, newest first, as `{sha, subject}`.
     * @returns {Promise<{ sha: string, subject: string }[]>}
     */
    async configLog() {
      const out = await h.w.gitOut(h.w.configDir, ["log", "--format=%H %s"]);
      return out
        .split("\n")
        .filter(Boolean)
        .map((/** @type {string} */ l) => ({
          sha: l.slice(0, l.indexOf(" ")),
          subject: l.slice(l.indexOf(" ") + 1),
        }));
    },
    /** @param {string} rel @returns {Promise<string | null>} */
    async readConfig(rel) {
      try {
        return await fs.readFile(
          path.join(h.w.configDir, ...rel.split("/")),
          "utf8",
        );
      } catch {
        return null;
      }
    },
    /** @param {string} mailbox @returns {any[]} */
    notices: (mailbox) =>
      h
        .all(
          "SELECT * FROM messages WHERE mailbox = ? AND kind = 'notice' ORDER BY seq",
          mailbox,
        )
        .map((/** @type {any} */ m) => ({ ...m, data: JSON.parse(m.data) })),
    /** @returns {any[]} */
    proposals: () => h.all("SELECT * FROM proposals ORDER BY created_at, id"),
  });
}
