// The `opening_store` step: the data and config folders, the database, the
// write path over them, and the configuration read from them.

import fs from "node:fs/promises";
import path from "node:path";
import {
  firstPartyPackages,
  type InstalledPackage,
  installedPackages,
  loadResolver,
  readPlexus,
} from "../assembler/assembly.js";
import { loadSettings } from "../config/index.js";
import { createGitLayer } from "../git/index.js";
import { recordOverrides } from "../layers/index.js";
import { resolveTimeZone } from "../scheduler/index.js";
import { createDocumentStore } from "../store/documents/index.js";
import { openStateDb, stateDbPath } from "../store/state/index.js";
import { createWritePath } from "../write/index.js";
import type { Setup } from "./options.ts";

export type DocumentStore = ReturnType<typeof createDocumentStore>;
export type WritePath = ReturnType<typeof createWritePath>;

/**
 * The configuration in force. Commands that change it replace a field, so
 * read it at each use, not once.
 */
export interface Current {
  settings: Record<string, any>;
  /** `plexus.yaml`. */
  plexus: Record<string, any>;
  packages: InstalledPackage[];
  /** Enabled first-party packages, for their policies and schedules. */
  firstParty: any[];
}

/** Counts running work, so that shutdown can wait for it. */
export function createInFlight() {
  let count = 0;
  const idle: (() => void)[] = [];
  const leave = () => {
    count -= 1;
    if (count === 0) for (const resolve of idle.splice(0)) resolve();
  };
  return {
    /** Counts one piece of work until the function it returns is called. */
    enter() {
      count += 1;
      return leave;
    },
    drained: () =>
      count === 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => idle.push(resolve)),
  };
}

export type InFlight = ReturnType<typeof createInFlight>;

/**
 * `undo` takes what closes each thing opened, for a start that fails later.
 */
export async function openFolders(
  setup: Setup,
  inFlight: InFlight,
  undo: (fn: () => unknown) => void,
) {
  const { dataDir, configDir, clock, log } = setup;
  const settings =
    setup.settings ??
    (await loadSettings({ configDir, env: setup.env })).settings;
  const commits = settings.git_commits !== false;
  if (commits) {
    for (const dir of [dataDir, configDir]) {
      await fs.stat(path.join(dir, ".git")).catch(() => {
        throw new Error(`${dir} is not a git repository`);
      });
    }
  }
  const state = openStateDb({
    dbPath: stateDbPath(dataDir),
    clock,
    idGenerator: { next: setup.nextId },
  });
  undo(() => state.close());
  const store = createDocumentStore({ dataDir, configDir, clock });
  const now: Current = {
    settings,
    plexus: {},
    packages: [],
    firstParty: [],
  };
  const inner = createWritePath({
    state,
    store,
    git: createGitLayer({
      dataDir,
      configDir,
      enabled: commits,
      clock,
      env: setup.gitEnv,
      execGit: setup.execGit,
      log,
    }),
    dataDir,
    configDir,
    timezone: () => resolveTimeZone(now.settings.timezone ?? "system"),
    log,
    clock,
  });
  const writePath: WritePath = {
    ...inner,
    async run(cmd) {
      const leave = inFlight.enter();
      try {
        return await inner.run(cmd);
      } finally {
        leave();
      }
    },
  };
  undo(() => writePath.close());

  now.plexus = await readPlexus(configDir);
  now.packages = await installedPackages(dataDir, now.plexus, log);
  now.firstParty = await firstPartyPackages(now.plexus);
  const layers = await loadResolver({
    configDir,
    packages: now.packages,
    log,
    plexus: now.plexus,
  });
  await state.writeTransaction((tx) => recordOverrides(tx.db, layers.layers));
  return { state, store, writePath, commits, now, layers };
}

export type Folders = Awaited<ReturnType<typeof openFolders>>;
