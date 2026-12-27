// The doctor (behaviour `doctor.md`, API `commands/doctor.md`): `runDoctor`
// runs the checks in the behaviour table's order and returns `{ok,
// findings}`; `createOfflineDoctor` is the CLI's run with the server
// stopped; `createDoctorCommands` answers `doctor.run` in the server.

import { readFileSync } from "node:fs";
import os from "node:os";
import {
  loadSettings,
  resolveConfigDir,
  SETTINGS_DEFAULTS,
} from "../config/index.js";
import { pluginPackageDefaults } from "../config/plugin-config.js";
import {
  isAlive as defaultIsAlive,
  probeHealth as defaultProbeHealth,
} from "../lock/index.js";
import { createSecretStore } from "../secrets/store.js";
import { errorText } from "../util/index.js";
import {
  activePluginSources,
  checkConfig,
  checkFormatVersion,
  checkGitUncommitted,
  checkNode,
  checkSchema,
  checkSecrets,
  checkSize,
  checkStore,
  finding,
  readGit,
  readInstall,
} from "./checks.js";
import {
  checkAgentCommand,
  checkAgentMcp,
  checkBackup,
  checkBranchProtection,
  checkDelivery,
  checkLock,
  checkOverrides,
  checkPermissions,
  checkPort,
  checkProposals,
  checkSchedules,
  checkVersion,
} from "./extra.js";

/**
 * @typedef {import("./checks.js").Finding} Finding
 * @typedef {import("./checks.js").CheckContext} CheckContext
 *
 * @typedef {object} Live What the running server adds.
 * @property {() => Finding[] | Promise<Finding[]>} [findings] Live findings
 *   (the supervisor's `plugin_protocol` and `plugin_state`).
 * @property {import("node:sqlite").DatabaseSync} [db] The server's
 *   database, for `delivery`, `schedules`, `backup` and proposals.
 * @property {(id: string, method: string, params: Record<string, unknown>) => Promise<Record<string, any>>} [call]
 *   Calls a plugin, for `permissions`.
 * @property {string} [cacheDir] `<OS cache dir>/plexus`, for `permissions`.
 * @property {() => string[]} [agentFileFailures] What could not be written
 *   or installed for the agent runtime, for `plugin_state`.
 *
 * @typedef {object} DoctorOptions
 * @property {string} dataDir
 * @property {string} configDir
 * @property {Record<string, string | undefined>} [env]
 * @property {string} [platform]
 * @property {string} [nodeVersion] Default: this process's.
 * @property {CheckContext["secrets"]} [secrets] Without it the secret store
 *   is not checked.
 * @property {Live | null} [live] The running server; null or absent when it
 *   is stopped, so live checks are skipped and `git_uncommitted` runs.
 * @property {string[]} [only] Run only these checks.
 * @property {boolean} [strict] A `warn` also fails.
 * @property {CheckContext["git"]} [git]
 * @property {() => number} [now] Epoch milliseconds. Default: the system
 *   clock.
 * @property {string} [version] The CLI's version. Default: this package's.
 * @property {Partial<import("./extra.js").LockProbe>} [lock] How `lock`
 *   probes a held lock. Default: this machine and its processes.
 */

/** Checks that need the running server. */
export const LIVE_CHECKS = Object.freeze([
  "plugin_protocol",
  "plugin_state",
  "delivery",
  "schedules",
]);

const SKIPPED = "server not running; live check skipped";

/** Every doctor check id, in the behaviour table's order. */
export const CHECK_IDS = Object.freeze([
  "node",
  "server",
  "lock",
  "port",
  "version_mismatch",
  "format_version",
  "store",
  "schema",
  "config",
  "plugin_protocol",
  "plugin_state",
  "secrets",
  "permissions",
  "agent_mcp",
  "overrides",
  "delivery",
  "schedules",
  "backup",
  "size",
  "git_uncommitted",
]);

const PACKAGE_VERSION = JSON.parse(
  readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
).version;

/**
 * @typedef {object} RunState
 * @property {CheckContext} c
 * @property {unknown} settingsError
 * @property {Live | null} live
 * @property {DoctorOptions} o
 */

