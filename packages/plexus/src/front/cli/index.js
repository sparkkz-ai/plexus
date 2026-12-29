// `runCli(argv, deps)`: the `plexus` command line (cli.md). It parses,
// checks the args, finds the server, sends one request and prints the
// result. It returns the exit code.

import { execFile as nodeExecFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createOfflineDoctor } from "../../core/doctor/index.js";
import { createUlidGenerator } from "../../core/ids/index.js";
import { exitCode, loadRegistry, REGISTRY } from "../../core/registry/index.js";
import { runMcp } from "../mcp/server.js";
import { runInit } from "./client/init/index.js";
import { createLoginItem } from "./client/login/index.js";
import { runOpen } from "./client/open/index.js";
import { runRestore } from "./client/restore/index.js";
import { runStart } from "./client/start/index.js";
import { runUninstall } from "./client/uninstall/index.js";
import { dataDir, sessionsDir } from "./folders.js";
import { formatResult, helpAll, helpCommand } from "./output.js";
import { CliUsageError, parseArgv } from "./parse.js";
import { callCommand, findServer, lostMessage, NOT_RUNNING } from "./server.js";
import {
  ancestorPids,
  cacheKey,
  chooseToken,
  deleteCacheFile,
  writeCacheEntry,
} from "./token.js";

export { parseArgv } from "./parse.js";

/** cli.md section 5: `plexus doctor` reported a failing finding. */
const DOCTOR_FAILED = 9;

/**
 * Client-only commands (cli.md section 6) built by other items: `start` and
 * `open` (SV-6), `init` (PK-1), `uninstall` (PK-3), `mcp` (RG-3) and
 * `restore`. Each takes the parsed input and returns an exit code.
 * @typedef {(input: Record<string, unknown>, ctx: Deps) => Promise<number>} ClientCommand
 *
 * @typedef {object} Deps
 * @property {Record<string, string | undefined>} env
 * @property {string} cwd
 * @property {string} homedir
 * @property {string} platform
 * @property {string} version The package version.
 * @property {() => string} ids
 * @property {() => Promise<number[]>} ancestorPids
 * @property {() => Promise<string>} readStdin
 * @property {{ write: (s: string) => unknown }} stdout
 * @property {{ write: (s: string) => unknown }} stderr
 * @property {(file: string, args: string[]) => Promise<{ stdout: string }>} execFile
 * @property {Record<string, ClientCommand>} clientCommands
 * @property {(folders: { data: string, only?: string[], strict?: boolean }, ctx: Deps) => Promise<Record<string, unknown>[]>} offlineDoctor
 *   The doctor checks that need no server (OP-3a).
 * @property {string} [dataFlag] The global `--data`, set for client commands.
 * @property {import("./client/login/index.js").LoginItem} [loginItem]
 *   Start at login (PK-2), used by `init` and `uninstall`.
 */

const loaded = loadRegistry();
// Section 3: required args of a `user` command may be missing.
const relaxed = loadRegistry({
  ...REGISTRY,
  commands: REGISTRY.commands.map((c) =>
    c.effect === "user" ? { ...c, args: { ...c.args, required: [] } } : c,
  ),
});

/** @returns {Deps} */
function defaults() {
  const run = promisify(nodeExecFile);
  /** @type {Deps["execFile"]} */
  const execFile = (file, args) => run(file, args, { windowsHide: true });
  const ulid = createUlidGenerator();
  const pkg = JSON.parse(
    fs.readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
  );
  return {
    env: process.env,
    cwd: process.cwd(),
    homedir: os.homedir(),
    platform: process.platform,
    version: pkg.version,
    ids: () => ulid.next(),
    ancestorPids: () => ancestorPids(execFile, process.platform, process.ppid),
    readStdin: async () => {
      let text = "";
      for await (const chunk of process.stdin) text += chunk;
      return text;
    },
    stdout: process.stdout,
    stderr: process.stderr,
    execFile,
    clientCommands: {
      mcp: (_input, d) =>
        runMcp({
          env: d.env,
          platform: d.platform,
          home: d.homedir,
          cwd: d.cwd,
          execFile: d.execFile,
          ids: d.ids,
          stdout: /** @type {NodeJS.WritableStream} */ (d.stdout),
          stderr: /** @type {NodeJS.WritableStream} */ (d.stderr),
        }),
      init: (input, d) => runInit(input, d),
      start: (input, d) => runStart(input, d),
      open: (input, d) => runOpen(input, d),
      uninstall: (input, d) => runUninstall(input, d),
      restore: (input, d) => runRestore(input, d),
    },
    offlineDoctor: (f, d) =>
      createOfflineDoctor({
        env: d.env,
        platform: d.platform,
        home: d.homedir,
      })(f),
    loginItem: createLoginItem({
      platform: process.platform,
      homedir: os.homedir(),
      env: process.env,
    }),
  };
}

