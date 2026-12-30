import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cmdLine } from "plexus-plugin-sdk";
import { loadFixtures, loadTestInputs } from "./inputs.js";
import {
  INTERFACE_TEST_IDS,
  runInterfaceTests,
  scenarioParams,
} from "./interfaces.js";
import {
  configSchemaError,
  KIT_VERSION,
  SESSION_IDENTITY_PREFIXES,
  validateManifest,
} from "./manifest.js";
import { absentMethods, INTERFACE_METHODS, resultSchema } from "./methods.js";
import { PluginProcess } from "./plugin-process.js";
import { createAjv, firstError, resolveRef } from "./schemas.js";

const HOOK = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "monitor-hook.js",
);

/**
 * @typedef {{describe: number, init: number | undefined, call: number, ping: number,
 *   shutdown: number, exit: number, settle: number, kill: number}} Timeouts
 */

/**
 * Spec timeouts in ms (README 3.6, 3.9; contract-tests.md P3, P7, P9, P10).
 * @type {Readonly<Timeouts>}
 */
export const DEFAULT_TIMEOUTS = Object.freeze({
  describe: 10000,
  /** 30 s, or the plugin's declared timeouts.init, when unset. */
  init: undefined,
  call: 30000,
  ping: 5000,
  shutdown: 5000,
  exit: 5000,
  /** Time the kit lets monitor reports arrive before judging P2. */
  settle: 100,
  /** SIGTERM to SIGKILL (README 3.9). */
  kill: 2000,
});

export const TEST_IDS = Object.freeze([
  "P1",
  "P2",
  "P3",
  "P4",
  "P5",
  "P6",
  "P7",
  "P8",
  "P9",
  "P10",
  "P11",
  "A1",
  "A2",
  "A3",
  "A4",
  "A5",
]);

/** README 3.2. */
const ENV_ALLOW = Object.freeze([
  "PATH",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "SystemRoot",
  "ComSpec",
  "PATHEXT",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
]);

const SERVER_ONLY_CODES = Object.freeze(["timeout", "crashed", "disabled"]);
const UNKNOWN_METHOD = "kitUnknownMethod";
const AGENT_TOKEN = "contract-kit-agent-token";

/**
 * @typedef {{status: "pass" | "fail" | "skip", detail?: string}} TestResult
 * @typedef {{
 *   plugin?: string,
 *   record?: boolean,
 *   timeouts?: Partial<Timeouts>,
 *   env?: Record<string, string | undefined>,
 *   plexusVersion?: string,
 *   installedPluginIds?: string[],
 * }} RunOptions
 * @typedef {{
 *   id: string,
 *   interface: string,
 *   results: Record<string, TestResult>,
 *   interfaceResults: Record<string, TestResult>,
 *   inputErrors: string[],
 *   stderr: string,
 *   transcript: import("./plugin-process.js").TranscriptEntry[],
 *   events: any[],
 *   dataDir: string | null,
 *   pluginDir: string | null,
 * }} PluginRun
 */

/** @param {number} ms */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** @param {string} detail @returns {TestResult} */
const fail = (detail) => ({ status: "fail", detail });
/** @param {string} detail @returns {TestResult} */
const skip = (detail) => ({ status: "skip", detail });
/** @param {string} [detail] @returns {TestResult} */
const pass = (detail) =>
  detail ? { status: "pass", detail } : { status: "pass" };

/**
 * Builds the plugin's environment from the allow-list (README 3.2).
 * @param {Record<string, string | undefined>} source
 * @param {any} plugin
 * @param {string} pluginDir
 */
