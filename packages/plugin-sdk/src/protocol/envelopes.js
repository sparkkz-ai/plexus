import { PLUGIN_FAIL_CODES } from "./errors.js";

/**
 * Protocol version constant.
 * Spec section 4.5: "protocol: 1 covers the common methods and all three interfaces."
 */
export const PROTOCOL_VERSION = 1;

/**
 * Checks whether a given protocol version number is supported.
 *
 * @param {unknown} version
 * @returns {boolean}
 */
export function isSupportedProtocolVersion(version) {
  return typeof version === "number" && version === PROTOCOL_VERSION;
}

/**
 * JSON-RPC 2.0 protocol error codes.
 * Spec section 4.3 and schemas/protocol.schema.json ($defs/rpcError).
 */
export const RPC_ERRORS = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
});

/**
 * Pattern for valid JSON-RPC request methods.
 * Spec schemas/protocol.schema.json ($defs/request):
 * "^[a-z][A-Za-z]*(\\.[a-z][A-Za-z]*)?$"
 */
export const METHOD_PATTERN = /^[a-z][A-Za-z]*(\.[a-z][A-Za-z]*)?$/;

/**
 * Builds a JSON-RPC 2.0 request envelope.
 *
 * @param {any} id Positive integer >= 1
 * @param {any} method Method name matching pattern
 * @param {any} [params] Plain object
 * @returns {{ jsonrpc: '2.0', id: number, method: string, params: Record<string, unknown> }}
 */
export function buildRequest(id, method, params = {}) {
  if (!Number.isInteger(id) || id < 1) {
    throw new TypeError(
      `Request id must be a positive integer >= 1, received: ${id}`,
    );
  }
  if (typeof method !== "string" || !METHOD_PATTERN.test(method)) {
    throw new TypeError(
      `Request method must be a string matching ${METHOD_PATTERN}, received: ${method}`,
    );
  }
  if (params === null || typeof params !== "object" || Array.isArray(params)) {
    throw new TypeError("Request params must be a plain object");
  }

  return {
    jsonrpc: "2.0",
    id,
    method,
    params,
  };
}

/**
 * Validates whether an object is a valid JSON-RPC 2.0 request envelope.
 *
 * @param {unknown} obj
 * @returns {{ valid: boolean, error?: string }}
 */
export function validateRequest(obj) {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    return {
      valid: false,
      error: "Request envelope must be a non-array object",
    };
  }

  const rec = /** @type {Record<string, unknown>} */ (obj);

  if (rec.jsonrpc !== "2.0") {
    return { valid: false, error: "jsonrpc property must be exactly '2.0'" };
  }

  if (!Number.isInteger(rec.id) || /** @type {number} */ (rec.id) < 1) {
    return { valid: false, error: "id must be a positive integer >= 1" };
  }

  if (typeof rec.method !== "string" || !METHOD_PATTERN.test(rec.method)) {
    return {
      valid: false,
      error: `method must match pattern ${METHOD_PATTERN}`,
    };
  }

  if (
    rec.params === null ||
    typeof rec.params !== "object" ||
    Array.isArray(rec.params)
  ) {
    return { valid: false, error: "params must be a non-array object" };
  }

  // additionalProperties: false
  const allowedKeys = new Set(["jsonrpc", "id", "method", "params"]);
  for (const key of Object.keys(rec)) {
    if (!allowedKeys.has(key)) {
      return {
        valid: false,
        error: `Unexpected property '${key}' in request envelope`,
      };
    }
  }

  return { valid: true };
}

/**
 * Checks whether an object is a valid JSON-RPC 2.0 request envelope.
 *
 * @param {unknown} obj
 * @returns {boolean}
 */
export function isRequest(obj) {
  return validateRequest(obj).valid;
}

/**
 * Builds an ok result object ({ ok: true, ...extra }).
 *
 * @param {Record<string, unknown>} [extra]
 * @returns {{ ok: true } & Record<string, unknown>}
 */
export function buildOkResult(extra = {}) {
  if (extra === null || typeof extra !== "object" || Array.isArray(extra)) {
    throw new TypeError(
      "extra properties for ok result must be a plain object",
    );
  }
  return {
    ok: true,
    ...extra,
  };
}

/**
 * Validates an ok result object.
 *
 * @param {unknown} res
 * @returns {{ valid: boolean, error?: string }}
 */
export function validateOkResult(res) {
  if (res === null || typeof res !== "object" || Array.isArray(res)) {
    return { valid: false, error: "Result must be a non-array object" };
  }
  const rec = /** @type {Record<string, unknown>} */ (res);
  if (rec.ok !== true) {
    return { valid: false, error: "ok property must be true" };
  }
  return { valid: true };
}

/**
 * Checks whether an object is an ok result.
 *
 * @param {unknown} res
 * @returns {boolean}
 */
export function isOkResult(res) {
  return validateOkResult(res).valid;
}

/**
 * @typedef {object} FailResultExtra
 * @property {string} [field] JSON Pointer into params, for code invalid
 * @property {number} [retry_after_s] Retry delay in seconds, for code rate_limited
 */