/** The version in the installed `package.json`, read each call. */
function installedVersion() {
  return JSON.parse(
    readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
  ).version;
}

/**
 * The checks after `node`, by id. `server` is the CLI's: it adds the
 * finding when it finds no server. `lock` and `port` are about a server
 * that is not running: the running one holds both.
 * @type {Record<string, (r: RunState) => Promise<Finding[]> | Finding[]>}
 */
const CHECKS = {
  server: () => [],
  lock: ({ c, live, o }) =>
    live
      ? []
      : checkLock(c, {
          hostname: o.lock?.hostname ?? os.hostname(),
          isAlive: o.lock?.isAlive ?? defaultIsAlive,
          probeHealth: o.lock?.probeHealth ?? defaultProbeHealth,
        }),
  port: ({ c, live }) => (live ? [] : checkPort(c)),
  version_mismatch: ({ c, o }) => checkVersion(c, o.version ?? PACKAGE_VERSION),
  format_version: ({ c }) => checkFormatVersion(c),
  store: ({ c }) => checkStore(c),
  schema: async ({ c, live }) => [
    ...(await checkSchema(c)),
    ...(await checkProposals(c, live?.db)),
  ],
  config: ({ c, settingsError }) => checkConfig(c, settingsError),
  plugin_protocol: () => [],
  plugin_state: ({ c, live, o }) => [
    ...(live?.agentFileFailures?.() ?? []).map((message) =>
      finding("plugin_state", "error", message, "plexus restart"),
    ),
    ...checkAgentCommand(o.env ?? {}, c.platform),
  ],
  secrets: ({ c }) => checkSecrets(c),
  permissions: async ({ c, live }) =>
    live?.call
      ? [
          ...(await checkPermissions(c, {
            call: live.call,
            cacheDir: live.cacheDir,
          })),
          ...(live.db
            ? await checkBranchProtection(c, { call: live.call }, live.db)
            : []),
        ]
      : [],
  agent_mcp: ({ c, live }) =>
    checkAgentMcp(
      c,
      live?.call ? { call: live.call, cacheDir: live.cacheDir } : null,
    ),
  overrides: ({ c, live }) => checkOverrides(c, live?.db),
  delivery: ({ c, live }) => (live?.db ? checkDelivery(c, live.db) : []),
  schedules: ({ live }) => (live?.db ? checkSchedules(live.db) : []),
  backup: ({ c, live }) => checkBackup(c, live?.db),
  size: ({ c }) => checkSize(c),
  git_uncommitted: ({ c, live }) => (live ? [] : checkGitUncommitted(c)),
};

/** Checks that reach the runtime plugin through the running server. */
const SERVER_ONLY = new Set([...LIVE_CHECKS, "permissions"]);

/**
 * Runs the doctor. Every check runs even when another fails, except `node`,
 * which stops the run when it fails. Nothing is written.
 * @param {DoctorOptions} o
 * @returns {Promise<{ ok: boolean, findings: Finding[] }>}
 */
export async function runDoctor(o) {
  const wanted = (/** @type {string} */ id) => !o.only || o.only.includes(id);
  /** @param {Finding[]} findings */
  const result = (findings) => ({
    ok: !findings.some(
      (f) =>
        f.severity === "error" || (o.strict === true && f.severity === "warn"),
    ),
    findings,
  });

  if (wanted("node")) {
    const node = checkNode(o.nodeVersion ?? process.versions.node);
    if (node.length) return result(node);
  }

  const { plexus, packages } = await readInstall(o.dataDir, o.configDir);
  /** @type {CheckContext} */
  const c = {
    dataDir: o.dataDir,
    configDir: o.configDir,
    platform: o.platform ?? process.platform,
    secrets: o.secrets,
    settings: structuredClone(SETTINGS_DEFAULTS),
    sources: {},
    plexus,
    packages,
    git: o.git ?? readGit,
    now: o.now?.() ?? Date.now(),
  };
  let settingsError = null;
  try {
    const loaded = await loadSettings({
      configDir: o.configDir,
      env: o.env ?? {},
      packageDefaults: pluginPackageDefaults(
        await activePluginSources(plexus, packages),
      ),
    });
    c.settings = loaded.settings;
    c.sources = loaded.sources;
  } catch (err) {
    settingsError = err;
  }

  const live = o.live ?? null;
  const supervisor = live ? ((await live.findings?.()) ?? []) : [];
  /** @type {RunState} */
  const state = { c, settingsError, live, o };
  /** @type {Finding[]} */
  const findings = [];
  for (const id of CHECK_IDS.slice(1)) {
    if (!wanted(id)) continue;
    if (!live && SERVER_ONLY.has(id)) {
      findings.push(finding(id, "info", SKIPPED));
      continue;
    }
    findings.push(...(await CHECKS[id](state)));
    findings.push(...supervisor.filter((f) => f.check === id));
  }
  return result(findings);
}

