// The server process (behaviour `server.md`; API `http.md` sections 6 and
// 7): the lock, the start-up steps with a named failure for each, the
// listener on 127.0.0.1, `server.json`, crash recovery and shutdown.

import { randomBytes as nodeRandomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHttpHandler } from "../../front/http/index.js";
import { createEventStream, trackCommits } from "../../front/http/sse/index.js";
import {
  activePackages,
  firstPartyPackages,
  inboxJobs,
  installedPackages,
  loadLayers,
  loadResolver,
  persistPluginState,
  readPlexus,
  sourceIds,
} from "../assembler/assembly.js";
import { createAuth } from "../auth/index.js";
import { directActions, loadSettings } from "../config/index.js";
import { appendEvents } from "../events/index.js";
import { createGitLayer } from "../git/index.js";
import { createUlidGenerator } from "../ids/index.js";
import { createIntake, openJobs, scheduleOf } from "../intake/index.js";
import { createJobHandlers } from "../jobs/index.js";
import { recordOverrides } from "../layers/index.js";
import {
  acquireLock,
  isAlive as defaultIsAlive,
  probeHealth as defaultProbeHealth,
  lockPath,
  removeFile,
  serverJsonPath,
  writeServerJson,
} from "../lock/index.js";
import { createDelivery } from "../mail/delivery.js";
import { migrate as runMigrations } from "../migrations/index.js";
import { createOAuth } from "../oauth/index.js";
import { interruptedSends } from "../outbox/index.js";
import {
  createPackageCommands,
  listContributions,
  readExtFile,
} from "../packages/index.js";
import { createPermissions, directable } from "../permissions/index.js";
import { policyProjectOf } from "../records/jobs.js";
import {
  createEventRelay,
  createInvoke,
  loadRegistry,
} from "../registry/index.js";
import { abandonedRuns } from "../runs/index.js";
import {
  archiveJob,
  createScheduler,
  pollEntry,
  resolveTimeZone,
  sourceEntry,
  staleSchedules,
} from "../scheduler/index.js";
import {
  createSecretStore,
  knownSecrets,
  secretAccount,
} from "../secrets/index.js";
import {
  createSessionReconciler,
  createWorktreeSweep,
} from "../sessions/index.js";
import { createMaintenance, storageJobs } from "../storage/index.js";
import { createDocumentStore } from "../store/documents/index.js";
import {
  FORMAT_VERSION,
  openStateDb,
  stateDbPath,
} from "../store/state/index.js";
import { createSupervisor, osCacheDir } from "../supervisor/index.js";
import { createWritePath } from "../write/index.js";
import { createHandlers } from "./handlers.js";
import {
  enabledRule,
  pluginDefs,
  runAfter,
  syncAgentFiles,
} from "./plugins.js";

export {
  acquireLock,
  HEALTH_TIMEOUT_MS,
  lockPath,
  serverJsonPath,
} from "../lock/index.js";

/** The `plugin_state` key holding a plugin's sign-in details. */
const OAUTH_KEY = "core.oauth";

const PACKAGE_VERSION = JSON.parse(
  readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
).version;

/** Doctor check named by a failure at each start-up step; `server` otherwise. */
export const DOCTOR_CHECKS = Object.freeze({
  locking: "lock",
  migrating: "format_version",
  opening_store: "store",
  listening: "port",
});

/** Shutdown limits (server.md, "Shutdown"). */
export const SHUTDOWN_LIMITS = Object.freeze({
  commandsMs: 35000,
  schedulerMs: 10000,
  pluginsMs: 12000,
});

