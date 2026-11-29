import { createHash } from "node:crypto";
import { canonicalize, canonicalizeActionContent } from "./canonicalize.js";

export { canonicalize, canonicalizeActionContent };

/**
 * Computes lowercase hex SHA-256 hash of a string or buffer.
 *
 * @param {string | Uint8Array} data
 * @returns {string}
 */
export function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

/**
 * Computes lowercase hex SHA-256 hash of RFC 8785 canonical JSON.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function jcsSha256(value) {
  const canonical = canonicalize(value);
  if (canonical === undefined) {
    throw new TypeError("Cannot compute JCS hash of undefined value");
  }
  return sha256Hex(Buffer.from(canonical, "utf8"));
}

/**
 * Computes content_sha256 per spec/api/README.md section 3.
 * Lowercase hex SHA-256 of the UTF-8 bytes of RFC 8785 canonical JSON of:
 * {"integration": "<id>", "action": "<name>", "target": {...}, "content": <string or JSON value>}
 *
 * @param {unknown} payload
 * @returns {string}
 */
export function contentSha256(payload) {
  return sha256Hex(canonicalizeActionContent(payload));
}
