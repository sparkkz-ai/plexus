/**
 * The 9 failure codes returned by plugins.
 * Spec section 4.3: Table of fail codes.
 */
export const PLUGIN_RETURNED_CODES = Object.freeze([
  "unsupported",
  "invalid",
  "not_found",
  "conflict",
  "unauthorized",
  "rate_limited",
  "unavailable",
  "refused",
  "internal",
]);

/**
 * The 3 supervisor-only failure codes synthesised by the server.
 * Spec section 4.3: "timeout, crashed, disabled: server only - Synthesised by the supervisor".
 */
export const SERVER_SYNTHESISED_CODES = Object.freeze([
  "timeout",
  "crashed",
  "disabled",
]);

/**
 * All 12 plugin failure codes.
 * Spec schemas/protocol.schema.json ($defs/failCode).
 */
export const PLUGIN_FAIL_CODES = Object.freeze([
  ...PLUGIN_RETURNED_CODES,
  ...SERVER_SYNTHESISED_CODES,
]);

/**
 * Error codes defined in the API registry.
 * Spec api/README.md section 1.3.
 */
export const REGISTRY_ERROR_CODES = Object.freeze([
  "usage",
  "not_found",
  "conflict",
  "invalid",
  "forbidden",
  "unsupported",
  "unavailable",
  "internal",
]);

/**
 * Exact mapping table from plugin failure code to API registry error code.
 * Spec section 4.3: "This table is the only mapping:".
 *
 * | Plugin code | Registry code |
 * |---|---|
 * | unsupported | unsupported |
 * | invalid | invalid |
 * | not_found | not_found |
 * | conflict, refused | conflict |
 * | internal | internal |
 * | unauthorized, rate_limited, unavailable, timeout, crashed, disabled | unavailable |
 */
export const PLUGIN_TO_REGISTRY_CODE_MAP = Object.freeze({
  unsupported: "unsupported",
  invalid: "invalid",
  not_found: "not_found",
  conflict: "conflict",
  refused: "conflict",
  internal: "internal",
  unauthorized: "unavailable",
  rate_limited: "unavailable",
  unavailable: "unavailable",
  timeout: "unavailable",
  crashed: "unavailable",
  disabled: "unavailable",
});

/**
 * Maps a plugin fail code to its corresponding API registry error code.
 *
 * @param {string} pluginCode
 * @returns {string} Registry error code
 */
export function mapPluginCodeToRegistryCode(pluginCode) {
  const registryCode =
    PLUGIN_TO_REGISTRY_CODE_MAP[
      /** @type {keyof typeof PLUGIN_TO_REGISTRY_CODE_MAP} */ (pluginCode)
    ];
  if (!registryCode) {
    throw new Error(`Unknown plugin fail code: ${pluginCode}`);
  }
  return registryCode;
}

/**
 * An API registry command error resulting from a plugin failure.
 */
export class CommandError extends Error {
  /**
   * @param {string} code Registry error code
   * @param {string} message One plain sentence for a person
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "CommandError";
    this.code = code;
    this.details = details;
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      details: this.details,
    };
  }
}

/**
 * @typedef {object} PluginFailure
 * @property {boolean} [ok]
 * @property {string} code
 * @property {string} reason
 * @property {string} [field]
 * @property {number} [retry_after_s]
 */

/**
 * Converts a plugin failure result ({ ok: false, code, reason, field?, retry_after_s? })
 * into a CommandError carrying details: { plugin_code, reason, ...(field / retry_after_s if applicable) }.
 *
 * @param {PluginFailure} pluginFailure
 * @param {string} [message] Optional custom error message; defaults to pluginFailure.reason
 * @returns {CommandError}
 */
export function toCommandError(pluginFailure, message) {
  if (!pluginFailure || typeof pluginFailure !== "object") {
    throw new TypeError("pluginFailure must be an object");
  }

  const { code, reason, field, retry_after_s } = pluginFailure;
  const registryCode = mapPluginCodeToRegistryCode(code);

  /** @type {Record<string, unknown>} */
  const details = {
    plugin_code: code,
    reason: reason ?? "",
  };

  if (field !== undefined) {
    details.field = field;
  }

  if (retry_after_s !== undefined) {
    details.retry_after_s = retry_after_s;
  }

  return new CommandError(
    registryCode,
    message || reason || `Plugin failed with code ${code}`,
    details,
  );
}
