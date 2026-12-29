// Calls to integration plugins for the outbox: `actions.list`, `validate`
// and `preview` (plugin `integration.md` section 4), and the mapping of a
// plugin failure to a command error (plugin README section 4.3).

import { canonicalize } from "../jcs/index.js";
import { CommandError } from "../registry/errors.js";
import { compileCustomSchema } from "../schemas/index.js";
import { errorText } from "../util/index.js";

/**
 * @typedef {object} PluginCaller The plugin supervisor, as the outbox uses it.
 * @property {() => string[]} ids
 * @property {(id: string) => { interface: string, state: string }} info
 * @property {(id: string, method: string, params: Record<string, unknown>, options?: { timeoutMs?: number }) => Promise<Record<string, any>>} call
 *   `timeoutMs`: an action's `timeout_ms`, for `actions.send`.
 *
 * @typedef {object} ActionDef An entry of `actions.list`.
 * @property {string} name
 * @property {string} [summary]
 * @property {Record<string, unknown>} target_schema
 * @property {Record<string, unknown>} [content_schema]
 * @property {number} [timeout_ms]
 *
 * @typedef {object} Draft The `draft` params of `validate` and `preview`.
 * @property {string} [id]
 * @property {string} action
 * @property {Record<string, unknown>} target
 * @property {unknown} content
 * @property {string} [job]
 */

/** Content schema of an action that declares none (integration.md 4.1). */
export const DEFAULT_CONTENT_SCHEMA = Object.freeze({
  type: "string",
  maxLength: 65536,
});

/** Plugin result codes to registry codes (plugin README 4.3). */
const CODES =
  /** @type {Record<string, import("../registry/errors.js").ErrorCode>} */ ({
    unsupported: "unsupported",
    invalid: "invalid",
    not_found: "not_found",
    conflict: "conflict",
    refused: "conflict",
    internal: "internal",
  });

/** @param {string} integration */
export const pluginIdOf = (integration) => `integration-${integration}`;

/**
 * The command error for a failed plugin result.
 * @param {Record<string, any>} res
 * @param {string} what
 */
export function pluginFailure(res, what) {
  const code = String(res.code ?? "internal");
  const reason = typeof res.reason === "string" ? res.reason : code;
  return new CommandError(CODES[code] ?? "unavailable", `${what}: ${reason}`, {
    plugin_code: code,
    reason,
  });
}

/**
 * Calls a plugin method; a throw or a malformed result is `internal`.
 * @param {PluginCaller} plugins
 * @param {string} id
 * @param {string} method
 * @param {Record<string, unknown>} params
 * @returns {Promise<Record<string, any>>}
 */
async function call(plugins, id, method, params) {
  try {
    const res = await plugins.call(id, method, params);
    return res && typeof res === "object"
      ? res
      : { ok: false, code: "internal", reason: "malformed result" };
  } catch (err) {
    return {
      ok: false,
      code: "internal",
      reason: errorText(err),
    };
  }
}

/**
 * Ids of the integration plugins, ready or not.
 * @param {PluginCaller | undefined} plugins
 */
export function integrationIds(plugins) {
  if (!plugins) return [];
  return plugins
    .ids()
    .filter((id) => plugins.info(id).interface === "integration");
}

/**
 * V1, first part: the actions an integration declares. Unknown integration:
 * `not_found`; not ready: `unavailable`.
 * @param {PluginCaller | undefined} plugins
 * @param {string} integration
 * @returns {Promise<ActionDef[]>}
 */
export async function actionDefs(plugins, integration) {
  const id = pluginIdOf(integration);
  if (!plugins || !integrationIds(plugins).includes(id)) {
    throw new CommandError(
      "not_found",
      `Integration ${integration} does not exist.`,
    );
  }
  if (plugins.info(id).state !== "ready") {
    throw new CommandError(
      "unavailable",
      `Integration ${integration} is not enabled and ready.`,
    );
  }
  const res = await call(plugins, id, "actions.list", {});
  if (!res.ok) throw pluginFailure(res, `${id} actions.list failed`);
  return Array.isArray(res.actions) ? res.actions : [];
}

/**
 * V1: the action's definition.
 * @param {PluginCaller | undefined} plugins
 * @param {string} integration
 * @param {string} action
 */
export async function actionDef(plugins, integration, action) {
  const def = (await actionDefs(plugins, integration)).find(
    (d) => d.name === action,
  );
  if (!def) {
    throw new CommandError(
      "not_found",
      `Integration ${integration} has no action ${action}.`,
    );
  }
  return def;
}