/**
 * Builds a strict fail result object ({ ok: false, code, reason, field?, retry_after_s? }).
 * Per spec section 4.5 and schemas/protocol.schema.json ($defs/fail):
 * fail results are strict; additional properties are disallowed.
 *
 * @param {any} code One of the 12 fail codes
 * @param {any} reason Plain text reason (1..2000 chars)
 * @param {Record<string, unknown>} [extra]
 * @returns {{ ok: false, code: string, reason: string, field?: string, retry_after_s?: number }}
 */
export function buildFailResult(code, reason, extra = {}) {
  if (!PLUGIN_FAIL_CODES.includes(/** @type {any} */ (code))) {
    throw new TypeError(`Invalid plugin fail code: ${code}`);
  }
  if (typeof reason !== "string" || reason.length < 1 || reason.length > 2000) {
    throw new TypeError("reason must be a string of length 1 to 2000");
  }
  if (extra === null || typeof extra !== "object" || Array.isArray(extra)) {
    throw new TypeError("extra properties must be a plain object");
  }

  const allowedKeys = new Set(["field", "retry_after_s"]);
  for (const key of Object.keys(extra)) {
    if (!allowedKeys.has(key)) {
      throw new TypeError(
        `Unexpected property '${key}' not allowed in fail result (strict schema)`,
      );
    }
  }

  /** @type {{ ok: false, code: string, reason: string, field?: string, retry_after_s?: number }} */
  const res = {
    ok: false,
    code,
    reason,
  };

  if (extra.field !== undefined) {
    if (typeof extra.field !== "string") {
      throw new TypeError("field must be a string");
    }
    res.field = extra.field;
  }

  if (extra.retry_after_s !== undefined) {
    if (
      !Number.isInteger(extra.retry_after_s) ||
      /** @type {number} */ (extra.retry_after_s) < 1
    ) {
      throw new TypeError("retry_after_s must be an integer >= 1");
    }
    res.retry_after_s = /** @type {number} */ (extra.retry_after_s);
  }

  return res;
}

/**
 * Validates a fail result object strictly according to protocol.schema.json ($defs/fail).
 *
 * @param {unknown} res
 * @returns {{ valid: boolean, error?: string }}
 */
export function validateFailResult(res) {
  if (res === null || typeof res !== "object" || Array.isArray(res)) {
    return { valid: false, error: "Fail result must be a non-array object" };
  }
  const rec = /** @type {Record<string, unknown>} */ (res);

  if (rec.ok !== false) {
    return { valid: false, error: "ok property must be false" };
  }
  if (
    typeof rec.code !== "string" ||
    !PLUGIN_FAIL_CODES.includes(/** @type {any} */ (rec.code))
  ) {
    return { valid: false, error: `Invalid fail code: ${rec.code}` };
  }
  if (
    typeof rec.reason !== "string" ||
    rec.reason.length < 1 ||
    rec.reason.length > 2000
  ) {
    return {
      valid: false,
      error: "reason must be a string between 1 and 2000 characters",
    };
  }

  if (rec.field !== undefined && typeof rec.field !== "string") {
    return { valid: false, error: "field must be a string" };
  }

  if (
    rec.retry_after_s !== undefined &&
    (!Number.isInteger(rec.retry_after_s) ||
      /** @type {number} */ (rec.retry_after_s) < 1)
  ) {
    return { valid: false, error: "retry_after_s must be an integer >= 1" };
  }

  // Strict: additionalProperties: false
  const allowed = new Set(["ok", "code", "reason", "field", "retry_after_s"]);
  for (const k of Object.keys(rec)) {
    if (!allowed.has(k)) {
      return {
        valid: false,
        error: `Disallowed property in strict fail result: '${k}'`,
      };
    }
  }

  return { valid: true };
}

/**
 * Checks whether an object is a strict fail result.
 *
 * @param {unknown} res
 * @returns {boolean}
 */
export function isFailResult(res) {
  return validateFailResult(res).valid;
}

/**
 * Builds a successful JSON-RPC 2.0 response envelope.
 *
 * @param {number | null} id
 * @param {Record<string, unknown>} result
 * @returns {{ jsonrpc: '2.0', id: number | null, result: Record<string, unknown> }}
 */
export function buildOkResponse(id, result) {
  if (id !== null && !Number.isInteger(id)) {
    throw new TypeError("id must be an integer or null");
  }
  const okValidation = validateOkResult(result);
  if (!okValidation.valid) {
    throw new TypeError(`Invalid ok result: ${okValidation.error}`);
  }
  return {
    jsonrpc: "2.0",
    id,
    result,
  };
}

/**
 * Builds a failed JSON-RPC 2.0 response envelope carrying a fail result.
 *
 * @param {number | null} id
 * @param {{ ok: false, code: string, reason: string, field?: string, retry_after_s?: number }} failResult
 * @returns {{ jsonrpc: '2.0', id: number | null, result: Record<string, unknown> }}
 */
