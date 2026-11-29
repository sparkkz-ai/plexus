// Plugin config subtrees across the settings layers (layers.md 4; data config.md 1).

import {
  LAYER_CORE,
  LAYER_ENV,
  LAYER_LOCAL,
  LAYER_SETTINGS,
} from "../config/index.js";
import { compileCustomSchema, escapeJsonPointer } from "../schemas/index.js";

/**
 * @typedef {Record<string, any>} JsonSchema
 *
 * @typedef {object} PluginConfigSource
 * @property {string} pluginId
 * @property {string} packageId
 * @property {JsonSchema} [pluginSchema] The plugin entry's own `config_schema`.
 * @property {JsonSchema} [packageSchema] The package's `config_schema`.
 *
 * @typedef {object} ConfigFailure
 * @property {"invalid"} code
 * @property {string} pointer JSON Pointer into the effective settings.
 * @property {string} key
 * @property {string} layer The layer the failing value came from.
 * @property {string} message
 *
 * @typedef {object} PluginConfig
 * @property {boolean} ok
 * @property {Record<string, any>} [config] When ok: the validated subtree, the plugin's `init.config`.
 * @property {"config_invalid"} [reason] When not ok: the plugin's `failed` reason.
 * @property {ConfigFailure} [error] When not ok.
 *
 * @typedef {object} ConfigFinding
 * @property {"config"} check Doctor check id.
 * @property {"warn"} severity
 * @property {string} key
 * @property {string} layer
 * @property {string} message
 *
 * @typedef {object} SchemaProblem
 * @property {"M8"} rule
 * @property {"invalid"} code
 * @property {string} pointer JSON Pointer into the schema.
 * @property {string} message
 */

const SECRET_NAME = /_(token|secret|password|key)$/;

