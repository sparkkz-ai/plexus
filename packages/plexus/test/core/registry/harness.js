// Set-up for the `invoke` tests: a state database in a temporary folder, the
// test credential source with one token per kind of caller, a fake plugin
// supervisor, and handler spies.

import path from "node:path";
import {
  createHandlers,
  createInvoke,
  createTestCredentialSource,
  loadRegistry,
} from "../../../src/core/registry/index.js";
import { openStateDb } from "../../../src/core/store/state/index.js";
import {
  createClock,
  createIdGenerator,
  createTempFolders,
} from "../../helpers/index.js";

/** Bounds every test, so a stuck wait fails instead of hanging. */
export const TEST_TIMEOUT_MS = 60000;
const HOOK_TIMEOUT_MS = 30000;

export const LOADED = loadRegistry();
/** Every command other than `client` commands. */
export const SERVER_COMMANDS = LOADED.list().filter(
  (c) => c.effect !== "client",
);
export const CLIENT_COMMANDS = LOADED.list().filter(
  (c) => c.effect === "client",
);

/** The poll session's agent-run source. */
export const POLL_SOURCE = "pack/feed";

/**
 * Tokens of the test credential source, by the caller they stand for.
 * `orch` is a live orchestrator session, `poll` a live poll session for
 * `POLL_SOURCE`, `lost` and `starting` workers in those states, `unknown` a
 * session the source does not know.
 */
export const TOKENS = Object.freeze({
  user: "tok-user",
  agent: "tok-agent-file",
  orch: "tok-orch",
  worker: "tok-worker",
  poll: "tok-poll",
  reviewer: "tok-reviewer",
  lost: "tok-lost",
  starting: "tok-starting",
  unknown: "tok-unknown-session",
});
export const COOKIE = "cookie-user";

/**
 * @typedef {{ state: string, reason?: string }} PluginState
 * @typedef {PluginState & { onEnable?: PluginState, onRestart?: PluginState, configErrors?: unknown[] }} FakePlugin
 */

/**
 * A plugin supervisor double for the `plugin.*` handlers.
 * @param {Record<string, FakePlugin>} plugins
 */
export function fakeSupervisor(plugins) {
  /** @param {string} id */
  const p = (id) => plugins[id];
  return /** @type {any} */ ({
    has: (/** @type {string} */ id) => Object.hasOwn(plugins, id),
    ids: () => Object.keys(plugins),
    state: (/** @type {string} */ id) => ({
      state: p(id).state,
      ...(p(id).reason === undefined ? {} : { reason: p(id).reason }),
    }),
    info: (/** @type {string} */ id) => ({ id, state: p(id).state }),
    configErrors: (/** @type {string} */ id) => p(id).configErrors ?? [],
    async enable(/** @type {string} */ id) {
      Object.assign(p(id), p(id).onEnable ?? { state: "ready" });
    },
    async disable(/** @type {string} */ id) {
      p(id).state = "disabled";
    },
    async restart(/** @type {string} */ id) {
      Object.assign(p(id), p(id).onRestart ?? { state: "ready" });
    },
  });
}

/**
 * A `package.*` handler table double, in the shape `createPackageCommands`
 * returns.
 * @returns {Record<string, (args: any) => Promise<unknown>>}
 */
export function fakePackages() {
  return {
    "package.list": async () => ({ packages: [] }),
    "package.inspect": async () => ({}),
    "package.add": async () => ({}),
    "package.remove": async () => ({ removed: true }),
  };
}

/**
 * @typedef {keyof typeof TOKENS} Who
 *
 * @typedef {object} InvokeHarness
 * @property {(name: string, input: unknown, request: any) => Promise<any>} invoke
 * @property {Record<string, any>} handlers The handler table `invoke` uses;
 *   tests may replace entries.
 * @property {string[]} calls Names of handlers reached, in order.
 * @property {{ message: string, error: unknown }[]} logged
 * @property {Record<string, string>} sessions Session ids by token key.
 * @property {Map<string, { state: string, source?: string }>} standings
 * @property {() => number} events Count of `events` rows.
 * @property {() => number} rev
 * @property {(name: string, input: unknown, who?: Who | null, extra?: Record<string, unknown>) => Promise<any>} call
 *   Calls `invoke` on the command's first transport with the token of `who`.
 */

/**
 * @param {import("node:test").TestContext} t
 * @param {object} [options]
 * @param {import("../../../src/core/store/state/index.js").StateDb} [options.state]
 * @param {any} [options.writePath]
 * @param {ReturnType<typeof createClock>} [options.clock]
 * @param {any} [options.supervisor]
 * @param {any} [options.packages] The `package.*` handler table; defaults
 *   to `fakePackages()`.
 * @param {any} [options.relay] The event relay of the `plugin.*` and
 *   `package.*` handlers.
 * @param {boolean} [options.spy] Replace every handler with a spy that
 *   returns null.
 * @returns {Promise<InvokeHarness>}
 */
