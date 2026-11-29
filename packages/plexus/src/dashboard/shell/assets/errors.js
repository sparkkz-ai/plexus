// The toast text for a failed command (ux/README.md section 8).

/**
 * @typedef {object} ApiErrorShape The `error` member of a failure.
 * @property {string} code
 * @property {string} message
 * @property {Record<string, unknown>} [details]
 * @property {string} [request_id]
 */

/**
 * The toast text for an error. `thing` names what a `not_found` refers to
 * ("Job node22"); `retryAfter` is the `Retry-After` header of a plugin
 * timeout.
 * @param {ApiErrorShape} error
 * @param {{ thing?: string, retryAfter?: string | null }} [options]
 * @returns {string}
 */
export function errorText(error, options = {}) {
  const message = String(error.message ?? "");
  switch (error.code) {
    case "usage":
    case "invalid":
      return `Could not save: ${message}`;
    case "not_found":
      return `${options.thing ?? "It"} no longer exists`;
    case "conflict":
      return `Changed since you opened it: ${message}`;
    case "forbidden":
      return `Not allowed: ${message}`;
    case "unsupported": {
      const plugin = error.details?.plugin;
      return `${typeof plugin === "string" ? plugin : "The plugin"} does not support this`;
    }
    case "unavailable": {
      const text = `Not available: ${message.replace(/\.$/, "")}. Try again later.`;
      return options.retryAfter
        ? `${text} Retry after ${options.retryAfter} s.`
        : text;
    }
    default:
      return `Plexus hit an error. Request ${error.request_id ?? "unknown"} is in the log.`;
  }
}
