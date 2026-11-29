// Plugin log writer (plugin README sections 3.7 and 3.8): one line per stderr
// line, `<ISO time> <line>`, secrets replaced by `[secret:<name>]`, rotated at
// 5 MB keeping three rotated files.

import fs from "node:fs";
import path from "node:path";

export const LOG_MAX_BYTES = 5 * 1024 * 1024;
export const LOG_KEEP = 3;

const RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * Replaces each secret value in `text` with `[secret:<name>]`, longest first.
 * @param {string} text @param {Record<string, string>} secrets
 */
export function redactSecrets(text, secrets) {
  const pairs = Object.entries(secrets)
    .filter(([, v]) => typeof v === "string" && v.length > 0)
    .sort((a, b) => b[1].length - a[1].length);
  let out = text;
  for (const [name, value] of pairs)
    out = out.replaceAll(value, `[secret:${name}]`);
  return out;
}

/** @param {() => void} fn */
function withRetry(fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      fn();
      return;
    } catch (err) {
      const code = /** @type {any} */ (err)?.code;
      if (attempt >= 6 || !RETRY_CODES.has(code)) throw err;
      Atomics.wait(
        new Int32Array(new SharedArrayBuffer(4)),
        0,
        0,
        25 * attempt,
      );
    }
  }
}

/**
 * @param {{
 *   file: string,
 *   clock: {toISOString(): string},
 *   maxBytes?: number,
 *   keep?: number,
 * }} options
 */
export function createPluginLog({
  file,
  clock,
  maxBytes = LOG_MAX_BYTES,
  keep = LOG_KEEP,
}) {
  /** @type {Record<string, string>} */
  let secrets = {};
  let size = -1;

  const rotate = () => {
    withRetry(() => fs.rmSync(`${file}.${keep}`, { force: true }));
    for (let n = keep - 1; n >= 1; n--) {
      if (fs.existsSync(`${file}.${n}`)) {
        withRetry(() => fs.renameSync(`${file}.${n}`, `${file}.${n + 1}`));
      }
    }
    if (fs.existsSync(file)) withRetry(() => fs.renameSync(file, `${file}.1`));
    size = 0;
  };

  return {
    /** Secrets passed to the plugin in `init`; their values are redacted. */
    setSecrets(/** @type {Record<string, string>} */ next) {
      secrets = { ...next };
    },
    /** @param {string} line one stderr line without its newline */
    write(line) {
      const text = `${clock.toISOString()} ${redactSecrets(line, secrets)}\n`;
      const bytes = Buffer.byteLength(text);
      // A log write failure must not take the server down; the line is lost.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          if (size < 0) {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            size = fs.existsSync(file) ? fs.statSync(file).size : 0;
          }
          if (size > 0 && size + bytes > maxBytes) rotate();
          withRetry(() => fs.appendFileSync(file, text));
          size += bytes;
          return;
        } catch {
          size = -1;
        }
      }
    },
    close() {
      size = -1;
    },
  };
}
