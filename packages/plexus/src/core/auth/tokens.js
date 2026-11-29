// Token formats and hashing (API README section 2.2). A token is a prefix and
// 32 random bytes in base64url without padding; only its SHA-256 is compared.

import { createHash, timingSafeEqual } from "node:crypto";

/** The prefix of each token kind. */
export const PREFIX = Object.freeze({
  agent: "pxa_",
  user: "pxu_",
  reviewer: "pxr_",
});

/**
 * A new token.
 * @param {string} prefix
 * @param {(size: number) => Buffer} randomBytes
 */
export function mintToken(prefix, randomBytes) {
  return `${prefix}${randomBytes(32).toString("base64url")}`;
}

/** @param {string} value */
export function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * Whether two hex SHA-256 digests are equal, in constant time.
 * @param {string} a
 * @param {string | null | undefined} b
 */
export function hashesEqual(a, b) {
  if (typeof b !== "string" || a.length !== 64 || b.length !== 64) {
    return false;
  }
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}
