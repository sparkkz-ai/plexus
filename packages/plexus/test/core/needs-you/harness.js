// Set-up for the SE-5 tests: the proposals harness (real `invoke`, sessions,
// mail, proposals) with the outbox handlers over a fake integration plugin,
// and `board.show` reading the same fake plugin list.

import { mintToken, PREFIX, sha256Hex } from "../../../src/core/auth/tokens.js";
import { createJobHandlers } from "../../../src/core/jobs/index.js";
import { createOutboxHandlers } from "../../../src/core/outbox/index.js";
import { fakePlugins } from "../outbox/harness.js";
import { OPTS, openProposalsHarness } from "../proposals/harness.js";

export { OPTS };

/**
 * @param {import("node:test").TestContext} t
 */
export async function openRolesHarness(t) {
  const h = /** @type {any} */ (await openProposalsHarness(t));
  const plugins = fakePlugins();
  /** @type {Record<string, any>} */
  const policy = {
    send_policy: { github: { mode: "ask" } },
    reviewers: {},
    host: "claude",
    runtime: "claude",
    plugins: [],
  };
  const settings = h.sessions.settings;
  Object.assign(
    h.handlers,
    createOutboxHandlers({
      state: h.w.state,
      dataDir: h.w.dataDir,
      plugins,
      settings,
      plexus: () => policy,
    }),
    createJobHandlers(
      /** @type {any} */ ({
        store: h.w.store,
        state: h.w.state,
        dataDir: h.w.dataDir,
        clock: h.w.clock,
        settings,
        plugins,
        plexus: () => policy,
      }),
    ),
  );
  return Object.assign(h, {
    fakePlugins: plugins,
    policy,
    /** A live reviewer session with a reviewer credential. */
    /** @param {string} actionId */
    reviewerSession(actionId) {
      const id = "01JQR0000000000000000000R1";
      const token = mintToken(PREFIX.agent, (n) => Buffer.alloc(n, 77));
      const at = h.w.clock.nowMs();
      h.w.state.db
        .prepare(
          `INSERT INTO sessions (id, role, name, host, runtime, report_to, credential, reviewer, action_id,
             token_sha256, state, created_at, started_at, last_seen_at)
           VALUES (?, 'reviewer', 'review', 'host-fake', 'runtime-fake', 'user', 'reviewer', 'code', ?, ?, 'live', ?, ?, ?)`,
        )
        .run(id, actionId, sha256Hex(token), at, at, at);
      return { id, token };
    },
    /** @param {Record<string, unknown>} [input] @param {string} [token] */
    draft(input = {}, token = h.tokens.user) {
      return h.ok(
        "outbox.draft",
        {
          integration: "github",
          action: "comment",
          target: { repo: "example-org/app", number: 412 },
          content: "Rebased on main; CI is green.",
          summary: "Tell reviewers the PR is rebased",
          ...input,
        },
        token,
      );
    },
    /** @param {string} kind @returns {Promise<any[]>} */
    async needs(kind) {
      const board = await h.ok("board.show", {});
      return board.needs_you.filter((/** @type {any} */ n) => n.kind === kind);
    },
  });
}
