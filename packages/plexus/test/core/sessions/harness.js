// Set-up for the session registry tests: `invoke` over the real handler table
// with the real credential source, the job, run, auth, inbox and session
// commands, and in-process fake host and runtime plugins that record calls.

import path from "node:path";
import { createAuth, readAgentToken } from "../../../src/core/auth/index.js";
import { mintToken, PREFIX } from "../../../src/core/auth/tokens.js";
import { SETTINGS_DEFAULTS } from "../../../src/core/config/index.js";
import { createInvoke } from "../../../src/core/registry/index.js";
import { USER_TOKEN } from "../../../src/core/secrets/index.js";
import { createHandlers } from "../../../src/core/server/handlers.js";
import { createRevive } from "../../../src/core/sessions/revive.ts";
import { createIdGenerator } from "../../helpers/index.js";
import { countingBytes, memorySecrets } from "../auth/harness.js";
import { fakePackages, fakeSupervisor, LOADED } from "../registry/harness.js";
import { openWriteHarness } from "../store/write/harness.js";

export const OPTS = { timeout: 60000 };

export const BRIEF = "# Brief\n\n## Goal\n\nUpdate the lockfile.\n";

/**
 * @typedef {object} FakeHost
 * @property {"cli" | "agent-tool" | "user" | "none"} spawn
 * @property {"argv" | "agent"} runtime_launch
 * @property {{ ok: false, code: string, reason: string } | null} spawnFails
 *   The answer to every `spawn`, when set.
 * @property {{ ok: false, code: string, reason: string } | null} down
 *   The answer to every call, when set (a disabled plugin).
 * @property {Map<string, Record<string, unknown>>} known `whoami` refs by
 *   the JSON of the env that identifies them.
 * @property {string} [agent] The fake runtime's `capabilities.agent`.
 * @property {boolean} completion_push
 * @property {{ ok: false, code: string, reason: string } | null} releaseFails
 *   The answer to every `release`, when set.
 * @property {any[]} [start_options]
 * @property {string} [focus] The fake host's `focus` capability.
 * @property {{ ok: false, code: string, reason: string } | null} [focusFails]
 *   The answer to every `focus`, when set.
 * @property {string} [link] The `link` in every `focus` answer, when set.
 * @property {{ id: string, liveness: string }[] | null} listed What `list`
 *   returns; null answers `unsupported`.
 * @property {boolean} worktreeRefs `spawn` of a `new_worktree` placement
 *   returns `ref.worktree` (`<root>/<name>`).
 * @property {string | null} [prLabel] The `state_label` the fake
 *   `integration-github` returns from `refs.get`; null answers `unavailable`.
 */

/**
 * In-process plugins for host `fake` and runtime `fake`.
 * @param {FakeHost} host
 */
