import { once } from "node:events";
import http from "node:http";

/**
 * @typedef {Object} TestServer
 * @property {http.Server} server The underlying http.Server instance.
 * @property {'127.0.0.1'} host The bound host address.
 * @property {number} port The assigned port number.
 * @property {string} baseUrl The base URL formatted as http://127.0.0.1:${port}.
 * @property {() => Promise<void>} close Closes listener and destroys active sockets.
 */

/**
 * Starts an HTTP server bound strictly to 127.0.0.1 on port 0 (OS-assigned free port).
 * Auto-registers t.after cleanup hook when t is passed.
 *
 * @param {http.RequestListener | http.Server} handlerOrServer
 * @param {any} [optionsOrT]
 * @returns {Promise<TestServer>}
 */
export async function startTestServer(handlerOrServer, optionsOrT) {
  let t;
  if (optionsOrT) {
    if (typeof optionsOrT.after === "function") {
      t = optionsOrT;
    } else if (
      typeof optionsOrT === "object" &&
      optionsOrT.t &&
      typeof optionsOrT.t.after === "function"
    ) {
      t = optionsOrT.t;
    }
  }

  const server =
    handlerOrServer instanceof http.Server
      ? handlerOrServer
      : http.createServer(handlerOrServer);

  /** @type {Set<import('node:net').Socket>} */
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => {
      sockets.delete(socket);
    });
  });

  server.listen({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");

  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  /** @type {'127.0.0.1'} */
  const host = "127.0.0.1";
  const baseUrl = `http://${host}:${port}`;

  let closed = false;
  async function close() {
    if (closed) {
      return;
    }
    closed = true;
    for (const socket of sockets) {
      socket.destroy();
    }
    sockets.clear();
    await new Promise((resolve, reject) => {
      server.close((err) => {
        if (err && /** @type {any} */ (err).code !== "ERR_SERVER_NOT_RUNNING") {
          reject(err);
        } else {
          resolve(undefined);
        }
      });
    });
  }

  if (t && typeof t.after === "function") {
    t.after(async () => {
      await close();
    });
  }

  return {
    server,
    host,
    port,
    baseUrl,
    close,
  };
}