/**
 * @typedef {"locking" | "migrating" | "opening_store" | "recovering" | "starting_plugins" | "listening" | "running"} Step
 *
 * @typedef {object} HookContext What recovery and scheduler hooks receive.
 * @property {string} dataDir
 * @property {string} configDir
 * @property {{ nowMs(): number }} clock
 * @property {{ next(): string }} ids
 * @property {import("../store/state/index.js").StateDb} state
 * @property {ReturnType<typeof createDocumentStore>} store
 * @property {ReturnType<typeof createGitLayer>} git
 * @property {ReturnType<typeof createWritePath>} writePath Commands run
 *   through it count as in flight for shutdown. A repair commits with
 *   `{command: "startup", detail: "<repair>", actor: "server"}`
 *   (`plexus: startup sends`, `schedules`, `runs`).
 * @property {boolean} crashed The lock was stale: the last server crashed.
 * @property {Record<string, any>} settings
 * @property {ReturnType<typeof createSupervisor>} [supervisor] Set for
 *   `reconcile` and the scheduler.
 * @property {(message: string, error: unknown) => void} log
 *
 * @typedef {(ctx: HookContext) => unknown} Hook
 *
 * @typedef {object} RecoveryHooks Recovery steps other items own. Each is
 *   idempotent; a throw fails the start at `recovering` (R8: is logged).
 * @property {Hook} [interruptedSends] R4.
 * @property {Hook} [staleSchedules] R5.
 * @property {Hook} [abandonedRuns] R7, runs; the server frees the leases.
 * @property {Hook} [reconcile] R8, after plugins are ready.
 *
 * @typedef {object} SchedulerHooks
 * @property {Hook} [start] At `running`.
 * @property {() => unknown} [stop] Shutdown step 2: start no more entries.
 * @property {() => unknown} [drain] Step 4: resolves when running entries end.
 * @property {() => unknown} [interrupt] Step 4, after `drain` or its limit:
 *   records entries still running `failed` with reason `interrupted` and
 *   kills the headless runs they started.
 *
 * @typedef {object} ServerOptions
 * @property {string} dataDir
 * @property {string} configDir
 * @property {Record<string, string | undefined>} [env]
 * @property {NodeJS.Platform} [platform]
 * @property {{ nowMs(): number }} [clock]
 * @property {{ next(): string }} [ids]
 * @property {string} [host] Host name for the lock.
 * @property {number} [pid]
 * @property {number} [port] Overrides `server.port`; 0 picks a free port.
 * @property {string} [version] Plexus version.
 * @property {() => string} [installedVersion] Test seam: the installed
 *   package's version, for doctor `version_mismatch`.
 * @property {Record<string, any>} [settings] Effective settings, if loaded.
 * @property {boolean} [breakLock] `plexus start --break-lock` (L5).
 * @property {(pid: number) => boolean} [isAlive]
 * @property {(port: number) => Promise<number | null>} [probeHealth]
 * @property {(ctx: Parameters<typeof runMigrations>[0]) => unknown} [migrate]
 *   The `migrating` step (migrations.md); the migration runner by default.
 * @property {RecoveryHooks} [recovery] Replace the merged modules' hooks
 *   (`interruptedSends`, `staleSchedules`, `abandonedRuns`) one by one.
 * @property {SchedulerHooks} [scheduler] Replaces the scheduler
 *   (`createScheduler`) the server builds.
 * @property {import("../supervisor/index.js").PluginDef[]} [plugins] Every
 *   plugin that can run; when plexus.yaml has `plugins:`, one not listed
 *   there starts `disabled` (SCR-044).
 * @property {string} [cacheDir]
 * @property {(name: string) => string | undefined | null | Promise<string | undefined | null>} [resolveSecret]
 *   A plugin secret; read from the secret store by default.
 * @property {import("../registry/credentials.js").CredentialSource} [credentials]
 *   Replaces the real credential source (tests).
 * @property {import("../secrets/store.js").SecretStore} [secrets] The secret
 *   store holding the user token; the OS store of the platform by default.
 * @property {Record<string, import("./handlers.js").Handler>} [handlers]
 *   Handlers that replace the registry's.
 * @property {Record<string, string>} [gitEnv] Added to git's environment.
 * @property {import("../git/index.js").ExecGit} [execGit]
 * @property {typeof fetch} [fetch] The HTTP client of the plugin sign-in
 *   token requests.
 * @property {(size: number) => Buffer} [randomBytes]
 * @property {Partial<typeof SHUTDOWN_LIMITS>} [limits]
 * @property {{ setTimeout(fn: () => void, ms: number): any, clearTimeout(handle: any): void }} [timers]
 * @property {boolean} [handleSignals] Shut down on SIGTERM and SIGINT; a
 *   second one skips to step 7.
 * @property {(message: string, error: unknown) => void} [log]
 * @property {() => void} [respawn] Starts the new server process after
 *   `server.restart` has stopped this one; default, this process's command
 *   line again, detached.
 */

/** A start-up failure: one line naming the step and the doctor check. */
export class StartupError extends Error {
  /**
   * @param {Step} step
   * @param {string} reason
   * @param {{ url?: string, cause?: unknown }} [extra] `url` of the server
   *   already running; `cause`, the error the step threw (a migration
   *   refusal carries its `code` and `details` there).
   */
  constructor(step, reason, extra = {}) {
    const check =
      /** @type {Record<string, string>} */ (DOCTOR_CHECKS)[step] ?? "server";
    const text = reason.replace(/\s*\r?\n\s*/g, " ").replace(/\.$/, "");
    super(
      `start-up failed at ${step}: ${text}. Run: plexus doctor --check ${check}`,
      extra.cause === undefined ? undefined : { cause: extra.cause },
    );
    this.name = "StartupError";
    this.step = step;
    this.check = check;
    this.reason = reason;
    if (extra.url !== undefined) this.url = extra.url;
  }
}

/** @param {unknown} err */
function errorText(err) {
  return err instanceof Error ? err.message : String(err);
}

/**
 * A document timestamp: to the second, with an offset.
 * @param {number} ms
 */
function timestamp(ms) {
  return `${new Date(ms).toISOString().slice(0, 19)}+00:00`;
}

