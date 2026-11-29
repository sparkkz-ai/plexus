import util from "node:util";
import { contextForCall, createContext } from "./context.js";
import {
  buildFailResponse,
  buildFailResult,
  buildOkResponse,
  buildRpcErrorResponse,
  createLineReader,
  encodeMessage,
  PLUGIN_RETURNED_CODES,
  RPC_ERRORS,
} from "./protocol/index.js";
import { redactString } from "./replay.js";

/**
 * Serves a plugin implementation over line-delimited JSON-RPC 2.0.
 *
 * @param {any} impl
 * @param {{
 *   stdin?: import("node:stream").Readable,
 *   stdout?: import("node:stream").Writable,
 *   stderr?: import("node:stream").Writable,
 *   exitOnShutdown?: boolean,
 *   guardConsole?: boolean,
 * }} [options]
 */
export function serve(impl, options = {}) {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const exitOnShutdown = options.exitOnShutdown ?? !options.stdin;
  const guardConsole = options.guardConsole ?? true;

  let initialized = false;
  let shuttingDown = false;
  let initParams = null;
  let ctx = createContext({}, { stderr });

  // 1. Stdout Guard: redirect console.* to stderr so stdout is 100% protocol
  const originalConsole = {
    log: console.log,
    info: console.info,
    debug: console.debug,
    warn: console.warn,
    error: console.error,
  };

  if (guardConsole) {
    console.log = (...args) => {
      stderr.write(`${util.format(...args)}\n`);
    };
    console.info = (...args) => {
      stderr.write(`${util.format(...args)}\n`);
    };
    console.debug = (...args) => {
      stderr.write(`${util.format(...args)}\n`);
    };
    console.warn = (...args) => {
      stderr.write(`${util.format(...args)}\n`);
    };
    console.error = (...args) => {
      stderr.write(`${util.format(...args)}\n`);
    };
  }

  function restoreConsole() {
    if (guardConsole) {
      console.log = originalConsole.log;
      console.info = originalConsole.info;
      console.debug = originalConsole.debug;
      console.warn = originalConsole.warn;
      console.error = originalConsole.error;
    }
  }

  /**
   * Writes a protocol message envelope to stdout.
   *
   * @param {any} envelope
   */
  function sendLine(envelope) {
    stdout.write(encodeMessage(envelope));
  }

  /**
   * Dispatches a validated JSON-RPC request to the corresponding method handler.
   *
   * @param {number} id
   * @param {string} method
   * @param {Record<string, unknown>} params
   */
  async function dispatchRequest(id, method, params) {
    // If shutting down, refuse all further requests per spec 4.4
    if (shuttingDown) {
      sendLine(
        buildFailResponse(
          id,
          buildFailResult("unavailable", "Plugin is shutting down"),
        ),
      );
      return;
    }

    // Built-in common method: ping (must answer immediately even if other calls in flight)
    if (method === "ping") {
      sendLine(buildOkResponse(id, { ok: true }));
      return;
    }

    // Built-in common method: describe (may be called before init; zero http/exec calls)
    if (method === "describe") {
      const describeData = impl?.describe ?? {};
      const result = {
        ok: true,
        protocol: 1,
        ...describeData,
      };
      sendLine(buildOkResponse(id, result));
      return;
    }

    // Built-in common method: shutdown
    if (method === "shutdown") {
      shuttingDown = true;
      try {
        if (typeof impl?.shutdown === "function") {
          await impl.shutdown(params, ctx);
        }
      } catch {
        // Shutdown still acknowledges
      }
      sendLine(buildOkResponse(id, { ok: true }));
      return;
    }

    // Built-in common method: init
    if (method === "init") {
      initParams = params;
      ctx = createContext(/** @type {any} */ (params), { stderr });
      try {
        let res = { ok: true };
        if (typeof impl?.init === "function") {
          res = await impl.init(params, ctx);
        }

        // Normalize init return value
        if (res === undefined || res === null) {
          res = { ok: true };
        } else if (typeof res === "object" && !Array.isArray(res)) {
          if (res.ok === undefined) {
            res = { ok: true, ...res };
          }
        }

        if (res.ok === true) {
          initialized = true;
          sendLine(buildOkResponse(id, res));
        } else {
          const code = PLUGIN_RETURNED_CODES.includes(res.code)
            ? res.code
            : "internal";
          const reason =
            typeof res.reason === "string" && res.reason.length > 0
              ? res.reason.slice(0, 2000)
              : "Initialization failed";
          sendLine(buildFailResponse(id, buildFailResult(code, reason)));
        }
      } catch (err) {
        const secrets = /** @type {Record<string, unknown> | undefined} */ (
          params?.secrets
        );
        const rawMsg = err instanceof Error ? err.message : String(err);
        const redacted = redactString(rawMsg, secrets).slice(0, 2000);
        sendLine(
          buildFailResponse(
            id,
            buildFailResult("internal", redacted || "Initialization failed"),
          ),
        );
      }
      return;
    }

    // All other methods require plugin to be initialized
    if (!initialized) {
      sendLine(
        buildFailResponse(
          id,
          buildFailResult("unavailable", "Plugin not initialized"),
        ),
      );
      return;
    }

    // Dotted routing (e.g. "refs.parse" -> impl.refs?.parse)
    const parts = method.split(".");
    let target = impl;
    let receiver = impl;
    let found = true;

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      // Guard against prototype pollution
      if (
        part === "__proto__" ||
        part === "constructor" ||
        part === "prototype"
      ) {
        found = false;
        break;
      }
      if (
        !target ||
        typeof target !== "object" ||
        !Object.hasOwn(target, part)
      ) {
        found = false;
        break;
      }
      if (i === parts.length - 1) {
        receiver = target;
        target = target[part];
      } else {
        target = target[part];
      }
    }

    if (!found || typeof target !== "function") {
      sendLine(
        buildFailResponse(
          id,
          buildFailResult("unsupported", `Unsupported method: ${method}`),
        ),
      );
      return;
    }

    // Execute method handler
    try {
      let result = await target.call(
        receiver,
        params,
        contextForCall(ctx, params),
      );

      // Normalize returned value
      if (result === undefined || result === null) {
        result = { ok: true };
      } else if (typeof result === "object" && !Array.isArray(result)) {
        if (result.ok === undefined) {
          result = { ok: true, ...result };
        }
      } else {
        result = { ok: true, value: result };
      }

      if (result.ok === true) {
        sendLine(buildOkResponse(id, result));
      } else {
        const code = PLUGIN_RETURNED_CODES.includes(result.code)
          ? result.code
          : "internal";
        const reason =
          typeof result.reason === "string" && result.reason.length > 0
            ? result.reason.slice(0, 2000)
            : "Unknown error";
        /** @type {Record<string, unknown>} */
        const extra = {};
        if (result.field !== undefined) extra.field = result.field;
        if (result.retry_after_s !== undefined) {
          extra.retry_after_s = result.retry_after_s;
        }
        sendLine(buildFailResponse(id, buildFailResult(code, reason, extra)));
      }
    } catch (err) {
      const secrets = initParams?.secrets ?? {};
      const rawMsg = err instanceof Error ? err.message : String(err);
      const redacted = redactString(rawMsg, secrets).slice(0, 2000);
      sendLine(
        buildFailResponse(
          id,
          buildFailResult("internal", redacted || "Internal error"),
        ),
      );
    }
  }

  // Handle incoming line messages
  const reader = createLineReader({
    onMessage(msg) {
      if (
        msg === null ||
        typeof msg !== "object" ||
        Array.isArray(msg) ||
        /** @type {any} */ (msg).jsonrpc !== "2.0"
      ) {
        const id =
          typeof (/** @type {any} */ (msg)?.id) === "number"
            ? /** @type {any} */ (msg).id
            : null;
        sendLine(
          buildRpcErrorResponse(id, {
            code: RPC_ERRORS.INVALID_REQUEST,
            message: "Invalid request: jsonrpc must be '2.0'",
          }),
        );
        return;
      }

      const rawId = /** @type {any} */ (msg).id;
      if (!Number.isInteger(rawId) || /** @type {number} */ (rawId) < 1) {
        sendLine(
          buildRpcErrorResponse(null, {
            code: RPC_ERRORS.INVALID_REQUEST,
            message: "Invalid request: id must be a positive integer",
          }),
        );
        return;
      }
      const id = /** @type {number} */ (rawId);

      const rawMethod = /** @type {any} */ (msg).method;
      if (typeof rawMethod !== "string") {
        sendLine(
          buildRpcErrorResponse(id, {
            code: RPC_ERRORS.INVALID_REQUEST,
            message: "Invalid request: method must be a string",
          }),
        );
        return;
      }

      const rawParams = /** @type {any} */ (msg).params;
      if (
        rawParams !== undefined &&
        (typeof rawParams !== "object" ||
          rawParams === null ||
          Array.isArray(rawParams))
      ) {
        sendLine(
          buildRpcErrorResponse(id, {
            code: RPC_ERRORS.INVALID_PARAMS,
            message: "Invalid params: params must be a plain object",
          }),
        );
        return;
      }

      const params =
        rawParams && typeof rawParams === "object"
          ? /** @type {Record<string, unknown>} */ (rawParams)
          : {};

      // Dispatch asynchronously so incoming lines continue being read concurrently
      dispatchRequest(id, rawMethod, params).catch((err) => {
        sendLine(
          buildFailResponse(
            id,
            buildFailResult("internal", err?.message || "Internal error"),
          ),
        );
      });
    },
    onProtocolViolation(err) {
      sendLine(
        buildRpcErrorResponse(null, {
          code: RPC_ERRORS.PARSE_ERROR,
          message: err.message || "Parse error",
        }),
      );
    },
  });

  const onData = (chunk) => reader.feed(chunk);
  stdin.on("data", onData);

  function handleStdinEnd() {
    restoreConsole();
    if (exitOnShutdown) {
      process.exit(0);
    }
  }

  stdin.on("end", handleStdinEnd);

  return {
    async close() {
      restoreConsole();
      stdin.removeListener("data", onData);
      stdin.removeListener("end", handleStdinEnd);
    },
  };
}
