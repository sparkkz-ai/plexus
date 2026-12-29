// `plexus mcp`: the MCP server on stdio (mcp.md). JSON-RPC 2.0, one message
// per line. Each tool call becomes one HTTP request to the Plexus server.

import { execFile as nodeExecFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import readline from "node:readline";
import { promisify } from "node:util";
import { createUlidGenerator } from "../../core/ids/index.js";
import { loadRegistry } from "../../core/registry/load.js";
import { dataDir as resolveDataDir } from "../cli/folders.js";
import {
  ancestorPids,
  chooseToken,
  deleteCacheFile,
  writeCacheEntry,
} from "../cli/token.js";
import { callServer, failed, findServer } from "./client.js";
import { buildTools, toolName } from "./tools.js";

const USER_REFUSED = "the user credential must not be given to an MCP server";
const DEFAULT_PROTOCOL = "2025-06-18";

/** @returns {string} */
function packageVersion() {
  const pkg = JSON.parse(
    fs.readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
  );
  return pkg.version;
}

/**
 * @typedef {import("./client.js").Outcome} Outcome
 * @typedef {Record<string, string | undefined>} Env
 *
 * @typedef {object} McpOptions
 * @property {Env} [env]
 * @property {string} [platform]
 * @property {string} [home]
 * @property {string} [cwd]
 * @property {string} [data] The data folder, when the CLI already chose it.
 * @property {number[]} [ancestors] The caller's ancestor process ids,
 *   nearest first; found from the parent process when not given.
 * @property {(file: string, args: string[]) => Promise<{ stdout: string }>} [execFile]
 * @property {() => string} [ids]
 * @property {string} [version] Package version for `serverInfo`.
 * @property {NodeJS.ReadableStream} [stdin]
 * @property {NodeJS.WritableStream} [stdout]
 * @property {NodeJS.WritableStream} [stderr]
 */

/**
 * @param {Outcome} outcome
 */
function toolResult(outcome) {
  const value = outcome.ok ? outcome.result : outcome.error;
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
    isError: !outcome.ok,
  };
}

/**
 * Runs the MCP server until stdin ends.
 * @param {McpOptions} [options]
 * @returns {Promise<number>} The exit code.
 */
