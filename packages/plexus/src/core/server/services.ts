// What runs beside the commands: plugins and their sign-in, the scheduler
// and its jobs, credentials and permissions. Nothing is started here.

import path from "node:path";
import { activePackages, firstPartyPackages } from "../assembler/assembly.js";
import { createAuth } from "../auth/index.js";
import { directActions } from "../config/index.js";
import { finishReviews } from "../intake/finish-reviews.ts";
import { createIntake, openJobs, scheduleOf } from "../intake/index.js";
import { createDelivery } from "../mail/delivery.js";
import { createOAuth, pluginStateMeta } from "../oauth/index.js";
import { listContributions } from "../packages/index.js";
import { createPermissions } from "../permissions/index.js";
import { createEventRelay } from "../registry/index.js";
import {
  archiveJob,
  createScheduler,
  pollEntry,
  sourceEntry,
} from "../scheduler/index.js";
import { createNamedSecrets, secretAccount } from "../secrets/index.js";
import {
  createSessionReconciler,
  createWorktreeSweep,
} from "../sessions/index.js";
import { createMaintenance, storageJobs } from "../storage/index.js";
import { createSupervisor } from "../supervisor/index.js";
import { errorText } from "../util/index.js";
import type { Folders } from "./folders.ts";
import type { Handler } from "./handlers.js";
import type { SchedulerHooks, Setup } from "./options.ts";
import { enabledRule, pluginDefs } from "./plugins.js";

