// The server process (behaviour `server.md`; API `http.md` sections 6 and
// 7): the start-up steps in order, and the running server. Each step is in
// its own module.

import {
  acquireLock,
  lockPath,
  removeFile,
  serverJsonPath,
} from "../lock/index.js";
import { loadRegistry } from "../registry/index.js";
import { errorText } from "../util/index.js";
import { createAgentFiles } from "./agent-files.ts";
import { buildCommands } from "./command-table.ts";
import { createInFlight, openFolders } from "./folders.ts";
import { listen } from "./listen.ts";
import { withDefaults } from "./options.ts";
import { createServices } from "./services.ts";
import { createShutdown } from "./shutdown.ts";
import { StartupError } from "./startup-error.ts";

export { StartupError } from "./startup-error.ts";

/** @typedef {import("./options.ts").HookContext} HookContext */

/**
 * Starts the server and resolves once it is `running`. A failure rejects
 * with a `StartupError` after stopping what was started and deleting the
 * lock. Never calls `process.exit`.
 * @param {import("./options.ts").ServerOptions} options
 */
export async function startServer(options) {
  const setup = withDefaults(options);
  const { dataDir, configDir, clock, log, recovery } = setup;
  const started = `${new Date(clock.nowMs()).toISOString().slice(0, 19)}+00:00`;

  // One log line per phase with its duration, so a slow start shows which
  // phase took the time.
  const startedMs = clock.nowMs();
  let phaseMs = startedMs;
  /** @param {string} name */
  const phaseDone = (name) => {
    const now = clock.nowMs();
    log(`start-up: ${name} took ${now - phaseMs} ms`);
    phaseMs = now;
  };

  const lock = await acquireLock({
    dataDir,
    lock: { pid: setup.pid, host: setup.host, started },
    breakLock: setup.breakLock,
    isAlive: setup.isAlive,
    probeHealth: setup.probeHealth,
  }).catch((err) => {
    throw new StartupError("locking", errorText(err), { cause: err });
  });
  if (lock.ok === false) {
    throw new StartupError("locking", lock.reason, { url: lock.url });
  }
  const { crashed } = lock;
  phaseDone("locking");

  /** What stops each thing started, for a start that fails: last first. */
  /** @type {(() => unknown)[]} */
  const undos = [
    () => removeFile(lockPath(dataDir)),
    () => removeFile(serverJsonPath(dataDir)),
  ];
  const undo = (/** @type {() => unknown} */ fn) => void undos.push(fn);

  const inFlight = createInFlight();
  /** @type {"starting" | "running" | "stopping" | "stopped"} */
  let phase = "starting";
  /** @type {import("./startup-error.ts").Step} */
  let step = "migrating";

  async function start() {
    await setup.migrate({
      dataDir,
      configDir,
      clock,
      log,
      nextId: setup.nextId,
      gitEnv: setup.gitEnv,
      execGit: setup.execGit,
    });
    phaseDone("migrating");

    step = "opening_store";
    const folders = await openFolders(setup, inFlight, undo);
    /** @type {{ port: number, handlers: Record<string, import("./handlers.js").Handler> }} */
    const late = { port: 0, handlers: {} };
    const services = await createServices(setup, folders, {
      port: () => late.port,
      handlers: () => late.handlers,
    });
    const { supervisor } = services;
    /** @type {HookContext} */
    const ctx = {
      dataDir,
      configDir,
      clock,
      ids: setup.ids,
      state: folders.state,
      store: folders.store,
      writePath: folders.writePath,
      crashed,
      settings: folders.now.settings,
      log,
    };
    phaseDone("opening_store");

    step = "recovering";
    await folders.writePath.startup({ crashed });
    phaseDone("recovering: documents and git");
    await services.auth.ensureAgentToken();
    await recovery.interruptedSends?.(ctx);
    await recovery.staleSchedules?.(ctx);
    await recovery.abandonedRuns?.(ctx);
    await folders.state.writeTransaction((tx) => {
      tx.db
        .prepare(
          "DELETE FROM role_leases WHERE session IN (SELECT id FROM sessions WHERE state = 'ended')",
        )
        .run();
    });
    phaseDone("recovering: token, sends, schedules, runs");

    step = "starting_plugins";
    undo(() => supervisor.shutdown());
    undo(() => services.oauth.close());
    services.oauth.init();
    // A plugin that fails stays failed or disabled; the start goes on.
    await supervisor
      .startAll()
      .catch((err) => log(`starting plugins: ${errorText(err)}`, err));
    ctx.supervisor = supervisor;
    phaseDone("starting_plugins");
    const agentFiles = createAgentFiles(setup, folders, services);
    await agentFiles.write({ reload: false });
    phaseDone("writing agent files and installing skills");

    step = "listening";
    const registry = loadRegistry();
    late.handlers = buildCommands(
      setup,
      folders,
      services,
      agentFiles,
      registry,
      close,
    );
    const listener = await listen(setup, folders, services, {
      registry,
      handlers: late.handlers,
      inFlight,
      started,
      stopping: () => phase !== "running",
      undo,
    });
    late.port = listener.port;
    phaseDone("listening");

    step = "running";
    phase = "running";
    await services.scheduler.start?.(ctx);
    phaseDone("running: scheduler");
    return { ctx, folders, services, agentFiles, listener };
  }

  const live = await start().catch(async (err) => {
    phase = "stopped";
    for (const fn of undos.reverse()) {
      try {
        await fn();
      } catch (e) {
        log(`cleaning up after a failed start: ${errorText(e)}`, e);
      }
    }
    if (err instanceof StartupError) throw err;
    throw new StartupError(step, errorText(err), { cause: err });
  });
  const { services, listener } = live;

  try {
    await (recovery.reconcile ?? services.reconciler.hook)(live.ctx);
  } catch (err) {
    log(`reconciling sessions failed: ${errorText(err)}`, err);
  }
  phaseDone("running: session reconcile");
  log(`start-up: finished in ${clock.nowMs() - startedMs} ms`);

  const shutdown = createShutdown(setup, live.folders, services, {
    ...listener,
    inFlight,
  });
  /** @type {(code: number) => void} */
  let finish = () => {};
  /** @type {Promise<number>} */
  const done = new Promise((resolve) => {
    finish = resolve;
  });
  /** @type {Promise<number> | null} */
  let closing = null;

  /** Shuts down; resolves with the exit code. Idempotent. */
  function close() {
    closing ??= (async () => {
      phase = "stopping";
      await shutdown.run();
      process.off("SIGTERM", onSignal);
      process.off("SIGINT", onSignal);
      phase = "stopped";
      finish(0);
      return 0;
    })();
    return closing;
  }

  function onSignal() {
    if (closing) shutdown.force();
    else void close();
  }
  if (setup.handleSignals) {
    process.on("SIGTERM", onSignal);
    process.on("SIGINT", onSignal);
  }

  return {
    url: `http://127.0.0.1:${listener.port}`,
    address: "127.0.0.1",
    port: listener.port,
    pid: setup.pid,
    started,
    crashed,
    supervisor: services.supervisor,
    /**
     * Writes the runtime's permission files for every role and installs the
     * skills when changed, as at start-up.
     */
    regenerateAgentFiles: () => live.agentFiles.write(),
    /** @returns {"running" | "stopping" | "stopped"} */
    state: () => /** @type {"running" | "stopping" | "stopped"} */ (phase),
    close,
    /** Resolves with the exit code once shutdown has finished. */
    done,
  };
}
