// The doctor (behaviour `doctor.md`, API `commands/doctor.md`): `runDoctor`
// runs the checks in the behaviour table's order and returns `{ok,
// findings}`; `createOfflineDoctor` is the CLI's run with the server
// stopped; `createDoctorCommands` answers `doctor.run` in the server.

import os from "node:os";
import { pluginPackageDefaults } from "../assembler/plugin-config.js";
import {
  loadSettings,
  resolveConfigDir,
  SETTINGS_DEFAULTS,
} from "../config/index.js";
import { createSecretStore } from "../secrets/store.js";
import {
  checkConfig,
  checkFormatVersion,
  checkGitUncommitted,
  checkNode,
  checkSchema,
  checkSecrets,
  checkSize,
  checkStore,
  finding,
  pluginSources,
  readGit,
  readInstall,
} from "./checks.js";

/**
 * @typedef {import("./checks.js").Finding} Finding
 * @typedef {import("./checks.js").CheckContext} CheckContext
 *
 * @typedef {object} Live What the running server adds.
 * @property {() => Finding[] | Promise<Finding[]>} [findings] Live findings
 *   (the supervisor's `plugin_protocol` and `plugin_state`).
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
 */

/** Checks that need the running server. */
export const LIVE_CHECKS = Object.freeze([
  "plugin_protocol",
  "plugin_state",
  "delivery",
  "schedules",
]);

const SKIPPED = "server not running; live check skipped";

/**
 * The offline checks of this item, in the behaviour table's order.
 * @type {[string, (c: CheckContext, settingsError: unknown) => Promise<Finding[]>][]}
 */
const OFFLINE = [
  ["format_version", (c) => checkFormatVersion(c)],
  ["store", (c) => checkStore(c)],
  ["schema", (c) => checkSchema(c)],
  ["config", (c, e) => checkConfig(c, e)],
  ["secrets", (c) => checkSecrets(c)],
  ["size", (c) => checkSize(c)],
];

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
  };
  let settingsError = null;
  try {
    const loaded = await loadSettings({
      configDir: o.configDir,
      env: o.env ?? {},
      packageDefaults: pluginPackageDefaults(await pluginSources(packages)),
    });
    c.settings = loaded.settings;
    c.sources = loaded.sources;
  } catch (err) {
    settingsError = err;
  }

  /** @type {Finding[]} */
  const findings = [];
  for (const [id, check] of OFFLINE) {
    if (wanted(id)) findings.push(...(await check(c, settingsError)));
  }
  const live = o.live ?? null;
  if (live) {
    const found = (await live.findings?.()) ?? [];
    findings.push(...found.filter((f) => wanted(f.check)));
  } else {
    for (const id of LIVE_CHECKS) {
      if (wanted(id)) findings.push(finding(id, "info", SKIPPED));
    }
    if (wanted("git_uncommitted")) {
      findings.push(...(await checkGitUncommitted(c)));
    }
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
      const message = err instanceof Error ? err.message : String(err);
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
 * @param {{ doctorFindings?: () => Finding[] }} [o.supervisor]
 * @returns {Record<string, import("../registry/handlers.js").Handler>}
 */
export function createDoctorCommands(o) {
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
        live: { findings: () => o.supervisor?.doctorFindings?.() ?? [] },
      }),
  };
}