export function buildEnv(source, plugin, pluginDir) {
  /** @type {Record<string, string>} */
  const env = {};
  const caseless = process.platform === "win32";
  const lookup = (/** @type {string} */ name) => {
    if (!caseless)
      return source[name] === undefined ? undefined : [name, source[name]];
    const key = Object.keys(source).find(
      (k) => k.toLowerCase() === name.toLowerCase(),
    );
    return key === undefined ? undefined : [key, source[key]];
  };
  const names = [...ENV_ALLOW, ...(plugin.env_passthrough ?? [])];
  for (const name of names) {
    if (
      name === "PLEXUS_TOKEN" ||
      SESSION_IDENTITY_PREFIXES.some((p) => name.startsWith(p))
    ) {
      continue;
    }
    const found = lookup(name);
    if (found && typeof found[1] === "string") env[found[0]] = found[1];
  }
  env.PLEXUS_PLUGIN_ID = plugin.id;
  env.PLEXUS_PLUGIN_DIR = pluginDir;
  env.PLEXUS_PROTOCOL = "1";
  return env;
}

/**
 * Every file and folder below `dir` with a content hash, for A5.
 * @param {string} dir
 * @returns {Record<string, string>}
 */
function snapshot(dir) {
  /** @type {Record<string, string>} */
  const out = {};
  const walk = (/** @type {string} */ rel) => {
    const abs = path.join(dir, rel);
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const child = path.join(rel, entry.name);
      if (entry.isDirectory()) {
        out[child] = "dir";
        walk(child);
      } else {
        const hash = crypto
          .createHash("sha256")
          .update(fs.readFileSync(path.join(dir, child)))
          .digest("hex");
        out[child] = hash;
      }
    }
  };
  walk("");
  return out;
}

/**
 * Sets every file and folder below `dir` (and `dir`) read-only or writable.
 * @param {string} dir @param {boolean} readOnly
 */
function setMode(dir, readOnly) {
  const walk = (/** @type {string} */ abs) => {
    if (!readOnly) fs.chmodSync(abs, 0o755);
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const child = path.join(abs, entry.name);
      if (entry.isDirectory()) walk(child);
      else fs.chmodSync(child, readOnly ? 0o444 : 0o644);
    }
    if (readOnly) fs.chmodSync(abs, 0o555);
  };
  try {
    walk(dir);
  } catch {
    // Best effort: the before/after comparison still applies.
  }
}

