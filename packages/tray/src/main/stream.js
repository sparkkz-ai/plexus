// A client for `GET /api/events` (api/http.md section 4) over loopback HTTP.

import http from "node:http";

/**
 * @typedef {object} Frame
 * @property {string} event
 * @property {string} data
 * @property {string} [id]
 *
 * @typedef {object} StreamHandlers
 * @property {() => void} onOpen The server accepted the stream.
 * @property {(frame: Frame) => void} onFrame
 * @property {(status: number) => void} onRefused A status other than 200.
 * @property {(retryMs: number) => void} onClose The stream ended or failed;
 *   not called after `close()`.
 */

/** The reconnect delay until the server sends its own (`retry:`). */
export const DEFAULT_RETRY_MS = 3000;

/**
 * @param {number} port
 * @param {Record<string, string>} headers
 * @param {StreamHandlers} h
 * @returns {{ close(): void }}
 */
export function openEventStream(port, headers, h) {
  let retryMs = DEFAULT_RETRY_MS;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    h.onClose(retryMs);
  };

  const req = http.request(
    {
      host: "127.0.0.1",
      port,
      method: "GET",
      path: "/api/events",
      headers: { ...headers, accept: "text/event-stream" },
    },
    (res) => {
      if (res.statusCode !== 200) {
        done = true;
        res.resume();
        h.onRefused(res.statusCode ?? 0);
        return;
      }
      h.onOpen();
      res.setEncoding("utf8");
      let buffer = "";
      res.on("data", (chunk) => {
        buffer += String(chunk).replace(/\r\n?/g, "\n");
        let end = buffer.indexOf("\n\n");
        while (end >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          end = buffer.indexOf("\n\n");
          /** @type {Frame} */
          const frame = { event: "message", data: "" };
          let hasData = false;
          for (const line of block.split("\n")) {
            if (line === "" || line.startsWith(":")) continue;
            const i = line.indexOf(":");
            const field = i < 0 ? line : line.slice(0, i);
            const value = i < 0 ? "" : line.slice(i + 1).replace(/^ /, "");
            if (field === "event") frame.event = value;
            else if (field === "id") frame.id = value;
            else if (field === "retry" && /^\d+$/.test(value)) {
              retryMs = Number(value);
            } else if (field === "data") {
              frame.data = hasData ? `${frame.data}\n${value}` : value;
              hasData = true;
            }
          }
          if (hasData && !done) h.onFrame(frame);
        }
      });
      res.on("end", finish);
      res.on("error", finish);
      res.on("close", finish);
    },
  );
  req.on("error", finish);
  req.end();

  return {
    close() {
      done = true;
      req.destroy();
    },
  };
}
