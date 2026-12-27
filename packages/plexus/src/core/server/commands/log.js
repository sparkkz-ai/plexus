// The server log (data README 2.3): `.plexus/logs/server-<yyyy-mm-dd>.log`,
// one JSON object `{ts, level, msg, …}` per line, every line redacted of
// known secret values.

import fs from "node:fs";
import path from "node:path";
import { knownSecrets } from "../../secrets/redact.js";
import { errorText } from "../../util/index.js";

/** @param {number} ms */
const utc = (ms) => new Date(ms).toISOString();

/**
 * The day's log file.
 * @param {string} dataDir
 * @param {number} ms
 */
export function logPath(dataDir, ms) {
  return path.join(
    dataDir,
    ".plexus",
    "logs",
    `server-${utc(ms).slice(0, 10)}.log`,
  );
}

/**
 * A `log(message, error)` for `startServer` that appends to the day's file.
 * A call with an error logs at `error`, others at `info`.
 * @param {object} options
 * @param {string} options.dataDir
 * @param {{ nowMs(): number }} [options.clock]
 * @param {import("../../secrets/redact.js").Redactor} [options.redactor]
 * @returns {(message: string, error?: unknown) => void}
 */
export function createServerLog(options) {
  const clock = options.clock ?? { nowMs: () => Date.now() };
  const redactor = options.redactor ?? knownSecrets;
  return (message, error) => {
    const ms = clock.nowMs();
    /** @type {Record<string, unknown>} */
    const record = {
      ts: `${utc(ms).slice(0, 19)}+00:00`,
      level: error === undefined ? "info" : "error",
      msg: message,
    };
    if (error !== undefined) {
      record.error = errorText(error);
    }
    const file = logPath(options.dataDir, ms);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${redactor.line(record)}\n`);
    } catch {
      // A log that cannot be written must not stop the server.
    }
  };
}
