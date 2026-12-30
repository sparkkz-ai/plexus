import { spawn } from "node:child_process";
import { resolveCommand } from "./command.js";
import {
  createExecReplayManager,
  createHttpReplayManager,
  pathsFromParams,
  recordExecCall,
  recordHttpInteraction,
  redactSecrets,
  redactString,
} from "./replay.js";

/**
 * Reports a replayed call to the contract kit, which installs this private
 * hook in plugins it runs; nothing happens outside the kit.
 * @param {Record<string, unknown>} event
 */
function reportToKit(event) {
  const monitor = /** @type {any} */ (globalThis)[
    Symbol.for("plexus.testkit.monitor")
  ];
  if (typeof monitor === "function") monitor(event);
}

/** Per-call context builders, keyed by the context `createContext` returns. */
const forCall = new WeakMap();

/**
 * The context for one method call: the same `log`, with `http` and `exec`
 * that also know the folders the call's params name (`data_dir`,
 * `config_dir`, `cache_dir`, `placement.path`) for fixture path placeholders.
 * @param {any} ctx a context from `createContext`
 * @param {any} params
 */
export function contextForCall(ctx, params) {
  const build = forCall.get(ctx);
  return build ? build(params) : ctx;
}

/**
 * Creates the execution context (`ctx = { log, http, exec }`) passed to plugin methods.
 *
 * @param {any} [initParams]
 * @param {{ stderr?: import("node:stream").Writable }} [options]
 */
