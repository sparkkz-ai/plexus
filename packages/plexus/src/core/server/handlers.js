// The handler table of `invoke`: one function per registry command other
// than `client` commands, keyed by registry name.

import { AUTH_COMMANDS } from "../auth/index.js";
import {
  CONFIG_COMMANDS,
  createConfigCommands,
} from "../config/commands/index.js";
import { createDoctorCommands } from "../doctor/index.js";
import { createInboxCommands } from "../intake/items/index.js";
import {
  createJobHandlers,
  createProjectCommands,
  JOB_COMMANDS,
  PROJECT_COMMANDS,
} from "../jobs/index.js";
import { createDelivery } from "../mail/delivery.js";
import { createMailCommands, MAIL_COMMANDS } from "../mail/index.js";
import { OAUTH_COMMANDS } from "../oauth/index.js";
import { createOutboxHandlers, OUTBOX_COMMANDS } from "../outbox/index.js";
import { createPolicyHandlers, POLICY_COMMANDS } from "../policy/index.js";
import {
  createProposalCommands,
  PROPOSAL_COMMANDS,
} from "../proposals/index.js";
import { CommandError } from "../registry/errors.js";
import { NOT_IMPLEMENTED } from "../registry/stubs.js";
import { createRunHandlers, RUN_COMMANDS } from "../runs/index.js";
import {
  createScheduleCommands,
  SCHEDULE_COMMANDS,
} from "../scheduler/runner.js";
import { createSecretCommands, SECRET_COMMANDS } from "../secrets/index.js";
import { createSessionCommands, SESSION_COMMANDS } from "../sessions/index.js";
import {
  createLeaseCommands,
  LEASE_COMMANDS,
} from "../sessions/leases/index.js";
import {
  BACKUP_COMMANDS,
  createBackupHandlers,
  createStorageHandlers,
  STORAGE_COMMANDS,
} from "../storage/index.js";
import { createPluginCommands } from "../supervisor/commands.js";
import { createSchemaReader } from "../supervisor/config-schema.js";
import {
  createThemeCommands,
  currentThemes,
  THEME_COMMANDS,
} from "../themes/index.ts";
import { createServerCommands, SERVER_COMMANDS } from "./commands/index.js";

/**
 * @typedef {import("../registry/load.js").CommandEntry} CommandEntry
 * @typedef {import("../registry/load.js").LoadedRegistry} LoadedRegistry
 * @typedef {import("../registry/credentials.js").Caller} Caller
 * @typedef {import("../write/index.js").WriteCommand} WriteCommand
 * @typedef {import("../write/index.js").WriteReply} WriteReply
 *
 * @typedef {Omit<WriteCommand, "command" | "actor"> & { actor?: string }} WriteSpec
 *   A write command without the parts `invoke` fills in: `command` is the
 *   registry name and `actor` defaults to the caller's.
 *
 * @typedef {object} HandlerContext
 * @property {Caller} caller
 * @property {CommandEntry} entry
 * @property {string | null} actor The caller's event actor; null when the
 *   credential names none (the agent file token).
 * @property {(spec: WriteSpec) => Promise<unknown>} write Runs steps 6 and 7
 *   through the write path and resolves with the command's `result`.
 * @property {import("../registry/paging.js").Page | null} page The page asked for, for
 *   a paginated command; null otherwise.
 *
 * @typedef {(args: any, ctx: HandlerContext) => unknown | Promise<unknown>} Handler
 */

