// Test harness for the CLI front end: temporary folders, a fake Plexus
// server on 127.0.0.1 port 0, and a runner that captures output.

import fs from "node:fs/promises";
import path from "node:path";
import { runCli } from "../../../src/front/cli/index.js";
import {
  createClock,
  createIdGenerator,
  createTempFolders,
  startTestServer,
} from "../../helpers/index.js";

export const VERSION = "1.0.0";
export const FILE_TOKEN = `pxa_${"F".repeat(43)}`;
export const SERVER_PID = 48211;

const STATUS = {
  usage: 400,
  not_found: 404,
  conflict: 409,
  invalid: 422,
  forbidden: 403,
  unsupported: 501,
  unavailable: 503,
  internal: 500,
};

/**
 * An error envelope as the server sends it.
 * @param {string} code
 * @param {string} message
 * @param {Record<string, unknown>} [details]
 * @param {number} [status]
 */
export function errorReply(code, message, details = {}, status) {
  return {
    status: status ?? STATUS[/** @type {keyof typeof STATUS} */ (code)],
    body: {
      ok: false,
      error: {
        code,
        message,
        details,
        command: "x",
        request_id: "01JQ9D2B7C8E0F1G2H3J4K5M6N",
      },
    },
  };
}

/** @param {unknown} result @param {number} [rev] */
export function okReply(result, rev = 7) {
  return { status: 200, body: { ok: true, result, rev } };
}

/**
 * @typedef {{ method: string, path: string, search: string, headers: import("node:http").IncomingHttpHeaders, body: any }} Recorded
 * @typedef {(body: any, req: Recorded) => { status: number, body: unknown }} Route
 */

/**
 * Sets up folders and, unless `server: false`, a fake server with its
 * `.plexus/server.json`.
 * @param {import("node:test").TestContext} t
 * @param {object} [opts]
 * @param {boolean} [opts.server]
 * @param {Record<string, Route | { status: number, body: unknown }>} [opts.routes]
 * @param {Record<string, unknown>} [opts.health]
 */
export async function setup(t, opts = {}) {
  const folders = await createTempFolders(t);
  const home = path.join(folders.rootDir, "home");
  const cache = path.join(folders.rootDir, "cache");
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(path.join(folders.dataDir, ".plexus"), { recursive: true });
  await fs.writeFile(
    path.join(folders.dataDir, ".plexus", "agent.token"),
    `${FILE_TOKEN}\n`,
  );
  /** @type {Recorded[]} */
  const requests = [];
  const routes = opts.routes ?? {};
  let port = 0;
  if (opts.server !== false) {
    const srv = await startTestServer((req, res) => {
      let raw = "";
      req.setEncoding("utf8");
      req.on("data", (c) => {
        raw += c;
      });
      req.on("end", () => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        /** @type {Recorded} */
        const rec = {
          method: req.method ?? "",
          path: url.pathname,
          search: url.search,
          headers: req.headers,
          body: raw ? JSON.parse(raw) : null,
        };
        requests.push(rec);
        /** @type {{ status: number, body: unknown }} */
        let reply;
        if (url.pathname === "/health") {
          reply = {
            status: 200,
            body: {
              ok: true,
              status: "ok",
              version: VERSION,
              api: 1,
              pid: SERVER_PID,
              started: "2027-03-03T08:59:58+00:00",
              rev: 7,
              ...opts.health,
            },
          };
        } else {
          const m = /^\/api\/(?:cmd|q)\/(.+)$/.exec(url.pathname);
          const route = m ? routes[m[1]] : undefined;
          reply =
            typeof route === "function"
              ? route(rec.body, rec)
              : (route ?? okReply({}));
        }
        res.writeHead(reply.status, {
          "content-type": "application/json; charset=utf-8",
        });
        res.end(JSON.stringify(reply.body));
      });
    }, t);
    port = srv.port;
    await fs.writeFile(
      path.join(folders.dataDir, ".plexus", "server.json"),
      JSON.stringify({
        pid: SERVER_PID,
        port,
        version: VERSION,
        api: 1,
        format_version: 1,
        started: "2027-03-03T08:59:58+00:00",
      }),
    );
  }
  /** @type {Record<string, string>} */
  const env = {
    PLEXUS_DATA: folders.dataDir,
    PLEXUS_CONFIG_DIR: folders.configDir,
    XDG_CACHE_HOME: cache,
  };
  const ids = createIdGenerator({ clock: createClock() });

  /**
   * @param {string[]} argv
   * @param {Record<string, any>} [deps]
   */
  async function run(argv, deps = {}) {
    let stdout = "";
    let stderr = "";
    const code = await runCli(argv, {
      env,
      cwd: folders.rootDir,
      homedir: home,
      platform: "linux",
      version: VERSION,
      ids: () => ids.next(),
      ancestorPids: async () => [4242, 4241, 1],
      readStdin: async () => "",
      stdout: {
        /** @param {string} s */ write(s) {
          stdout += s;
        },
      },
      stderr: {
        /** @param {string} s */ write(s) {
          stderr += s;
        },
      },
      ...deps,
    });
    return { code, stdout, stderr };
  }

  return {
    ...folders,
    home,
    cache,
    env,
    requests,
    /** Requests other than the `/health` probe. */
    apiRequests: () => requests.filter((r) => r.path !== "/health"),
    get port() {
      return port;
    },
    run,
  };
}
