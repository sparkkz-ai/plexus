// Set-up for the review mode tests: `invoke` over the real handler table with
// the real credential source, the outbox, policy and auth commands, the
// review flow, a fake integration plugin and the fake host and runtime of
// the session tests. `restart` reopens the state database and builds it all
// again, as a server restart.

import path from "node:path";
import { createAuth } from "../../../../src/core/auth/index.js";
import { mintToken, PREFIX } from "../../../../src/core/auth/tokens.js";
import { SETTINGS_DEFAULTS } from "../../../../src/core/config/index.js";
import { createReview } from "../../../../src/core/outbox/review/index.js";
import {
  createHandlers,
  createInvoke,
} from "../../../../src/core/registry/index.js";
import { USER_TOKEN } from "../../../../src/core/secrets/index.js";
import { createIdGenerator } from "../../../helpers/index.js";
import { countingBytes, memorySecrets } from "../../auth/harness.js";
import {
  fakePackages,
  fakeSupervisor,
  LOADED,
} from "../../registry/harness.js";
import { fakePlugins as fakeHostPlugins } from "../../sessions/harness.js";
import { openWriteHarness } from "../../store/write/harness.js";
import { fakePlugins as fakeIntegrations } from "../harness.js";

export const OPTS = { timeout: 60000 };

/**
 * @param {import("node:test").TestContext} t
 * @param {{ host?: Partial<import("../../sessions/harness.js").FakeHost> }} [options]
 */
