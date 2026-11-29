// The error shape and codes of API `README.md` section 1.3. The codes, their
// HTTP statuses and CLI exit codes are read from the registry, never typed
// here.

import { REGISTRY } from "./load.js";

/**
 * @typedef {"usage" | "not_found" | "conflict" | "invalid" | "forbidden" | "unsupported" | "unavailable" | "internal"} ErrorCode
 *
 * @typedef {object} ApiError The `error` member of a failure.
 * @property {ErrorCode} code
 * @property {string} message One plain sentence for a person.
 * @property {Record<string, unknown>} details
 * @property {string} command
 * @property {string} request_id
 *
 * @typedef {object} Failure
 * @property {false} ok
 * @property {ApiError} error
 * @property {number} [status] HTTP status; not enumerable, so it is never
 *   serialised.
 */

/** @type {readonly ErrorCode[]} */
export const ERROR_CODES = Object.freeze(
  /** @type {ErrorCode[]} */ (Object.keys(REGISTRY.errors)),
);

/** The `internal` message: it says to run `plexus doctor` (1.3). */
export const INTERNAL_MESSAGE =
  "Plexus hit an internal error; run plexus doctor.";

/** @param {unknown} code @returns {code is ErrorCode} */
export function isErrorCode(code) {
  return (
    typeof code === "string" && ERROR_CODES.includes(/** @type {any} */ (code))
  );
}

/**
 * A command failure that a handler throws in step 6.
 */
export class CommandError extends Error {
  /**
   * @param {ErrorCode} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "CommandError";
    this.code = code;
    this.details = details;
  }
}

/**
 * The HTTP status of an error code. `forbidden` is 401 when no valid
 * credential was presented (step 2) and 403 otherwise.
 * @param {ErrorCode} code
 * @param {{ unauthenticated?: boolean }} [opts]
 */
export function httpStatus(code, opts = {}) {
  const row = /** @type {{ http: number, http_unauthenticated?: number }} */ (
    REGISTRY.errors[code]
  );
  return opts.unauthenticated && row.http_unauthenticated
    ? row.http_unauthenticated
    : row.http;
}

/** @param {ErrorCode} code */
export function exitCode(code) {
  return /** @type {{ exit: number }} */ (REGISTRY.errors[code]).exit;
}

/**
 * Builds a failure envelope.
 * @param {object} parts
 * @param {ErrorCode} parts.code
 * @param {string} parts.message
 * @param {Record<string, unknown>} [parts.details]
 * @param {string} parts.command
 * @param {string} parts.request_id
 * @param {boolean} [parts.unauthenticated]
 * @returns {Failure}
 */
export function failure(parts) {
  /** @type {Failure} */
  const env = {
    ok: false,
    error: {
      code: parts.code,
      message: parts.message,
      details: parts.details ?? {},
      command: parts.command,
      request_id: parts.request_id,
    },
  };
  Object.defineProperty(env, "status", {
    value: httpStatus(parts.code, { unauthenticated: parts.unauthenticated }),
    enumerable: false,
  });
  return env;
}
