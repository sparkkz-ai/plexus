// Config loader: folder discovery, plexus.yaml and layered settings (data/config.md).

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import { validate } from "../schemas/index.js";
import { withoutReviewer } from "./reviewer-mode.ts";

/**
 * @typedef {Record<string, string | undefined>} Env
 * @typedef {"win32" | "darwin" | "linux" | string} Platform
 * @typedef {{ packageId: string, pluginId: string, defaults: Record<string, unknown> }} PackageDefaults
 */

export const LAYER_CORE = "core";
export const LAYER_SETTINGS = "config/settings.yaml";
export const LAYER_LOCAL = "config/local.yaml";
export const LAYER_ENV = "environment";
export const LAYER_PLEXUS = "plexus.yaml";
export const LAYER_LOCATION = "location.json";

const ENV_PREFIX = "PLEXUS_CONFIG__";
const SEGMENT = /^[a-z0-9_]+$/;
/** Top-level keys whose values are maps keyed by ids; never overridden whole. */
const ID_KEYED_MAPS = new Set(["plugins", "schedules"]);

/** Raised when configuration cannot be loaded; names the key and its layer. */
export class ConfigError extends Error {
  /**
   * @param {string} message
   * @param {{ key?: string, layer?: string, file?: string }} [details]
   */
  constructor(message, details = {}) {
    super(message);
    this.name = "ConfigError";
    /** @type {string | undefined} */
    this.key = details.key;
    /** @type {string | undefined} */
    this.layer = details.layer;
    /** @type {string | undefined} */
    this.file = details.file;
  }
}

/** Defaults of the optional plexus.yaml keys (config.md, section 2). */
export const PLEXUS_YAML_DEFAULTS = deepFreeze({
  packages: [],
  send_policy: {},
  proposals: { custom: "ask" },
  agent_mcp: {},
  git_commits: true,
  retention: {
    attachments_days: 90,
    logs_days: 90,
    cache_days: 30,
    mail_days: 90,
    events_days: 90,
    inbox_days: 90,
    sessions_days: 90,
  },
});

/** Policy of an outlet with no send_policy entry (config.md, section 2). */
export const SEND_POLICY_DEFAULT = deepFreeze({
  mode: "ask",
  actions: {},
  chat_approval: false,
});

/**
 * The actions agents take themselves, with git and the code host's CLI,
 * unless the send policy says otherwise: work on their own branch. Fixed here
 * and not in a manifest, so an installed package cannot grant itself more.
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const DIRECT_DEFAULTS = deepFreeze({
  github: ["push", "pr.create", "ci.rerun"],
});

/** Core settings defaults (config.md, section 3). */
export const SETTINGS_DEFAULTS = deepFreeze({
  timezone: "system",
  working_hours: null,
  server: { port: 7420 },
  jobs: { archive_after_days: 14, default_type: "task" },
  board: { columns: [] },
  backup: { warn_after_days: 7, keep: 2 },
  storage: { warn_size_gb: 2 },
  outbox: { draft_ttl_hours: 24 },
  sessions: { start_timeout: "10m", lost_after: "24h" },
  delivery: { overdue_after: "15m", renotice_after: "15m", renotice_max: 8 },
  git: { author_name: "Plexus", author_email: "plexus@localhost" },
  logs: { max_file_mb: 20 },
  schedules: {},
  plugins: {},
});

const SETTINGS_SCHEMA = JSON.parse(
  fs.readFileSync(
    new URL("../schemas/defs/data/settings.schema.json", import.meta.url),
    "utf8",
  ),
);

/**
 * @param {Platform} platform
 * @returns {path.PlatformPath}
 */
function pathFor(platform) {
  return platform === "win32" ? path.win32 : path.posix;
}

/**
 * @param {Env} env
 * @param {string} name
 */
function envValue(env, name) {
  const v = env[name];
  return typeof v === "string" && v !== "" ? v : undefined;
}

/**
 * Config folder (config.md, section 6).
 *
 * @param {{ env: Env, platform: Platform, home: string }} opts
 * @returns {string}
 */
