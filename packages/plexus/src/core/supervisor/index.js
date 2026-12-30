// The plugin supervisor (plugin README section 3): launch, environment, plugin
// folder, start sequence and states, the protocol version check, timeouts,
// crash restart with backoff and disabling, secrets in `init`, plugin logs and
// shutdown. The `plugin.*` command handlers are in commands.js.

import fs from "node:fs";
import path from "node:path";
import { cmdLine } from "plexus-plugin-sdk";
import { errorText, isObject } from "../util/index.js";
import { buildPluginEnv, pluginDirFor } from "./env.js";
import { createPluginLog, redactSecrets } from "./log.js";
import { PluginInstance, serverFail } from "./plugin.js";
import {
  CRASH_DISABLE_COUNT,
  CRASH_WINDOW_MS,
  restartDelayMs,
} from "./restart.js";
import { DEFAULT_TIMEOUTS, timeoutFor } from "./timeouts.js";

export {
  commandErrorFor,
  createPluginCommands,
  PluginCommandError,
  REGISTRY_CODE_FOR,
} from "./commands.js";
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
  CRASH_DISABLE_COUNT,
  CRASH_WINDOW_MS,
  RESTART_BASE_MS,
  RESTART_MAX_MS,
  restartDelayMs,
} from "./restart.js";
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

/** Limits of `problems`, as in the plugin schemas. */
const MAX_PROBLEMS = 20;
const MAX_PROBLEM = 500;