export async function createServices(
  setup: Setup,
  folders: Folders,
  server: {
    port(): number;
    /** The command table, once it is built. */
    handlers(): Record<string, Handler>;
  },
) {
  const { dataDir, configDir, clock, timers, log } = setup;
  const { state, store, writePath, now, layers } = folders;
  const cacheDir = path.join(setup.cacheDir, "plexus");
  const plexus = () => now.plexus;
  const settings = () => now.settings;

  // Events the supervisor and package commands emit outside a command are
  // the server's own changes.
  const relay = createEventRelay({
    outside: (event) => {
      writePath
        .run({
          command: event.type,
          actor: "server",
          rows: () => ({ events: [{ ...event, actor: "server" }] }),
        })
        .catch((err) =>
          log(`recording ${event.type} failed: ${errorText(err)}`, err),
        );
    },
  });

  const defs = setup.plugins ?? (await pluginDefs(now.packages, log));
  const namedSecrets = createNamedSecrets({
    defs,
    db: state.db,
    clock,
    configFor: (id) => now.settings.plugins?.[id],
  });
  const starting = new Map<string, number>();
  const supervisor = createSupervisor({
    plugins: defs,
    env: setup.env,
    platform: setup.platform,
    cacheDir: setup.cacheDir,
    dataDir,
    plexusVersion: setup.version,
    clock: {
      nowMs: () => clock.nowMs(),
      toISOString: () => new Date(clock.nowMs()).toISOString(),
    },
    timers,
    resolveSecret:
      setup.resolveSecret ??
      (async (name) => {
        await oauth.fresh(name);
        return setup.secrets.get(secretAccount(name));
      }),
    namedSecrets: (id) => namedSecrets.of(id).map((s) => s.name),
    configFor: (id) => oauth.configFor(id, now.settings.plugins?.[id]),
    onState: ({ plugin, state }) => {
      const began = starting.get(plugin);
      if (state === "starting") starting.set(plugin, clock.nowMs());
      else if (began !== undefined) {
        starting.delete(plugin);
        log(`plugin ${plugin} ${state} after ${clock.nowMs() - began} ms`);
      }
    },
    emit: relay.emit,
    enabled: enabledRule({
      plexus,
      defs,
      hostInUse: (id) =>
        state.db
          .prepare(
            "SELECT 1 FROM sessions WHERE host = ? AND state IN ('live', 'lost')",
          )
          .get(id) !== undefined,
      given: setup.plugins !== undefined,
    }),
  });

  const oauth = createOAuth({
    plugins: supervisor,
    settings,
    store: setup.secrets,
    meta: pluginStateMeta(state, clock),
    clock,
    timers,
    fetch: setup.fetch,
    randomBytes: setup.randomBytes,
    secretChanged: (name) => supervisor.secretChanged(name),
    signedIn: (id) => pollNow(id),
    log,
  });

  /** What most commands and jobs work through. */
  const jobs = {
    store,
    state,
    dataDir,
    clock,
    settings,
    plexus,
    jobTypes: layers.jobTypes,
    listJobTypes: layers.listJobTypes,
    plugins: supervisor,
    cacheDir,
    log,
    // Read per call: `board.show` and `/ext/` follow the folders.
    contributions: () => listContributions({ dataDir, configDir }),
  };
  const reconciler = createSessionReconciler(jobs as any);

  // History compaction refuses writes and pauses the scheduler.
  const maintenance = createMaintenance();
  maintenance.guard(writePath);

  const { permissionsFor, directWork } = createPermissions({
    dataDir,
    configDir,
    cacheDir,
    state,
    plugins: supervisor,
    packages: async () => {
      // `plugin.enable` changes which are enabled.
      now.firstParty = await firstPartyPackages(now.plexus);
      return activePackages(now.firstParty, now.packages).map((p) => ({
        id: p.id,
        agent_policy: p.manifest.agent_policy ?? [],
      }));
    },
    agentMcp: () => now.plexus.agent_mcp,
    direct: (project) => directActions(now.plexus, project),
  });

  /** Runs a command for the server itself, recorded as done by `actor`. */
  const runAs = async (
    command: string,
    args: Record<string, unknown>,
    actor: string,
  ): Promise<any> =>
    server.handlers()[command](args, {
      caller: { credential: "user", client: "other" },
      entry: { name: command },
      actor,
      page: null,
      write: (spec: any) => writePath.run({ ...spec, command, actor }),
    } as any);

  /**
   * `plugins.<id>.backfill_hours` is a one-shot setting: it is set back to 0
   * after the first poll that used it, and when the plugin is disabled.
   */
  async function resetBackfill(id: string, actor: string) {
    const hours = now.settings.plugins?.[id]?.backfill_hours;
    if (typeof hours !== "number" || !(hours > 0)) return;
    const key = `plugins.${id}.backfill_hours`;
    await runAs("config.set", { key, value: 0 }, actor);
  }

  const intake = createIntake({
    firstPollDone: (id) => resetBackfill(id, `schedule:poll:${id}`),
    polled: (id) => finishReviews({ jobs, run: runAs, log }, id),
    plugins: supervisor,
    configFor: (id) => now.settings.plugins?.[id],
    openJobs: (system) => openJobs(jobs, system),
    dataDir,
    clock,
    ids: setup.nextId,
    randomBytes: setup.randomBytes,
    plexus: () => ({ host: now.plexus.host, runtime: now.plexus.runtime }),
    permissionsFor,
    schedules: (source) =>
      scheduleOf(activePackages(now.firstParty, now.packages), source),
    log,
  });

  const scheduler: SchedulerHooks =
    setup.scheduler ??
    createScheduler({
      paused: () => maintenance.active,
      jobs: intake.jobs({
        "core:archive": archiveJob(jobs),
        "core:sessions-reconcile": reconciler.job,
        "core:worktree-sweep": createWorktreeSweep(jobs as any).job,
        ...storageJobs(jobs),
        "core:delivery": (run) => createDelivery(jobs).job(run),
      }),
      declared: () => [
        ...supervisor
          .ids()
          .filter((id) => supervisor.info(id).interface === "integration")
          .map((id) => pollEntry(id)),
        ...activePackages(now.firstParty, now.packages).flatMap((p) =>
          (p.manifest.schedules ?? []).map((s: any) => sourceEntry(p.id, s)),
        ),
      ],
      timers,
    });

  /**
   * A run of the plugin's `poll:<id>` entry, as `schedule.run` starts one.
   * Not needed when none exists or one is already running.
   */
  async function pollNow(id: string) {
    try {
      await scheduler.run?.({ id: `poll:${id}` });
    } catch (err: any) {
      if (err?.code !== "conflict" && err?.code !== "not_found") {
        log(`poll after enabling ${id}: ${errorText(err)}`, err);
      }
    }
  }

  const auth = createAuth({
    dataDir,
    state,
    secrets: setup.secrets,
    clock,
    randomBytes: setup.randomBytes,
    platform: setup.platform,
    port: server.port,
    settings,
    pollSource: intake.pollSource,
  });

  return {
    relay,
    defs,
    supervisor,
    namedSecrets,
    oauth,
    jobs,
    reconciler,
    maintenance,
    permissionsFor,
    directWork,
    resetBackfill,
    scheduler,
    pollNow,
    auth,
  };
}

export type Services = Awaited<ReturnType<typeof createServices>>;
