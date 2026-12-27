// What the server is started with, and those options with their defaults.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExecGit } from "../git/index.js";
import { createUlidGenerator } from "../ids/index.js";
import {
  isAlive as defaultIsAlive,
  probeHealth as defaultProbeHealth,
} from "../lock/index.js";
import { migrate } from "../migrations/index.js";
import { interruptedSends } from "../outbox/index.js";
import type { CredentialSource } from "../registry/credentials.js";
import { abandonedRuns } from "../runs/index.js";
import { staleSchedules } from "../scheduler/index.js";
import { createSecretStore, knownSecrets } from "../secrets/index.js";
import type { SecretStore } from "../secrets/store.js";
import type { StateDb } from "../store/state/index.js";
import {
  type createSupervisor,
  osCacheDir,
  type PluginDef,
} from "../supervisor/index.js";
import type { DocumentStore, WritePath } from "./folders.ts";
import type { Handler } from "./handlers.js";

/** What recovery and scheduler hooks receive. */
export interface HookContext {
  dataDir: string;
  configDir: string;
  clock: { nowMs(): number };
  ids: { next(): string };
  state: StateDb;
  store: DocumentStore;
  /** Commands run through it count as in flight for shutdown. */
  writePath: WritePath;
  /** The lock was stale: the last server crashed. */
  crashed: boolean;
  settings: Record<string, any>;
  /** Set for `reconcile` and the scheduler. */
  supervisor?: ReturnType<typeof createSupervisor>;
  log: Log;
}

export type Log = (message: string, error?: unknown) => void;
export type Hook = (ctx: HookContext) => unknown;

/** Each is idempotent; a throw fails the start at `recovering`. */
export interface RecoveryHooks {
  interruptedSends?: Hook;
  staleSchedules?: Hook;
  abandonedRuns?: Hook;
  /** After the server listens; a throw is logged. */
  reconcile?: Hook;
}

export interface SchedulerHooks {
  /** At `running`. */
  start?: Hook;
  /** Shutdown: start no more entries. */
  stop?(): unknown;
  /** Resolves when running entries end. */
  drain?(): unknown;
  /**
   * After `drain` or its limit: records entries still running `failed` with
   * reason `interrupted` and kills the headless runs they started.
   */
  interrupt?(): unknown;
  list?(): unknown;
  run?(args: { id: string }): unknown;
}

export interface Timers {
  setTimeout(fn: () => void, ms: number): any;
  clearTimeout(handle: any): void;
}

export interface ServerOptions {
  dataDir: string;
  configDir: string;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  clock?: { nowMs(): number };
  ids?: { next(): string };
  /** Host name for the lock. */
  host?: string;
  pid?: number;
  /** Overrides `server.port`; 0 picks a free port. */
  port?: number;
  /** Plexus version. */
  version?: string;
  /** Test seam: the installed package's version, for doctor. */
  installedVersion?: () => string;
  /** Effective settings, if loaded. */
  settings?: Record<string, any>;
  /** `plexus start --break-lock`. */
  breakLock?: boolean;
  isAlive?: (pid: number) => boolean;
  probeHealth?: (port: number) => Promise<number | null>;
  migrate?: (ctx: Parameters<typeof migrate>[0]) => unknown;
  /** Replace the modules' own hooks one by one. */
  recovery?: RecoveryHooks;
  /** Replaces the scheduler the server builds. */
  scheduler?: SchedulerHooks;
  /**
   * Every plugin that can run; when plexus.yaml has `plugins:`, one not
   * listed there starts `disabled`.
   */
  plugins?: PluginDef[];
  cacheDir?: string;
  /** A plugin secret; read from the secret store by default. */
  resolveSecret?: (
    name: string,
  ) => string | undefined | null | Promise<string | undefined | null>;
  /** Replaces the real credential source (tests). */
  credentials?: CredentialSource;
  /** Holds the user token; the OS store of the platform by default. */
  secrets?: SecretStore;
  /** Handlers that replace the registry's. */
  handlers?: Record<string, Handler>;
  /** Added to git's environment. */
  gitEnv?: Record<string, string>;
  execGit?: ExecGit;
  /** The HTTP client of the plugin sign-in token requests. */
  fetch?: typeof fetch;
  randomBytes?: (size: number) => Buffer;
  limits?: Partial<typeof SHUTDOWN_LIMITS>;
  timers?: Timers;
  /** Shut down on SIGTERM and SIGINT; a second one skips the waits. */
  handleSignals?: boolean;
  log?: Log;
  /**
   * Starts the new server process after `server.restart` has stopped this
   * one; default, this process's command line again, detached.
   */
  respawn?: () => void;
}

/** Shutdown limits (server.md, "Shutdown"). */
export const SHUTDOWN_LIMITS = Object.freeze({
  commandsMs: 35000,
  schedulerMs: 10000,
  pluginsMs: 12000,
});

const PACKAGE_VERSION: string = JSON.parse(
  readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
).version;

const realTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
};

/** The options with a default for everything that has one. */
export function withDefaults(options: ServerOptions) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const clock = options.clock ?? { nowMs: () => Date.now() };
  const ids = options.ids ?? createUlidGenerator({ clock });
  const write = options.log ?? ((m) => void process.stderr.write(`${m}\n`));
  return {
    ...options,
    dataDir: path.resolve(options.dataDir),
    configDir: path.resolve(options.configDir),
    env,
    platform,
    clock,
    ids,
    nextId: () => ids.next(),
    host: options.host ?? os.hostname(),
    pid: options.pid ?? process.pid,
    version: options.version ?? PACKAGE_VERSION,
    isAlive: options.isAlive ?? defaultIsAlive,
    probeHealth: options.probeHealth ?? defaultProbeHealth,
    migrate: options.migrate ?? migrate,
    recovery: {
      interruptedSends,
      staleSchedules,
      abandonedRuns,
      ...options.recovery,
    } as RecoveryHooks,
    cacheDir:
      options.cacheDir ?? osCacheDir({ env, platform, home: os.homedir() }),
    secrets: options.secrets ?? createSecretStore({ platform, env }),
    randomBytes: options.randomBytes ?? randomBytes,
    limits: { ...SHUTDOWN_LIMITS, ...options.limits },
    timers: options.timers ?? realTimers,
    log: ((message, error) =>
      write(knownSecrets.redact(String(message)), error)) as Log,
  };
}

export type Setup = ReturnType<typeof withDefaults>;
