// Redaction of known secret values in log lines (data README 2.3): every value
// the secret store reads or writes is known, and replaced by `[redacted]`.

export const REDACTED = "[redacted]";

/**
 * @typedef {object} Redactor
 * @property {(value: string) => void} add Makes a value known.
 * @property {(text: string) => string} redact Replaces every known value,
 *   longest first.
 * @property {(record: Record<string, unknown>) => string} line A log record as
 *   one JSON line (without the newline), every string in it redacted.
 */

/** @returns {Redactor} */
export function createRedactor() {
  /** @type {Set<string>} */
  const values = new Set();
  /** @type {string[] | null} */
  let sorted = null;

  /** @param {string} text */
  const redact = (text) => {
    sorted ??= [...values].sort((a, b) => b.length - a.length);
    let out = text;
    for (const value of sorted) out = out.replaceAll(value, REDACTED);
    return out;
  };

  return {
    add(value) {
      if (typeof value !== "string" || value.length === 0) return;
      values.add(value);
      // Each line on its own too, so a value split or escaped across log
      // text is still caught.
      if (/[\r\n]/.test(value)) {
        for (const piece of value.split(/\r\n|\r|\n/)) {
          if (piece.length > 0) values.add(piece);
        }
      }
      sorted = null;
    },
    redact,
    line(record) {
      return JSON.stringify(record, (_key, v) =>
        typeof v === "string" ? redact(v) : v,
      );
    },
  };
}

/** The redactor the secret store and every log writer share by default. */
export const knownSecrets = createRedactor();
