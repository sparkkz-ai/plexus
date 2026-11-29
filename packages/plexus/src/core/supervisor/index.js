// The plugin supervisor, first part (plugin README section 3): launch,
// environment, plugin folder, start sequence and states, timeouts, secrets in
// `init`, plugin logs and shutdown. Crash restart with backoff, disabling after
// repeated crashes, the protocol version check and the `plugin.*` commands are
// PS-5b; `onCrash` is where its restart policy attaches.

import fs from "node:fs";
import path from "node:path";
import { buildPluginEnv, pluginDirFor } from "./env.js";
import { createPluginLog, redactSecrets } from "./log.js";
import { PluginInstance, serverFail } from "./plugin.js";
import { DEFAULT_TIMEOUTS, timeoutFor } from "./timeouts.js";

export {
  buildPluginEnv,
  isRefusedEnvName,
  LIBUV_WINDOWS_ENV,
  osCacheDir,
  PLUGIN_ENV_ALLOW,
  pluginDirFor,
  SESSION_IDENTITY_PREFIXES,
} from "./env.js";
export {
  createPluginLog,
  LOG_KEEP,
  LOG_MAX_BYTES,
  redactSecrets,
} from "./log.js";
export { killTree, PluginInstance } from "./plugin.js";
export {
  DEFAULT_TIMEOUTS,
  EXIT_DRAIN_MS,
  EXIT_WAIT_MS,
  KILL_GRACE_MS,
  timeoutFor,
} from "./timeouts.js";

/** Plugin states (README 3.4). */
export const PLUGIN_STATES = Object.freeze([
  "stopped",
  "starting",
  "ready",
  "failed",
  "disabled",
]);

export const PROTOCOL = 1;

/**
 * @typedef {"stopped" | "starting" | "ready" | "failed" | "disabled"} PluginStateName
 * @typedef {string | {name: string, required?: boolean}} SecretDecl
 * @typedef {{
 *   id: string,
 *   interface: "host" | "runtime" | "integration",
 *   dir: string,
 *   entry: {node?: string, command?: string, args?: string[]},
 *   secrets?: SecretDecl[],
 *   env_passthrough?: string[],
 * }} PluginDef
 * @typedef {{
 *   def: PluginDef,
 *   state: PluginStateName,
 *   reason?: string,
 *   detail?: string,
 *   instance: PluginInstance | null,
 *   declaredTimeouts?: Record<string, unknown>,
 *   log: ReturnType<typeof createPluginLog>,
 *   starting: Promise<void> | null,
 *   stopping: boolean,
 * }} PluginRecord
 * @typedef {{
 *   plugins: PluginDef[],
 *   env: Record<string, string | undefined>,
 *   platform?: NodeJS.Platform,
 *   cacheDir: string,
 *   dataDir: string,
 *   plexusVersion: string,
 *   logLevel?: string,
 *   clock: {toISOString(): string},
 *   timers: import("./plugin.js").Timers,
 *   resolveSecret: (name: string) => string | undefined | null | Promise<string | undefined | null>,
 *   configFor?: (pluginId: string) => Record<string, unknown> | undefined,
 *   validateConfig?: (pluginId: string, config: Record<string, unknown>) => string | null | undefined,
 *   test?: Record<string, unknown>,
 *   onState?: (e: {plugin: string, state: PluginStateName, reason?: string}) => void,
 *   onCrash?: (e: {plugin: string, detail: string, stderr: string[]}) => void,
 *   onLateResponse?: (e: {plugin: string, id: number, method: string}) => void,
 * }} SupervisorOptions
 */

/**
 * Secrets the plugin may receive, with whether each is required. A bare name
 * is `{name}`, whose `required` defaults to true (extension manifest schema).
 * @param {SecretDecl[] | undefined} decls
 */
function secretDecls(decls) {
  return (decls ?? []).map((d) =>
    typeof d === "string"
      ? { name: d, required: true }
      : { name: d.name, required: d.required !== false },
  );
}

/**
 * The executable and arguments (README 3.1); never a shell string.
 * @param {PluginDef} def @param {NodeJS.Platform} platform
 * @param {Record<string, string | undefined>} env
 */
export function launchCommand(def, platform, env) {
  const args = def.entry.args ?? [];
  if (typeof def.entry.node === "string") {
    return {
      command: process.execPath,
      args: [path.join(def.dir, def.entry.node), ...args],
    };
  }
  if (typeof def.entry.command !== "string") {
    throw new TypeError(`plugin ${def.id} has no entry.node or entry.command`);
  }
  const exe = path.join(def.dir, def.entry.command);
  if (platform === "win32" && /\.cmd$/i.test(exe)) {
    return {
      command: env.ComSpec ?? "cmd.exe",
      args: ["/d", "/s", "/c", exe, ...args],
    };
  }
  return { command: exe, args };
}