export async function runMcp(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homedir = options.home ?? os.homedir();
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const version = options.version ?? packageVersion();
  const run = promisify(nodeExecFile);
  const execFile =
    options.execFile ??
    ((/** @type {string} */ file, /** @type {string[]} */ args) =>
      run(file, args, { windowsHide: true }));
  const ulid = createUlidGenerator();
  /** @type {Promise<number[]> | undefined} */
  let pids = options.ancestors && Promise.resolve(options.ancestors);
  /** @type {import("../cli/token.js").Ctx} */
  const ctx = {
    env,
    platform,
    homedir,
    execFile,
    ids: options.ids ?? (() => ulid.next()),
    ancestorPids: () =>
      (pids ??= ancestorPids(execFile, platform, process.ppid)),
  };

  // M3: the user credential is refused.
  const startToken = env.PLEXUS_TOKEN ?? "";
  if (startToken.startsWith("pxu_")) {
    stderr.write(`${USER_REFUSED}\n`);
    return 6;
  }

  const dataDir =
    options.data ??
    (await resolveDataDir({
      env,
      platform,
      homedir,
      cwd: options.cwd ?? process.cwd(),
    }));

  const loaded = loadRegistry();
  const api = loaded.registry.api;
  // Calls are accepted for every tool of the agent credential; `tools/list`
  // shows only what the session's role may call (mcp.md T8).
  const agentTools = buildTools(loaded.registry);
  /** @type {Map<string, import("../../core/registry/load.js").CommandEntry>} */
  const byTool = new Map();
  const names = new Set(agentTools.map((x) => x.name));
  for (const entry of loaded.list()) {
    if (names.has(toolName(entry.name)))
      byTool.set(toolName(entry.name), entry);
  }

  /**
   * The caller's session role from `auth.whoami`: the role, `null` when the
   * credential has no session, `undefined` when the server cannot say.
   * @returns {Promise<string | null | undefined>}
   */
  async function sessionRole() {
    try {
      const server = await findServer(dataDir, api);
      if (!server.ok) return undefined;
      const cred = await chooseToken(ctx, dataDir);
      const out = await callServer({
        base: server.base,
        name: "auth.whoami",
        read: true,
        args: {},
        token: cred.token,
        client: "mcp",
      });
      if (!out.ok) return undefined;
      const session = /** @type {any} */ (out.result)?.session;
      if (session === null) return null;
      return typeof session?.role === "string" ? session.role : undefined;
    } catch {
      return undefined;
    }
  }

  /** @param {unknown} msg */
  function send(msg) {
    stdout.write(`${JSON.stringify(msg)}\n`);
  }

  /**
   * One tool call (section 3).
   * @param {import("../../core/registry/load.js").CommandEntry} entry
   * @param {Record<string, unknown>} input
   * @returns {Promise<Outcome>}
   */
  async function callTool(entry, input) {
    const register = entry.name === "session.register";
    const errors = loaded.validateArgs(
      entry,
      register ? { ...input, env: {}, pids: [] } : input,
    );
    if (errors.length > 0) {
      return {
        ok: false,
        error: {
          code: "usage",
          message: `The input does not match the arguments of ${entry.name}.`,
          details: { errors },
        },
      };
    }
    const server = await findServer(dataDir, api);
    if (!server.ok) return { ok: false, error: server.error };
    const cred = await chooseToken(ctx, dataDir);
    /**
     * @param {string} name
     * @param {boolean} read
     * @param {unknown} args
     */
    const call = (name, read, args) =>
      callServer({
        base: server.base,
        name,
        read,
        args,
        token: cred.token,
        client: "mcp",
      });

    let args = input;
    /** @type {Record<string, string>} */
    const whoamiEnv = {};
    if (register) {
      const status = await call("host.status", true, {});
      if (!status.ok) return status;
      const names = /** @type {any} */ (status.result)?.capabilities
        ?.whoami_env;
      for (const name of Array.isArray(names) ? names : []) {
        const value = env[name];
        if (typeof value === "string") whoamiEnv[name] = value;
      }
      args = { ...input, env: whoamiEnv, pids: await ctx.ancestorPids() };
    }

    const outcome = await call(entry.name, entry.effect === "read", args);
    if (!outcome.ok) {
      if (cred.cacheFile && outcome.status === 401)
        await deleteCacheFile(cred.cacheFile);
      return outcome;
    }
    if (register) {
      const r = /** @type {any} */ (outcome.result);
      const host = r?.session?.host;
      const hostRefId = r?.session?.host_ref?.id;
      if (typeof host === "string" && typeof hostRefId === "string") {
        await writeCacheEntry(ctx, {
          data: dataDir,
          host,
          host_ref_id: hostRefId,
          env: whoamiEnv,
          pid: typeof r.pid === "number" ? r.pid : null,
          token: r.token,
        });
        send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
      }
      // The result reaches the agent's chat, so it leaves out the token.
      const { token: _token, environment: _environment, ...shown } = r;
      return { ...outcome, result: shown };
    }
    if (entry.name === "session.done" && cred.cacheFile && !input.session) {
      await deleteCacheFile(cred.cacheFile);
    }
    return outcome;
  }

  /**
   * @param {any} msg
   * @returns {Promise<unknown>} The `result`, or throws `{code, message}`.
   */
  async function handle(msg) {
    const params = msg.params ?? {};
    switch (msg.method) {
      case "initialize":
        return {
          protocolVersion:
            typeof params.protocolVersion === "string"
              ? params.protocolVersion
              : DEFAULT_PROTOCOL,
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: "plexus", version },
        };
      case "ping":
        return {};
      case "tools/list":
        return {
          tools: buildTools(loaded.registry, await sessionRole()),
        };
      case "tools/call": {
        const entry = byTool.get(params.name);
        if (!entry) {
          throw { code: -32602, message: `Unknown tool: ${params.name}` };
        }
        const input = params.arguments ?? {};
        try {
          return toolResult(await callTool(entry, input));
        } catch (err) {
          return toolResult(
            failed(
              "internal",
              `The MCP server failed: ${/** @type {Error} */ (err).message}`,
            ),
          );
        }
      }
      default:
        throw { code: -32601, message: `Method not found: ${msg.method}` };
    }
  }

  /** @type {Set<Promise<void>>} */
  const pending = new Set();
  const lines = readline.createInterface({ input: stdin, terminal: false });
  lines.on("line", (line) => {
    if (line.trim() === "") return;
    /** @type {any} */
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      send({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
      return;
    }
    if (!msg || typeof msg !== "object" || typeof msg.method !== "string") {
      if (msg && typeof msg === "object" && "id" in msg && !("method" in msg)) {
        return; // A response from the client; this server sends no requests.
      }
      send({
        jsonrpc: "2.0",
        id: msg?.id ?? null,
        error: { code: -32600, message: "Invalid Request" },
      });
      return;
    }
    if (msg.id === undefined) return; // A notification needs no reply.
    const job = handle(msg).then(
      (result) => send({ jsonrpc: "2.0", id: msg.id, result }),
      (err) => send({ jsonrpc: "2.0", id: msg.id, error: err }),
    );
    pending.add(job);
    job.finally(() => pending.delete(job));
  });
  await new Promise((resolve) => lines.once("close", resolve));
  await Promise.all(pending);
  return 0;
}