/** @param {string} dir */
function removeDir(dir) {
  setMode(dir, false);
  fs.rmSync(dir, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}

/** @param {unknown} v */
function jsonType(v) {
  if (v === null) return ["null"];
  if (Array.isArray(v)) return ["array"];
  if (Number.isInteger(v)) return ["integer", "number"];
  return [typeof v];
}

/**
 * The JSON types a schema allows, or null when any type is allowed.
 * @param {any} schema @param {string} file
 * @returns {Set<string> | null}
 */
function allowedTypes(schema, file, depth = 0) {
  if (!schema || typeof schema !== "object" || depth > 10) return null;
  if (schema.$ref) {
    const resolved = resolveRef(schema.$ref, file);
    return resolved
      ? allowedTypes(resolved.schema, resolved.file, depth + 1)
      : null;
  }
  if (schema.type) {
    const types = new Set(
      Array.isArray(schema.type) ? schema.type : [schema.type],
    );
    if (types.has("number")) types.add("integer");
    return types;
  }
  if ("const" in schema) return new Set(jsonType(schema.const));
  if (Array.isArray(schema.enum)) return new Set(schema.enum.flatMap(jsonType));
  const alts = schema.oneOf ?? schema.anyOf;
  if (Array.isArray(alts)) {
    const all = new Set();
    for (const alt of alts) {
      const t = allowedTypes(alt, file, depth + 1);
      if (!t) return null;
      for (const x of t) all.add(x);
    }
    return all;
  }
  return null;
}

const WRONG_VALUES = Object.freeze([
  12345,
  "wrong-type",
  true,
  null,
  [7],
  { wrong: 1 },
]);

/**
 * Params objects whose properties all have the wrong JSON type (P5).
 * @param {string} iface @param {number} count
 * @returns {[string, any][]}
 */
export function wrongTypeCalls(iface, count) {
  const methods = Object.entries(INTERFACE_METHODS[iface] ?? {})
    .filter(([, info]) => info.params)
    .map(([name, info]) => {
      const file = `${iface}.schema.json`;
      const schema = resolveRef(`#/$defs/${info.params}`, file)?.schema ?? {};
      const props = schema.properties ?? {};
      const keys = schema.required?.length
        ? schema.required
        : Object.keys(props);
      const typed = keys
        .map((/** @type {string} */ k) => [k, allowedTypes(props[k], file)])
        .filter(([, t]) => t !== null);
      return { name, typed };
    })
    .filter((m) => m.typed.length > 0);
  /** @type {[string, any][]} */
  const calls = [];
  for (let k = 0; methods.length > 0 && calls.length < count; k++) {
    const { name, typed } = methods[k % methods.length];
    const rotation = Math.floor(k / methods.length);
    /** @type {Record<string, unknown>} */
    const params = {};
    typed.forEach(([key, types], i) => {
      for (let j = 0; j < WRONG_VALUES.length; j++) {
        const value = WRONG_VALUES[(rotation + i + j) % WRONG_VALUES.length];
        if (!jsonType(value).some((t) => types.has(t))) {
          params[key] = value;
          break;
        }
      }
    });
    calls.push([name, params]);
  }
  return calls;
}

/** @param {any} outcome @param {number} ms */
function describeOutcome(outcome, ms) {
  if (outcome.exited) return "the process exited";
  if (outcome.timeout) return `no response within ${ms} ms`;
  return JSON.stringify(outcome.response).slice(0, 300);
}

/**
 * What kind of answer a response is, ignoring ids and messages (P8).
 * @param {any} response
 */
function signature(response) {
  if (!response) return "none";
  if (response.error) return `error:${response.error.code}`;
  return `result:${response.result?.ok}:${response.result?.code ?? ""}`;
}

/** @param {any} response */
function isUnsupported(response) {
  return (
    response?.error?.code === -32601 ||
    (response?.result?.ok === false && response.result.code === "unsupported")
  );
}

/**
 * Whether the process still answers.
 * @param {PluginProcess} proc @param {number} ms
 */
async function alive(proc, ms) {
  if (proc.exited) return false;
  const outcome = await proc.request("ping", {}, ms);
  return Boolean(outcome.response);
}

/**
 * Runs P1 to P11 and A1 to A5 against one plugin.
 * @param {{pkgDir: string, manifest: any, plugin: any, inputs: any, options: RunOptions}} args
 * @returns {Promise<PluginRun>}
 */
export async function runPlugin({ pkgDir, manifest, plugin, inputs, options }) {
  const t = { ...DEFAULT_TIMEOUTS, ...options.timeouts };
  /** @type {Record<string, TestResult>} */
  const results = {};
  /** @type {string[]} */
  const inputErrors = [];
  const iface = plugin.interface;
  const plexusVersion = options.plexusVersion ?? KIT_VERSION;

  // Inputs (contract-tests.md 1).
  const config = inputs.config?.[plugin.id] ?? {};
  let configError = null;
  const schemaRel = plugin.config_schema ?? manifest.config_schema;
  if (schemaRel) {
    const file = path.join(pkgDir, schemaRel);
    const bad = await configSchemaError(file);
    if (bad) {
      configError = `config schema ${schemaRel}: ${bad}`;
    } else {
      const ajv = createAjv();
      const validate = ajv.compile(JSON.parse(fs.readFileSync(file, "utf8")));
      if (!validate(config)) {
        configError = `test config invalid: ${ajv.errorsText(validate.errors)}`;
      }
    }
  }
  if (configError) inputErrors.push(configError);
  const declared = (manifest.secrets ?? []).map((/** @type {any} */ s) =>
    typeof s === "string" ? s : s.name,
  );
  // A named secret also gives the plugin those stored as <its name>_<a name>.
  const named = (manifest.secrets ?? [])
    .filter((/** @type {any} */ d) => d?.named)
    .flatMap((/** @type {any} */ d) =>
      Object.keys(inputs.secrets ?? {}).filter((n) =>
        n.startsWith(`${d.name}_`),
      ),
    );
  const allowed = [...(plugin.secrets ?? declared), ...named];
  /** @type {Record<string, string>} */
  const secrets = {};
  for (const name of allowed) {
    if (typeof inputs.secrets?.[name] === "string")
      secrets[name] = inputs.secrets[name];
  }
  const fixturesDir = path.join(pkgDir, "test", "fixtures", plugin.id);
  let fixtures = { http: { interactions: [] }, exec: { calls: [] } };
  try {
    fixtures = loadFixtures(fixturesDir);
  } catch (err) {
    inputErrors.push(/** @type {Error} */ (err).message);
  }
  const scenarios = inputs.scenarios?.[plugin.id] ?? {};

  // Folders: a plugin dir, and a read-only data folder copy with .plexus/.
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "plexus-kit-")),
  );
  try {
    const dataDir = path.join(root, "data");
    const pluginDir = path.join(root, "plexus", "plugins", plugin.id);
    fs.mkdirSync(path.join(dataDir, ".plexus"), { recursive: true });
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, ".plexus", "agent.token"), AGENT_TOKEN);
    fs.writeFileSync(
      path.join(dataDir, "README.md"),
      "Contract kit data folder\n",
    );
    setMode(dataDir, true);
    const before = snapshot(dataDir);

    const env = buildEnv(options.env ?? process.env, plugin, pluginDir);
    const monitored = plugin.entry.node !== undefined;
    const hookUrl = new URL(pathToFileURL(HOOK).href);
    hookUrl.searchParams.append("data", dataDir);
    hookUrl.searchParams.set("block", options.record ? "0" : "1");
    /** @type {{command: string, args: string[], windowsVerbatimArguments?: boolean}} */
    let launch;
    if (monitored) {
      launch = {
        command: process.execPath,
        args: [
          "--import",
          hookUrl.href,
          path.join(pkgDir, plugin.entry.node),
          ...(plugin.entry.args ?? []),
        ],
      };
    } else {
      const exe = path.join(pkgDir, plugin.entry.command);
      launch =
        process.platform === "win32" && /\.cmd$/i.test(exe)
          ? {
              command: process.env.ComSpec ?? "cmd.exe",
              args: ["/d", "/s", "/c", cmdLine(exe, plugin.entry.args ?? [])],
              windowsVerbatimArguments: true,
            }
          : { command: exe, args: plugin.entry.args ?? [] };
    }
    const start = () =>
      new PluginProcess({ ...launch, cwd: pkgDir, env, monitored }).start();

    const describeParams = { protocol: 1, plexus_version: plexusVersion };
    const initParams = {
      config,
      secrets,
      plugin_dir: pluginDir,
      data_dir: dataDir,
      plexus_version: plexusVersion,
      log_level: "info",
      test: options.record
        ? { record_dir: fixturesDir }
        : { replay_dir: fixturesDir },
    };
    /** @type {PluginProcess[]} */
    const procs = [];
    /** @type {Map<PluginProcess, number>} */
    const initIndex = new Map();
    /** Processes the kit deliberately gives unmatched fixtures (H4, I11). */
    /** @type {Set<PluginProcess>} */
    const exempt = new Set();
    /** @type {Record<string, TestResult>} */
    let interfaceResults = {};
    const interfaceIds =
      INTERFACE_TEST_IDS[
        /** @type {keyof typeof INTERFACE_TEST_IDS} */ (iface)
      ] ?? [];

    try {
      const a = start();
      procs.push(a);

      // P1
      a.phase = "P1";
      const d = await a.request("describe", describeParams, t.describe);
      const described = d.response?.result;
      if (described?.ok !== true) {
        results.P1 = fail(`describe: ${describeOutcome(d, t.describe)}`);
      } else if (described.protocol !== 1) {
        results.P1 = fail(`describe protocol is ${described.protocol}, not 1`);
      } else if (described.id !== plugin.id) {
        results.P1 = fail(
          `describe id is ${described.id}, manifest has ${plugin.id}`,
        );
      } else if (described.interface !== iface) {
        results.P1 = fail(
          `describe interface is ${described.interface}, manifest has ${iface}`,
        );
      } else {
        const err = firstError(
          `${iface}.schema.json#/$defs/capabilities`,
          described.capabilities,
        );
        results.P1 = err ? fail(`capabilities: ${err.message}`) : pass();
      }

      // P2
      await sleep(t.settle);
      if (!monitored) {
        results.P2 = skip(
          "entry.command plugins are not monitored for requests and commands",
        );
      } else {
        const early = a.events.filter(
          (e) => e.type === "http" || e.type === "exec",
        );
        results.P2 =
          early.length === 0
            ? pass()
            : fail(`before init: ${early.map(eventText).join("; ")}`);
      }

      // P3
      a.phase = "P3";
      const initTimeout = t.init ?? described?.timeouts?.init ?? 30000;
      initIndex.set(a, a.events.length);
      const init = await a.request("init", initParams, initTimeout);
      if (configError) {
        results.P3 = fail(configError);
      } else if (init.response?.result?.ok === true) {
        results.P3 = pass();
      } else {
        results.P3 = fail(`init: ${describeOutcome(init, initTimeout)}`);
      }

      // P4
      a.phase = "P4";
      const unknown = await a.request(UNKNOWN_METHOD, {}, t.call);
      if (!isUnsupported(unknown.response)) {
        results.P4 = fail(
          `${UNKNOWN_METHOD}: ${describeOutcome(unknown, t.call)}`,
        );
      } else if (!(await alive(a, t.ping))) {
        results.P4 = fail(
          "the process stopped answering after an unknown method",
        );
      } else {
        results.P4 = pass();
      }

      // P6
      a.phase = "P6";
      const absent = absentMethods(iface, described?.capabilities);
      if (!described) {
        results.P6 = fail("no capabilities: describe failed");
      } else if (absent.length === 0) {
        results.P6 = skip("the plugin declares no capability group absent");
      } else {
        const bad = [];
        for (const method of absent) {
          const outcome = await a.request(method, {}, t.call);
          if (!isUnsupported(outcome.response)) {
            bad.push(`${method}: ${describeOutcome(outcome, t.call)}`);
          }
        }
        results.P6 = bad.length ? fail(bad.join("; ")) : pass();
      }

      // P5
      a.phase = "P5";
      const calls = wrongTypeCalls(iface, 20);
      const badCalls = [];
      for (const [method, params] of calls) {
        const outcome = await a.request(method, params, t.call);
        const r = outcome.response;
        const accepted =
          r?.error?.code === -32602 ||
          isUnsupported(r) ||
          (r?.result?.ok === false && r.result.code === "invalid");
        if (!accepted) {
          badCalls.push(
            `${method} ${JSON.stringify(params)}: ${describeOutcome(outcome, t.call)}`,
          );
        }
        if (outcome.exited) break;
      }
      if (calls.length === 0) {
        results.P5 = skip(`interface ${iface} has no methods with params`);
      } else if (badCalls.length > 0) {
        results.P5 = fail(
          `${badCalls.length} of ${calls.length}: ${badCalls.slice(0, 3).join("; ")}`,
        );
      } else if (!(await alive(a, t.ping))) {
        results.P5 = fail(
          "the process stopped answering after calls with wrong params",
        );
      } else {
        results.P5 = pass();
      }

      // P7
      a.phase = "P7";
      results.P7 = await checkPingWhileBusy(a, {
        fixtures,
        scenarios,
        iface,
        config,
        t,
      });

      // P8
      a.phase = "P8";
      const maxConcurrency = described?.max_concurrency ?? 1;
      const pingSignature = signature(
        (await a.request("ping", {}, t.call)).response,
      );
      const unknownSignature = signature(unknown.response);
      if (maxConcurrency <= 1) {
        results.P8 = skip("max_concurrency is 1");
      } else if (pingSignature === unknownSignature) {
        results.P8 = skip(
          `ping and ${UNKNOWN_METHOD} answer alike, so their responses cannot be told apart`,
        );
      } else {
        const [pingId, unknownId] = a.sendMany([
          ["ping", {}],
          [UNKNOWN_METHOD, {}],
        ]);
        const [pinged, unknowned] = await Promise.all([
          a.wait(pingId, t.call),
          a.wait(unknownId, t.call),
        ]);
        const count = (/** @type {number} */ id) =>
          a.transcript.filter((e) => e.dir === "in" && e.msg?.id === id).length;
        if (!pinged.response || !unknowned.response) {
          results.P8 = fail(
            `concurrent calls: ping ${describeOutcome(pinged, t.call)}, ${UNKNOWN_METHOD} ${describeOutcome(unknowned, t.call)}`,
          );
        } else if (count(pingId) !== 1 || count(unknownId) !== 1) {
          results.P8 = fail(
            "a request id received more or fewer than one response",
          );
        } else if (
          signature(pinged.response) !== pingSignature ||
          signature(unknowned.response) !== unknownSignature
        ) {
          results.P8 = fail(
            `responses do not match their ids: id ${pingId} (ping) got ${JSON.stringify(pinged.response)}, id ${unknownId} (${UNKNOWN_METHOD}) got ${JSON.stringify(unknowned.response)}`,
          );
        } else {
          results.P8 = pass();
        }
      }

      // P9
      a.phase = "P9";
      const down = await a.request("shutdown", {}, t.shutdown);
      a.closeStdin();
      const exitedA = await a.waitExit(t.exit);
      if (down.response?.result?.ok !== true) {
        results.P9 = fail(`shutdown: ${describeOutcome(down, t.shutdown)}`);
      } else if (!exitedA) {
        results.P9 = fail(`still running ${t.exit} ms after stdin closed`);
      } else {
        results.P9 = pass();
      }
      await a.stop(t.kill);

      // P10
      const b = start();
      procs.push(b);
      b.phase = "P10";
      await b.request("describe", describeParams, t.describe);
      initIndex.set(b, b.events.length);
      await b.request("init", initParams, initTimeout);
      b.closeStdin();
      results.P10 = (await b.waitExit(t.exit))
        ? pass()
        : fail(
            `still running ${t.exit} ms after stdin closed without shutdown`,
          );
      await b.stop(t.kill);

      // H, R and I tests, in fresh processes.
      if (!described) {
        for (const id of interfaceIds)
          interfaceResults[id] = skip("describe failed (P1)");
      } else if (interfaceIds.length > 0) {
        interfaceResults = await runInterfaceTests({
          iface,
          capabilities: described.capabilities,
          pluginId: plugin.id,
          scenarios,
          config,
          fixtures,
          root,
          pluginDir,
          dataDir,
          timeouts: { call: t.call, settle: t.settle },
          snapshot,
          open: async ({ replayDir, exempt: isExempt, label }) => {
            const proc = start();
            procs.push(proc);
            if (isExempt) exempt.add(proc);
            proc.phase = label;
            await proc.request("describe", describeParams, t.describe);
            initIndex.set(proc, proc.events.length);
            const init = await proc.request(
              "init",
              replayDir
                ? { ...initParams, test: { replay_dir: replayDir } }
                : initParams,
              initTimeout,
            );
            return { proc, init };
          },
        });
      }
    } finally {
      for (const proc of procs) await proc.stop(t.kill);
    }

    // P11 and the assertions over everything recorded.
    const incoming = procs.flatMap((p) =>
      p.transcript.filter((e) => e.dir === "in"),
    );
    const serverOnly = incoming.filter(
      (e) =>
        e.msg?.result?.ok === false &&
        SERVER_ONLY_CODES.includes(e.msg.result.code),
    );
    results.P11 = serverOnly.length
      ? fail(
          serverOnly
            .slice(0, 3)
            .map((e) => `${e.method ?? "?"} returned ${e.msg.result.code}`)
            .join("; "),
        )
      : pass();

    const a1 = [];
    for (const entry of incoming) {
      if (entry.msg === undefined) continue;
      const env = firstError("protocol.schema.json#/$defs/response", entry.msg);
      if (env) {
        a1.push(`${entry.method ?? "?"}: ${env.message}`);
        continue;
      }
      const ref = entry.method ? resultSchema(iface, entry.method) : undefined;
      if (ref && entry.msg.result?.ok === true) {
        const err = firstError(ref, entry.msg.result);
        if (err) a1.push(`${entry.method} result: ${err.message}`);
      }
    }
    results.A1 = a1.length ? fail(a1.slice(0, 5).join("; ")) : pass();

    const notProtocol = incoming.filter((e) => e.msg === undefined);
    results.A2 = notProtocol.length
      ? fail(
          `stdout: ${notProtocol
            .slice(0, 3)
            .map((e) => JSON.stringify(e.raw.slice(0, 80)))
            .join(", ")}`,
        )
      : pass();

    const stderr = procs.map((p) => p.stderr).join("");
    const leaked = Object.entries(secrets)
      .filter(([, value]) => value.length > 0 && stderr.includes(value))
      .map(([name]) => name);
    results.A3 = leaked.length
      ? fail(`stderr holds the value of ${leaked.join(", ")}`)
      : pass();

    if (!monitored) {
      results.A4 = skip(
        "entry.command plugins are not monitored for requests and commands",
      );
    } else if (options.record) {
      results.A4 = skip("not in replay mode (--record)");
    } else {
      const unmatched = procs
        .filter((p) => !exempt.has(p))
        .flatMap((p) =>
          p.events
            .slice(initIndex.get(p) ?? p.events.length)
            .filter(
              (e) =>
                (e.type === "http" || e.type === "exec") && e.replayed !== true,
            ),
        );
      results.A4 = unmatched.length
        ? fail(
            `not in the fixtures: ${unmatched
              .slice(0, 3)
              .map((e) => `${eventText(e)} (during ${e.phase})`)
              .join("; ")}`,
          )
        : pass();
    }

    const a5 = procs
      .flatMap((p) => p.events)
      .filter((e) => e.type === "read_plexus" || e.type === "write_data")
      .map(
        (e) =>
          `${e.type === "read_plexus" ? "read" : "wrote"} ${e.path} (during ${e.phase})`,
      );
    const after = snapshot(dataDir);
    for (const key of new Set([
      ...Object.keys(before),
      ...Object.keys(after),
    ])) {
      if (before[key] !== after[key]) a5.push(`data folder changed: ${key}`);
    }
    results.A5 = a5.length ? fail(a5.slice(0, 3).join("; ")) : pass();

    /** @type {Record<string, TestResult>} */
    const ordered = {};
    for (const id of TEST_IDS) ordered[id] = results[id] ?? fail("not run");
    return {
      id: plugin.id,
      interface: iface,
      results: ordered,
      interfaceResults,
      inputErrors,
      stderr,
      transcript: procs.flatMap((p) => p.transcript),
      events: procs.flatMap((p) => p.events),
      dataDir,
      pluginDir,
    };
  } finally {
    removeDir(root);
  }
}