export async function openInvokeHarness(t, options = {}) {
  const clock = options.clock ?? createClock("2027-03-03T10:02:00.000Z");
  const idGen = createIdGenerator({ clock });
  let state = options.state;
  if (!state) {
    // Not given `t`: the database must close before the folder is removed.
    const { dataDir, cleanup } = await createTempFolders();
    const own = openStateDb({
      dbPath: path.join(dataDir, ".plexus", "state.db"),
      clock,
      idGenerator: createIdGenerator({ clock, seed: 1000000 }),
    });
    state = own;
    t.after(
      async () => {
        try {
          if (!own.closed) await own.close();
        } finally {
          await cleanup();
        }
      },
      { timeout: HOOK_TIMEOUT_MS },
    );
  }
  const db = state.db;

  /** @type {Record<string, string>} */
  const sessions = {};
  for (const key of [
    "orch",
    "worker",
    "poll",
    "reviewer",
    "lost",
    "starting",
    "unknown",
  ]) {
    sessions[key] = idGen.next();
  }
  /** @type {Map<string, any>} */
  const tokens = new Map([
    [TOKENS.user, { credential: "user" }],
    [TOKENS.agent, { credential: "agent" }],
    [
      TOKENS.orch,
      { credential: "agent", session: sessions.orch, role: "orchestrator" },
    ],
    [
      TOKENS.worker,
      { credential: "agent", session: sessions.worker, role: "worker" },
    ],
    [
      TOKENS.poll,
      { credential: "agent", session: sessions.poll, role: "poll" },
    ],
    [
      TOKENS.reviewer,
      { credential: "reviewer", session: sessions.reviewer, role: "reviewer" },
    ],
    [
      TOKENS.lost,
      { credential: "agent", session: sessions.lost, role: "worker" },
    ],
    [
      TOKENS.starting,
      { credential: "agent", session: sessions.starting, role: "worker" },
    ],
    [
      TOKENS.unknown,
      { credential: "agent", session: sessions.unknown, role: "worker" },
    ],
  ]);
  /** @type {Map<string, { state: string, source?: string }>} */
  const standings = new Map([
    [sessions.orch, { state: "live" }],
    [sessions.worker, { state: "live" }],
    [sessions.poll, { state: "live", source: POLL_SOURCE }],
    [sessions.reviewer, { state: "live" }],
    [sessions.lost, { state: "lost" }],
    [sessions.starting, { state: "starting" }],
  ]);
  const credentials = createTestCredentialSource({
    tokens,
    cookies: new Map([[COOKIE, { credential: "user" }]]),
    sessions: standings,
  });

  /** @type {string[]} */
  const calls = [];
  const real = createHandlers({
    registry: LOADED,
    supervisor: options.supervisor ?? fakeSupervisor({}),
    packages: options.packages ?? fakePackages(),
    relay: options.relay,
  });
  /** @type {Record<string, any>} */
  const handlers = Object.create(null);
  for (const [name, fn] of Object.entries(real)) {
    handlers[name] = options.spy
      ? () => {
          calls.push(name);
          return null;
        }
      : /** @param {any} args @param {any} ctx */ (args, ctx) => {
          calls.push(name);
          return fn(args, ctx);
        };
  }
  /** @type {{ message: string, error: unknown }[]} */
  const logged = [];
  const invoke = createInvoke({
    registry: LOADED,
    credentials,
    handlers,
    state,
    writePath: options.writePath,
    ids: () => idGen.next(),
    log: (message, error) => logged.push({ message, error }),
  });

  return {
    invoke,
    handlers,
    calls,
    logged,
    sessions,
    standings,
    events: () =>
      Number(
        /** @type {{ n: number }} */ (
          db.prepare("SELECT COUNT(*) AS n FROM events").get()
        ).n,
      ),
    rev: () => /** @type {any} */ (state).storeRev(),
    call(name, input, who = "user", extra = {}) {
      const entry = LOADED.get(name);
      return invoke(name, input, {
        transport: entry?.transport[0] ?? "http",
        ...(who ? { token: TOKENS[who] } : {}),
        ...extra,
      });
    },
  };
}

/** @param {string} name */
export function exampleInput(name) {
  const entry = LOADED.get(name);
  if (!entry) throw new RangeError(`No command ${name}`);
  return structuredClone(entry.example.input);
}

/**
 * A caller that passes steps 2 to 4 for a command with its example input.
 * @param {{ name: string }} entry
 * @returns {Who}
 */
export function allowedCaller(entry) {
  return entry.name === "outbox.approveFromChat" ||
    entry.name === "config.propose"
    ? "orch"
    : "user";
}