export function resolveConfigDir({ env, platform, home }) {
  const p = pathFor(platform);
  const override = envValue(env, "PLEXUS_CONFIG_DIR");
  if (override !== undefined) {
    if (!p.isAbsolute(override)) {
      throw new ConfigError("PLEXUS_CONFIG_DIR must be an absolute path", {
        key: "PLEXUS_CONFIG_DIR",
        layer: LAYER_ENV,
      });
    }
    return p.normalize(override);
  }
  if (platform === "darwin") {
    return p.join(home, "Library", "Application Support", "plexus");
  }
  if (platform === "win32") {
    const appData = envValue(env, "APPDATA");
    if (appData === undefined || !p.isAbsolute(appData)) {
      throw new ConfigError(
        "APPDATA is not set; set PLEXUS_CONFIG_DIR to locate the config folder",
        { key: "APPDATA", layer: LAYER_ENV },
      );
    }
    return p.join(appData, "plexus");
  }
  const xdg = envValue(env, "XDG_CONFIG_HOME");
  if (xdg !== undefined && p.isAbsolute(xdg)) {
    return p.join(xdg, "plexus");
  }
  return p.join(home, ".config", "plexus");
}

/**
 * Data folder (config.md, section 6; data README S15).
 *
 * @param {{ env: Env, platform: Platform, home: string, configDir: string }} opts
 * @returns {Promise<{ path: string, source: "PLEXUS_DATA" | "location.json" | "default" }>}
 */
export async function resolveDataDir({ env, platform, home, configDir }) {
  const p = pathFor(platform);
  const override = envValue(env, "PLEXUS_DATA");
  if (override !== undefined) {
    if (!p.isAbsolute(override)) {
      throw new ConfigError("PLEXUS_DATA must be an absolute path", {
        key: "PLEXUS_DATA",
        layer: LAYER_ENV,
      });
    }
    return { path: p.normalize(override), source: "PLEXUS_DATA" };
  }

  const file = p.join(configDir, "location.json");
  const text = await readOptional(file);
  if (text !== undefined) {
    /** @type {unknown} */
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new ConfigError(
        `location.json is not valid JSON: ${/** @type {Error} */ (err).message}`,
        { layer: LAYER_LOCATION, file },
      );
    }
    const data =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? /** @type {Record<string, unknown>} */ (parsed).data
        : undefined;
    if (typeof data !== "string" || !p.isAbsolute(data)) {
      throw new ConfigError(
        'location.json must hold {"data": <absolute path>}',
        { key: "data", layer: LAYER_LOCATION, file },
      );
    }
    return { path: p.normalize(data), source: "location.json" };
  }

  return { path: p.join(home, "plexus-data"), source: "default" };
}

/**
 * @param {string} file
 * @returns {Promise<string | undefined>}
 */
async function readOptional(file) {
  try {
    return await fsp.readFile(file, "utf8");
  } catch (err) {
    const code = /** @type {NodeJS.ErrnoException} */ (err).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw err;
  }
}

/**
 * @param {string} text
 * @param {string} layer
 * @param {string} file
 * @returns {unknown}
 */
function parseYaml(text, layer, file) {
  const doc = YAML.parseDocument(text, { version: "1.2", uniqueKeys: true });
  if (doc.errors.length > 0) {
    throw new ConfigError(`${layer}: ${doc.errors[0].message}`, {
      layer,
      file,
    });
  }
  return doc.toJS();
}

/**
 * @param {string} pointer
 */
function pointerToKey(pointer) {
  return pointer
    .split("/")
    .slice(1)
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"))
    .join(".");
}

/**
 * @param {string} kind
 * @param {unknown} value
 * @param {string} layer
 * @param {string} [file]
 */
function validateOrThrow(kind, value, layer, file) {
  const result = validate(kind, value);
  if (result.ok) return;
  const err = result.errors[0];
  const key = pointerToKey(err.pointer);
  throw new ConfigError(
    `${layer}: ${key === "" ? "(root)" : key} ${err.message}`,
    { key: key === "" ? undefined : key, layer, file },
  );
}

/**
 * @param {unknown} v
 * @returns {v is Record<string, unknown>}
 */
