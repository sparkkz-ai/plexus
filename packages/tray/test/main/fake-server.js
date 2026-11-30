// A fake Plexus server for the tray tests: `/health`, `/api/events`,
// `board.show` and the server commands, on 127.0.0.1 port 0, with
// `.plexus/server.json` in a data folder.

import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";

/**
 * @typedef {object} FakeServerOptions
 * @property {string} data The data folder.
 * @property {string} token The user token the server accepts.
 * @property {number} [pid]
 * @property {string} [version]
 * @property {unknown[]} [needsYou]
 * @property {number} [rev]
 * @property {(name: string) => void} [onCommand]
 * @property {Record<string, unknown>} [results] Command results by name.
 *
 * @typedef {object} SeenRequest
 * @property {string} method
 * @property {string} url
 * @property {import("node:http").IncomingHttpHeaders} headers
 *
 * @typedef {Awaited<ReturnType<typeof startFakeServer>>} FakeServer
 */

/** @param {FakeServerOptions} o */
export async function startFakeServer(o) {
  const pid = o.pid ?? 4242;
  const version = o.version ?? "1.0.0";
  let rev = o.rev ?? 5;
  let needsYou = o.needsYou ?? [];
  /** @type {SeenRequest[]} */
  const requests = [];
  /** @type {Set<import("node:http").ServerResponse>} */
  const streams = new Set();

  /** @param {import("node:http").ServerResponse} res @param {number} status @param {unknown} body */
  const json = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    requests.push({
      method: req.method ?? "",
      url: req.url ?? "",
      headers: req.headers,
    });
    req.resume();
    const url = req.url ?? "";
    if (url === "/health") {
      json(res, 200, {
        ok: true,
        status: "ok",
        version,
        api: 1,
        pid,
        started: "2026-01-01T00:00:00+00:00",
        rev,
      });
      return;
    }
    if (req.headers.authorization !== `Bearer ${o.token}`) {
      json(res, 401, {
        ok: false,
        error: { code: "forbidden", message: "Not signed in." },
      });
      return;
    }
    if (url === "/api/events") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
      });
      res.write("retry: 3000\n\n");
      if (!req.headers["last-event-id"]) {
        res.write(`event: hello\ndata: ${JSON.stringify({ rev, api: 1 })}\n\n`);
      }
      streams.add(res);
      res.on("close", () => streams.delete(res));
      return;
    }
    if (url.startsWith("/api/q/board.show")) {
      json(res, 200, {
        ok: true,
        rev,
        result: {
          rev,
          columns: [],
          needs_you: needsYou,
          backup: { last: null, warn: false },
          storage: { total: 0, warn: false },
          contributions: [],
        },
      });
      return;
    }
    const cmd = /^\/api\/cmd\/([a-zA-Z.]+)$/.exec(url);
    if (cmd) {
      json(res, 200, { ok: true, rev, result: o.results?.[cmd[1]] ?? {} });
      o.onCommand?.(cmd[1]);
      return;
    }
    json(res, 404, { ok: false, error: { code: "not_found", message: "" } });
  });

  await new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(null)),
  );
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const serverJson = path.join(o.data, ".plexus", "server.json");
  await fs.mkdir(path.dirname(serverJson), { recursive: true });
  await fs.writeFile(
    serverJson,
    JSON.stringify({
      pid,
      port,
      version,
      api: 1,
      format_version: 1,
      started: "2026-01-01T00:00:00+00:00",
    }),
  );

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    for (const res of streams) res.destroy();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(() => resolve(null)));
  };

  return {
    port,
    pid,
    requests,
    /** @param {unknown[]} items */
    setNeedsYou(items) {
      needsYou = items;
    },
    /** One `change` frame on every open stream, with the next revision. */
    change() {
      rev += 1;
      const data = JSON.stringify({
        rev,
        events: [
          { type: "job.log", job: "j", run: null, session: null, id: "e1" },
        ],
      });
      for (const res of streams) {
        res.write(`id: ${rev}\nevent: change\ndata: ${data}\n\n`);
      }
    },
    /** Ends every open stream; the server keeps answering. */
    dropStreams() {
      for (const res of streams) res.end();
    },
    openStreams: () => streams.size,
    /** A clean stop: the server goes away and removes `server.json`. */
    async stop() {
      await close();
      await fs.rm(serverJson, { force: true });
    },
    /** A crash: the server goes away and leaves `server.json`. */
    kill: close,
  };
}