export function fakePlugins(host) {
  /** @type {{ id: string, method: string, params: any }[]} */
  const calls = [];
  return {
    calls,
    /** @param {string} method */
    params: (method) =>
      calls.filter((c) => c.method === method).map((c) => c.params),
    /**
     * @param {string} id @param {string} method @param {any} [params]
     * @returns {Promise<Record<string, any>>}
     */
    async call(id, method, params = {}) {
      calls.push({ id, method, params: structuredClone(params) });
      if (id === "host-fake") {
        if (host.down) return host.down;
        if (method === "describe") {
          return {
            ok: true,
            id,
            interface: "host",
            protocol: 1,
            version: "0.1.0",
            capabilities: {
              spawn: host.spawn,
              wake: "live",
              completion_push: host.completion_push,
              ...(host.focus === undefined ? {} : { focus: host.focus }),
              ...(host.start_options
                ? { start_options: host.start_options }
                : {}),
              runtime_launch: host.runtime_launch,
              runtimes: ["fake"],
            },
          };
        }
        if (method === "spawn") {
          if (host.spawnFails) return host.spawnFails;
          /** @type {Record<string, unknown>} */
          const ref = {
            host: "fake",
            id: `h-${params.session}`,
            name: params.name,
          };
          if (host.worktreeRefs && params.placement?.kind === "new_worktree") {
            ref.worktree = path.join(params.placement.root, params.name);
          }
          if (host.spawn === "agent-tool") {
            return {
              ok: true,
              tool_call: {
                tool: "Agent",
                input: { prompt: params.prompt, env: params.env },
                id_from: "/id",
              },
            };
          }
          if (host.spawn === "user") {
            return {
              ok: true,
              user_steps: `Open a session named ${params.name}.`,
            };
          }
          return { ok: true, ref };
        }
        if (method === "release") {
          return host.releaseFails ?? { ok: true };
        }
        if (method === "list") {
          if (!host.listed) {
            return { ok: false, code: "unsupported", reason: "no list" };
          }
          return {
            ok: true,
            sessions: host.listed.map((s) => ({
              ref: { host: "fake", id: s.id, name: s.id },
              liveness: s.liveness,
            })),
          };
        }
        if (method === "send") return { ok: true };
        if (method === "focus") {
          return (
            host.focusFails ?? {
              ok: true,
              focused: "workspace",
              ...(host.link ? { link: host.link } : {}),
            }
          );
        }
        if (method === "whoami") {
          const ref = host.known.get(JSON.stringify(params.env));
          if (ref) {
            return params.pids?.length
              ? { ok: true, ref, pid: params.pids[0] }
              : { ok: true, ref };
          }
          return { ok: false, code: "not_found", reason: "not a host session" };
        }
      }
      if (id === "integration-github" && method === "refs.get") {
        if (host.prLabel == null) {
          return { ok: false, code: "unavailable", reason: "no pr" };
        }
        return {
          ok: true,
          items: params.refs.map((/** @type {any} */ ref) => ({
            ref,
            ok: true,
            title: "PR",
            state: host.prLabel === "open" ? "open" : "closed",
            state_label: host.prLabel,
            url: "https://example.com/pr",
          })),
        };
      }
      if (id === "runtime-fake") {
        if (method === "describe") {
          return {
            ok: true,
            id,
            interface: "runtime",
            protocol: 1,
            version: "0.1.0",
            capabilities: {
              interactive: true,
              ...(host.agent ? { agent: host.agent } : {}),
            },
          };
        }
        if (method === "model") {
          return { ok: true, id: `model-${params.tier}` };
        }
        if (method === "launch") {
          return {
            ok: true,
            argv: ["fake-agent", ...(params.permission_argv ?? [])],
            env: { FAKE_HARNESS: "1" },
          };
        }
      }
      return { ok: false, code: "unsupported", reason: `${id} ${method}` };
    },
  };
}

/**
 * @param {import("node:test").TestContext} t
 * @param {object} [options]
 * @param {Partial<FakeHost>} [options.host]
 * @param {((a: { runtime: string, role: string }) => any) | null} [options.permissionsFor]
 *   Null leaves it out.
 * @param {(session: string) => string | null} [options.pollSource]
 * @param {Record<string, any>} [options.handlers] Replace handlers.
 * @param {boolean} [options.gitCommits] False: writes are not committed, so
 *   no git process runs per write. For tests that do not read history.
 */
