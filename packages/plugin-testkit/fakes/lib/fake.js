// The runner shared by the fake plugins (contract-tests.md section 6). Each
// fake is a plexus-plugin-sdk `serve` implementation. A filter in front of
// serve's stdin records every call in `<plugin_dir>/calls.jsonl` and applies
// the config keys `fail`, `delay_ms`, `crash_on`, `hang_on` and `garbage_on`,
// so they work for the common methods (describe, init, ping, shutdown) too.
// The effective config is saved at init in `<plugin_dir>/config.json` and read
// at start, so `protocol` and `capabilities` reach the first `describe` of a
// restarted fake. The names of the process environment go to `env.json`.

import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { encodeMessage, serve } from "plexus-plugin-sdk";
import { firstError } from "../../src/schemas.js";

// File names below the plugin folder are SCR-024 (contract-tests.md 6).
export const CALLS_FILE = "calls.jsonl";
export const CONFIG_FILE = "config.json";
export const ENV_FILE = "env.json";
export const GARBAGE_LINE = "fake plugin: this line is not JSON";
const MAX_CONCURRENCY = 4;

/**
 * Replaces every secret value in strings below `value` with `[secret:<name>]`.
 * @param {any} value @param {Record<string, unknown>} secrets
 * @returns {any}
 */
export function redact(value, secrets) {
  const pairs = Object.entries(secrets ?? {})
    .filter(([, v]) => typeof v === "string" && v.length > 0)
    .sort((a, b) => String(b[1]).length - String(a[1]).length);
  if (pairs.length === 0) return value;
  /** @param {any} v @returns {any} */
  const walk = (v) => {
    if (typeof v === "string") {
      let out = v;
      for (const [name, secret] of pairs)
        out = out.replaceAll(String(secret), `[secret:${name}]`);
      return out;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      /** @type {Record<string, any>} */
      const out = {};
      for (const [k, x] of Object.entries(v)) out[k] = walk(x);
      return out;
    }
    return v;
  };
  return walk(value);
}

/** @param {Record<string, unknown>} p */
export function invalid(p) {
  return { ok: false, code: "invalid", ...p };
}

/**
 * `invalid` with the first schema error of `params`, or null when valid.
 * @param {string} ref @param {any} params
 */
export function check(ref, params) {
  const err = firstError(ref, params);
  return err ? invalid({ reason: err.message, field: err.field }) : null;
}

/** @param {unknown} v @returns {v is Record<string, any>} */
export function isObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * @typedef {{config: Record<string, any>, secrets: Record<string, unknown>, pluginDir: string | null}} FakeState
 * @typedef {(params: any, state: FakeState, ctx: any) => any} FakeMethod
 * @typedef {{
 *   id: string,
 *   interface: "host" | "runtime" | "integration",
 *   capabilities: Record<string, unknown>,
 *   methods: Record<string, {params?: string, group?: string, run: FakeMethod}>,
 *   absent?: (group: string, capabilities: any) => boolean,
 * }} FakeDefinition
 */

/**
 * Serves a fake plugin on this process's stdin and stdout.
 * @param {FakeDefinition} def
 */
