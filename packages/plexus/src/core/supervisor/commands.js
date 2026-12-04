// Handlers for the `plugin.*` commands (API `commands/plugins.md`). The
// `invoke` pipeline (RG-1a) checks args against the registry and the caller's
// credential (`plugin.list` read; the others user) before it calls a handler,
// and turns a thrown `PluginCommandError` into the API error shape.

import { oauthSummary } from "../oauth/index.js";

/**
 * A command failure with an API error code (`spec/api/README.md` 1.3).
 */
export class PluginCommandError extends Error {
  /**
   * @param {"not_found" | "conflict" | "invalid" | "unsupported" | "unavailable" | "internal"} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "PluginCommandError";
    this.code = code;
    this.details = details;
  }
}

/** Plugin result codes to registry codes: the only mapping (plugin README 4.3). */
export const REGISTRY_CODE_FOR = Object.freeze({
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
 * The command error for a plugin result `{ok: false, code, reason}`. An
 * unknown code is `internal`.
 * @param {{ok?: unknown, code?: unknown, reason?: unknown}} result
 */
export function commandErrorFor(result) {
  const pluginCode = String(result.code);
  const code = /** @type {any} */ (
    Object.hasOwn(REGISTRY_CODE_FOR, pluginCode)
      ? REGISTRY_CODE_FOR[
          /** @type {keyof typeof REGISTRY_CODE_FOR} */ (pluginCode)
        ]
      : "internal"
  );
  const reason = typeof result.reason === "string" ? result.reason : "";
  return new PluginCommandError(
    code,
    reason || `The plugin returned ${pluginCode}.`,
    { plugin_code: pluginCode, reason },
  );
}

/**
 * @param {{
 *   supervisor: ReturnType<typeof import("./index.js").createSupervisor>,
 *   isSelected?: (pluginId: string) => boolean,
 *   schemas?: ReturnType<typeof import("./config-schema.js").createSchemaReader>,
 * }} options `isSelected`: the plugin is the one `host:` or `runtime:` selects;
 *   `schemas` adds each plugin's config schema and declared secrets to
 *   `plugin.list`
 */
export function createPluginCommands({
  supervisor,
  isSelected = () => false,
  schemas,
}) {
  /** @param {unknown} id @returns {string} */
  const known = (id) => {
    if (typeof id !== "string" || !supervisor.has(id)) {
      throw new PluginCommandError(
        "not_found",
        `Plugin ${String(id)} does not exist.`,
      );
    }
    return id;
  };

  /** @param {string} id */
  const unavailable = (id) => {
    const { state, reason } = supervisor.state(id);
    return new PluginCommandError(
      "unavailable",
      `Plugin ${id} did not start; it is ${state}${reason ? ` (${reason})` : ""}.`,
      { state, state_reason: reason ?? null },
    );
  };

  return {
    /** @param {Record<string, never>} _args */
    async "plugin.list"(_args) {
      return {
        plugins: await Promise.all(
          supervisor.ids().map(async (id) => ({
            ...supervisor.info(id),
            ...(schemas
              ? {
                  config_schema: await schemas.schema(id),
                  secrets: schemas.secrets(id),
                  oauth: oauthSummary(
                    /** @type {any} */ (supervisor).def?.(id)?.oauth,
                  ),
                }
              : {}),
          })),
        ),
      };
    },

    /** @param {{id: string}} args */
    async "plugin.enable"(args) {
      const id = known(args.id);
      await supervisor.enable(id);
      const { state, reason } = supervisor.state(id);
      if (state === "ready") return supervisor.info(id);
      if (state === "failed" && reason === "config_invalid") {
        throw new PluginCommandError(
          "invalid",
          `The config of plugin ${id} fails its schema.`,
          { errors: supervisor.configErrors(id) },
        );
      }
      throw unavailable(id);
    },

    /** @param {{id: string}} args */
    async "plugin.disable"(args) {
      const id = known(args.id);
      if (isSelected(id)) {
        throw new PluginCommandError(
          "conflict",
          `Plugin ${id} is the selected host or runtime plugin.`,
        );
      }
      await supervisor.disable(id);
      return supervisor.info(id);
    },

    /** @param {{id: string}} args */
    async "plugin.restart"(args) {
      const id = known(args.id);
      if (supervisor.state(id).state === "disabled") {
        throw new PluginCommandError(
          "conflict",
          `Plugin ${id} is disabled; enable it instead.`,
          { state: "disabled" },
        );
      }
      await supervisor.restart(id);
      if (supervisor.state(id).state === "ready") return supervisor.info(id);
      throw unavailable(id);
    },
  };
}
