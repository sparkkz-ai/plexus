// The handler of every command, with what each needs, and what follows a
// command that changes the configuration.

import {
  activePackages,
  firstPartyPackages,
  inboxJobs,
  loadLayers,
  persistPluginState,
  readPlexus,
  sourceIds,
} from "../assembler/assembly.js";
import { createJobHandlers } from "../jobs/index.js";
import { createPackageCommands } from "../packages/index.js";
import { directable } from "../permissions/index.js";
import { policyProjectOf } from "../records/jobs.js";
import type { loadRegistry } from "../registry/index.js";
import { errorText } from "../util/index.js";
import type { AgentFiles } from "./agent-files.ts";
import type { Folders } from "./folders.ts";
import { createHandlers, type Handler } from "./handlers.js";
import type { Setup } from "./options.ts";
import type { Services } from "./services.ts";

export function buildCommands(
  setup: Setup,
  folders: Folders,
  services: Services,
  agentFiles: AgentFiles,
  registry: ReturnType<typeof loadRegistry>,
  stop: () => Promise<unknown>,
): Record<string, Handler> {
  const { dataDir, configDir, clock, env, platform, version, log } = setup;
  const { state, writePath, now, layers } = folders;
  const { supervisor, namedSecrets, oauth, jobs, relay, scheduler } = services;
  const plexus = () => now.plexus;
  const setPlexus = (next: Record<string, any>) => {
    now.plexus = next;
  };
  const projectOf = (job: string | null | undefined) =>
    policyProjectOf(jobs, job as string);
  const selected = new Set([
    `host-${now.plexus.host}`,
    `runtime-${now.plexus.runtime}`,
  ]);

  const table = createHandlers({
    registry,
    supervisor,
    relay,
    version,
    installedVersion: setup.installedVersion,
    isSelected: (id) => selected.has(id),
    agentFileFailures: agentFiles.failures,
    auth: services.auth.commands,
    oauth,
    jobs,
    state,
    scheduler: scheduler.list && scheduler.run ? (scheduler as any) : undefined,
    packages: createPackageCommands({
      dataDir,
      configDir,
      clock,
      newId: setup.nextId,
      env,
      platform,
      emit: relay.emit,
    }),
    storage: {
      ...jobs,
      configDir,
      writePath,
      maintenance: services.maintenance,
      plexusVersion: version,
      gitEnv: setup.gitEnv,
      execGit: setup.execGit,
      platform,
    },
    server: {
      stop,
      respawn: setup.respawn,
      state,
      dataDir,
      configDir,
      platform,
      log,
    },
    inbox: {
      jobs: inboxJobs(createJobHandlers(jobs), jobs),
      isSource: sourceIds(now.packages),
      timezone: now.settings.timezone ?? "system",
    },
    secrets: {
      store: setup.secrets,
      named: namedSecrets,
      changed: async (name) => {
        await oauth.changed(name);
        await supervisor.secretChanged(name);
      },
    },
    outbox: {
      state,
      dataDir,
      plugins: supervisor,
      settings: () => now.settings,
      plexus,
      projectOf,
    },
    policy: {
      configDir,
      plugins: supervisor,
      plexus,
      setPlexus,
      directable: async () =>
        directable(
          activePackages(await firstPartyPackages(now.plexus), now.packages),
        ),
      isProject: async (id: string) => (await projectOf(id)) === id,
    },
    sessions: {
      ...jobs,
      ids: setup.nextId,
      randomBytes: setup.randomBytes,
      plexus: () => ({
        host: now.plexus.host,
        runtime: now.plexus.runtime,
        start_options: now.plexus.start_options,
      }),
      plexusVersion: version,
      permissionsFor: services.permissionsFor,
      directWork: services.directWork,
      instructions: layers.core
        ? { resolution: layers.resolution, core: layers.core, configDir }
        : undefined,
    },
    config: {
      configDir,
      env,
      plexus,
      setPlexus,
      // Values captured at start-up (inbox timezone, plugin config) keep
      // them until restart.
      setSettings: (next: Record<string, any>) => {
        now.settings = next;
      },
      plugins: supervisor,
      plexusVersion: version,
      projectOf,
      whoamiEnv: (id: string) =>
        services.defs.find((d) => d.id === id)?.whoami_env ?? [],
      layers: () =>
        loadLayers({
          configDir,
          packages: now.packages,
          log,
          plexus: now.plexus,
        }),
      hostChanged: async (id: string) => {
        selected.add(id);
        await agentFiles.write();
      },
    },
    proposals: {
      commits: { flush: writePath.flush, enabled: () => folders.commits },
    },
  });
  persistPluginState(table, {
    onDisable: services.resetBackfill,
    configDir,
    plexus,
    setPlexus,
  });

  /** Runs `after` once each named command has succeeded. */
  const follow = (
    names: string[],
    after: (args: any, result: any) => Promise<void>,
  ) => {
    for (const name of names) {
      const base = table[name];
      table[name] = async (args, ctx) => {
        const result = await base(args, ctx);
        await after(args, result);
        return result;
      };
    }
  };
  // The package commands write `packages:` and `plugins:` themselves.
  follow(["package.add", "package.remove"], async () => {
    try {
      const { packages, plugins } = await readPlexus(configDir);
      now.plexus = { ...now.plexus, packages, plugins };
    } catch (err) {
      log(`reading plexus.yaml after a package change: ${errorText(err)}`, err);
    }
  });
  follow(["package.add", "package.remove", "plugin.enable", "policy.set"], () =>
    agentFiles.write(),
  );
  follow(["plugin.enable"], ({ id }) => services.pollNow(id));
  // A changed config file can change what agents may do and which skills
  // they have; their files follow it at once.
  const access = () =>
    JSON.stringify([now.plexus.agent_mcp ?? {}, now.plexus.send_policy ?? {}]);
  let written = access();
  follow(["config.applyProposal", "config.saveFile"], async (_, result) => {
    const paths: string[] = result.files
      ? result.files.map((f: any) => f.path)
      : [result.path];
    const reload = paths.some((p) => p.startsWith("custom/skills/"));
    const changed = access() !== written;
    written = access();
    if (reload || changed) await agentFiles.write({ reload });
  });
  return { ...table, ...setup.handlers };
}
