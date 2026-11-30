// Set-up for the outbox tests: the write path harness, a fake plugin
// supervisor with integration plugins, and `invoke` over the real handler
// table with the outbox commands wired to the state database.

import { SETTINGS_DEFAULTS } from "../../../src/core/config/index.js";
import {
  createHandlers,
  createInvoke,
  createTestCredentialSource,
} from "../../../src/core/registry/index.js";
import { createIdGenerator } from "../../helpers/index.js";
import { fakePackages, fakeSupervisor, LOADED } from "../registry/harness.js";
import { openWriteHarness } from "../store/write/harness.js";

/** Bounds every test, so a stuck wait fails instead of hanging. */
export const OPTS = { timeout: 60000 };

export const TOKENS = Object.freeze({
  user: "tok-user",
  agent: "tok-agent",
  reviewer: "tok-reviewer",
});

/** The `plexus_session` cookie of the dashboard caller (`who` "dashboard"). */
export const COOKIE = "cookie-user";

/** The `comment` action of the fake `integration-github`. */
export const COMMENT = Object.freeze({
  name: "comment",
  summary: "Comment on an issue or pull request",
  target_schema: {
    type: "object",
    required: ["repo", "number"],
    properties: {
      repo: { type: "string", minLength: 1 },
      number: { type: "integer", minimum: 1 },
    },
  },
});

/** The `label` action, with a JSON content schema. */
export const LABEL = Object.freeze({
  name: "label",
  target_schema: {
    type: "object",
    required: ["repo", "number"],
    properties: { repo: { type: "string" }, number: { type: "integer" } },
  },
  content_schema: {
    type: "object",
    required: ["labels"],
    properties: { labels: { type: "array", items: { type: "string" } } },
  },
});

/**
 * A fake plugin supervisor in the shape the outbox reads: `ids`, `info` and
 * `call`. Behaviour per method is replaceable through `on`.
 */
export function fakePlugins() {
  /** @type {{ id: string, method: string, params: any, options: any }[]} */
  const calls = [];
  /** @type {Record<string, { interface: string, state: string, actions: any[] }>} */
  const plugins = {
    "integration-github": {
      interface: "integration",
      state: "ready",
      actions: [COMMENT, LABEL],
    },
    "integration-slack": {
      interface: "integration",
      state: "disabled",
      actions: [{ name: "message", target_schema: { type: "object" } }],
    },
    "host-claude": { interface: "host", state: "ready", actions: [] },
  };
  /** @type {Record<string, (params: any, id: string) => any>} */
  const on = {
    "actions.list": (_p, id) => ({ ok: true, actions: plugins[id].actions }),
    "actions.validate": () => ({ ok: true }),
    "actions.preview": (p) => ({
      ok: true,
      preview: {
        title: `comment on ${p.target.repo}#${p.target.number}`,
        target_label: `${p.target.repo}#${p.target.number}`,
        lines: typeof p.content === "string" ? p.content.split("\n") : [],
      },
    }),
    "actions.send": () => ({ ok: true, url: "https://example.invalid/1" }),
  };
  return {
    calls,
    plugins,
    on,
    /** @param {string} method */
    count: (method) => calls.filter((c) => c.method === method).length,
    ids: () => Object.keys(plugins),
    info: (/** @type {string} */ id) => ({
      id,
      interface: plugins[id].interface,
      state: plugins[id].state,
    }),
    async call(
      /** @type {string} */ id,
      /** @type {string} */ method,
      /** @type {any} */ params = {},
      /** @type {any} */ options = {},
    ) {
      calls.push({ id, method, params: structuredClone(params), options });
      if (plugins[id].state !== "ready") return { ok: false, code: "disabled" };
      const fn = on[method];
      if (!fn) return { ok: false, code: "unsupported" };
      return fn(params, id);
    },
  };
}

/**
 * @typedef {import("../store/write/harness.js").WriteHarness} WriteHarness
 * @typedef {keyof typeof TOKENS | "dashboard"} Who
 *
 * @typedef {object} OutboxHarness
 * @property {WriteHarness} w
 * @property {ReturnType<typeof fakePlugins>} plugins
 * @property {Record<string, any>} plexus The plexus.yaml config the outbox reads.
 * @property {string} agentSession
 * @property {string} reviewerSession
 * @property {string[]} skills Reviewer skills the layer resolver finds.
 * @property {(id: string, state?: string) => void} addSession Adds a
 *   `sessions` row for a session id, so its box is a drafter box.
 * @property {(name: string, input: unknown, who?: Who) => Promise<any>} call
 * @property {(name: string, input: unknown, who?: Who) => Promise<any>} ok
 * @property {(sinceSeq?: number) => any[]} events
 * @property {() => number} lastSeq
 * @property {() => number} rev
 * @property {(id: string, sets: Record<string, unknown>) => void} force
 *   Sets columns of an action row directly, to reach states later items own.
 * @property {(input?: Record<string, unknown>, who?: Who) => Promise<any>} draft
 *   A valid comment draft; `input` overrides its arguments.
 * @property {{ message: string, error: unknown }[]} logged
 * @property {Map<string, any>} tokens Bearer token to identity; tests may add.
 * @property {Map<string, { state: string }>} sessions Session standings.
 * @property {(name: string, input: unknown, token: string) => Promise<any>} callToken
 *   Calls with a bearer token from `tokens`.
 */