/** The commands this item wires to a handler. */
export const IMPLEMENTED = Object.freeze([
  "plugin.list",
  "plugin.enable",
  "plugin.disable",
  "plugin.restart",
  ...OAUTH_COMMANDS,
  "package.list",
  "package.inspect",
  "package.add",
  "package.remove",
  "registry.list",
  ...JOB_COMMANDS,
  ...PROJECT_COMMANDS,
  "inbox.list",
  "inbox.show",
  "inbox.add",
  "cursor.set",
  "inbox.accept",
  "inbox.dismiss",
  "inbox.restore",
  ...SECRET_COMMANDS,
  ...AUTH_COMMANDS,
  ...SCHEDULE_COMMANDS,
  ...RUN_COMMANDS,
  ...OUTBOX_COMMANDS,
  ...POLICY_COMMANDS,
  ...SESSION_COMMANDS,
  ...SERVER_COMMANDS,
  ...CONFIG_COMMANDS,
  ...THEME_COMMANDS,
  ...LEASE_COMMANDS,
  ...STORAGE_COMMANDS,
  ...MAIL_COMMANDS,
  ...PROPOSAL_COMMANDS,
  "doctor.run",
  ...BACKUP_COMMANDS,
]);

/**
 * The code a stub answers with. API README 1.3 has no code for a command that
 * is not built yet; the coordinator chose `internal` (every stub is gone by
 * v1). The caller gets the generic message; the name goes to the log.
 * @type {import("../registry/errors.js").ErrorCode}
 */
export const NOT_IMPLEMENTED_CODE = "internal";

/**
 * The stub for a command that is not built yet.
 * @param {string} name
 * @returns {Handler}
 */
export function notImplemented(name) {
  return () => {
    throw new CommandError(
      NOT_IMPLEMENTED_CODE,
      `Command ${name} is not implemented yet.`,
    );
  };
}

/**
 * `registry.list`: the commands the caller's credential may call, with
 * schemas (`commands/server.md`).
 * @param {LoadedRegistry} loaded
 * @param {string} version
 * @returns {Handler}
 */
export function registryList(loaded, version) {
  return (args, ctx) => ({
    api: loaded.registry.api,
    version,
    commands: loaded
      .list()
      .filter(
        (c) =>
          loaded.callers(c).includes(ctx.caller.credential) &&
          (args.group === undefined || c.group === args.group),
      ),
  });
}

/**
 * @param {object} options
 * @param {LoadedRegistry} options.registry
 * @param {Parameters<typeof createPluginCommands>[0]["supervisor"]} options.supervisor
 * @param {Record<string, (args: any) => unknown>} options.packages The
 *   `package.*` table `createPackageCommands` returns; the caller builds it
 *   with the server's folders and hooks.
 * @param {import("../registry/relay.js").EventRelay} [options.relay] The relay the
 *   supervisor and package commands emit through. With it, the events a
 *   `plugin.*` or `package.*` write command emits are appended in the
 *   command's transaction.
 * @param {(pluginId: string) => boolean} [options.isSelected]
 * @param {string} [options.version] Plexus version for `registry.list`.
 * @param {() => string} [options.installedVersion] For doctor `version_mismatch`.
 * @param {() => string[]} [options.agentFileFailures] For doctor `plugin_state`.
 * @param {import("../jobs/index.js").JobsDeps} [options.jobs] The store,
 *   state and settings the job commands use. Without it they answer like
 *   stubs, as no data folder is open. The run commands use it too.
 * @param {{ db: import("node:sqlite").DatabaseSync }} [options.state] The
 *   state database the inbox commands read and write.
 * @param {import("../intake/items/index.js").InboxOptions} [options.inbox]
 * @param {{store: import("../secrets/store.js").SecretStore, named?: import("../secrets/named.ts").NamedSecrets, changed?: (name: string) => unknown}} [options.secrets]
 *   The secret store the `secret.*` commands use. Without it they answer
 *   like stubs.
 * @param {{commands: Record<string, Handler>}} [options.oauth] The
 *   `plugin.oauth*` handlers (`createOAuth`). Without it they answer like
 *   stubs.
 * @param {Record<string, Handler>} [options.auth] The `auth.*` table
 *   `createAuth` returns. Without it they answer like stubs.
 * @param {{ list(): unknown, run(args: { id: string }): unknown }} [options.scheduler]
 *   The scheduler the `schedule.*` commands use (`createScheduler`). Without
 *   it they answer like stubs.
 * @param {import("../outbox/index.js").OutboxDeps} [options.outbox] The
 *   state, plugins and config the outbox commands use. Without it they
 *   answer like stubs.
 * @param {import("../policy/index.js").PolicyDeps} [options.policy] The
 *   config folder, plugins and plexus.yaml the policy commands use. Without
 *   it they answer like stubs.
 * @param {import("../sessions/commands.js").SessionsDeps} [options.sessions]
 *   What the session commands use. Without it they answer like stubs.
 * @param {import("./commands/index.js").ServerCommandsDeps} [options.server]
 *   The shutdown, state and folders the server commands use. Without it
 *   they answer like stubs.
 * @param {import("../config/commands/index.js").ConfigCommandsDeps} [options.config]
 *   The config folder, plexus.yaml, plugins and layers the config commands
 *   use. Without it they answer like stubs.
 * @param {{ commits?: { flush(): Promise<void>, enabled(): boolean } }} [options.proposals]
 *   Lets `config.applyProposal` commit at once and return the commit id.
 * @param {import("../storage/backup.js").StorageDeps} [options.storage]
 *   What backup and history compaction use. Without it they answer like
 *   stubs; with it, `options.storage.maintenance` refuses write commands
 *   during a compaction.
 * @returns {Record<string, Handler>}
 */