/** @param {unknown} v @returns {v is Record<string, any>} */
function isMapping(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * The plugin's own `config_schema`, else the package's (layers.md 4).
 * @param {PluginConfigSource} plugin
 * @returns {JsonSchema | undefined}
 */
export function pluginConfigSchema(plugin) {
  return plugin.pluginSchema ?? plugin.packageSchema;
}

/**
 * @param {unknown} node
 * @returns {unknown}
 */
function defaultsOf(node) {
  if (!isMapping(node)) return undefined;
  /** @type {any} */
  let value =
    node.default === undefined ? undefined : structuredClone(node.default);
  if (isMapping(node.properties) && (value === undefined || isMapping(value))) {
    for (const [k, sub] of Object.entries(node.properties)) {
      const d = defaultsOf(sub);
      if (d === undefined) continue;
      value ??= {};
      if (!Object.hasOwn(value, k)) value[k] = d;
    }
  }
  return value;
}

/**
 * The `default` values of a config schema as a settings subtree: a node's own
 * `default` first, then its properties' defaults for keys it does not set.
 * @param {JsonSchema} schema
 * @returns {Record<string, any>}
 */
export function schemaDefaults(schema) {
  const value = defaultsOf(schema);
  return isMapping(value) ? value : {};
}

/**
 * The package layer of the settings merge (config.md 1, layer 2), for
 * `loadSettings({packageDefaults})`. Give plugins in package install order.
 * @param {PluginConfigSource[]} plugins
 * @returns {{ packageId: string, pluginId: string, defaults: Record<string, any> }[]}
 */
export function pluginPackageDefaults(plugins) {
  return plugins.map((p) => {
    const schema = pluginConfigSchema(p);
    return {
      packageId: p.packageId,
      pluginId: p.pluginId,
      defaults: schema ? schemaDefaults(schema) : {},
    };
  });
}

/**
 * @param {unknown} node
 * @param {string} pointer
 * @param {SchemaProblem[]} problems
 */
function walkSecretNames(node, pointer, problems) {
  if (!isMapping(node)) return;
  for (const kw of [
    "properties",
    "patternProperties",
    "$defs",
    "definitions",
  ]) {
    if (!isMapping(node[kw])) continue;
    for (const [name, sub] of Object.entries(node[kw])) {
      const at = `${pointer}/${kw}/${escapeJsonPointer(name)}`;
      if (
        kw === "properties" &&
        SECRET_NAME.test(name) &&
        !(
          isMapping(sub) &&
          sub["x-secret-name"] === true &&
          (sub.type === undefined || sub.type === "string")
        )
      ) {
        problems.push({
          rule: "M8",
          code: "invalid",
          pointer: at,
          message: `property ${name} looks like a secret; config holds only a secret name, a string marked "x-secret-name": true`,
        });
      }
      walkSecretNames(sub, at, problems);
    }
  }
  for (const kw of [
    "items",
    "additionalProperties",
    "not",
    "if",
    "then",
    "else",
  ]) {
    walkSecretNames(node[kw], `${pointer}/${kw}`, problems);
  }
  for (const kw of ["allOf", "anyOf", "oneOf", "prefixItems"]) {
    if (!Array.isArray(node[kw])) continue;
    /** @type {unknown[]} */ (node[kw]).forEach((sub, i) => {
      walkSecretNames(sub, `${pointer}/${kw}/${i}`, problems);
    });
  }
}

/**
 * Manifest rule M8 for a config schema: valid JSON Schema with root
 * `type: object`, and no secret-named property unless it holds a secret
 * name marked `"x-secret-name": true` (plugin README 2.5; layers.md 4).
 * @param {unknown} schema
 * @returns {SchemaProblem[]}
 */
export function checkConfigSchema(schema) {
  if (!isMapping(schema) || schema.type !== "object") {
    return [
      {
        rule: "M8",
        code: "invalid",
        pointer: "/type",
        message: "config schema root must have type object",
      },
    ];
  }
  try {
    compileCustomSchema(schema);
  } catch (e) {
    return [
      {
        rule: "M8",
        code: "invalid",
        pointer: "",
        message: `config schema is not valid JSON Schema: ${/** @type {Error} */ (e).message}`,
      },
    ];
  }
  /** @type {SchemaProblem[]} */
  const problems = [];
  walkSecretNames(schema, "", problems);
  return problems;
}

/** @type {WeakMap<object, ReturnType<typeof compileCustomSchema>>} */
const validators = new WeakMap();

/** @param {JsonSchema} schema */
function validatorFor(schema) {
  let fn = validators.get(schema);
  if (!fn) {
    fn = compileCustomSchema(schema);
    validators.set(schema, fn);
  }
  return fn;
}

/** @param {string} layer */
function rank(layer) {
  if (layer === LAYER_ENV) return 4;
  if (layer === LAYER_LOCAL) return 3;
  if (layer === LAYER_SETTINGS) return 2;
  if (layer === LAYER_CORE) return 0;
  return 1;
}

/**
 * The layer a key's value came from: the key itself, else the nearest
 * ancestor within the subtree, else the highest layer among its
 * descendants, else among the subtree's, else `fallback`. For a required
 * key no layer sets, that is the highest layer setting any key under the
 * same `plugins.<id>`, else the package layer (config.md 1).
 * @param {Record<string, string>} sources
 * @param {string} key
 * @param {string} subtree
 * @param {string} fallback
 */
function layerOf(sources, key, subtree, fallback) {
  for (let k = key; ; k = k.slice(0, k.lastIndexOf("."))) {
    if (Object.hasOwn(sources, k)) return sources[k];
    if (k === subtree || !k.includes(".")) break;
  }
  for (const prefix of [key, subtree]) {
    const layers = Object.entries(sources)
      .filter(([k]) => k.startsWith(`${prefix}.`))
      .map(([, l]) => l);
    if (layers.length > 0) {
      return layers.reduce((a, b) => (rank(b) > rank(a) ? b : a));
    }
  }
  return fallback;
}

/** @param {string} pointer */
function pointerToKey(pointer) {
  return pointer
    .split("/")
    .slice(1)
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"))
    .join(".");
}

/**
 * Validates each plugin's merged `plugins.<id>` subtree against its config
 * schema; the valid subtree is its `init.config` (layers.md 4). A failure is
 * reported with its JSON Pointer and layer, and the plugin fails with reason
 * `config_invalid` (config.md 1). Keys for a plugin that is not installed
 * are doctor `config` warnings.
 * @param {{ settings: Record<string, any>, sources: Record<string, string>, plugins: PluginConfigSource[] }} input
 * @returns {{ plugins: Map<string, PluginConfig>, findings: ConfigFinding[] }}
 */
export function pluginSettings({ settings, sources, plugins }) {
  const all = isMapping(settings.plugins) ? settings.plugins : {};
  /** @type {Map<string, PluginConfig>} */
  const out = new Map();
  for (const plugin of plugins) {
    const id = plugin.pluginId;
    const value = structuredClone(isMapping(all[id]) ? all[id] : {});
    const schema = pluginConfigSchema(plugin);
    const result = schema
      ? validatorFor(schema)(value)
      : { ok: true, errors: [] };
    if (result.ok) {
      out.set(id, { ok: true, config: value });
      continue;
    }
    const err = result.errors[0];
    const pointer = `/plugins/${escapeJsonPointer(id)}${err.pointer}`;
    const key = pointerToKey(pointer);
    const layer = layerOf(
      sources,
      key,
      `plugins.${id}`,
      `package ${plugin.packageId}`,
    );
    out.set(id, {
      ok: false,
      reason: "config_invalid",
      error: {
        code: "invalid",
        pointer,
        key,
        layer,
        message: `${layer}: ${key} ${err.message}`,
      },
    });
  }

  const installed = new Set(plugins.map((p) => p.pluginId));
  /** @type {ConfigFinding[]} */
  const findings = [];
  for (const id of Object.keys(all).sort()) {
    if (installed.has(id)) continue;
    const key = `plugins.${id}`;
    const layer = layerOf(sources, key, key, LAYER_CORE);
    findings.push({
      check: "config",
      severity: "warn",
      key,
      layer,
      message: `${layer}: ${key} is set but plugin ${id} is not installed`,
    });
  }
  return { plugins: out, findings };
}