function isMapping(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * Applies the plexus.yaml defaults to a parsed file, without the leftover
 * keys of reviewer mode.
 *
 * @param {Record<string, any>} raw
 * @returns {Record<string, any>}
 */
export function applyPlexusDefaults(raw) {
  const out = withoutReviewer(raw);
  out.packages ??= [];
  out.send_policy ??= {};
  for (const outlet of Object.keys(out.send_policy)) {
    out.send_policy[outlet] = {
      ...structuredClone(SEND_POLICY_DEFAULT),
      ...out.send_policy[outlet],
    };
  }
  out.proposals = { ...PLEXUS_YAML_DEFAULTS.proposals, ...out.proposals };
  out.agent_mcp ??= {};
  out.git_commits ??= PLEXUS_YAML_DEFAULTS.git_commits;
  out.retention = { ...PLEXUS_YAML_DEFAULTS.retention, ...out.retention };
  return out;
}

/** Roles that run with a person to answer a prompt (config.md, section 2). */
const ATTENDED_ROLES = ["orchestrator", "job_orchestrator"];

/**
 * The `agent_mcp` rules the schema cannot state (config.md, section 2), one
 * `{key, message}` per problem, in file order.
 * @param {Record<string, any> | undefined} agentMcp
 * @returns {{ key: string, message: string }[]}
 */
export function agentMcpProblems(agentMcp) {
  /** @type {{ key: string, message: string }[]} */
  const out = [];
  for (const [role, servers] of Object.entries(agentMcp ?? {})) {
    for (const [server, grant] of Object.entries(servers ?? {})) {
      const at = `agent_mcp.${role}.${server}`;
      if (grant.ask !== undefined && !ATTENDED_ROLES.includes(role)) {
        out.push({
          key: `${at}.ask`,
          message: `needs a person; ${role} runs unattended`,
        });
      }
      if (grant.allow !== undefined && grant.access !== "read") {
        out.push({
          key: `${at}.allow`,
          message: "applies only to access read",
        });
      }
      for (const tool of grant.allow ?? []) {
        if ((grant.deny ?? []).includes(tool)) {
          out.push({ key: at, message: `${tool} is both allowed and denied` });
        }
      }
    }
  }
  return out;
}

/**
 * Checks the plexus.yaml rules that need only the file itself.
 *
 * @param {Record<string, any>} plexus
 * @param {string} file
 */
function checkPlexusRules(plexus, file) {
  /** @param {string} key @param {string} message */
  const fail = (key, message) => {
    throw new ConfigError(`${LAYER_PLEXUS}: ${key} ${message}`, {
      key,
      layer: LAYER_PLEXUS,
      file,
    });
  };
  if (!plexus.plugins.includes(`host-${plexus.host}`)) {
    fail("host", `needs plugin host-${plexus.host} in plugins`);
  }
  if (!plexus.plugins.includes(`runtime-${plexus.runtime}`)) {
    fail("runtime", `needs plugin runtime-${plexus.runtime} in plugins`);
  }
  const [mcp] = agentMcpProblems(plexus.agent_mcp);
  if (mcp) fail(mcp.key, mcp.message);
  const [rule] = autoWhenProblems(plexus.send_policy);
  if (rule) fail(rule.key, rule.message);
}

/**
 * The `send_policy.<outlet>.auto_when` rules the schema cannot state
 * (config.md, section 2): rule names are unique within an outlet.
 *
 * @param {Record<string, any> | undefined} sendPolicy
 * @returns {{ key: string, message: string }[]}
 */
export function autoWhenProblems(sendPolicy) {
  /** @type {{ key: string, message: string }[]} */
  const out = [];
  for (const [outlet, policy] of Object.entries(sendPolicy ?? {})) {
    const seen = new Set();
    for (const rule of policy?.auto_when ?? []) {
      if (seen.has(rule.name)) {
        out.push({
          key: `send_policy.${outlet}.auto_when`,
          message: `names rule ${rule.name} more than once`,
        });
      }
      seen.add(rule.name);
    }
  }
  return out;
}

/**
 * Reads plexus.yaml. It is not layered: only the file plus the section 2 defaults.
 *
 * @param {string} configDir
 * @returns {Promise<Record<string, any>>}
 */
export async function loadPlexusYaml(configDir) {
  const file = path.join(configDir, "plexus.yaml");
  const text = await readOptional(file);
  if (text === undefined) {
    throw new ConfigError(`${LAYER_PLEXUS} not found in ${configDir}`, {
      layer: LAYER_PLEXUS,
      file,
    });
  }
  const raw = parseYaml(text, LAYER_PLEXUS, file) ?? {};
  validateOrThrow("plexus-yaml", withoutReviewer(raw), LAYER_PLEXUS, file);
  const plexus = applyPlexusDefaults(/** @type {Record<string, any>} */ (raw));
  checkPlexusRules(plexus, file);
  return plexus;
}

/**
 * Effective send policy of an outlet.
 *
 * @param {Record<string, any>} plexus
 * @param {string} outlet
 * @returns {{ mode: string, actions: Record<string, string>, chat_approval: boolean, auto_when?: Record<string, any>[], projects?: Record<string, { actions?: Record<string, string> }> }}
 */
export function sendPolicyFor(plexus, outlet) {
  const entry = plexus.send_policy?.[outlet];
  return { ...structuredClone(SEND_POLICY_DEFAULT), ...entry };
}

/**
 * Mode for one action (`ask`, `auto`, `direct` or `deny`): the project's
 * `actions[name]`, else the outlet's, else `direct` for a default direct
 * action (`directDefaults`, unless the outlet is `deny`), else the outlet's mode.
 *
 * @param {Record<string, any>} plexus
 * @param {string} outlet
 * @param {string} action
 * @param {string | null} [project] The project the action's job belongs to.
 * @returns {string}
 */
export function sendModeFor(plexus, outlet, action, project) {
  const policy = sendPolicyFor(plexus, outlet);
  const own = project ? policy.projects?.[project]?.actions : undefined;
  for (const actions of [own ?? {}, policy.actions]) {
    if (Object.hasOwn(actions, action)) return actions[action];
  }
  return policy.mode !== "deny" &&
    directDefaults(plexus, outlet).includes(action)
    ? "direct"
    : policy.mode;
}

/**
 * The default direct actions of an outlet. One that an `auto_when` rule
 * names is left out: the user has said when it may go without asking.
 * @param {Record<string, any>} plexus
 * @param {string} outlet
 * @returns {string[]}
 */
export function directDefaults(plexus, outlet) {
  const ruled = new Set(
    (sendPolicyFor(plexus, outlet).auto_when ?? []).map((r) => r.action),
  );
  return (DIRECT_DEFAULTS[outlet] ?? []).filter((a) => !ruled.has(a));
}

/**
 * `<outlet>/<action>` of each action whose mode is `direct`.
 * @param {Record<string, any>} plexus
 * @param {string | null} [project]
 * @returns {Set<string>}
 */
export function directActions(plexus, project) {
  const out = new Set();
  const outlets = new Set([
    ...Object.keys(DIRECT_DEFAULTS),
    ...Object.keys(plexus.send_policy ?? {}),
  ]);
  for (const outlet of outlets) {
    const policy = sendPolicyFor(plexus, outlet);
    for (const action of [
      ...(DIRECT_DEFAULTS[outlet] ?? []),
      ...Object.keys(policy.actions),
      ...Object.keys((project && policy.projects?.[project]?.actions) || {}),
    ]) {
      if (sendModeFor(plexus, outlet, action, project) === "direct") {
        out.add(`${outlet}/${action}`);
      }
    }
  }
  return out;
}

/**
 * Finds the settings schema node for a key path, or undefined if the key does
 * not exist. Map-valued keys (plugins, schedules) have no named children.
 *
 * @param {string[]} segments
 */
function settingsKeyExists(segments) {
  /** @type {any} */
  let node = SETTINGS_SCHEMA;
  for (const seg of segments) {
    const branches = Array.isArray(node.oneOf) ? node.oneOf : [node];
    const next = branches
      .map((/** @type {any} */ b) => b.properties?.[seg])
      .find((/** @type {any} */ n) => n !== undefined);
    if (next === undefined) return false;
    node = next;
  }
  return true;
}

/**
 * Builds the environment layer from PLEXUS_CONFIG__<PATH> variables (config.md, section 5).
 *
 * @param {Env} env
 * @returns {Record<string, any>}
 */
export function parseEnvOverrides(env) {
  /** @type {Record<string, any>} */
  const layer = {};
  for (const name of Object.keys(env).sort()) {
    if (!name.startsWith(ENV_PREFIX)) continue;
    const raw = env[name];
    if (raw === undefined) continue;
    const segments = name.slice(ENV_PREFIX.length).toLowerCase().split("__");
    const key = segments.join(".");
    if (
      !segments.every((s) => SEGMENT.test(s)) ||
      !settingsKeyExists(segments)
    ) {
      throw new ConfigError(`${name}: no settings key ${key}`, {
        key,
        layer: LAYER_ENV,
      });
    }
    if (ID_KEYED_MAPS.has(segments[0])) {
      throw new ConfigError(
        `${name}: ${key} cannot be set from the environment`,
        {
          key,
          layer: LAYER_ENV,
        },
      );
    }
    const doc = YAML.parseDocument(raw, { version: "1.2" });
    const contents = /** @type {any} */ (doc.contents);
    const isCollection = YAML.isMap(contents) || YAML.isSeq(contents);
    if (doc.errors.length > 0 || (isCollection && !contents.flow)) {
      throw new ConfigError(
        `${name}: value must be a YAML scalar or flow collection`,
        { key, layer: LAYER_ENV },
      );
    }
    let target = layer;
    for (const seg of segments.slice(0, -1)) {
      if (!isMapping(target[seg])) target[seg] = {};
      target = target[seg];
    }
    target[segments[segments.length - 1]] = doc.toJS();
  }
  return layer;
}

/**
 * Records every leaf of value as coming from layer.
 *
 * @param {Record<string, string>} sources
 * @param {string} prefix
 * @param {unknown} value
 * @param {string} layer
 */
function recordSources(sources, prefix, value, layer) {
  for (const key of Object.keys(sources)) {
    if (key === prefix || key.startsWith(`${prefix}.`)) delete sources[key];
  }
  sources[prefix] = layer;
  if (isMapping(value)) {
    for (const [k, v] of Object.entries(value)) {
      recordSources(sources, `${prefix}.${k}`, v, layer);
    }
  }
}

/**
 * Merges a higher layer into target: mappings by key, recursively; a scalar,
 * a list or null replaces the lower value whole.
 *
 * @param {Record<string, any>} target
 * @param {Record<string, any>} higher
 * @param {string} layer
 * @param {Record<string, string>} sources
 * @param {string} [prefix]
 */
function mergeLayer(target, higher, layer, sources, prefix = "") {
  for (const [k, v] of Object.entries(higher)) {
    const key = prefix === "" ? k : `${prefix}.${k}`;
    if (isMapping(v) && isMapping(target[k])) {
      if (Object.keys(v).length === 0) continue;
      delete sources[key];
      mergeLayer(target[k], v, layer, sources, key);
    } else {
      target[k] = structuredClone(v);
      recordSources(sources, key, v, layer);
    }
  }
}

/**
 * @param {string} file
 * @param {string} layer
 * @returns {Promise<Record<string, any>>}
 */
async function readSettingsFile(file, layer) {
  const text = await readOptional(file);
  if (text === undefined) return {};
  const value = /** @type {Record<string, any>} */ (
    parseYaml(text, layer, file) ?? {}
  );
  // Reviewer mode was removed; `doctor` warns about its leftover setting.
  delete value.review;
  validateOrThrow("settings", value, layer, file);
  return value;
}

/**
 * Effective settings from the five layers (config.md, section 1).
 *
 * @param {{ configDir: string, env: Env, packageDefaults?: PackageDefaults[] }} opts
 * @returns {Promise<{ settings: Record<string, any>, sources: Record<string, string> }>}
 */
export async function loadSettings({ configDir, env, packageDefaults = [] }) {
  /** @type {Record<string, string>} */
  const sources = {};
  /** @type {Record<string, any>} */
  const settings = structuredClone(SETTINGS_DEFAULTS);
  for (const [k, v] of Object.entries(settings)) {
    recordSources(sources, k, v, LAYER_CORE);
  }

  for (const pkg of packageDefaults) {
    mergeLayer(
      settings,
      { plugins: { [pkg.pluginId]: pkg.defaults } },
      `package ${pkg.packageId}`,
      sources,
    );
  }

  const settingsFile = path.join(configDir, "config", "settings.yaml");
  const localFile = path.join(configDir, "config", "local.yaml");
  mergeLayer(
    settings,
    await readSettingsFile(settingsFile, LAYER_SETTINGS),
    LAYER_SETTINGS,
    sources,
  );
  mergeLayer(
    settings,
    await readSettingsFile(localFile, LAYER_LOCAL),
    LAYER_LOCAL,
    sources,
  );
  const envLayer = parseEnvOverrides(env);
  validateOrThrow("settings", envLayer, LAYER_ENV);
  mergeLayer(settings, envLayer, LAYER_ENV, sources);

  const result = validate("settings", settings);
  if (!result.ok) {
    const key = pointerToKey(result.errors[0].pointer);
    const layer =
      Object.entries(sources).find(
        ([k]) => k === key || k.startsWith(`${key}.`),
      )?.[1] ?? LAYER_CORE;
    throw new ConfigError(`${layer}: ${key} ${result.errors[0].message}`, {
      key,
      layer,
    });
  }
  return { settings, sources };
}

/**
 * Resolves both folders and loads plexus.yaml and the effective settings.
 *
 * @param {{ env: Env, platform: Platform, home: string, packageDefaults?: PackageDefaults[] }} opts
 */
export async function loadConfig({ env, platform, home, packageDefaults }) {
  const configDir = resolveConfigDir({ env, platform, home });
  const data = await resolveDataDir({ env, platform, home, configDir });
  const plexus = await loadPlexusYaml(configDir);
  const { settings, sources } = await loadSettings({
    configDir,
    env,
    packageDefaults,
  });
  return {
    configDir,
    dataDir: data.path,
    dataDirSource: data.source,
    plexus,
    settings,
    sources,
  };
}

/**
 * @template T
 * @param {T} value
 * @returns {T}
 */
function deepFreeze(value) {
  if (value !== null && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}