export function createHandlers(options) {
  /** @type {Record<string, Handler>} */
  const table = Object.create(null);
  for (const name of NOT_IMPLEMENTED) table[name] = notImplemented(name);
  const supervisorAny = /** @type {any} */ (options.supervisor);
  const schemas =
    typeof supervisorAny.def === "function"
      ? createSchemaReader(supervisorAny, options.secrets?.named)
      : undefined;
  const plugins = createPluginCommands({
    supervisor: options.supervisor,
    isSelected: options.isSelected,
    schemas,
  });
  for (const [name, fn] of [
    ...Object.entries(plugins),
    ...Object.entries(options.packages),
  ]) {
    const relay = options.relay;
    const writes = options.registry.get(name)?.effect !== "read";
    table[name] =
      relay && writes
        ? async (args, ctx) => {
            const { value, events } = await relay.capture(() => fn(args));
            if (events.length === 0) return value;
            const actor = ctx.actor;
            if (!actor) throw new Error(`${name} has no event actor`);
            await ctx.write({
              rows: () => ({
                result: value,
                events: events.map((e) => ({ ...e, actor })),
              }),
            });
            return value;
          }
        : (args) => fn(args);
  }
  if (options.oauth) Object.assign(table, options.oauth.commands);
  else for (const name of OAUTH_COMMANDS) table[name] = notImplemented(name);
  if (options.jobs) Object.assign(table, createJobHandlers(options.jobs));
  else for (const name of JOB_COMMANDS) table[name] = notImplemented(name);
  if (options.jobs) {
    Object.assign(
      table,
      createProjectCommands(options.jobs, {
        refGet: (args, ctx) => table["ref.get"](args, ctx),
        sendMail: (args, ctx) => table["mail.send"](args, ctx),
      }),
    );
  } else
    for (const name of PROJECT_COMMANDS) table[name] = notImplemented(name);
  if (options.jobs) Object.assign(table, createRunHandlers(options.jobs));
  else for (const name of RUN_COMMANDS) table[name] = notImplemented(name);
  if (options.secrets) {
    const supervisor = /** @type {any} */ (options.supervisor);
    Object.assign(
      table,
      createSecretCommands({
        store: options.secrets.store,
        named: options.secrets.named,
        listPackages: /** @type {any} */ (options.packages["package.list"]),
        pluginSecrets: schemas
          ? () =>
              supervisorAny.ids().map((/** @type {string} */ id) => ({
                package: supervisorAny.info(id).package,
                secrets: schemas.secrets(id).map((d) => d.name),
              }))
          : undefined,
        secretChanged:
          options.secrets.changed ??
          ((name) => supervisor.secretChanged?.(name)),
      }),
    );
  } else {
    for (const name of SECRET_COMMANDS) table[name] = notImplemented(name);
  }
  if (options.scheduler) {
    Object.assign(table, createScheduleCommands(options.scheduler));
  } else {
    for (const name of SCHEDULE_COMMANDS) table[name] = notImplemented(name);
  }
  table["registry.list"] = registryList(
    options.registry,
    options.version ?? options.registry.registry.version,
  );
  Object.assign(
    table,
    createInboxCommands({ state: options.state, ...options.inbox }),
  );
  if (options.auth) Object.assign(table, options.auth);
  else for (const name of AUTH_COMMANDS) table[name] = notImplemented(name);
  if (options.outbox)
    Object.assign(table, createOutboxHandlers(options.outbox));
  else for (const name of OUTBOX_COMMANDS) table[name] = notImplemented(name);
  if (options.policy)
    Object.assign(table, createPolicyHandlers(options.policy));
  else for (const name of POLICY_COMMANDS) table[name] = notImplemented(name);
  if (options.sessions) {
    Object.assign(
      table,
      createSessionCommands({
        sendMail: (args, ctx) => table["mail.send"](args, ctx),
        ...options.sessions,
      }),
    );
    Object.assign(table, createLeaseCommands(options.sessions));
  } else {
    for (const name of SESSION_COMMANDS) table[name] = notImplemented(name);
    for (const name of LEASE_COMMANDS) table[name] = notImplemented(name);
  }
  if (options.server) {
    Object.assign(table, createServerCommands(options.server));
  } else {
    for (const name of SERVER_COMMANDS) table[name] = notImplemented(name);
  }
  if (options.config) {
    Object.assign(
      table,
      createConfigCommands({
        pluginSchema: schemas?.schema,
        state: options.jobs?.state,
        ...options.config,
      }),
    );
  } else {
    for (const name of CONFIG_COMMANDS) table[name] = notImplemented(name);
  }
  const { configDir, env } = options.config ?? {};
  if (configDir) {
    Object.assign(
      table,
      createThemeCommands(() => currentThemes(configDir, env)),
    );
  } else for (const name of THEME_COMMANDS) table[name] = notImplemented(name);
  if (options.jobs) Object.assign(table, createStorageHandlers(options.jobs));
  else for (const name of STORAGE_COMMANDS) table[name] = notImplemented(name);
  if (options.jobs) Object.assign(table, createMailCommands(options.jobs));
  else for (const name of MAIL_COMMANDS) table[name] = notImplemented(name);
  if (options.jobs && options.config) {
    const list = /** @type {any} */ (options.packages["package.list"]);
    Object.assign(
      table,
      createProposalCommands({
        ...options.jobs,
        configDir: options.config.configDir,
        plexus: options.config.plexus,
        layers: options.config.layers,
        setPlexus: options.config.setPlexus,
        setSettings: options.config.setSettings,
        env: options.config.env,
        packageDefaults: options.config.packageDefaults,
        commits: options.proposals?.commits,
        packageIds: async () =>
          list
            ? (await list({})).packages.map((/** @type {any} */ p) => p.id)
            : [],
      }),
    );
  } else {
    for (const name of PROPOSAL_COMMANDS) table[name] = notImplemented(name);
  }
  if (options.jobs && options.sessions) {
    Object.assign(table, createDelivery(options.sessions).wrap(table));
  }
  table["doctor.run"] = options.server
    ? createDoctorCommands({
        dataDir: options.server.dataDir,
        configDir: options.server.configDir,
        env: options.config?.env,
        platform: options.server.platform,
        secrets: options.secrets?.store,
        supervisor: /** @type {any} */ (options.supervisor),
        state: options.jobs?.state,
        clock: options.jobs?.clock,
        cacheDir: /** @type {any} */ (options.jobs)?.cacheDir,
        installedVersion: options.installedVersion,
        agentFileFailures: options.agentFileFailures,
      })["doctor.run"]
    : notImplemented("doctor.run");
  if (options.storage) {
    Object.assign(table, createBackupHandlers(options.storage));
    Object.assign(
      table,
      options.storage.maintenance.wrap(table, options.registry),
    );
  } else for (const name of BACKUP_COMMANDS) table[name] = notImplemented(name);
  return table;
}
