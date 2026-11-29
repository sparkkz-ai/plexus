// Writes one payload to a Claude Code session socket: a Unix domain socket on
// macOS and Linux, a named pipe on Windows (spikes/SP-3/FINDINGS.md 4.2).

import net from "node:net";

const TIMEOUT_MS = 5000;

/**
 * Connects to `socketPath`, writes `payload` and closes. Rejects with the
 * connection error (its `code`, such as `ENOENT` or `ECONNREFUSED`, is kept)
 * or with code `ETIMEDOUT`.
 * @param {string} socketPath
 * @param {string} payload
 * @param {number} [timeoutMs]
 * @returns {Promise<void>}
 */
export function writeSocket(socketPath, payload, timeoutMs = TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(socketPath);
    const timer = setTimeout(() => {
      sock.destroy(
        Object.assign(new Error(`no answer on ${socketPath}`), {
          code: "ETIMEDOUT",
        }),
      );
    }, timeoutMs);
    sock.once("connect", () => sock.end(payload));
    sock.on("data", () => {});
    sock.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    sock.once("close", (hadError) => {
      clearTimeout(timer);
      if (!hadError) resolve();
    });
  });
}