/**
 * @param {import("node:test").TestContext} t
 * @returns {Promise<OutboxHarness>}
 */
export async function openOutboxHarness(t) {
  const w = await openWriteHarness(t);
  /** @type {Record<string, any>} */
  const settings = structuredClone(SETTINGS_DEFAULTS);
  settings.timezone = "UTC";
  /** @type {Record<string, any>} */
  const plexus = { send_policy: {}, reviewers: {} };
  const idGen = createIdGenerator({ clock: w.clock, seed: 7000000 });
  const agentSession = idGen.next();
  const reviewerSession = idGen.next();
  const tokens = new Map([
    [TOKENS.user, { credential: "user" }],
    [
      TOKENS.agent,
      { credential: "agent", session: agentSession, role: "worker" },
    ],
    [
      TOKENS.reviewer,
      { credential: "reviewer", session: reviewerSession, role: "reviewer" },
    ],
  ]);
  const sessions = new Map([
    [agentSession, { state: "live" }],
    [reviewerSession, { state: "live" }],
  ]);
  const credentials = createTestCredentialSource({
    tokens: /** @type {Map<string, any>} */ (tokens),
    cookies: new Map([[COOKIE, { credential: "user", browser: "b1" }]]),
    sessions,
  });
  /** @type {string[]} */
  const skills = ["review-outward"];
  const plugins = fakePlugins();
  /** @type {{ message: string, error: unknown }[]} */
  const logged = [];
  const log = (/** @type {string} */ message, /** @type {unknown} */ error) =>
    logged.push({ message, error });
  const handlers = createHandlers({
    registry: LOADED,
    supervisor: fakeSupervisor({}),
    packages: fakePackages(),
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
      skillExists: (name) => skills.includes(name),
    },
    jobs: {
      store: w.store,
      state: w.state,
      dataDir: w.dataDir,
      clock: w.clock,
      settings: () => settings,
    },
  });
  const invoke = createInvoke({
    registry: LOADED,
    credentials,
    handlers,
    state: w.state,
    writePath: w.wp,
    ids: () => idGen.next(),
    log,
  });

  /** @type {OutboxHarness} */
  const h = {
    w,
    plugins,
    plexus,
    agentSession,
    reviewerSession,
    skills,
    logged,
    tokens,
    sessions,
    callToken: (name, input, token) =>
      invoke(name, input, { transport: "http", token }),
    call(name, input, who = "user") {
      if (who === "dashboard") {
        return invoke(name, input, { transport: "http", cookie: COOKIE });
      }
      return invoke(name, input, { transport: "http", token: TOKENS[who] });
    },
    addSession(id, state = "live") {
      w.state.db
        .prepare(
          `INSERT INTO sessions (id, role, name, host, runtime, report_to, credential,
             token_sha256, state, created_at)
           VALUES (?, 'orchestrator', 'test', 'claude', 'claude-code', 'user', 'agent', ?, ?, 0)`,
        )
        .run(id, id.toLowerCase().padEnd(64, "0").slice(0, 64), state);
    },
    async ok(name, input, who = "user") {
      const res = await h.call(name, input, who);
      if (!res.ok) {
        throw new Error(
          `${name} failed: ${JSON.stringify(res)} ${JSON.stringify(
            logged.map((l) => l.message),
          )}`,
        );
      }
      return res.result;
    },
    events: (sinceSeq = 0) =>
      w
        .all(
          "SELECT seq, type, actor, job, data FROM events WHERE seq > ? ORDER BY seq",
          sinceSeq,
        )
        .map((e) => ({ ...e, data: JSON.parse(e.data) })),
    lastSeq: () =>
      Number(w.all("SELECT COALESCE(MAX(seq), 0) AS n FROM events")[0].n),
    rev: () => w.state.storeRev(),
    force(id, sets) {
      const keys = Object.keys(sets);
      w.state.db
        .prepare(
          `UPDATE actions SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`,
        )
        .run(.../** @type {any[]} */ (Object.values(sets)), id);
    },
    draft(input = {}, who = "user") {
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
        who,
      );
    },
  };
  return h;
}