export function buildFailResponse(id, failResult) {
  if (id !== null && !Number.isInteger(id)) {
    throw new TypeError("id must be an integer or null");
  }
  const failValidation = validateFailResult(failResult);
  if (!failValidation.valid) {
    throw new TypeError(`Invalid fail result: ${failValidation.error}`);
  }
  return {
    jsonrpc: "2.0",
    id,
    result: failResult,
  };
}

/**
 * Builds a JSON-RPC 2.0 error response envelope for protocol faults.
 *
 * @param {number | null} id
 * @param {{ code: number, message: string, data?: unknown }} error
 * @returns {{ jsonrpc: '2.0', id: number | null, error: { code: number, message: string, data?: unknown } }}
 */
export function buildRpcErrorResponse(id, error) {
  if (id !== null && !Number.isInteger(id)) {
    throw new TypeError("id must be an integer or null");
  }
  if (error === null || typeof error !== "object" || Array.isArray(error)) {
    throw new TypeError("error must be an object");
  }
  const validCodes = Object.values(RPC_ERRORS);
  if (!validCodes.includes(/** @type {any} */ (error.code))) {
    throw new TypeError(`Invalid JSON-RPC error code: ${error.code}`);
  }
  if (typeof error.message !== "string") {
    throw new TypeError("error.message must be a string");
  }

  /** @type {{ jsonrpc: '2.0', id: number | null, error: { code: number, message: string, data?: unknown } }} */
  const res = {
    jsonrpc: "2.0",
    id,
    error: {
      code: error.code,
      message: error.message,
    },
  };

  if (error.data !== undefined) {
    res.error.data = error.data;
  }

  return res;
}

/**
 * Validates a JSON-RPC 2.0 response envelope.
 *
 * @param {unknown} obj
 * @returns {{ valid: boolean, error?: string }}
 */
export function validateResponse(obj) {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    return { valid: false, error: "Response must be a non-array object" };
  }
  const rec = /** @type {Record<string, unknown>} */ (obj);

  if (rec.jsonrpc !== "2.0") {
    return { valid: false, error: "jsonrpc property must be '2.0'" };
  }

  if (rec.id !== null && !Number.isInteger(rec.id)) {
    return { valid: false, error: "id must be an integer or null" };
  }

  const hasResult = "result" in rec;
  const hasError = "error" in rec;

  if (hasResult === hasError) {
    return {
      valid: false,
      error: "Response must have exactly one of result or error",
    };
  }

  if (hasResult) {
    const isOk = isOkResult(rec.result);
    const isFail = isFailResult(rec.result);
    if (!isOk && !isFail) {
      return {
        valid: false,
        error: "Response result must be a valid ok or fail result",
      };
    }
  }

  if (hasError) {
    const err = rec.error;
    if (err === null || typeof err !== "object" || Array.isArray(err)) {
      return {
        valid: false,
        error: "Response error must be a non-array object",
      };
    }
    const errRec = /** @type {Record<string, unknown>} */ (err);
    const validCodes = Object.values(RPC_ERRORS);
    if (!validCodes.includes(/** @type {any} */ (errRec.code))) {
      return { valid: false, error: `Invalid RPC error code: ${errRec.code}` };
    }
    if (typeof errRec.message !== "string") {
      return { valid: false, error: "Response error message must be a string" };
    }
  }

  // additionalProperties: false
  const allowed = new Set(["jsonrpc", "id", "result", "error"]);
  for (const k of Object.keys(rec)) {
    if (!allowed.has(k)) {
      return {
        valid: false,
        error: `Unexpected property '${k}' in response envelope`,
      };
    }
  }

  return { valid: true };
}

/**
 * Checks whether an object is a valid JSON-RPC 2.0 response envelope.
 *
 * @param {unknown} obj
 * @returns {boolean}
 */
export function isResponse(obj) {
  return validateResponse(obj).valid;
}

/**
 * Normalizes a plugin JSON-RPC response envelope into a standard plugin result:
 * - -32601 (METHOD_NOT_FOUND) -> { ok: false, code: "unsupported", reason: error.message }
 * - any other JSON-RPC error -> { ok: false, code: "internal", reason: error.message }
 * - result envelope -> response.result
 *
 * Spec section 4.3:
 * "The server treats -32601 as {ok:false, code:"unsupported"} and every other error as {ok:false, code:"internal"}."
 *
 * @param {Record<string, unknown>} response
 * @returns {Record<string, unknown>} Normalized result object
 */
export function normalizeResponse(response) {
  if (
    response &&
    typeof response === "object" &&
    "error" in response &&
    response.error
  ) {
    const err = /** @type {{ code?: number, message?: string }} */ (
      response.error
    );
    if (err.code === RPC_ERRORS.METHOD_NOT_FOUND) {
      return {
        ok: false,
        code: "unsupported",
        reason: err.message || "Method not found",
      };
    }
    return {
      ok: false,
      code: "internal",
      reason: err.message || "Internal RPC error",
    };
  }

  if (response && typeof response === "object" && "result" in response) {
    return /** @type {Record<string, unknown>} */ (response.result);
  }

  return {
    ok: false,
    code: "internal",
    reason: "Invalid JSON-RPC response envelope",
  };
}