/**
 * @param {SupervisorOptions} options
 */
export function createSupervisor(options) {
  const platform = options.platform ?? process.platform;
  const logsDir = path.join(options.dataDir, ".plexus", "logs", "plugins");
  /** @type {Map<string, PluginRecord>} */
  const records = new Map();

  /** @param {PluginDef} def */
  const add = (def) => {
    if (records.has(def.id)) throw new Error(`duplicate plugin ${def.id}`);
    records.set(def.id, {
      def,
      state: "stopped",
      instance: null,
      log: createPluginLog({
        file: path.join(logsDir, `${def.id}.log`),
        clock: options.clock,
      }),
      starting: null,
      stopping: false,
    });
  };
  for (const def of options.plugins) add(def);

  /** @param {string} id */
  const record = (id) => {
    const rec = records.get(id);
    if (!rec) throw new Error(`unknown plugin ${id}`);
    return rec;
  };

  /**
   * @param {PluginRecord} rec @param {PluginStateName} state
   * @param {string} [reason] @param {string} [detail]
   */
  const setState = (rec, state, reason, detail) => {
    rec.state = state;
    rec.reason = reason;
    rec.detail = detail;
    options.onState?.({
      plugin: rec.def.id,
      state,
      ...(reason === undefined ? {} : { reason }),
    });
  };

  /**
   * Stops the record's process without changing its state.
   * @param {PluginRecord} rec
   */
  const stopInstance = async (rec) => {
    const inst = rec.instance;
    if (!inst) return;
    await inst.stop();
    if (rec.instance === inst) rec.instance = null;
  };

  /**
   * The start sequence (README 3.4).
   * @param {PluginRecord} rec
   */
  const runStart = async (rec) => {
    const { def } = rec;
    setState(rec, "starting");
    const pluginDir = pluginDirFor(options.cacheDir, def.id);
    fs.mkdirSync(pluginDir, { recursive: true });
    const env = buildPluginEnv({
      env: options.env,
      platform,
      plugin: def,
      pluginDir,
    });
    const { command, args } = launchCommand(def, platform, options.env);
    rec.log.setSecrets({});
    /** Secrets passed in `init`; redacted wherever plugin output is kept. */
    /** @type {Record<string, string>} */
    let passed = {};
    /** @type {PluginInstance} */
    const inst = new PluginInstance({
      pluginId: def.id,
      command,
      args,
      cwd: def.dir,
      env,
      platform,
      timers: options.timers,
      onStderr: (line) => rec.log.write(line),
      redact: (text) => redactSecrets(text, passed),
      onCrash: (detail) => {
        if (rec.instance !== inst) return;
        // A crash needs no reason name (README 3.5); a describe failure at
        // start is handled as a crash pending SCR-030.
        setState(rec, "failed", undefined, detail);
        options.onCrash?.({
          plugin: def.id,
          detail,
          stderr: [...inst.stderrTail],
        });
      },
      onLateResponse: (id, method) =>
        options.onLateResponse?.({ plugin: def.id, id, method }),
    });
    rec.instance = inst;
    rec.declaredTimeouts = undefined;
    inst.spawn();

    /** @param {PluginStateName} state @param {string} reason */
    const giveUp = async (state, reason) => {
      await stopInstance(rec);
      setState(rec, state, reason);
    };

    const described = await inst.request(
      "describe",
      { protocol: PROTOCOL, plexus_version: options.plexusVersion },
      { timeoutMs: DEFAULT_TIMEOUTS.describe, priority: true },
    );
    if (inst.crashed) return;
    if (described.ok !== true) {
      inst.crash(`describe failed: ${described.code}`);
      return;
    }
    // The protocol version check (protocol_mismatch) is PS-5b.
    if (described.id !== def.id || described.interface !== def.interface) {
      await giveUp("disabled", "identity_mismatch");
      return;
    }
    if (isRecord(described.timeouts)) {
      rec.declaredTimeouts = described.timeouts;
    }
    if (
      Number.isInteger(described.max_concurrency) &&
      described.max_concurrency >= 1
    ) {
      inst.maxConcurrency = described.max_concurrency;
    }

    const config = options.configFor?.(def.id) ?? {};
    if (options.validateConfig?.(def.id, config)) {
      await giveUp("failed", "config_invalid");
      return;
    }
    /** @type {Record<string, string>} */
    const secrets = {};
    for (const { name, required } of secretDecls(def.secrets)) {
      const value = await options.resolveSecret(name);
      if (typeof value === "string" && value.length > 0) {
        secrets[name] = value;
      } else if (required) {
        await giveUp("failed", `missing_secret:${name}`);
        return;
      }
    }
    if (inst.crashed) return;
    passed = secrets;
    rec.log.setSecrets(secrets);

    const initialised = await inst.request(
      "init",
      {
        config,
        secrets,
        plugin_dir: pluginDir,
        data_dir: options.dataDir,
        plexus_version: options.plexusVersion,
        log_level: options.logLevel ?? "info",
        ...(options.test ? { test: options.test } : {}),
      },
      {
        timeoutMs: timeoutFor("init", rec.declaredTimeouts),
        priority: true,
      },
    );
    if (inst.crashed) return;
    if (initialised.ok !== true) {
      await giveUp("failed", `init:${initialised.code}`);
      return;
    }
    setState(rec, "ready");
  };

  /** @param {string} id */
  const start = async (id) => {
    const rec = record(id);
    if (rec.starting) return rec.starting;
    if (rec.state === "ready") return;
    rec.starting = runStart(rec).finally(() => {
      rec.starting = null;
    });
    return rec.starting;
  };

  /** @param {string} id */
  const stop = async (id) => {
    const rec = record(id);
    if (rec.starting) await rec.starting;
    if (!rec.instance) return;
    rec.stopping = true;
    try {
      await stopInstance(rec);
    } finally {
      rec.stopping = false;
    }
    if (rec.state === "ready" || rec.state === "starting") {
      setState(rec, "stopped");
    }
  };

  return {
    /** Starts one plugin through the start sequence; resolves when settled. */
    start,
    /** Starts every plugin in parallel. */
    async startAll() {
      await Promise.all([...records.keys()].map((id) => start(id)));
    },
    /**
     * Calls a method on a `ready` plugin. Not ready: `disabled` at once.
     * @param {string} id @param {string} method
     * @param {Record<string, unknown>} [params]
     * @param {{timeoutMs?: number}} [callOptions] `timeoutMs`: an action's `timeout_ms`
     * @returns {Promise<Record<string, any>>}
     */
    async call(id, method, params = {}, callOptions = {}) {
      const rec = record(id);
      if (rec.state !== "ready" || rec.stopping || !rec.instance) {
        const state = rec.stopping ? "stopping" : rec.state;
        return serverFail("disabled", `plugin ${id} is ${state}`);
      }
      return rec.instance.request(method, params, {
        timeoutMs: timeoutFor(
          method,
          rec.declaredTimeouts,
          callOptions.timeoutMs,
        ),
      });
    },
    /** @param {string} id @returns {{state: PluginStateName, reason?: string}} */
    state(id) {
      const rec = record(id);
      return rec.reason === undefined
        ? { state: rec.state }
        : { state: rec.state, reason: rec.reason };
    },
    /** Every plugin with its state and reason. */
    list() {
      return [...records.values()].map((rec) => ({
        id: rec.def.id,
        state: rec.state,
        ...(rec.reason === undefined ? {} : { reason: rec.reason }),
      }));
    },
    /** The last stderr lines of the plugin's current process. */
    /** @param {string} id */
    stderrTail(id) {
      return [...(record(id).instance?.stderrTail ?? [])];
    },
    /**
     * A secret value changed (README 3.7): each plugin that receives it is
     * shut down and run through the start sequence; one that failed with
     * `missing_secret:<name>` or `init:<code>` is started (README 3.4).
     * @param {string} name
     */
    async secretChanged(name) {
      const affected = [...records.values()].filter(
        (rec) =>
          secretDecls(rec.def.secrets).some((d) => d.name === name) &&
          (rec.state === "ready" ||
            rec.state === "starting" ||
            rec.reason === `missing_secret:${name}` ||
            (rec.state === "failed" && rec.reason?.startsWith("init:"))),
      );
      await Promise.all(
        affected.map(async (rec) => {
          await stop(rec.def.id);
          await start(rec.def.id);
        }),
      );
    },
    /** Shuts one plugin down (README 3.9). */
    stop,
    /** Shuts every plugin down in parallel (README 3.9). */
    async shutdown() {
      await Promise.all([...records.keys()].map((id) => stop(id)));
    },
  };
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
function isRecord(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