/** @param {any} e */
function eventText(e) {
  return e.type === "http"
    ? `${e.method} ${e.url}`
    : `command ${e.argv.join(" ")}`;
}

/**
 * P7: ping during a call whose fixture has `delay_ms: 10000`. The calls tried
 * are the scenario entries whose key is a method of the interface, params being
 * the entry without the kit's own fields.
 * @param {PluginProcess} proc
 * @param {{fixtures: any, scenarios: any, iface: string, config: any, t: Timeouts}} args
 * @returns {Promise<TestResult>}
 */
async function checkPingWhileBusy(
  proc,
  { fixtures, scenarios, iface, config, t },
) {
  const delayed = fixtures.http.interactions.some(
    (/** @type {any} */ i) => (i.delay_ms ?? 0) >= 10000,
  );
  if (!delayed) return skip("no fixture with delay_ms 10000");
  const methods = INTERFACE_METHODS[iface] ?? {};
  /** @type {[string, any][]} */
  const calls = [];
  for (const [key, entries] of Object.entries(scenarios ?? {})) {
    if (!methods[key]?.params || !Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!entry || typeof entry !== "object") continue;
      const params = scenarioParams(key, entry);
      if (key === "poll") {
        params.config = params.config ?? config;
        params.cursor =
          params.cursor === "$previous" ? null : (params.cursor ?? null);
        params.jobs = params.jobs ?? [];
      }
      calls.push([key, params]);
    }
  }
  if (calls.length === 0)
    return skip("no scenario call to reach the delayed fixture");
  for (const [method, params] of calls) {
    const callId = proc.send(method, params);
    const pingId = proc.send("ping", {});
    const pinged = await proc.wait(pingId, t.ping);
    const outstanding = !proc.transcript.some(
      (e) => e.dir === "in" && e.msg?.id === callId,
    );
    if (pinged.exited) return fail("the process exited");
    if (pinged.timeout) {
      return fail(
        `ping not answered within ${t.ping} ms while ${method} was ${outstanding ? "outstanding" : "running"}`,
      );
    }
    if (outstanding)
      return pass(`ping answered while ${method} was outstanding`);
  }
  return skip("no scenario call was still outstanding when ping was answered");
}