export function runFake(def) {
  /** @type {FakeState} */
  const state = {
    config: {},
    secrets: {},
    pluginDir: process.env.PLEXUS_PLUGIN_DIR || null,
  };
  /** @type {number | null} */
  let callsFd = null;
  /** @type {string[]} */
  const pending = [];
  let hanging = false;

  // One descriptor for the whole process, opened before any call, so that
  // recording is not a file write made by the method being called (R6).
  const openCalls = () => {
    if (callsFd !== null || !state.pluginDir) return;
    fs.mkdirSync(state.pluginDir, { recursive: true });
    callsFd = fs.openSync(path.join(state.pluginDir, CALLS_FILE), "a");
    for (const line of pending.splice(0)) fs.writeSync(callsFd, line);
  };
  // Only declared secrets are redacted, so spawn and whoami params keep
  // env.PLEXUS_TOKEN in plain text. That is allowed for this test fake only
  // (SCR-024); a real host plugin must never write a session token to disk or
  // logs (host.md §2.1, plugin README §3.7).
  /** @param {string} method @param {any} params */
  const record = (method, params) => {
    const line = `${JSON.stringify({
      ts: new Date().toISOString(),
      method,
      params: redact(params, state.secrets),
    })}\n`;
    if (callsFd === null) pending.push(line);
    else fs.writeSync(callsFd, line);
  };
  if (state.pluginDir) {
    fs.mkdirSync(state.pluginDir, { recursive: true });
    fs.writeFileSync(
      path.join(state.pluginDir, ENV_FILE),
      `${JSON.stringify(Object.keys(process.env).sort())}\n`,
    );
    try {
      const saved = JSON.parse(
        fs.readFileSync(path.join(state.pluginDir, CONFIG_FILE), "utf8"),
      );
      if (isObject(saved)) state.config = saved;
    } catch {
      // No saved config: the defaults apply until init.
    }
  }
  openCalls();

  const capabilities = () => ({
    ...def.capabilities,
    ...(isObject(state.config.capabilities) ? state.config.capabilities : {}),
  });

  /** @type {Record<string, any>} */
  const impl = {
    get describe() {
      const out = {
        id: def.id,
        interface: def.interface,
        version: "0.1.0",
        capabilities: capabilities(),
        max_concurrency: MAX_CONCURRENCY,
      };
      return Number.isInteger(state.config.protocol)
        ? { ...out, protocol: state.config.protocol }
        : out;
    },
  };
  for (const [name, m] of Object.entries(def.methods)) {
    /** @param {any} params @param {any} ctx */
    const handler = async (params, ctx) => {
      if (m.group && def.absent?.(m.group, capabilities())) {
        return {
          ok: false,
          code: "unsupported",
          reason: `capability ${m.group} is absent`,
        };
      }
      if (m.params) {
        const bad = check(m.params, params);
        if (bad) return bad;
      }
      return m.run(params, state, ctx);
    };
    const parts = name.split(".");
    let target = impl;
    for (const part of parts.slice(0, -1)) {
      target[part] ??= {};
      target = target[part];
    }
    target[/** @type {string} */ (parts.at(-1))] = handler;
  }

  const input = new PassThrough();
  serve(impl, { stdin: input, exitOnShutdown: true });

  /** @param {Buffer} line */
  const handle = (line) => {
    let msg;
    try {
      msg = JSON.parse(line.toString("utf8"));
    } catch {
      input.write(line);
      return;
    }
    if (!isObject(msg) || typeof msg.method !== "string") {
      input.write(line);
      return;
    }
    const method = msg.method;
    const params = isObject(msg.params) ? msg.params : {};
    if (method === "init") {
      state.config = isObject(params.config) ? params.config : {};
      state.secrets = isObject(params.secrets) ? params.secrets : {};
      if (!state.pluginDir && typeof params.plugin_dir === "string") {
        state.pluginDir = params.plugin_dir;
      }
      openCalls();
      if (state.pluginDir) {
        fs.writeFileSync(
          path.join(state.pluginDir, CONFIG_FILE),
          `${JSON.stringify(state.config)}\n`,
        );
      }
    }
    record(method, params);
    const cfg = state.config;
    if (cfg.crash_on === method) process.exit(1);
    if (hanging && method === "ping") return;
    if (cfg.hang_on === method) {
      hanging = true;
      return;
    }
    if (cfg.garbage_on === method) process.stdout.write(`${GARBAGE_LINE}\n`);
    const go = () => {
      const code = isObject(cfg.fail) ? cfg.fail[method] : undefined;
      if (typeof code === "string" && Number.isInteger(msg.id)) {
        process.stdout.write(
          encodeMessage({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              ok: false,
              code,
              reason: `fail configured for ${method}`,
            },
          }),
        );
      } else {
        input.write(line);
      }
    };
    const delay = isObject(cfg.delay_ms) ? cfg.delay_ms[method] : undefined;
    if (typeof delay === "number" && delay > 0) setTimeout(go, delay);
    else go();
  };

  let buffered = Buffer.alloc(0);
  process.stdin.on("data", (/** @type {Buffer} */ chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    let at = buffered.indexOf(0x0a);
    while (at >= 0) {
      handle(buffered.subarray(0, at + 1));
      buffered = buffered.subarray(at + 1);
      at = buffered.indexOf(0x0a);
    }
  });
  process.stdin.on("end", () => {
    if (buffered.length > 0) handle(buffered);
    input.end();
  });
}

/**
 * Appends one JSON line to a file below the plugin folder.
 * @param {FakeState} state @param {string} rel @param {unknown} value
 */
export function appendJsonLine(state, rel, value) {
  const file = path.join(/** @type {string} */ (state.pluginDir), rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(value)}\n`);
}