/**
 * @typedef {"stopped" | "starting" | "ready" | "failed" | "disabled"} PluginStateName
 * @typedef {string | {name: string, required?: boolean, named?: {settings: string[], reserved?: string[]}}} SecretDecl
 * @typedef {{
 *   id: string,
 *   interface: "host" | "runtime" | "integration",
 *   dir: string,
 *   entry: {node?: string, command?: string, args?: string[]},
 *   secrets?: SecretDecl[],
 *   oauth?: import("../oauth/index.js").OAuthDecl,
 *   config_schema?: string,
 *   env_passthrough?: string[],
 *   whoami_env?: string[],
 *   package?: string,
 *   version?: string,
 * }} PluginDef
 * @typedef {{path: string, message: string}} ConfigError
 * @typedef {{
 *   id: string,
 *   interface: "host" | "runtime" | "integration",
 *   package: string,
 *   version: string,
 *   protocol: number | null,
 *   state: PluginStateName,
 *   crashes_10m: number,
 *   last_error: string | null,
 *   problems: string[],
 * }} PluginInfo
 * @typedef {{check: "plugin_protocol" | "plugin_state", severity: "error" | "warn", message: string, fix: string}} DoctorFinding
 * @typedef {{type: "plugin.state", data: {plugin: string, state: "enabled" | "disabled" | "crashed" | "restarted", reason?: string}}} PluginStateEvent
 * @typedef {{
 *   def: PluginDef,
 *   state: PluginStateName,
 *   reason?: string,
 *   detail?: string,
 *   instance: PluginInstance | null,
 *   declaredTimeouts?: Record<string, unknown>,
 *   capabilities?: Record<string, unknown>,
 *   log: ReturnType<typeof createPluginLog>,
 *   starting: Promise<void> | null,
 *   stopping: boolean,
 *   protocol: number | null,
 *   version: string | null,
 *   lastError: string | null,
 *   problems: string[],
 *   configErrors: ConfigError[],
 *   crashCount: number,
 *   crashTimes: number[],
 *   crashStderr: string[],
 *   byCrash: boolean,
 *   restartTimer: any,
 *   stops: number,
 * }} PluginRecord
 * @typedef {{
 *   plugins: PluginDef[],
 *   env: Record<string, string | undefined>,
 *   platform?: NodeJS.Platform,
 *   cacheDir: string,
 *   dataDir: string,
 *   plexusVersion: string,
 *   logLevel?: string,
 *   clock: {toISOString(): string, nowMs(): number},
 *   timers: import("./plugin.js").Timers,
 *   resolveSecret: (name: string) => string | undefined | null | Promise<string | undefined | null>,
 *   configFor?: (pluginId: string) => Record<string, unknown> | undefined,
 *   validateConfig?: (pluginId: string, config: Record<string, unknown>) => string | Array<string | {path?: string, message: string}> | null | undefined,
 *   test?: Record<string, unknown>,
 *   onState?: (e: {plugin: string, state: PluginStateName, reason?: string}) => void,
 *   onCrash?: (e: {plugin: string, detail: string, stderr: string[]}) => void,
 *   onLateResponse?: (e: {plugin: string, id: number, method: string}) => void,
 *   emit?: (e: PluginStateEvent) => void,
 *   enabled?: (pluginId: string) => boolean,
 *   namedSecrets?: (pluginId: string) => string[],
 * }} SupervisorOptions
 *   `namedSecrets`: secrets the plugin gets besides those it declares.
 *   `enabled`: whether `startAll` starts the plugin; one it does not is held
 *   `disabled` until `plugin.enable` (SCR-044: not in `plugins:`).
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
      args: ["/d", "/s", "/c", cmdLine(exe, args)],
      windowsVerbatimArguments: true,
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
      protocol: null,
      version: null,
      lastError: null,
      problems: [],
      configErrors: [],
      crashCount: 0,
      crashTimes: [],
      crashStderr: [],
      byCrash: false,
      restartTimer: null,
      stops: 0,
    });
  };
  /** Set by shutdown: no restart is scheduled any more. */
  let closing = false;
  for (const def of options.plugins) add(def);

  /** @param {string} id */
  const record = (id) => {
    const rec = records.get(id);
    if (!rec) throw new Error(`unknown plugin ${id}`);
    return rec;
  };

  /** @param {PluginDef} def */
  const secretsOf = (def) => [
    ...secretDecls(def.secrets),
    ...(options.namedSecrets?.(def.id) ?? []).map((name) => ({
      name,
      required: false,
    })),
  ];

  /**
   * @param {PluginRecord} rec @param {PluginStateName} state
   * @param {string} [reason] @param {string} [detail]
   * @param {boolean} [byCrash] the state follows a crash (doctor `plugin_state`)
   */
  const setState = (rec, state, reason, detail, byCrash = false) => {
    rec.state = state;
    rec.reason = reason;
    rec.detail = detail;
    rec.byCrash = byCrash;
    options.onState?.({
      plugin: rec.def.id,
      state,
      ...(reason === undefined ? {} : { reason }),
    });
  };

  /**
   * A `plugin.state` event (behaviour `plugins.md`).
   * @param {PluginRecord} rec
   * @param {"enabled" | "disabled" | "crashed" | "restarted"} state
   * @param {string} [reason]
   */
  const emit = (rec, state, reason) => {
    options.emit?.({
      type: "plugin.state",
      data: {
        plugin: rec.def.id,
        state,
        ...(reason === undefined ? {} : { reason }),
      },
    });
  };

  /** @param {PluginRecord} rec */
  const cancelRestart = (rec) => {
    if (rec.restartTimer === null) return;
    options.timers.clearTimeout(rec.restartTimer);
    rec.restartTimer = null;
  };

  /** @param {PluginRecord} rec */
  const crashesInWindow = (rec) => {
    const now = options.clock.nowMs();
    rec.crashTimes = rec.crashTimes.filter((t) => now - t <= CRASH_WINDOW_MS);
    return rec.crashTimes.length;
  };

  /** `plugin.restart`, `plugin.enable` and a server restart clear the count. */
  /** @param {PluginRecord} rec */
  const clearCrashes = (rec) => {
    cancelRestart(rec);
    rec.crashCount = 0;
    rec.crashTimes = [];
    rec.crashStderr = [];
    rec.lastError = null;
  };

  /**
   * README 3.5: each crash is a `plugin.state` event; the third within 10
   * minutes disables the plugin; otherwise it restarts after the backoff.
   * @param {PluginRecord} rec @param {string} detail
   */
  const afterCrash = (rec, detail) => {
    if (closing) return;
    emit(rec, "crashed", detail);
    rec.crashCount += 1;
    rec.crashTimes.push(options.clock.nowMs());
    if (crashesInWindow(rec) >= CRASH_DISABLE_COUNT) {
      setState(rec, "disabled", undefined, detail, true);
      emit(rec, "disabled");
      return;
    }
    cancelRestart(rec);
    rec.restartTimer = options.timers.setTimeout(() => {
      rec.restartTimer = null;
      if (closing || rec.state !== "failed") return;
      const stops = rec.stops;
      start(rec.def.id).then(
        () => {
          // A stop or disable that began meanwhile overrides the restart.
          if (rec.state === "ready" && !rec.stopping && rec.stops === stops) {
            emit(rec, "restarted");
          }
        },
        (/** @type {unknown} */ err) => {
          rec.lastError = `restart failed: ${errorText(err)}`;
        },
      );
    }, restartDelayMs(rec.crashCount));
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
    const { command, args, windowsVerbatimArguments } = launchCommand(
      def,
      platform,
      options.env,
    );
    rec.log.setSecrets({});
    /** Secrets passed in `init`; redacted wherever plugin output is kept. */
    /** @type {Record<string, string>} */
    let passed = {};
    /** @type {PluginInstance} */
    const inst = new PluginInstance({
      pluginId: def.id,
      command,
      args,
      windowsVerbatimArguments,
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
        setState(rec, "failed", undefined, detail, true);
        rec.lastError = detail;
        rec.crashStderr = [...inst.stderrTail];
        options.onCrash?.({
          plugin: def.id,
          detail,
          stderr: [...inst.stderrTail],
        });
        afterCrash(rec, detail);
      },
      onLateResponse: (id, method) =>
        options.onLateResponse?.({ plugin: def.id, id, method }),
    });
    rec.instance = inst;
    rec.declaredTimeouts = undefined;
    rec.configErrors = [];
    rec.problems = [];
    inst.spawn();

    /**
     * @param {PluginStateName} state @param {string} reason
     * @param {unknown} [why] what the plugin says about it
     */
    const giveUp = async (state, reason, why) => {
      await stopInstance(rec);
      setState(rec, state, reason);
      rec.lastError =
        typeof why === "string" && why !== "" ? `${reason}: ${why}` : reason;
      if (state === "disabled") emit(rec, "disabled", reason);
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
    rec.protocol = Number.isInteger(described.protocol)
      ? described.protocol
      : null;
    if (typeof described.version === "string") {
      rec.version = described.version;
    }
    if (described.protocol !== PROTOCOL) {
      await giveUp("disabled", "protocol_mismatch");
      return;
    }
    if (described.id !== def.id || described.interface !== def.interface) {
      await giveUp("disabled", "identity_mismatch");
      return;
    }
    if (isObject(described.capabilities)) {
      rec.capabilities = described.capabilities;
    }
    if (isObject(described.timeouts)) {
      rec.declaredTimeouts = described.timeouts;
    }
    if (
      Number.isInteger(described.max_concurrency) &&
      described.max_concurrency >= 1
    ) {
      inst.maxConcurrency = described.max_concurrency;
    }

    const config = options.configFor?.(def.id) ?? {};
    const configError = options.validateConfig?.(def.id, config);
    if (configError) {
      rec.configErrors = configErrors(configError);
      await giveUp("failed", "config_invalid");
      return;
    }
    /** @type {Record<string, string>} */
    const secrets = {};
    for (const { name, required } of secretsOf(def)) {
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
      await giveUp(
        "failed",
        `init:${initialised.code}`,
        redactSecrets(initialised.reason, passed),
      );
      return;
    }
    rec.problems = problemsOf(initialised);
    setState(rec, "ready");
  };

  /** @param {string} id */
  const start = async (id) => {
    const rec = record(id);
    cancelRestart(rec);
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
    rec.stops += 1;
    if (rec.starting) await rec.starting;
    if (!rec.instance) return;
    rec.stopping = true;
    try {
      await stopInstance(rec);
    } finally {
      rec.stopping = false;
    }
    rec.problems = [];
    if (rec.state === "ready" || rec.state === "starting") {
      setState(rec, "stopped");
    }
  };

  /** @param {PluginRecord} rec @returns {PluginInfo} */
  const info = (rec) => ({
    id: rec.def.id,
    interface: rec.def.interface,
    package: rec.def.package ?? rec.def.id,
    version: rec.version ?? rec.def.version ?? "",
    protocol: rec.protocol,
    state: rec.state,
    crashes_10m: crashesInWindow(rec),
    last_error: rec.lastError,
    problems: [...rec.problems],
  });

  return {
    /** Starts one plugin through the start sequence; resolves when settled. */
    start,
    /** @param {string} id */
    has(id) {
      return records.has(id);
    },
    /**
     * The `capabilities` the plugin returned from its last `describe`; empty
     * until it has been described.
     * @param {string} id
     * @returns {Record<string, unknown>}
     */
    capabilities(id) {
      return record(id).capabilities ?? {};
    },
    /** Plugin ids in configuration order. */
    ids() {
      return [...records.keys()];
    },
    /**
     * The definition a plugin was started from.
     * @param {string} id
     * @returns {PluginDef}
     */
    def(id) {
      return record(id).def;
    },
    /**
     * The API `Plugin` of one plugin.
     * @param {string} id
     */
    info(id) {
      return info(record(id));
    },
    /**
     * Schema errors from the last start that failed `config_invalid`.
     * @param {string} id
     */
    configErrors(id) {
      return record(id).configErrors.map((e) => ({ ...e }));
    },
    /**
     * The last 20 stderr lines before the latest crash (README 3.5), redacted.
     * @param {string} id
     */
    crashStderr(id) {
      return [...record(id).crashStderr];
    },
    /**
     * `plugin.enable`: clears the crash count and runs the start sequence,
     * from any state; a `ready` plugin is left running.
     * @param {string} id
     */
    async enable(id) {
      const rec = record(id);
      clearCrashes(rec);
      if (rec.state === "ready" && !rec.stopping) return;
      await stop(id);
      clearCrashes(rec);
      await start(id);
      if (rec.state === "ready") emit(rec, "enabled");
    },
    /**
     * `plugin.disable`: stops the plugin and holds it `disabled`.
     * @param {string} id
     */
    async disable(id) {
      const rec = record(id);
      if (rec.state === "disabled" && !rec.starting) return;
      cancelRestart(rec);
      await stop(id);
      cancelRestart(rec);
      setState(rec, "disabled");
      emit(rec, "disabled");
    },
    /**
     * `plugin.restart`: clears the crash count, cancels a pending restart, and
     * runs shutdown and the start sequence. The caller refuses a `disabled`
     * plugin.
     * @param {string} id
     */
    async restart(id) {
      const rec = record(id);
      clearCrashes(rec);
      await stop(id);
      clearCrashes(rec);
      await start(id);
      if (rec.state === "ready") emit(rec, "restarted");
    },
    /**
     * Live doctor findings (behaviour `doctor.md`): `plugin_protocol` for a
     * protocol or identity mismatch, `plugin_state` for a plugin `failed` or
     * `disabled` after crashes, with the last stderr lines.
     * @returns {DoctorFinding[]}
     */
    doctorFindings() {
      /** @type {DoctorFinding[]} */
      const out = [];
      for (const rec of records.values()) {
        const id = rec.def.id;
        if (
          rec.state === "disabled" &&
          (rec.reason === "protocol_mismatch" ||
            rec.reason === "identity_mismatch")
        ) {
          out.push({
            check: "plugin_protocol",
            severity: "error",
            message: `Plugin ${id} is disabled: ${rec.reason}.`,
            fix: `Update plugin ${id}`,
          });
        } else if (
          rec.byCrash &&
          (rec.state === "failed" || rec.state === "disabled")
        ) {
          const n = rec.crashCount;
          out.push({
            check: "plugin_state",
            severity: "error",
            message: [
              `Plugin ${id} is ${rec.state} after ${n} crash${n === 1 ? "" : "es"}: ${rec.detail ?? "crashed"}.`,
              ...rec.crashStderr,
            ].join("\n"),
            fix:
              rec.state === "disabled"
                ? `plexus plugin enable ${id}`
                : `plexus plugin restart ${id}`,
          });
        } else if (rec.state === "failed" && rec.reason?.startsWith("init:")) {
          out.push({
            check: "plugin_state",
            severity: "error",
            message: `Plugin ${id} did not start: ${rec.lastError}`,
            fix: `plexus plugin restart ${id}`,
          });
        }
        for (const problem of rec.problems) {
          out.push({
            check: "plugin_state",
            severity: "warn",
            message: `Plugin ${id}: ${problem}`,
            fix: "Do what the message says; the next poll checks again",
          });
        }
      }
      return out;
    },
    /** Starts every enabled plugin in parallel; holds the others `disabled`. */
    async startAll() {
      const enabled = options.enabled ?? (() => true);
      const ids = [...records.keys()];
      for (const id of ids) {
        if (!enabled(id)) setState(record(id), "disabled");
      }
      await Promise.all(ids.filter((id) => enabled(id)).map((id) => start(id)));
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
      const inst = rec.instance;
      const res = await inst.request(method, params, {
        timeoutMs: timeoutFor(
          method,
          rec.declaredTimeouts,
          callOptions.timeoutMs,
        ),
      });
      if (method === "poll" && rec.instance === inst) {
        if (res.ok === true) rec.problems = problemsOf(res);
        else if (res.code === "unauthorized") {
          rec.problems = [String(res.reason)];
        }
      }
      return res;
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
          secretsOf(rec.def).some((d) => d.name === name) &&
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
      closing = true;
      for (const rec of records.values()) cancelRestart(rec);
      await Promise.all([...records.keys()].map((id) => stop(id)));
    },
  };
}

/**
 * What the user should put right although the plugin works, such as one
 * account of several that cannot sign in: `problems` of an `init` or `poll`
 * result.
 * @param {Record<string, any>} res @returns {string[]}
 */
function problemsOf(res) {
  if (!Array.isArray(res.problems)) return [];
  return res.problems
    .filter((/** @type {unknown} */ p) => typeof p === "string" && p !== "")
    .slice(0, MAX_PROBLEMS)
    .map((/** @type {string} */ p) => p.slice(0, MAX_PROBLEM));
}

/**
 * `validateConfig`'s answer as API `errors` entries.
 * @param {unknown} answer a message, or a list of `{path, message}` or messages
 * @returns {ConfigError[]}
 */
function configErrors(answer) {
  const list = Array.isArray(answer) ? answer : [answer];
  return list.map((e) =>
    isObject(e)
      ? {
          path: typeof e.path === "string" ? e.path : "",
          message: String(e.message ?? ""),
        }
      : { path: "", message: String(e) },
  );
}
