// A small HTTP client for the Plexus server (http.md section 6.3). RG-2's CLI
// client was not merged when this was written; the CLI may share it later.

import fs from "node:fs/promises";
import path from "node:path";

export const NOT_RUNNING =
  "Plexus server is not running. Start it with: plexus start";

const HEALTH_TIMEOUT_MS = 2000;

/**
 * @typedef {object} ApiError
 * @property {string} code
 * @property {string} message
 * @property {Record<string, unknown>} [details]
 *
 * @typedef {object} Outcome
 * @property {boolean} ok
 * @property {unknown} [result] The command's result, when `ok`.
 * @property {ApiError} [error] The error object, when not `ok`.
 * @property {number} [status] The HTTP status of a command error.
 */

/**
 * @param {string} code
 * @param {string} message
 * @returns {Outcome}
 */
export function failed(code, message) {
  return { ok: false, error: { code, message } };
}

/**
 * Finds the running server: `server.json`, then `/health` with the same pid
 * and the client's `api`.
 * @param {string} dataDir
 * @param {number} api
 * @returns {Promise<{ ok: boolean, base?: string, error?: ApiError }>}
 */
export async function findServer(dataDir, api) {
  /** @type {any} */
  let info;
  try {
    info = JSON.parse(
      await fs.readFile(path.join(dataDir, ".plexus", "server.json"), "utf8"),
    );
  } catch {
    return failed("unavailable", NOT_RUNNING);
  }
  const base = `http://127.0.0.1:${info.port}`;
  /** @type {any} */
  let health;
  try {
    const res = await fetch(`${base}/health`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    health = await res.json();
  } catch {
    return failed("unavailable", NOT_RUNNING);
  }
  if (health?.pid !== info.pid) {
    return failed("unavailable", NOT_RUNNING);
  }
  if (health.api !== api) {
    return failed(
      "unavailable",
      `Plexus server API ${health.api} differs from client API ${api}; restart the server (plexus restart)`,
    );
  }
  return { ok: true, base };
}

/**
 * Runs one command: `POST /api/q/<name>` for a read, else `/api/cmd/<name>`.
 * @param {object} req
 * @param {string} req.base
 * @param {string} req.name
 * @param {boolean} req.read
 * @param {unknown} req.args
 * @param {string | undefined} req.token
 * @param {string} req.client
 * @returns {Promise<Outcome>}
 */
export async function callServer({ base, name, read, args, token, client }) {
  /** @type {Record<string, string>} */
  const headers = {
    "Content-Type": "application/json",
    "X-Plexus-Client": client,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  /** @type {Response} */
  let res;
  try {
    res = await fetch(`${base}/api/${read ? "q" : "cmd"}/${name}`, {
      method: "POST",
      headers,
      body: JSON.stringify(args),
    });
  } catch (err) {
    if (/** @type {any} */ (err)?.cause?.code === "ECONNREFUSED") {
      return failed("unavailable", NOT_RUNNING);
    }
    return failed(
      "unavailable",
      "The connection to the Plexus server was lost or timed out before it replied. The command may have run: check its effect (for example plexus session list) before repeating it.",
    );
  }
  /** @type {any} */
  let body;
  try {
    body = await res.json();
  } catch {
    return failed(
      "internal",
      `The server sent a response that is not JSON (HTTP ${res.status}).`,
    );
  }
  if (body?.ok === true) return { ok: true, result: body.result };
  if (body?.error && typeof body.error.code === "string") {
    return { ok: false, error: body.error, status: res.status };
  }
  return failed(
    "internal",
    `The server sent an unexpected response (HTTP ${res.status}).`,
  );
}