/**
 * Runs the kit on a package folder: the manifest (group M), then each
 * plugin (groups P and A).
 * @param {string} pkgDir
 * @param {RunOptions} [options]
 */
export async function runPackage(pkgDir, options = {}) {
  const dir = path.resolve(pkgDir);
  const manifestResult = await validateManifest(dir, {
    installedPluginIds: options.installedPluginIds,
  });
  const manifest = manifestResult.manifest;
  let plugins = /** @type {any[]} */ (
    Array.isArray(manifest?.plugins) ? manifest.plugins : []
  );
  if (options.plugin) {
    plugins = plugins.filter((p) => p.id === options.plugin);
    if (plugins.length === 0) {
      throw new Error(`plugin ${options.plugin} is not in ${dir}`);
    }
  }
  /** @type {any} */
  let inputs = { config: {}, secrets: {}, scenarios: {} };
  /** @type {string | null} */
  let inputError = null;
  try {
    inputs = loadTestInputs(dir);
  } catch (err) {
    inputError = /** @type {Error} */ (err).message;
  }
  /** @type {PluginRun[]} */
  const results = [];
  for (const plugin of plugins) {
    if (!manifestResult.ok) {
      /** @type {Record<string, TestResult>} */
      const skipped = {};
      for (const id of TEST_IDS) skipped[id] = skip("the manifest is invalid");
      /** @type {Record<string, TestResult>} */
      const interfaceSkipped = {};
      for (const id of INTERFACE_TEST_IDS[
        /** @type {keyof typeof INTERFACE_TEST_IDS} */ (plugin.interface)
      ] ?? [])
        interfaceSkipped[id] = skip("the manifest is invalid");
      results.push({
        id: plugin.id,
        interface: plugin.interface,
        results: skipped,
        interfaceResults: interfaceSkipped,
        inputErrors: [],
        stderr: "",
        transcript: [],
        events: [],
        dataDir: null,
        pluginDir: null,
      });
      continue;
    }
    const run = await runPlugin({
      pkgDir: dir,
      manifest,
      plugin,
      inputs,
      options,
    });
    if (inputError) run.inputErrors.unshift(inputError);
    results.push(run);
  }
  return {
    pkgDir: dir,
    manifest: manifestResult,
    inputError,
    plugins: results,
  };
}