export function createContext(initParams = {}, options = {}) {
  const stderr = options.stderr ?? process.stderr;
  // One object with the caller's, so that a secret a command prints is hidden
  // in the plugin's error replies too.
  if (initParams && !initParams.secrets) initParams.secrets = {};
  const secrets = initParams?.secrets ?? {};
  const testConfig = initParams?.test ?? {};
  const replayDir = testConfig.replay_dir;
  const recordDir = testConfig.record_dir;
  const initPaths = pathsFromParams(initParams);

  // Set up replay managers if replay_dir is provided
  const httpReplay = replayDir
    ? createHttpReplayManager(replayDir, secrets)
    : null;
  const execReplay = replayDir
    ? createExecReplayManager(replayDir, secrets)
    : null;

  /**
   * Helper to write formatted JSON log lines to stderr with secret redaction.
   *
   * @param {string} level
   * @param {any} msg
   * @param {Record<string, unknown>} [fields]
   */
  function writeLog(level, msg, fields = {}) {
    const rawMsg = typeof msg === "string" ? msg : String(msg ?? "");
    const payload = {
      level,
      msg: redactString(rawMsg, secrets),
      ...redactSecrets(fields, secrets),
    };
    stderr.write(`${JSON.stringify(payload)}\n`);
  }

  const log = {
    info: (msg, fields = {}) => writeLog("info", msg, fields),
    warn: (msg, fields = {}) => writeLog("warn", msg, fields),
    error: (msg, fields = {}) => writeLog("error", msg, fields),
  };

  /**
   * HTTP client conforming to fetch, with replay and record support.
   *
   * @param {string | URL} url
   * @param {any} [fetchOptions]
   */
  async function http(url, fetchOptions = {}) {
    return httpIn(initPaths, url, fetchOptions);
  }

  /**
   * @param {import("./replay.js").RunPaths} paths
   * @param {string | URL} url
   * @param {any} [fetchOptions]
   */
  async function httpIn(paths, url, fetchOptions = {}) {
    const method = (fetchOptions.method || "GET").toUpperCase();
    const urlStr = url.toString();

    // 1. Replay mode
    if (httpReplay) {
      const matched = httpReplay.match(
        method,
        urlStr,
        fetchOptions.body,
        paths,
      );
      reportToKit({
        type: "http",
        method,
        url: urlStr,
        body: fetchOptions.body,
        status: matched ? (matched.response?.status ?? 200) : undefined,
        replayed: Boolean(matched),
      });
      if (!matched) {
        throw new Error(`Unmatched HTTP fixture: ${method} ${urlStr}`);
      }

      const delayMs = matched.delay_ms;
      if (typeof delayMs === "number" && delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs));
      }

      const status = matched.response?.status ?? 200;
      const headers = new Headers(matched.response?.headers ?? {});
      const rawBody = matched.response?.body;

      return {
        status,
        ok: status >= 200 && status < 300,
        headers,
        async json() {
          if (typeof rawBody === "string") {
            return JSON.parse(rawBody);
          }
          return structuredClone(rawBody);
        },
        async text() {
          if (typeof rawBody === "string") {
            return rawBody;
          }
          return JSON.stringify(rawBody);
        },
      };
    }

    // 2. Live / Record mode
    const res = await fetch(url, fetchOptions);

    if (recordDir) {
      // Clone response to inspect body and headers for recording
      let responseBody;
      try {
        const cloned = res.clone();
        const text = await cloned.text();
        try {
          responseBody = JSON.parse(text);
        } catch {
          responseBody = text;
        }
      } catch {
        responseBody = "";
      }

      let reqHeaders = {};
      if (fetchOptions.headers) {
        if (typeof fetchOptions.headers.forEach === "function") {
          fetchOptions.headers.forEach((v, k) => {
            reqHeaders[k] = v;
          });
        } else if (typeof fetchOptions.headers === "object") {
          reqHeaders = { ...fetchOptions.headers };
        }
      }

      const resHeaders = {};
      res.headers.forEach((v, k) => {
        resHeaders[k] = v;
      });

      let reqBody = fetchOptions.body;
      if (typeof reqBody === "string") {
        try {
          reqBody = JSON.parse(reqBody);
        } catch {
          // keep as string
        }
      }

      await recordHttpInteraction(
        recordDir,
        {
          request: {
            method,
            url: urlStr,
            headers: reqHeaders,
            body: reqBody,
          },
          response: {
            status: res.status,
            headers: resHeaders,
            body: responseBody,
          },
        },
        secrets,
        paths,
      );
    }

    return res;
  }

  /**
   * Spawns a command without a shell, resolving { exit, stdout, stderr }.
   * `secretOutput` names the secret the command prints: logs, error replies and
   * recordings then show `[secret:<name>]` in its place. `timeoutMs` stops the
   * command after that long; the result then has `timedOut: true`.
   *
   * @param {string[]} argv
   * @param {any} [execOptions]
   * @returns {Promise<{ exit: number, stdout: string, stderr: string, timedOut?: boolean }>}
   */
  async function exec(argv, execOptions = {}) {
    return execIn(initPaths, argv, execOptions);
  }

  /** @param {unknown} name @param {string} output */
  function hide(name, output) {
    if (typeof name === "string" && output.trim() !== "") {
      secrets[name] = output.trim();
    }
  }

  /**
   * @param {import("./replay.js").RunPaths} paths
   * @param {string[]} argv
   * @param {any} [execOptions]
   * @returns {Promise<{ exit: number, stdout: string, stderr: string, timedOut?: boolean }>}
   */
  async function execIn(paths, argv, execOptions = {}) {
    if (!Array.isArray(argv) || argv.length < 1) {
      throw new TypeError("argv must be an array with at least 1 element");
    }

    // 1. Replay mode
    if (execReplay) {
      const matched = execReplay.match(argv, paths);
      reportToKit({
        type: "exec",
        argv: [...argv],
        env: { ...process.env, ...execOptions.env },
        cwd: execOptions.cwd,
        replayed: Boolean(matched),
      });
      if (!matched) {
        throw new Error(`Unmatched exec fixture: ${argv.join(" ")}`);
      }
      hide(execOptions.secretOutput, matched.stdout ?? "");
      return {
        exit: matched.exit ?? 0,
        stdout: matched.stdout ?? "",
        stderr: matched.stderr ?? "",
      };
    }

    // 2. Live / Record mode
    const env = execOptions.env
      ? { ...process.env, ...execOptions.env }
      : process.env;
    const { command, args, windowsVerbatimArguments } = resolveCommand(
      argv,
      env,
    );
    const child = spawn(command, args, {
      cwd: execOptions.cwd,
      env,
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments,
      timeout: execOptions.timeoutMs,
    });

    // EPIPE when the command is missing or exits before reading stdin.
    child.stdin.on("error", () => {});
    if (execOptions.stdin !== undefined && execOptions.stdin !== null) {
      child.stdin.write(execOptions.stdin);
    }
    child.stdin.end();

    let stdout = "";
    let stderrOut = "";

    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderrOut += chunk;
    });

    let timedOut = false;
    const exitCode = await new Promise((resolve) => {
      child.on("close", (code) => {
        timedOut = child.killed;
        resolve(code ?? 1);
      });
      child.on("error", (err) => {
        stderrOut += `\n${err.message}`;
        resolve(1);
      });
    });

    const result = {
      exit: exitCode,
      stdout,
      stderr: stderrOut,
      ...(timedOut ? { timedOut } : {}),
    };
    hide(execOptions.secretOutput, stdout);

    if (recordDir) {
      await recordExecCall(
        recordDir,
        {
          argv,
          exit: result.exit,
          stdout: result.stdout,
          stderr: result.stderr,
        },
        secrets,
        paths,
      );
    }

    return result;
  }

  const ctx = { log, http, exec };
  forCall.set(ctx, (/** @type {any} */ params) => {
    const paths = { ...initPaths, ...pathsFromParams(params) };
    return {
      log,
      http: (/** @type {string | URL} */ url, /** @type {any} */ o) =>
        httpIn(paths, url, o),
      exec: (/** @type {string[]} */ argv, /** @type {any} */ o) =>
        execIn(paths, argv, o),
    };
  });
  return ctx;
}