/**
 * V2: `target` and `content` against the action's schemas.
 * @param {ActionDef} def
 * @param {Record<string, unknown>} target
 * @param {unknown} content
 */
export function checkSchemas(def, target, content) {
  /** @type {{ path: string, message: string }[]} */
  const errors = [];
  for (const [name, schema, value] of /** @type {const} */ ([
    ["target", def.target_schema, target],
    ["content", def.content_schema ?? DEFAULT_CONTENT_SCHEMA, content],
  ])) {
    const res = compileCustomSchema(schema)(value);
    for (const e of res.errors) {
      errors.push({ path: `/${name}${e.path}`, message: e.message });
    }
  }
  if (errors.length > 0) {
    throw new CommandError(
      "invalid",
      `The ${def.name} target or content fails its schema.`,
      { errors },
    );
  }
}

/**
 * V3: `actions.validate`. Resolves with the target to store: the plugin's
 * normalised one when it returns one.
 * @param {PluginCaller} plugins
 * @param {string} integration
 * @param {Draft} draft
 * @returns {Promise<Record<string, unknown>>}
 */
export async function validateDraft(plugins, integration, draft) {
  const id = pluginIdOf(integration);
  const res = await call(plugins, id, "actions.validate", { ...draft });
  if (!res.ok) throw pluginFailure(res, `${id} refused the draft`);
  return res.target && typeof res.target === "object"
    ? res.target
    : draft.target;
}

/**
 * `actions.preview`; null when it fails.
 * @param {PluginCaller} plugins
 * @param {string} integration
 * @param {Draft} draft
 * @returns {Promise<Record<string, unknown> | null>}
 */
export async function previewDraft(plugins, integration, draft) {
  const res = await call(plugins, pluginIdOf(integration), "actions.preview", {
    ...draft,
  });
  return res.ok && res.preview && typeof res.preview === "object"
    ? res.preview
    : null;
}

/**
 * The content to check and store. JSON text for an action whose content is an
 * object is read as that object, because `--content-file` sends the file's
 * text. All other content stays as written, text that looks like JSON included.
 * @param {ActionDef} def
 * @param {unknown} content
 */
function readContent(def, content) {
  if (typeof content !== "string" || def.content_schema?.type !== "object") {
    return content;
  }
  try {
    return JSON.parse(content);
  } catch {
    return content;
  }
}

/**
 * V1 to V3 and the preview, as `outbox.draft` and `outbox.edit` run them.
 * @param {PluginCaller | undefined} plugins
 * @param {string} integration
 * @param {Draft} draft
 */
export async function checkDraft(plugins, integration, draft) {
  const def = await actionDef(plugins, integration, draft.action);
  const content = readContent(def, draft.content);
  checkSchemas(def, draft.target, content);
  const caller = /** @type {PluginCaller} */ (plugins);
  const target = await validateDraft(caller, integration, {
    ...draft,
    content,
  });
  const preview = await previewDraft(caller, integration, {
    ...draft,
    target,
    content,
  });
  return { target, content, preview };
}

/**
 * V1 and V3 again, at submit. A normalised target that differs from the
 * stored one is refused `invalid`, so the action is edited first.
 * @param {PluginCaller | undefined} plugins
 * @param {string} integration
 * @param {Draft} draft
 */
export async function recheckDraft(plugins, integration, draft) {
  await actionDef(plugins, integration, draft.action);
  const target = await validateDraft(
    /** @type {PluginCaller} */ (plugins),
    integration,
    draft,
  );
  if (canonicalize(target) !== canonicalize(draft.target)) {
    throw new CommandError(
      "invalid",
      "The integration changed the target since the draft; edit the action first.",
      { reason: "target changed" },
    );
  }
}

/**
 * Step 4 of the approval step (actions.md): V1 again, then V3 again. A V1
 * failure throws (`unavailable` or `not_found`); a V3 failure is returned as
 * its reason, as the action then moves to `failed`.
 * @param {PluginCaller | undefined} plugins
 * @param {string} integration
 * @param {Draft} draft
 * @returns {Promise<string | null>} Null when the draft still validates.
 */
export async function revalidate(plugins, integration, draft) {
  await actionDef(plugins, integration, draft.action);
  const res = await call(
    /** @type {PluginCaller} */ (plugins),
    pluginIdOf(integration),
    "actions.validate",
    { ...draft },
  );
  if (!res.ok) {
    return typeof res.reason === "string"
      ? res.reason
      : String(res.code ?? "invalid");
  }
  const target =
    res.target && typeof res.target === "object" ? res.target : draft.target;
  return canonicalize(target) === canonicalize(draft.target)
    ? null
    : "the integration changed the target since the draft";
}