export async function openSessionsHarness(t, options = {}) {
  const w = await openWriteHarness(t, { gitCommits: options.gitCommits });
  /** @type {Record<string, any>} */
  const settings = structuredClone(SETTINGS_DEFAULTS);
  settings.timezone = "UTC";
  const idGen = createIdGenerator({ clock: w.clock, seed: 7000000 });
  const secrets = memorySecrets();
  const user = mintToken(PREFIX.user, () => Buffer.alloc(32, 41));
  secrets.items.set(USER_TOKEN, user);
  const auth = createAuth({
    dataDir: w.dataDir,
    state: w.state,
    secrets,
    clock: w.clock,
    randomBytes: countingBytes(),
    pollSource: options.pollSource,
    settings: () => settings,
  });
  await auth.ensureAgentToken();
  const file = /** @type {string} */ (await readAgentToken(w.dataDir));
  /** @type {FakeHost} */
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
    prLabel: null,
    ...options.host,
  };
  const plugins = fakePlugins(host);
  const bytes = countingBytes();
  /** @type {{ runtime: string, role: string }[]} */
  const permissionCalls = [];
  const permissionsFor =
    options.permissionsFor === null
      ? undefined
      : (options.permissionsFor ??
        (async (/** @type {{ runtime: string, role: string }} */ a) => {
          permissionCalls.push(a);
          return {
            permission_argv: ["--settings", `/perm/${a.role}.json`],
            folder_files: [
              { path: ".fake/settings.json", content: `{"role":"${a.role}"}` },
            ],
          };
        }));
  /** @type {{ message: string, error: unknown }[]} */
  const logged = [];
  const log = (/** @type {string} */ message, /** @type {unknown} */ error) =>
    logged.push({ message, error });
  const jobs = {
    store: w.store,
    state: w.state,
    dataDir: w.dataDir,
    clock: w.clock,
    settings: () => settings,
    log,
  };
  const sessions = {
    ...jobs,
    ids: () => idGen.next(),
    // Distinct from the auth module's bytes, so no session token equals the
    // file token.
    randomBytes: (/** @type {number} */ n) => {
      const buf = bytes(n);
      buf[0] ^= 0xff;
      return buf;
    },
    plugins,
    plexus: () => ({ host: "fake", runtime: "fake" }),
    permissionsFor,
    // A wait moves the fake clock; `h.onSleep` lets a test act meanwhile.
    sleep: async (/** @type {number} */ ms) => {
      w.clock.advance(ms);
      await h.onSleep?.();
    },
  };
  /** @type {Record<string, any>} */
  const handlers = {
    ...createHandlers({
      registry: LOADED,
      supervisor: fakeSupervisor({}),
      packages: fakePackages(),
      jobs,
      state: w.state,
      auth: auth.commands,
      sessions,
    }),
    ...options.handlers,
  };
  const invoke = createInvoke({
    registry: LOADED,
    credentials: auth.credentials,
    handlers,
    state: w.state,
    writePath: w.wp,
    revive: createRevive({ state: w.state, writePath: w.wp, log }),
    ids: () => idGen.next(),
    log,
  });

  const h = {
    /** @type {(() => Promise<void> | void) | null} */
    onSleep: /** @type {any} */ (null),
    w,
    auth,
    settings,
    host,
    plugins,
    permissionCalls,
    sessions,
    handlers,
    invoke,
    logged,
    idGen,
    tokens: { user, file },
    /**
     * @param {string} name @param {unknown} input
     * @param {string} [token] Default: the user token.
     * @returns {Promise<any>}
     */
    call(name, input, token = user) {
      const entry = LOADED.get(name);
      return invoke(name, input, {
        transport: entry?.transport[0] ?? "http",
        token,
        client: "cli",
      });
    },
    /**
     * @param {string} name @param {unknown} input @param {string} [token]
     * @returns {Promise<any>}
     */
    async ok(name, input, token) {
      const res = await h.call(name, input, token);
      if (!res.ok) {
        throw new Error(
          `${name} failed: ${JSON.stringify(res)} ${JSON.stringify(logged.map((l) => l.message))}`,
        );
      }
      return res.result;
    },
    /** @returns {any[]} */
    events: () =>
      w
        .all(
          "SELECT type, actor, job, run, session, data FROM events ORDER BY seq",
        )
        .map((e) => ({ ...e, data: JSON.parse(e.data) })),
    /** @param {string} id @returns {any} */
    row: (id) => ({ ...w.all("SELECT * FROM sessions WHERE id = ?", id)[0] }),
    /** @returns {any[]} */
    rows: () =>
      w
        .all("SELECT * FROM sessions ORDER BY created_at, id")
        .map((r) => ({ ...r })),
    /** @param {string} sql @param {...any} args @returns {any[]} */
    all: (sql, ...args) => w.all(sql, ...args).map((r) => ({ ...r })),
    /** @param {string} run @param {string} [job] */
    async runJson(run, job = "node22") {
      return JSON.parse(
        /** @type {string} */ (
          await w.read(`jobs/${job}/runs/${run}/run.json`)
        ),
      );
    },
    /** A planned run of node22; resolves with its id. */
    async plannedRun() {
      return (await h.ok("run.create", { job: "node22", brief: BRIEF })).run;
    },
    /**
     * Makes the fake host know `env` as host session `id`.
     * @param {Record<string, string>} env @param {string} id
     */
    knows(env, id) {
      host.known.set(JSON.stringify(env), { host: "fake", id, name: id });
    },
    /**
     * A hand-started orchestrator registered with the file token. Resolves
     * with the register result.
     * @param {Record<string, string>} [env]
     */
    async orchestrator(env = { FAKE_SESSION: "o-1" }) {
      h.knows(env, env.FAKE_SESSION ?? "o-1");
      return h.ok("session.register", { role: "orchestrator", env }, file);
    },
  };
  return h;
}