export async function openReviewHarness(t, options = {}) {
  const w = await openWriteHarness(t);
  /** @type {Record<string, any>} */
  const settings = structuredClone(SETTINGS_DEFAULTS);
  settings.timezone = "UTC";
  /** @type {Record<string, any>} */
  const plexus = {
    host: "fake",
    runtime: "fake",
    send_policy: {
      github: { mode: "ask", actions: { comment: "review" }, reviewer: "code" },
    },
    reviewers: { code: { skill: "review-outward", tier: "deep" } },
  };
  const idGen = createIdGenerator({ clock: w.clock, seed: 9000000 });
  const secrets = memorySecrets();
  const user = mintToken(PREFIX.user, () => Buffer.alloc(32, 41));
  secrets.items.set(USER_TOKEN, user);
  /** @type {import("../../sessions/harness.js").FakeHost} */
  const host = {
    spawn: "cli",
    runtime_launch: "agent",
    spawnFails: null,
    down: null,
    known: new Map(),
    completion_push: false,
    releaseFails: null,
    listed: null,
    worktreeRefs: false,
    ...options.host,
  };
  const integrations = fakeIntegrations();
  const hosts = fakeHostPlugins(host);
  const plugins = {
    ids: integrations.ids,
    info: integrations.info,
    /** @param {string} id @param {string} method @param {any} [params] @param {any} [opts] */
    call(id, method, params = {}, opts = {}) {
      return id.startsWith("integration-")
        ? integrations.call(id, method, params, opts)
        : hosts.call(id, method, params);
    },
  };
  const bytes = countingBytes();
  const cacheDir = path.join(w.dataDir, "..", "cache", "plexus");
  /** @type {{ runtime: string, role: string }[]} */
  const permissionCalls = [];
  /** @type {{ message: string, error: unknown }[]} */
  const logged = [];
  const log = (/** @type {string} */ message, /** @type {unknown} */ error) =>
    logged.push({ message, error });

  /** @type {any} */
  const h = {
    w,
    plexus,
    settings,
    host,
    integrations,
    hosts,
    permissionCalls,
    logged,
    cacheDir,
    tokens: { user },
  };

  function build() {
    const auth = createAuth({
      dataDir: w.dataDir,
      state: w.state,
      secrets,
      clock: w.clock,
      randomBytes: countingBytes(),
      settings: () => settings,
    });
    const review = createReview({
      state: w.state,
      plugins,
      plexus: () => plexus,
      settings: () => settings,
      clock: w.clock,
      ids: () => idGen.next(),
      randomBytes: (/** @type {number} */ n) => {
        const buf = bytes(n);
        buf[0] ^= 0xaa;
        return buf;
      },
      permissionsFor: async (a) => {
        permissionCalls.push(a);
        return {
          permission_argv: ["--settings", `/perm/${a.role}.json`],
          folder_files: [
            {
              path: ".fake/settings.json",
              content: `{"role":"${a.role}"}`,
              replace_if: [],
            },
          ],
        };
      },
      cacheDir,
      log,
    });
    const handlers = createHandlers({
      registry: LOADED,
      supervisor: fakeSupervisor({}),
      packages: fakePackages(),
      state: w.state,
      auth: auth.commands,
      outbox: {
        state: w.state,
        dataDir: w.dataDir,
        plugins,
        settings: () => settings,
        plexus: () => plexus,
      },
      policy: {
        configDir: w.configDir,
        plugins,
        plexus: () => plexus,
        setPlexus(next) {
          for (const key of Object.keys(plexus)) delete plexus[key];
          Object.assign(plexus, next);
        },
      },
      review,
    });
    const invoke = createInvoke({
      registry: LOADED,
      credentials: auth.credentials,
      handlers,
      state: w.state,
      writePath: w.wp,
      ids: () => idGen.next(),
      log,
    });
    h.review = review;
    h.invoke = invoke;
  }
  build();

  /**
   * @param {string} name @param {unknown} input
   * @param {string} [token] Default: the user token.
   * @returns {Promise<any>}
   */
  h.call = (name, input, token = user) =>
    h.invoke(name, input, { transport: "http", token, client: "other" });
  /**
   * @param {string} name @param {unknown} input @param {string} [token]
   * @returns {Promise<any>}
   */
  h.ok = async (name, input, token) => {
    const res = await h.call(name, input, token);
    if (!res.ok) {
      throw new Error(
        `${name} failed: ${JSON.stringify(res)} ${JSON.stringify(logged.map((l) => l.message))}`,
      );
    }
    return res.result;
  };
  /** A valid comment draft, as the user; `input` overrides its arguments. */
  h.draft = (/** @type {Record<string, unknown>} */ input = {}) =>
    h.ok("outbox.draft", {
      integration: "github",
      action: "comment",
      target: { repo: "example-org/app", number: 412 },
      content: "Rebased on main; CI is green.",
      summary: "Tell reviewers the PR is rebased",
      ...input,
    });
  /** Drafts and submits; resolves with the submit result. */
  h.submit = async (/** @type {Record<string, unknown>} */ input = {}) => {
    const a = await h.draft(input);
    return h.ok("outbox.submit", { id: a.id });
  };
  /** @param {string} method */
  h.params = (method) => hosts.params(method);
  /** The reviewer token the host received in the latest `spawn`. */
  h.reviewerToken = () => {
    const spawns = hosts.params("spawn");
    return spawns[spawns.length - 1].env.PLEXUS_TOKEN;
  };
  /** @param {string} id */
  h.action = (id) => ({
    ...w.all("SELECT * FROM actions WHERE id = ?", id)[0],
  });
  /** @param {string} id */
  h.session = (id) => ({
    ...w.all("SELECT * FROM sessions WHERE id = ?", id)[0],
  });
  h.sessions = () =>
    w.all("SELECT * FROM sessions ORDER BY created_at, id").map((r) => ({
      ...r,
    }));
  /** @param {string} box */
  h.box = (box) =>
    w.all("SELECT * FROM messages WHERE mailbox = ? ORDER BY seq", box);
  /** @returns {any[]} */
  h.events = () =>
    w
      .all("SELECT type, actor, data FROM events ORDER BY seq")
      .map((e) => ({ ...e, data: JSON.parse(e.data) }));
  /** Runs the `core:timers` job once. */
  h.timers = () => h.review.job({ writePath: w.wp });
  /** Reopens the state database and rebuilds the handlers. */
  h.restart = async () => {
    await w.restart();
    build();
  };
  return h;
}
