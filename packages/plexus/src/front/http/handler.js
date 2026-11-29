// The HTTP front end (spec/api/http.md sections 1 to 3 and 7): a request
// listener over `invoke`. The server process (SV-1) owns the lock, the port
// and the listener; it passes this function to `http.createServer`.

import { failure, INTERNAL_MESSAGE } from "../../core/registry/index.js";
import { ArgsError, bodyArgs, queryArgs } from "./args.js";
import { readStatic, staticFile } from "./static.js";

/**
 * @typedef {import("node:http").IncomingMessage} IncomingMessage
 * @typedef {import("node:http").ServerResponse} ServerResponse
 * @typedef {import("../../core/registry/errors.js").ErrorCode} ErrorCode
 * @typedef {import("../../core/registry/credentials.js").Client} Client
 * @typedef {import("../../core/registry/credentials.js").CredentialSource} CredentialSource
 * @typedef {import("../../core/registry/load.js").LoadedRegistry} LoadedRegistry
 *
 * @typedef {object} HealthInfo The short `/health` fields that do not change
 *   while the server runs (section 7).
 * @property {string} version
 * @property {number} api
 * @property {number} pid
 * @property {string} started
 *
 * @typedef {object} HttpOptions
 * @property {(name: string, input: unknown, request: import("../../core/registry/invoke.js").Request) => Promise<any>} invoke
 * @property {LoadedRegistry} registry
 * @property {CredentialSource} credentials For the long `/health` form.
 * @property {() => string} ids ULID generator for request ids.
 * @property {() => number} rev The current global revision.
 * @property {number} [port] The port Host and Origin must name; the
 *   socket's local port otherwise.
 * @property {string} [staticDir] Folder with `index.html` and `assets/`.
 * @property {HealthInfo} health
 * @property {() => Promise<Record<string, unknown> & { problems: string[] }>} [healthDetails]
 *   The fields `/health` adds for a valid credential.
 * @property {() => boolean} [stopping] True during shutdown (HL4).
 * @property {(message: string, error: unknown) => void} [log]
 * @property {import("./sse/index.js").EventStream} [events] Serves
 *   `GET /api/events` (section 4).
 */

/** `X-Plexus-Client` values (section 2, H3). */
const CLIENTS = new Set(["dashboard", "tray", "cli", "mcp", "other"]);

/** Retry time of a `503` from a plugin timeout (section 3.2). */
const TIMEOUT_RETRY_AFTER = "30";

const COOKIE_NAME = "plexus_session";

const NOT_FOUND_PAGE =
  "<!doctype html>\n<title>Not found</title>\n<p>Not found.</p>\n";

/**
 * The `plexus_session` cookie value, if any.
 * @param {string | undefined} header
 */
function sessionCookie(header) {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    if (part.slice(0, at).trim() === COOKIE_NAME) {
      const value = part.slice(at + 1).trim();
      return value === "" ? undefined : value;
    }
  }
  return undefined;
}

/**
 * The bearer token, if `Authorization` holds one.
 * @param {string | undefined} header
 */
function bearerToken(header) {
  if (!header) return undefined;
  const m = /^Bearer[ ]+(\S+)\s*$/i.exec(header);
  return m ? m[1] : undefined;
}

/**
 * Creates the request listener.
 * @param {HttpOptions} options
 * @returns {(req: IncomingMessage, res: ServerResponse) => void}
 */
