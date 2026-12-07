// How the CLI finds the server and sends one request (http.md sections 1,
// 3 and 6.3).

import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";

/** "Not running" (http.md 6.3). */
export const NOT_RUNNING =
  "Plexus server is not running. Start it with: plexus start";

/**
 * No reply within this long ends a command call. It is longer than
 * `sessions.start_timeout` (10 minutes), the longest a command waits on a host.
 */
export const COMMAND_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * Message for a command whose request failed after the server was found
 * (http.md 6.3). The command may have run.
 * @param {any} err The error `httpJson` rejected with.
 */
export function lostMessage(err) {
  if (err?.code === "ECONNREFUSED") return NOT_RUNNING;
  if (err?.code === "ETIMEDOUT") {
    return `The Plexus server did not reply within ${COMMAND_TIMEOUT_MS / 60000} minutes. The command may still have run: check its effect (for example plexus session list) before repeating it.`;
  }
  return "The connection to the Plexus server was lost before it replied. The command may have run: check its effect (for example plexus session list) before repeating it.";
}

/**
 * Uses its own agent: the global agent's 5 second socket timeout would end a
 * slow command such as `session.start`, and its kept-alive sockets can be
 * reset by the server between calls.
 * @param {number} port
 * @param {string} method
 * @param {string} pathname
 * @param {{ headers?: Record<string, string>, body?: string, timeout?: number }} [opts]
 * @returns {Promise<{ status: number, json: any }>}
 */
export function httpJson(port, method, pathname, opts = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path: pathname,
        headers: opts.headers,
        timeout: opts.timeout,
        agent: false,
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          raw += c;
        });
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode ?? 0, json: JSON.parse(raw) });
          } catch (err) {
            reject(err);
          }
        });
        res.on("error", reject);
      },
    );
    req.on("timeout", () =>
      req.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })),
    );
    req.on("error", reject);
    req.end(opts.body);
  });
}

/**
 * Reads `.plexus/server.json` and checks `/health` (6.3 steps 2 and 3).
 * @param {string} data The data folder.
 * @returns {Promise<{ port: number, health: Record<string, any> } | null>}
 *   Null when the server is not running.
 */
export async function findServer(data) {
  let info;
  try {
    info = JSON.parse(
      await fs.readFile(path.join(data, ".plexus", "server.json"), "utf8"),
    );
  } catch {
    return null;
  }
  if (!Number.isInteger(info?.port)) return null;
  try {
    const { json } = await httpJson(info.port, "GET", "/health", {
      timeout: 2000,
    });
    if (json?.pid !== info.pid) return null;
    return { port: info.port, health: json };
  } catch {
    return null;
  }
}

/**
 * Sends one command as `POST /api/cmd/<name>`.
 * @param {number} port
 * @param {string} name
 * @param {Record<string, unknown>} input
 * @param {string | undefined} token
 */
export function callCommand(port, name, input, token) {
  /** @type {Record<string, string>} */
  const headers = {
    "content-type": "application/json",
    "x-plexus-client": "cli",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  return httpJson(port, "POST", `/api/cmd/${name}`, {
    headers,
    body: JSON.stringify(input),
    timeout: COMMAND_TIMEOUT_MS,
  });
}