/**
 * Starts the server and resolves once it is `running`. A failure rejects
 * with a `StartupError` after stopping what was started and deleting the
 * lock. Never calls `process.exit`.
 * @param {ServerOptions} options
 */
export async function startServer(options) {
  const dataDir = path.resolve(options.dataDir);
  const configDir = path.resolve(options.configDir);
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const clock = options.clock ?? { nowMs: () => Date.now() };
  const ids = options.ids ?? createUlidGenerator({ clock });
  const nextId = () => ids.next();
  const pid = options.pid ?? process.pid;
  const host = options.host ?? os.hostname();
  const version = options.version ?? PACKAGE_VERSION;
  const limits = { ...SHUTDOWN_LIMITS, ...options.limits };
  const timers = options.timers ?? {
    setTimeout: (/** @type {() => void} */ fn, /** @type {number} */ ms) =>
      setTimeout(fn, ms),
    clearTimeout: (/** @type {any} */ handle) => clearTimeout(handle),
  };
  /** @type {RecoveryHooks} */
  const recovery = {
    interruptedSends,
    staleSchedules,
    abandonedRuns,
    ...options.recovery,
  };
  /** @type {SchedulerHooks & { list?: () => unknown, run?: (args: { id: string }) => unknown }} */
  let scheduler = options.scheduler ?? {};
  const writeLog =
    options.log ??
    ((message) => {
      process.stderr.write(`${message}\n`);
    });
  /** @type {(message: string, error: unknown) => void} */
  const log = (message, error) =>
    writeLog(knownSecrets.redact(String(message)), error);
  const secretStore = options.secrets ?? createSecretStore({ platform, env });
  const started = timestamp(clock.nowMs());

  // One log line per start-up phase with its duration (server.md,
  // "Start-up steps"), so a slow start shows which phase took the time.
  const startedMs = clock.nowMs();
  let phaseMs = startedMs;
  /** @param {string} name */
  const phaseDone = (name) => {
    const now = clock.nowMs();
    log(`start-up: ${name} took ${now - phaseMs} ms`);
    phaseMs = now;
  };

  /** @type {Step} */
  let step = "locking";
  /** @type {"starting" | "running" | "stopping" | "stopped"} */
  let phase = "starting";

  let lock;
  try {
    lock = await acquireLock({
      dataDir,
      lock: { pid, host, started },
      breakLock: options.breakLock,
      isAlive: options.isAlive ?? defaultIsAlive,
      probeHealth: options.probeHealth ?? defaultProbeHealth,
    });
  } catch (err) {
    throw new StartupError("locking", errorText(err), { cause: err });
  }
  if (lock.ok === false) {
    throw new StartupError("locking", lock.reason, { url: lock.url });
  }
  const crashed = lock.crashed;
  phaseDone("locking");

  // In-flight HTTP requests and write commands (shutdown step 3).
  let inflight = 0;
  /** @type {(() => void)[]} */
  const idle = [];
  const enter = () => {
    inflight += 1;
  };
  const leave = () => {
    inflight -= 1;
    if (inflight === 0) for (const resolve of idle.splice(0)) resolve();
  };
  /** @returns {Promise<void>} */
  const drained = () =>
    inflight === 0
      ? Promise.resolve()
      : new Promise((resolve) => idle.push(resolve));

  /** @type {import("../store/state/index.js").StateDb | null} */
  let state = null;
  /** @type {ReturnType<typeof createSupervisor> | null} */
  let supervisor = null;
  /** @type {http.Server | null} */
  let server = null;
  /** @type {ReturnType<typeof createWritePath> | null} */
  let writePath = null;
  /** @type {HookContext | null} */
  let ctx = null;
  /**
   * Re-runs the start-up regeneration of the runtime's agent files; with
   * `reload`, after reading the installed packages and skills again.
   * @type {(reload?: boolean) => Promise<void>}
   */
  let regenerateAgentFiles = async () => {};
  /** What the last write of the agent files could not do. @type {string[]} */
  let agentFileFailures = [];
  /** Stops the sign-in timers and listener. */
  let stopOAuth = () => {};
  let port = 0;
  /** @type {import("../../front/http/sse/index.js").EventStream | null} */
  let stream = null;

  /** Stops what was started, then deletes `server.json` and the lock. */
  async function abandonStart() {
    const steps = [
      async () => {
        stream?.close();
        const s = server;
        if (!s?.listening) return;
        await new Promise((resolve) => {
          s.close(() => resolve(undefined));
          s.closeAllConnections();
        });
      },
      () => stopOAuth(),
      () => supervisor?.shutdown(),
      () => writePath?.close(),
      () => state?.close(),
      () => removeFile(serverJsonPath(dataDir)),
      () => removeFile(lockPath(dataDir)),
    ];
    for (const run of steps) {
      try {
        await run();
      } catch (err) {
        log(`cleaning up after a failed start: ${errorText(err)}`, err);
      }
    }
  }

  try {
    step = "migrating";
    await (options.migrate ?? runMigrations)({
      dataDir,
      configDir,
      clock,
      log,
      nextId,
      gitEnv: options.gitEnv,
      execGit: options.execGit,
    });
    phaseDone("migrating");

    step = "opening_store";
    let settings =
      options.settings ?? (await loadSettings({ configDir, env })).settings;
    const commits = settings.git_commits !== false;
    if (commits) {
      for (const dir of [dataDir, configDir]) {
        try {
          await fs.stat(path.join(dir, ".git"));
        } catch {
          throw new Error(`${dir} is not a git repository`);
        }
      }
    }
    state = openStateDb({
      dbPath: stateDbPath(dataDir),
      clock,
      idGenerator: { next: nextId },
    });
    const store = createDocumentStore({ dataDir, configDir, clock });
    const git = createGitLayer({
      dataDir,
      configDir,
      enabled: commits,
      clock,
      env: options.gitEnv,
      execGit: options.execGit,
      log,
      // The write path records `git.commit_failed` from the commit result.
      onCommitFailed: () => {},
    });
    const inner = createWritePath({
      state,
      store,
      git,
      dataDir,
      configDir,
      timezone: () => resolveTimeZone(settings.timezone ?? "system"),
      log,
      clock,
    });
    writePath = {
      ...inner,
      async run(cmd) {
        enter();
        try {
          return await inner.run(cmd);
        } finally {
          leave();
        }
      },
    };
    ctx = {
      dataDir,
      configDir,
      clock,
      ids,
      state,
      store,
      git,
      writePath,
      crashed,
      settings,
      log,
    };
    let plexus = await readPlexus(configDir);
    let packages = await installedPackages(dataDir, plexus, log);
    // Enabled first-party packages, for their `agent_policy` and `schedules`.
    let firstParty = await firstPartyPackages(plexus);
    const layers = await loadResolver({ configDir, packages, log, plexus });
    await state.writeTransaction((tx) => recordOverrides(tx.db, layers.layers));
    phaseDone("opening_store");
    /** @type {import("../storage/retention.js").RetentionDeps} */
    const jobsDeps = {
      store,
      state,
      dataDir,
      clock,
      settings: () => settings,
      jobTypes: layers.jobTypes,
      listJobTypes: layers.listJobTypes,
      log,
    };
    // FU-25: board.show contributions and `/ext/` read the folders per call.
    /** @type {any} */ (jobsDeps).contributions = () =>
      listContributions({ dataDir, configDir });
    const sessionDeps = /** @type {any} */ ({
      ...jobsDeps,
      plugins: {
        call: (
          /** @type {string} */ id,
          /** @type {string} */ method,
          /** @type {Record<string, unknown>} */ params,
        ) =>
          /** @type {ReturnType<typeof createSupervisor>} */ (supervisor).call(
            id,
            method,
            params,
          ),
      },
    });
    const reconciler = createSessionReconciler(sessionDeps);
    const worktreeSweep = createWorktreeSweep(sessionDeps);
    recovery.reconcile ??= reconciler.hook;
    // History compaction (OP-1b): maintenance refuses writes and pauses the
    // scheduler.
    const maintenance = createMaintenance();
    maintenance.guard(writePath);
    // SC-2: integration polls and agent-run sources; plugins and permission
    // files are read at run time.
    /**
     * `plugins.<id>.backfill_hours` is a one-shot setting: it is set back to
     * 0 after the first poll that used it, and when the plugin is disabled.
     * @param {string} id
     * @param {string} actor
     */
    const resetBackfill = async (id, actor) => {
      const hours = settings.plugins?.[id]?.backfill_hours;
      if (typeof hours !== "number" || !(hours > 0)) return;
      const entry = /** @type {any} */ (registry).get("config.set");
      await /** @type {any} */ (table)["config.set"](
        { key: `plugins.${id}.backfill_hours`, value: 0 },
        {
          caller: { credential: "user", client: "other" },
          entry,
          actor,
          page: null,
          write: (/** @type {any} */ spec) =>
            /** @type {any} */ (writePath).run({
              ...spec,
              command: "config.set",
              actor,
            }),
        },
      );
    };
    // A run of the plugin's `poll:<id>` entry, as `schedule.run` starts one.
    // Not needed when none exists or one is already running.
    const pollNow = async (/** @type {string} */ id) => {
      try {
        await scheduler.run?.({ id: `poll:${id}` });
      } catch (err) {
        const code = /** @type {any} */ (err)?.code;
        if (code !== "conflict" && code !== "not_found") {
          log(`poll after enabling ${id}: ${errorText(err)}`, err);
        }
      }
    };
    const intake = createIntake({
      firstPollDone: (id) => resetBackfill(id, `schedule:poll:${id}`),
      get plugins() {
        return /** @type {any} */ (supervisor);
      },
      configFor: (id) => settings.plugins?.[id],
      openJobs: (system) => openJobs(jobsDeps, system),
      dataDir,
      clock,
      ids: nextId,
      randomBytes: options.randomBytes ?? nodeRandomBytes,
      plexus: () => ({ host: plexus.host, runtime: plexus.runtime }),
      permissionsFor: (a) => permissionsFor(a),
      schedules: (source) =>
        scheduleOf(activePackages(firstParty, packages), source),
      log,
    });
    const ownScheduler = createScheduler({
      paused: () => maintenance.active,
      jobs: intake.jobs({
        "core:archive": archiveJob(jobsDeps),
        "core:sessions-reconcile": reconciler.job,
        "core:worktree-sweep": worktreeSweep.job,
        ...storageJobs(jobsDeps),
        // Read at run time: `jobsDeps.plugins` is the supervisor by then.
        "core:delivery": (run) =>
          createDelivery(/** @type {any} */ (jobsDeps)).job(run),
      }),
      declared: () => [
        ...(supervisor?.ids() ?? [])
          .filter((id) => supervisor?.info(id).interface === "integration")
          .map((id) => pollEntry(id)),
        ...activePackages(firstParty, packages).flatMap((p) =>
          (p.manifest.schedules ?? []).map((/** @type {any} */ s) =>
            sourceEntry(p.id, s),
          ),
        ),
      ],
      timers,
    });
    if (!options.scheduler) scheduler = ownScheduler;

    step = "recovering";
    await inner.startup({ crashed });
    phaseDone("recovering: documents and git");
    const auth = createAuth({
      dataDir,
      state,
      secrets: secretStore,
      clock,
      randomBytes: options.randomBytes ?? nodeRandomBytes,
      platform,
      port: () => port,
      settings: () => settings,
      pollSource: intake.pollSource,
    });
    await auth.ensureAgentToken();
    await recovery.interruptedSends?.(ctx);
    await recovery.staleSchedules?.(ctx);
    await recovery.abandonedRuns?.(ctx);
    await state.writeTransaction((tx) => {
      tx.db
        .prepare(
          "DELETE FROM role_leases WHERE session IN (SELECT id FROM sessions WHERE state = 'ended')",
        )
        .run();
    });
    phaseDone("recovering: token, sends, schedules, runs");

    // Events the supervisor and package commands emit outside a command are
    // the server's own changes; the next render pass renders them.
    const db = state;
    const relay = createEventRelay({
      outside: (event) => {
        db.writeTransaction((tx) =>
          appendEvents(tx, [{ ...event, actor: "server" }]),
        ).catch((err) =>
          log(`recording ${event.type} failed: ${errorText(err)}`, err),
        );
      },
    });

    step = "starting_plugins";
    /** @type {Map<string, number>} */
    const pluginStartMs = new Map();
    const cacheDir =
      options.cacheDir ?? osCacheDir({ env, platform, home: os.homedir() });
    jobsDeps.cacheDir = path.join(cacheDir, "plexus");
    const defs = options.plugins ?? (await pluginDefs(packages, log));
    const liveHosts = new Set(
      /** @type {{ host: string }[]} */ (
        state.db
          .prepare(
            "SELECT DISTINCT host FROM sessions WHERE state IN ('live', 'lost')",
          )
          .all()
      ).map((r) => r.host),
    );
    const oauthMeta = {
      /** @param {string} id */
      get(id) {
        const row = /** @type {{ value: string } | undefined} */ (
          db.db
            .prepare(
              "SELECT value FROM plugin_state WHERE plugin = ? AND key = ?",
            )
            .get(id, OAUTH_KEY)
        );
        return row ? JSON.parse(row.value) : null;
      },
      /** @param {string} id @param {unknown} meta */
      set(id, meta) {
        db.db
          .prepare(
            `INSERT INTO plugin_state (plugin, key, value, updated_at) VALUES (?, ?, ?, ?)
             ON CONFLICT (plugin, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
          )
          .run(id, OAUTH_KEY, JSON.stringify(meta), clock.nowMs());
      },
      /** @param {string} id */
      delete(id) {
        db.db
          .prepare("DELETE FROM plugin_state WHERE plugin = ? AND key = ?")
          .run(id, OAUTH_KEY);
      },
      ids() {
        return /** @type {{ plugin: string }[]} */ (
          db.db
            .prepare("SELECT plugin FROM plugin_state WHERE key = ?")
            .all(OAUTH_KEY)
        ).map((r) => r.plugin);
      },
    };
    const oauth = createOAuth({
      plugins: {
        has: (id) => supervisor?.has(id) ?? false,
        def: (id) => /** @type {any} */ (supervisor).def(id),
        ids: () => supervisor?.ids() ?? [],
      },
      settings: () => settings,
      store: secretStore,
      meta: oauthMeta,
      clock,
      timers,
      fetch: options.fetch,
      randomBytes: options.randomBytes,
      secretChanged: (name) => supervisor?.secretChanged(name),
      signedIn: (id) => pollNow(id),
      log,
    });
    supervisor = createSupervisor({
      plugins: defs,
      env,
      platform,
      cacheDir,
      dataDir,
      plexusVersion: version,
      clock: {
        nowMs: () => clock.nowMs(),
        toISOString: () => new Date(clock.nowMs()).toISOString(),
      },
      timers,
      resolveSecret:
        options.resolveSecret ??
        (async (name) => {
          await oauth.fresh(name);
          return secretStore.get(secretAccount(name));
        }),
      configFor: (id) => oauth.configFor(id, settings.plugins?.[id]),
      onState: (e) => {
        if (phase !== "starting") return;
        if (e.state === "starting") pluginStartMs.set(e.plugin, clock.nowMs());
        else if (pluginStartMs.has(e.plugin)) {
          const took =
            clock.nowMs() - /** @type {number} */ (pluginStartMs.get(e.plugin));
          pluginStartMs.delete(e.plugin);
          log(`start-up: plugin ${e.plugin} ${e.state} after ${took} ms`);
        }
      },
      emit: relay.emit,
      enabled: enabledRule({
        plexus: () => plexus,
        defs,
        liveHosts,
        given: options.plugins !== undefined,
      }),
    });
    ctx.supervisor = supervisor;
    oauth.init();
    stopOAuth = () => oauth.close();
    jobsDeps.plugins = supervisor;
    /** @type {any} */ (jobsDeps).plexus = () => plexus;
    try {
      await supervisor.startAll();
    } catch (err) {
      // A plugin that fails stays failed or disabled; the start goes on.
      log(`starting plugins: ${errorText(err)}`, err);
    }
    phaseDone("starting_plugins");
    const plugins = supervisor;
    const { permissionsFor, directWork } = createPermissions({
      dataDir,
      configDir,
      cacheDir: path.join(cacheDir, "plexus"),
      state,
      plugins,
      packages: async () => {
        // Read at call time: `plugin.enable` changes which are enabled.
        firstParty = await firstPartyPackages(plexus);
        return activePackages(firstParty, packages).map((p) => ({
          id: p.id,
          agent_policy: p.manifest.agent_policy ?? [],
        }));
      },
      agentMcp: () => plexus.agent_mcp,
      direct: (project) => directActions(plexus, project),
    });
    regenerateAgentFiles = async (reload = true) => {
      const runtime = `runtime-${plexus.runtime}`;
      if (!plugins.has(runtime) || plugins.state(runtime).state !== "ready") {
        return;
      }
      let skills = layers.skills();
      try {
        if (reload) {
          packages = await installedPackages(dataDir, plexus, log);
          skills = (
            await loadResolver({ configDir, packages, log, plexus })
          ).skills();
        }
      } catch (err) {
        log(`reloading packages and skills: ${errorText(err)}`, err);
      }
      agentFileFailures = await syncAgentFiles({
        dataDir,
        runtime,
        state: db,
        plugins,
        permissionsFor,
        skills,
        log,
      });
    };
    await regenerateAgentFiles(false);
    phaseDone("writing agent files and installing skills");

    step = "listening";
    const registry = loadRegistry();
    const credentials = options.credentials ?? auth.credentials;
    const selected = new Set([
      `host-${plexus.host}`,
      `runtime-${plexus.runtime}`,
    ]);
    const table = createHandlers({
      storage: {
        ...jobsDeps,
        configDir,
        git,
        writePath,
        maintenance,
        plexusVersion: version,
        gitEnv: options.gitEnv,
        execGit: options.execGit,
        platform,
      },
      registry,
      supervisor,
      relay,
      isSelected: (id) => selected.has(id),
      packages: createPackageCommands({
        dataDir,
        configDir,
        plexusVersion: version,
        clock,
        newId: nextId,
        env,
        platform,
        emit: relay.emit,
      }),
      version,
      installedVersion: options.installedVersion,
      agentFileFailures: () => agentFileFailures,
      auth: auth.commands,
      server: {
        stop: close,
        respawn: options.respawn,
        state,
        dataDir,
        configDir,
        platform,
        log,
      },
      jobs: jobsDeps,
      state,
      inbox: {
        jobs: inboxJobs(createJobHandlers(jobsDeps), jobsDeps),
        isSource: sourceIds(packages),
        timezone: settings.timezone ?? "system",
      },
      secrets: {
        store: secretStore,
        changed: async (name) => {
          await oauth.changed(name);
          await supervisor?.secretChanged(name);
        },
      },
      oauth,
      scheduler:
        typeof scheduler.list === "function" &&
        typeof scheduler.run === "function"
          ? /** @type {any} */ (scheduler)
          : undefined,
      outbox: {
        state,
        dataDir,
        plugins,
        settings: () => settings,
        plexus: () => plexus,
        projectOf: (job) => policyProjectOf(jobsDeps, job),
      },
      policy: {
        configDir,
        plugins,
        plexus: () => plexus,
        setPlexus: (next) => {
          plexus = next;
        },
        directable: async () =>
          directable(
            activePackages(await firstPartyPackages(plexus), packages),
          ),
        isProject: async (id) => (await policyProjectOf(jobsDeps, id)) === id,
      },
      sessions: {
        ...jobsDeps,
        ids: nextId,
        randomBytes: options.randomBytes ?? nodeRandomBytes,
        plugins,
        plexus: () => ({
          host: plexus.host,
          runtime: plexus.runtime,
          start_options: plexus.start_options,
        }),
        plexusVersion: version,
        permissionsFor,
        directWork,
        instructions: layers.core
          ? { resolution: layers.resolution, core: layers.core, configDir }
          : undefined,
      },
      config: {
        configDir,
        env,
        plexus: () => plexus,
        setPlexus: (next) => {
          plexus = next;
        },
        // Values captured at start-up (inbox timezone, plugin config) keep
        // them until restart.
        setSettings: (next) => {
          settings = next;
        },
        plugins: supervisor,
        plexusVersion: version,
        projectOf: (job) => policyProjectOf(jobsDeps, job),
        whoamiEnv: (id) => defs.find((d) => d.id === id)?.whoami_env ?? [],
        layers: () => loadLayers({ configDir, packages, log, plexus }),
        hostChanged: async (id) => {
          selected.add(id);
          await regenerateAgentFiles();
        },
      },
      proposals: {
        commits: { flush: () => writePath.flush(), enabled: () => git.enabled },
      },
    });
    persistPluginState(table, {
      onDisable: (id, actor) => resetBackfill(id, actor),
      configDir,
      plexus: () => plexus,
      setPlexus: (next) => {
        plexus = next;
      },
    });
    runAfter(
      table,
      ["package.add", "package.remove", "plugin.enable", "policy.set"],
      async (name) => {
        if (name.startsWith("package.")) {
          // The package commands write `packages:` and `plugins:` themselves.
          try {
            const { packages: p, plugins: ids } = await readPlexus(configDir);
            plexus = { ...plexus, packages: p, plugins: ids };
          } catch (err) {
            log(`reading plexus.yaml after ${name}: ${errorText(err)}`, err);
          }
        }
        await regenerateAgentFiles();
      },
    );
    // A changed config file can change what agents may do and which skills
    // they have; the permission files and skills follow it at once.
    for (const name of ["config.applyProposal", "config.saveFile"]) {
      const base = table[name];
      if (!base) continue;
      table[name] = async (args, c) => {
        const access = () =>
          JSON.stringify([plexus.agent_mcp ?? {}, plexus.send_policy ?? {}]);
        const before = access();
        const result = /** @type {any} */ (await base(args, c));
        /** @type {string[]} */
        const paths = result.files
          ? result.files.map((/** @type {any} */ f) => f.path)
          : [result.path];
        const skills = paths.some((p) => p.startsWith("custom/skills/"));
        if (skills || access() !== before) await regenerateAgentFiles(skills);
        return result;
      };
    }
    const enableBase = table["plugin.enable"];
    if (enableBase) {
      table["plugin.enable"] = async (args, c) => {
        const result = await enableBase(args, c);
        await pollNow(/** @type {string} */ (args.id));
        return result;
      };
    }
    const handlers = { ...table, ...options.handlers };
    const invoke = createInvoke({
      registry,
      credentials,
      handlers,
      state,
      writePath,
      ids: nextId,
      log,
    });
    const api = registry.registry.api;
    stream = createEventStream({ state, api, timers, credentials });
    trackCommits(state, stream.committed);
    const handle = createHttpHandler({
      invoke,
      registry,
      credentials,
      ids: nextId,
      rev: () => /** @type {any} */ (state).storeRev(),
      health: { version, api, pid, started },
      stopping: () => phase !== "running",
      log,
      events: stream,
      pairing: auth.pairing,
      dataDir,
      ext: (pkg, file) => readExtFile({ dataDir, configDir }, pkg, file),
    });
    const listener = http.createServer((req, res) => {
      enter();
      res.once("close", leave);
      handle(req, res);
    });
    server = listener;
    const wanted = options.port ?? settings.server?.port ?? 7420;
    await new Promise((resolve, reject) => {
      listener.once("error", reject);
      listener.listen({ host: "127.0.0.1", port: wanted }, () => {
        listener.off("error", reject);
        resolve(undefined);
      });
    }).catch((err) => {
      if (err?.code === "EADDRINUSE") {
        throw new StartupError(
          "listening",
          `Port ${wanted} is in use by another program. Set another as server.port in config/local.yaml in the config folder, or stop that program.`,
        );
      }
      throw err;
    });
    port = /** @type {import("node:net").AddressInfo} */ (listener.address())
      .port;
    await writeServerJson(dataDir, {
      pid,
      port,
      version,
      api,
      format_version: FORMAT_VERSION,
      started,
    });
    phaseDone("listening");

    step = "running";
    phase = "running";
    await scheduler.start?.(ctx);
    phaseDone("running: scheduler");
  } catch (err) {
    phase = "stopped";
    await abandonStart();
    if (err instanceof StartupError) throw err;
    throw new StartupError(step, errorText(err), { cause: err });
  }

  try {
    await recovery.reconcile?.(ctx);
  } catch (err) {
    log(`reconciling sessions failed: ${errorText(err)}`, err);
  }
  phaseDone("running: session reconcile");
  log(`start-up: finished in ${clock.nowMs() - startedMs} ms`);

  const live = {
    server: /** @type {http.Server} */ (server),
    state: /** @type {import("../store/state/index.js").StateDb} */ (state),
    supervisor: /** @type {ReturnType<typeof createSupervisor>} */ (supervisor),
    writePath: /** @type {ReturnType<typeof createWritePath>} */ (writePath),
  };

  /** @type {() => void} */
  let force = () => {};
  /** @type {Promise<"forced">} */
  const forced = new Promise((resolve) => {
    force = () => resolve("forced");
  });
  /** @type {(code: number) => void} */
  let finish = () => {};
  /** @type {Promise<number>} */
  const done = new Promise((resolve) => {
    finish = resolve;
  });

  /**
   * Runs `fn`, waiting at most `ms` and not past a forced stop. Never throws.
   * @param {string} what
   * @param {() => unknown} fn
   * @param {number} [ms]
   */
  async function wait(what, fn, ms) {
    /** @type {any} */
    let timer = null;
    const limit =
      ms === undefined
        ? null
        : new Promise((resolve) => {
            timer = timers.setTimeout(() => resolve("limit"), ms);
          });
    const begun = clock.nowMs();
    try {
      const work = Promise.resolve().then(fn);
      work.catch((err) =>
        log(`shutdown: ${what} failed: ${errorText(err)}`, err),
      );
      await Promise.race([work, forced, ...(limit ? [limit] : [])]);
    } catch {
      // Logged above.
    } finally {
      if (timer !== null) timers.clearTimeout(timer);
      log(`shutdown: ${what} took ${clock.nowMs() - begun} ms`);
    }
  }

  /** @type {Promise<number> | null} */
  let closing = null;

  async function shutdown() {
    phase = "stopping";
    // 1. Close the listener: new connections are refused (D3).
    const listenerClosed = new Promise((resolve) => {
      live.server.close(() => resolve(undefined));
    });
    live.server.closeIdleConnections();
    // Open event streams would otherwise count as in flight until step 7.
    stream?.close();
    // 2. Start no more scheduler entries.
    await wait("stopping the scheduler", () => scheduler.stop?.());
    // 3. In-flight commands, including any send.
    await wait("waiting for commands", drained, limits.commandsMs);
    // 4. Running scheduler entries.
    await wait(
      "waiting for scheduler entries",
      () => scheduler.drain?.(),
      limits.schedulerMs,
    );
    await wait("interrupting scheduler entries", () => scheduler.interrupt?.());
    // 5. Render outstanding events; commit.
    await wait("the final flush", () => live.writePath.close());
    // 6. Plugins.
    stopOAuth();
    await wait(
      "stopping plugins",
      () => live.supervisor.shutdown(),
      limits.pluginsMs,
    );
    // 7. Checkpoint the WAL and close SQLite.
    live.server.closeAllConnections();
    await listenerClosed;
    try {
      await live.state.close();
    } catch (err) {
      log(`closing the state database failed: ${errorText(err)}`, err);
    }
    // 8. server.json, then the lock (L6).
    for (const file of [serverJsonPath(dataDir), lockPath(dataDir)]) {
      try {
        await removeFile(file);
      } catch (err) {
        log(`deleting ${file} failed: ${errorText(err)}`, err);
      }
    }
    if (options.handleSignals) {
      process.off("SIGTERM", onSignal);
      process.off("SIGINT", onSignal);
    }
    phase = "stopped";
    finish(0);
    return 0;
  }

  /** Shuts down; resolves with the exit code. Idempotent. */
  function close() {
    if (!closing) closing = shutdown();
    return closing;
  }

  function onSignal() {
    if (closing) force();
    else void close();
  }
  if (options.handleSignals) {
    process.on("SIGTERM", onSignal);
    process.on("SIGINT", onSignal);
  }

  return {
    url: `http://127.0.0.1:${port}`,
    address: "127.0.0.1",
    port,
    pid,
    started,
    crashed,
    supervisor: live.supervisor,
    /**
     * Writes the runtime's permission files for every role and installs the
     * skills when changed, as at start-up (e.g. after `host.use`).
     */
    regenerateAgentFiles: () => regenerateAgentFiles(),
    /** @returns {"running" | "stopping" | "stopped"} */
    state: () => /** @type {"running" | "stopping" | "stopped"} */ (phase),
    close,
    /** Resolves with the exit code once shutdown has finished. */
    done,
  };
}