/**
 * The CLI's doctor with the server stopped (the `offlineDoctor` of
 * `runCli`): the checks that need no server, reading both folders only.
 * @param {object} o
 * @param {Record<string, string | undefined>} o.env
 * @param {string} [o.platform]
 * @param {string} [o.home]
 * @param {string} [o.nodeVersion]
 * @param {CheckContext["secrets"]} [o.secrets] Default: the OS secret store.
 * @returns {(folders: { data: string, only?: string[], strict?: boolean }) => Promise<Finding[]>}
 */
export function createOfflineDoctor(o) {
  const platform = /** @type {NodeJS.Platform} */ (
    o.platform ?? process.platform
  );
  return async ({ data, only, strict }) => {
    let configDir;
    try {
      configDir = resolveConfigDir({
        env: o.env,
        platform,
        home: o.home ?? os.homedir(),
      });
    } catch (err) {
      // Doctor never throws: with no config folder the other checks cannot run.
      const message = errorText(err);
      return [finding("config", "error", message)];
    }
    const { findings } = await runDoctor({
      dataDir: data,
      configDir,
      env: o.env,
      platform,
      nodeVersion: o.nodeVersion,
      secrets: o.secrets ?? createSecretStore({ platform, env: o.env }),
      only,
      strict,
      live: null,
    });
    return findings;
  };
}

/**
 * The `doctor.run` handler of the running server.
 * @param {object} o
 * @param {string} o.dataDir
 * @param {string} o.configDir
 * @param {Record<string, string | undefined>} [o.env]
 * @param {string} [o.platform]
 * @param {CheckContext["secrets"]} [o.secrets]
 * @param {{ doctorFindings?: () => Finding[], call?: Live["call"] }} [o.supervisor]
 * @param {{ db: import("node:sqlite").DatabaseSync }} [o.state] The
 *   server's database.
 * @param {{ nowMs(): number }} [o.clock]
 * @param {string} [o.cacheDir] `<OS cache dir>/plexus`.
 * @param {() => string[]} [o.agentFileFailures] What the server could not
 *   write or install for the agent runtime.
 * @param {() => string} [o.installedVersion] The installed package's
 *   version, read when a check runs: after an upgrade it is newer than the
 *   running server's (D17). Default: `package.json` on disk.
 * @returns {Record<string, import("../server/handlers.js").Handler>}
 */
export function createDoctorCommands(o) {
  const supervisor = o.supervisor;
  return {
    "doctor.run": (args) =>
      runDoctor({
        dataDir: o.dataDir,
        configDir: o.configDir,
        env: o.env,
        platform: o.platform,
        secrets: o.secrets,
        only: args.only,
        strict: args.strict,
        now: o.clock ? () => /** @type {any} */ (o.clock).nowMs() : undefined,
        version: (o.installedVersion ?? installedVersion)(),
        live: {
          findings: () => supervisor?.doctorFindings?.() ?? [],
          db: o.state?.db,
          agentFileFailures: o.agentFileFailures,
          call: supervisor?.call
            ? (id, method, params) =>
                /** @type {any} */ (supervisor).call(id, method, params)
            : undefined,
          cacheDir: o.cacheDir,
        },
      }),
  };
}