export function createHttpHandler(options) {
  const { invoke, registry, credentials, ids, rev } = options;
  const defs = /** @type {Record<string, any>} */ (registry.registry.$defs);
  const log =
    options.log ??
    ((message) => {
      process.stderr.write(`${message}\n`);
    });

  /**
   * @param {ServerResponse} res
   * @param {number} status
   * @param {string} requestId
   * @param {string} type
   * @param {string | Buffer} body
   * @param {Record<string, string>} [extra]
   */
  function send(res, status, requestId, type, body, extra = {}) {
    res.writeHead(status, {
      "Content-Type": type,
      "Cache-Control": "no-store",
      "X-Plexus-Request-Id": requestId,
      ...extra,
    });
    res.end(body);
  }

  /**
   * @param {ServerResponse} res
   * @param {number} status
   * @param {string} requestId
   * @param {unknown} value
   * @param {Record<string, string>} [extra]
   */
  function sendJson(res, status, requestId, value, extra = {}) {
    send(
      res,
      status,
      requestId,
      "application/json; charset=utf-8",
      JSON.stringify(value),
      extra,
    );
  }

  /**
   * Sends an `invoke` result: the envelope, its status and headers.
   * @param {ServerResponse} res
   * @param {string} requestId
   * @param {any} outcome
   */
  function sendOutcome(res, requestId, outcome) {
    if (outcome?.ok === true) {
      sendJson(
        res,
        200,
        requestId,
        { ok: true, result: outcome.result, rev: outcome.rev },
        { "X-Plexus-Rev": String(outcome.rev) },
      );
      return;
    }
    const status = typeof outcome?.status === "number" ? outcome.status : 500;
    /** @type {Record<string, string>} */
    const extra = { "X-Plexus-Rev": String(rev()) };
    if (status === 503 && outcome.error?.details?.plugin_code === "timeout") {
      extra["Retry-After"] = TIMEOUT_RETRY_AFTER;
    }
    sendJson(res, status, requestId, outcome, extra);
  }

  /**
   * Sends a failure the front end finds before `invoke`.
   * @param {ServerResponse} res
   * @param {string} requestId
   * @param {string} command
   * @param {ErrorCode} code
   * @param {string} message
   * @param {number} [status] Overrides the code's status (413, 415).
   */
  function fail(res, requestId, command, code, message, status) {
    const env = failure({ code, message, command, request_id: requestId });
    sendJson(
      res,
      status ?? /** @type {number} */ (env.status),
      requestId,
      env,
      {
        "X-Plexus-Rev": String(rev()),
      },
    );
  }

  /**
   * @param {IncomingMessage} req
   * @param {ServerResponse} res
   * @param {string} requestId
   */
  async function health(req, res, requestId) {
    if (options.stopping?.()) {
      sendJson(res, 503, requestId, { ok: false, status: "stopping" });
      return;
    }
    const token = bearerToken(req.headers.authorization);
    const presented =
      token !== undefined
        ? { token }
        : { cookie: sessionCookie(req.headers.cookie) };
    const identity =
      presented.token !== undefined || presented.cookie !== undefined
        ? await credentials.authenticate(presented)
        : null;
    const current = rev();
    if (!identity || !options.healthDetails) {
      sendJson(
        res,
        200,
        requestId,
        { ok: true, status: "ok", ...pickHealth(options.health), rev: current },
        { "X-Plexus-Rev": String(current) },
      );
      return;
    }
    const details = await options.healthDetails();
    const status = details.problems.length > 0 ? "degraded" : "ok";
    sendJson(
      res,
      200,
      requestId,
      {
        ok: true,
        status,
        ...pickHealth(options.health),
        rev: current,
        migrations: details.migrations,
        plugins: details.plugins,
        schedules: details.schedules,
        deliveries: details.deliveries,
        backup: details.backup,
        storage: details.storage,
        problems: details.problems,
      },
      { "X-Plexus-Rev": String(current) },
    );
  }

  /**
   * `GET /api/events`: H5, then the stream (section 4).
   * @param {IncomingMessage} req
   * @param {ServerResponse} res
   * @param {string} requestId
   * @param {import("./sse/index.js").EventStream} stream
   */
  async function events(req, res, requestId, stream) {
    const token = bearerToken(req.headers.authorization);
    const presented =
      token !== undefined
        ? { token }
        : { cookie: sessionCookie(req.headers.cookie) };
    const identity =
      presented.token !== undefined || presented.cookie !== undefined
        ? await credentials.authenticate(presented)
        : null;
    if (!identity) {
      fail(
        res,
        requestId,
        "",
        "forbidden",
        "No valid credential was presented.",
        401,
      );
      return;
    }
    if (stream.full()) {
      fail(res, requestId, "", "unavailable", "Too many open event streams.");
      return;
    }
    stream.open(req, res, presented, requestId);
  }

  /**
   * @param {IncomingMessage} req
   * @param {ServerResponse} res
   * @param {string} requestId
   * @param {"q" | "cmd"} kind
   * @param {string} name
   * @param {string} query
   */
  async function command(req, res, requestId, kind, name, query) {
    const method = req.method;
    if (method !== "POST" && !(kind === "q" && method === "GET")) {
      fail(
        res,
        requestId,
        name,
        "not_found",
        `There is no ${method} ${kind === "q" ? "/api/q" : "/api/cmd"} route.`,
      );
      return;
    }
    const entry = registry.get(name);
    if (kind === "q" && entry && entry.effect !== "read") {
      fail(res, requestId, name, "not_found", `${name} is not a read command.`);
      return;
    }
    let input;
    try {
      input =
        method === "GET"
          ? queryArgs(new URLSearchParams(query), entry?.args, defs)
          : await bodyArgs(req);
    } catch (err) {
      if (err instanceof ArgsError) {
        fail(res, requestId, name, "usage", err.message, err.status);
        return;
      }
      throw err;
    }
    const token = bearerToken(req.headers.authorization);
    /** @type {import("../../core/registry/invoke.js").Request} */
    const request = {
      transport: "http",
      client: /** @type {Client} */ (req.headers["x-plexus-client"]),
      request_id: requestId,
    };
    if (token !== undefined) request.token = token;
    else {
      const cookie = sessionCookie(req.headers.cookie);
      if (cookie !== undefined) request.cookie = cookie;
    }
    sendOutcome(res, requestId, await invoke(name, input, request));
  }

  /**
   * @param {IncomingMessage} req
   * @param {ServerResponse} res
   * @param {string} requestId
   */
  async function handle(req, res, requestId) {
    const port = options.port ?? req.socket.localPort;
    const url = req.url ?? "/";
    const q = url.indexOf("?");
    const pathname = q < 0 ? url : url.slice(0, q);
    const query = q < 0 ? "" : url.slice(q + 1);
    const api = pathname === "/api" || pathname.startsWith("/api/");
    const m = /^\/api\/(q|cmd)\/([^/]+)$/.exec(pathname);
    const name = m ? m[2] : "";

    // H1.
    const host = req.headers.host;
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
      fail(res, requestId, name, "forbidden", "bad Host");
      return;
    }
    // H2.
    const origin = req.headers.origin;
    if (
      origin !== undefined &&
      origin !== `http://127.0.0.1:${port}` &&
      origin !== `http://localhost:${port}`
    ) {
      fail(res, requestId, name, "forbidden", "bad Origin");
      return;
    }
    if (m) {
      // H3.
      const client = req.headers["x-plexus-client"];
      if (typeof client !== "string" || !CLIENTS.has(client)) {
        fail(res, requestId, name, "forbidden", "missing client header");
        return;
      }
    }
    // H4: the cookie is the credential when no bearer token is presented.
    if (
      req.method !== "GET" &&
      origin === undefined &&
      bearerToken(req.headers.authorization) === undefined &&
      sessionCookie(req.headers.cookie) !== undefined
    ) {
      fail(
        res,
        requestId,
        name,
        "forbidden",
        "A request signed in by cookie must carry an Origin header.",
      );
      return;
    }

    if (m) {
      await command(
        req,
        res,
        requestId,
        /** @type {"q" | "cmd"} */ (m[1]),
        name,
        query,
      );
      return;
    }
    if (req.method === "GET" && pathname === "/api/events" && options.events) {
      await events(req, res, requestId, options.events);
      return;
    }
    if (api) {
      fail(res, requestId, "", "not_found", `There is no route ${pathname}.`);
      return;
    }
    if (req.method === "GET" && pathname === "/health") {
      await health(req, res, requestId);
      return;
    }
    if (req.method === "GET" && options.staticDir) {
      const file = staticFile(options.staticDir, pathname);
      const found = file ? await readStatic(file) : null;
      if (found) {
        send(res, 200, requestId, found.type, found.body);
        return;
      }
    }
    send(res, 404, requestId, "text/html; charset=utf-8", NOT_FOUND_PAGE);
  }

  return function listener(req, res) {
    const requestId = ids();
    handle(req, res, requestId).catch((err) => {
      log(`HTTP request ${requestId} failed: ${String(err)}`, err);
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const env = failure({
        code: "internal",
        message: INTERNAL_MESSAGE,
        command: "",
        request_id: requestId,
      });
      try {
        sendJson(res, 500, requestId, env);
      } catch {
        res.destroy();
      }
    });
  };
}

/** @param {HealthInfo} info */
function pickHealth(info) {
  return {
    version: info.version,
    api: info.api,
    pid: info.pid,
    started: info.started,
  };
}