/**
 * @param {string[]} argv The words after `plexus`.
 * @param {Partial<Deps>} [overrides]
 * @returns {Promise<number>}
 */
export async function runCli(argv, overrides = {}) {
  const d = { ...defaults(), ...overrides };
  let globals = { json: argv.includes("--json"), quiet: false };
  let command = "";

  /** @param {any} env */
  const printFailure = (env) => {
    if (globals.json) d.stdout.write(`${JSON.stringify(env)}\n`);
    else {
      d.stderr.write(`plexus: ${env.error.code}: ${env.error.message}\n`);
      for (const e of env.error.details?.errors ?? []) {
        d.stderr.write(`  ${e.path}: ${e.message}\n`);
      }
    }
    return exitCode(env.error.code);
  };
  /**
   * @param {import("../../core/registry/errors.js").ErrorCode} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  const fail = (code, message, details = {}) =>
    printFailure({
      ok: false,
      error: { code, message, details, command, request_id: d.ids() },
    });
  /** @param {unknown} result @param {number} [rev] */
  const printOk = (result, rev) => {
    if (globals.quiet) return;
    if (globals.json) {
      d.stdout.write(
        `${JSON.stringify(rev === undefined ? { ok: true, result } : { ok: true, result, rev })}\n`,
      );
    } else d.stdout.write(formatResult(command, result));
  };

  let parsed;
  try {
    parsed = await parseArgv(argv, { cwd: d.cwd, readStdin: d.readStdin });
  } catch (err) {
    if (!(err instanceof CliUsageError)) throw err;
    if (err.globals) globals = err.globals;
    return fail("usage", err.message);
  }
  globals = parsed.globals;
  if (parsed.kind === "version") {
    d.stdout.write(`plexus ${d.version} api ${REGISTRY.api}\n`);
    return 0;
  }
  if (parsed.kind === "help") {
    d.stdout.write(parsed.entry ? helpCommand(parsed.entry) : helpAll());
    return 0;
  }
  const entry = /** @type {import("./parse.js").Entry} */ (parsed.entry);
  const input = parsed.input;
  command = entry.name;

  if (entry.effect === "client") {
    const errors = loaded.validateArgs(entry, input);
    if (errors.length)
      return fail(
        "usage",
        `The arguments of plexus ${entry.cli} are not valid.`,
        { errors },
      );
    const handler = d.clientCommands[entry.name];
    if (!handler)
      return fail("internal", `plexus ${entry.cli} is not built yet.`);
    return handler(input, { ...d, dataFlag: globals.data });
  }

  if (d.env.PLEXUS_TOKEN?.startsWith("pxu_")) {
    d.stderr.write(
      "plexus: the user credential must not be given to the CLI\n",
    );
    return exitCode("forbidden");
  }
  const isUser = entry.effect === "user";
  if (isUser && entry.name === "secret.set" && "value" in input) {
    return fail(
      "usage",
      "plexus secret set takes the secret's name only; type the value in the dashboard.",
    );
  }
  const register = entry.name === "session.register";
  const checked = register ? { env: {}, pids: [], ...input } : input;
  const errors = isUser
    ? relaxed.validateArgs(
        /** @type {import("./parse.js").Entry} */ (relaxed.get(entry.name)),
        checked,
      )
    : loaded.validateArgs(entry, checked);
  if (errors.length) {
    return fail(
      "usage",
      `The input does not match the arguments of ${entry.name}.`,
      { errors },
    );
  }

  const data = await dataDir({ ...d, flag: globals.data });
  const server = await findServer(data);
  if (!server) {
    if (entry.name !== "doctor.run") return fail("unavailable", NOT_RUNNING);
    const findings = [
      ...(await d.offlineDoctor(
        {
          data,
          only: /** @type {string[] | undefined} */ (input.only),
          strict: /** @type {boolean | undefined} */ (input.strict),
        },
        d,
      )),
      {
        check: "server",
        severity: "error",
        message: "Server not running",
        fix: "plexus start",
      },
    ];
    printOk({ ok: false, findings });
    return DOCTOR_FAILED;
  }
  if (server.health.api !== REGISTRY.api) {
    return fail(
      "unavailable",
      `Plexus server API ${server.health.api} differs from client API ${REGISTRY.api}; restart the server (plexus restart)`,
    );
  }
  if (server.health.version !== d.version && !globals.quiet) {
    d.stderr.write(
      `Plexus ${d.version} is installed but the server runs ${server.health.version}. Run: plexus restart\n`,
    );
  }

  if (isUser) {
    const query = Object.entries(input)
      .filter(([k]) => !parsed.fileArgs.includes(k))
      .map(
        ([k, v]) =>
          `${encodeURIComponent(k)}=${encodeURIComponent(typeof v === "string" ? v : JSON.stringify(v))}`,
      )
      .join("&");
    // An action is approved or rejected on its own screen, with its content.
    const decides = /^outbox\.(approve|reject)$/.test(entry.name) && input.id;
    const route = decides
      ? `approvals/action:${encodeURIComponent(String(input.id))}`
      : `cmd/${entry.name}${query ? `?${query}` : ""}`;
    const link = `http://127.0.0.1:${server.port}/#/${route}`;
    if (globals.json) d.stdout.write(`${JSON.stringify({ ok: true, link })}\n`);
    else if (!globals.quiet)
      d.stdout.write(`Run this in the dashboard: ${link}\n`);
    return 0;
  }

  const { token, cacheFile } = await chooseToken(d, data);
  /** @param {string} name @param {Record<string, unknown>} args */
  const call = async (name, args) => {
    try {
      const { status, json } = await callCommand(
        server.port,
        name,
        args,
        token,
      );
      if (json?.ok === true || json?.ok === false) return { status, env: json };
    } catch (err) {
      return { status: 0, env: null, lost: lostMessage(err) };
    }
    return { status: 0, env: null, lost: lostMessage(undefined) };
  };
  /** @param {{ status: number, env: any, lost?: string }} reply */
  const failed = async (reply) => {
    if (!reply.env) return fail("unavailable", reply.lost ?? NOT_RUNNING);
    const code = printFailure(reply.env);
    if (reply.status === 401 && cacheFile) {
      await deleteCacheFile(cacheFile);
      d.stderr.write("Run: plexus session register\n");
    }
    return code;
  };

  /** @type {Record<string, any>} */
  let hostStatus = {};
  if (register) {
    const reply = await call("host.status", {});
    if (!reply.env?.ok) return failed(reply);
    hostStatus = reply.env.result;
    /** @type {Record<string, string>} */
    const env = {};
    for (const k of hostStatus.capabilities?.whoami_env ?? []) {
      if (d.env[k] !== undefined) env[k] = /** @type {string} */ (d.env[k]);
    }
    Object.assign(input, { env, pids: await d.ancestorPids() });
  }

  let reply = await call(entry.name, input);
  if (!reply.env?.ok) return failed(reply);
  let { result, rev } = reply.env;
  if (globals.all && entry.paginated) {
    const items = [...result.items];
    while (result.next_cursor) {
      reply = await call(entry.name, { ...input, cursor: result.next_cursor });
      if (!reply.env?.ok) return failed(reply);
      ({ result, rev } = reply.env);
      items.push(...result.items);
    }
    result = { items, next_cursor: null };
  }

  if (register) {
    await writeCacheEntry(d, {
      data,
      host: result.session.host,
      host_ref_id: result.session.host_ref?.id,
      env: /** @type {Record<string, string>} */ (input.env),
      pid: result.pid,
      token: result.token,
    });
    // The output reaches the agent's chat, so it leaves out the token.
    const { token: _token, environment: _environment, ...shown } = result;
    result = shown;
  }
  if (entry.name === "session.done" && result?.host_ref?.id) {
    const key = cacheKey(data, result.host, result.host_ref.id);
    await deleteCacheFile(path.join(sessionsDir(d), `${key}.json`));
  }

  printOk(result, rev);
  if (entry.name === "doctor.run") {
    const bad = (result.findings ?? []).some(
      (/** @type {any} */ f) =>
        f.severity === "error" ||
        (input.strict === true && f.severity === "warn"),
    );
    if (bad) return DOCTOR_FAILED;
  }
  return 0;
}
