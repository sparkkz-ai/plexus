// The rules of the schema-driven plugin settings form (ux/settings.md
// section 1.2), kept free of the DOM so they can be tested in Node.
//
// A plugin's `config.schema.json` (JSON Schema 2020-12) is read as far as a
// form can draw it: string, number, integer, boolean, enum, arrays of
// scalars, objects (fieldsets) and maps (`additionalProperties`). Anything
// else, or an object holding keys its schema does not name, is a `yaml`
// field: a small YAML text area for that sub-tree.

/**
 * @typedef {"string" | "number" | "integer" | "boolean" | "enum" | "list" | "object" | "map" | "yaml"} Kind
 *
 * @typedef {object} Field
 * @property {string} key The property name (the last path segment).
 * @property {string[]} path From the plugin's settings root.
 * @property {Kind} kind
 * @property {string} help The schema's `description`.
 * @property {boolean} required
 * @property {unknown} default
 * @property {unknown} example First entry of the schema's `examples`.
 * @property {Record<string, any>} schema
 * @property {unknown[]} [options] For `enum`, and the item options of a list.
 * @property {Kind} [item] The item kind of a `list`, the value kind of a `map`.
 * @property {Field[]} [children] For `object`.
 * @property {string | null} layer `local` or `env` when a higher layer than
 *   the one the form writes sets the value; else null.
 */

/** Nesting deeper than this is a YAML field. */
export const MAX_DEPTH = 4;

const SCALARS = new Set(["string", "number", "integer", "boolean"]);
const COMPLEX = ["$ref", "oneOf", "anyOf", "allOf", "not", "if", "then"];

/** @param {unknown} v @returns {v is Record<string, any>} */
export function isMapping(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** @param {unknown} v */
const isScalar = (v) =>
  v === null || ["string", "number", "boolean"].includes(typeof v);

/**
 * The schema's type: its `type`, or the first non-null one of a list.
 * @param {Record<string, any>} schema
 * @returns {string | undefined}
 */
function typeOf(schema) {
  const t = schema.type;
  if (typeof t === "string") return t;
  if (Array.isArray(t)) return t.find((x) => x !== "null");
  return undefined;
}

/**
 * The kind of a scalar-valued schema, else null.
 * @param {unknown} schema
 * @returns {"string" | "number" | "integer" | "boolean" | "enum" | null}
 */
function scalarKind(schema) {
  if (!isMapping(schema) || COMPLEX.some((k) => k in schema)) return null;
  if (Array.isArray(schema.enum)) {
    return schema.enum.length > 0 && schema.enum.every(isScalar)
      ? "enum"
      : null;
  }
  const t = typeOf(schema);
  return t !== undefined && SCALARS.has(t)
    ? /** @type {"string" | "number" | "integer" | "boolean"} */ (t)
    : null;
}

/**
 * How a schema is drawn.
 * @param {unknown} schema
 * @param {number} [depth]
 * @returns {Kind}
 */
export function classify(schema, depth = 0) {
  if (!isMapping(schema) || depth > MAX_DEPTH) return "yaml";
  if (COMPLEX.some((k) => k in schema)) return "yaml";
  const scalar = scalarKind(schema);
  if (scalar) return scalar;
  const t = typeOf(schema);
  if (t === "array") return scalarKind(schema.items) ? "list" : "yaml";
  if (t === "object" || (t === undefined && isMapping(schema.properties))) {
    if (isMapping(schema.properties) && Object.keys(schema.properties).length) {
      return "object";
    }
    return isMapping(schema.additionalProperties) &&
      scalarKind(schema.additionalProperties)
      ? "map"
      : "yaml";
  }
  return "yaml";
}

/**
 * The value at `path`, or undefined.
 * @param {unknown} root @param {string[]} path
 */
export function valueAt(root, path) {
  /** @type {unknown} */
  let node = root;
  for (const seg of path) {
    if (!isMapping(node) || !Object.hasOwn(node, seg)) return undefined;
    node = node[seg];
  }
  return node;
}

/**
 * The fields of an object schema, for `values` (the settings of the plugin,
 * as set). An object whose value holds a key the schema does not name, and
 * that allows more, is drawn as YAML so a save cannot drop that key.
 * @param {Record<string, any>} schema
 * @param {unknown} values
 * @param {Record<string, string>} [layers] Layer of each set leaf, by dotted path.
 * @param {string[]} [path]
 * @param {number} [depth]
 * @returns {Field[]}
 */
export function buildFields(schema, values, layers = {}, path = [], depth = 0) {
  const props = isMapping(schema.properties) ? schema.properties : {};
  const required = new Set(
    Array.isArray(schema.required) ? schema.required : [],
  );
  return Object.entries(props).map(([key, sub]) => {
    const at = [...path, key];
    let kind = classify(sub, depth + 1);
    const current = valueAt(values, at);
    if (
      kind === "object" &&
      isMapping(current) &&
      sub.additionalProperties !== false &&
      Object.keys(current).some((k) => !Object.hasOwn(sub.properties, k))
    ) {
      kind = "yaml";
    }
    /** @type {Field} */
    const field = {
      key,
      path: at,
      kind,
      help: typeof sub.description === "string" ? sub.description : "",
      required: required.has(key),
      default: sub.default,
      example: Array.isArray(sub.examples) ? sub.examples[0] : undefined,
      schema: sub,
      layer: layerOf(layers, at),
    };
    if (kind === "enum") field.options = sub.enum;
    if (kind === "list") {
      field.item = /** @type {Kind} */ (scalarKind(sub.items));
      if (field.item === "enum") field.options = sub.items.enum;
    }
    if (kind === "map") {
      field.item = /** @type {Kind} */ (scalarKind(sub.additionalProperties));
      if (field.item === "enum") field.options = sub.additionalProperties.enum;
    }
    if (kind === "object") {
      field.children = buildFields(sub, values, layers, at, depth + 1);
    }
    return field;
  });
}

/**
 * `local` or `env` when a layer above the user settings file sets the key or
 * anything under it: a change saved to the settings file would not show.
 * @param {Record<string, string>} layers
 * @param {string[]} path
 * @returns {string | null}
 */
function layerOf(layers, path) {
  const key = path.join(".");
  let found = null;
  for (const [k, layer] of Object.entries(layers)) {
    if (k !== key && !k.startsWith(`${key}.`) && !key.startsWith(`${k}.`)) {
      continue;
    }
    if (layer === "env") return "env";
    if (layer === "local") found = "local";
  }
  return found;
}

/**
 * The settings of one plugin, as set, from `config.show {key: plugins.<id>}`:
 * a leaf per dotted key, rebuilt as a tree (a dot in a map key cannot be told
 * from a nesting, so such a key reads as nested).
 * @param {Record<string, { value: unknown, layer: string }>} shown
 * @param {string} id
 * @returns {{ values: Record<string, any>, layers: Record<string, string> }}
 */
export function settingsOf(shown, id) {
  const prefix = `plugins.${id}.`;
  /** @type {Record<string, any>} */
  const values = {};
  /** @type {Record<string, string>} */
  const layers = {};
  for (const [dotted, { value, layer }] of Object.entries(shown)) {
    if (!dotted.startsWith(prefix)) continue;
    const rest = dotted.slice(prefix.length);
    layers[rest] = layer;
    const segments = rest.split(".");
    /** @type {Record<string, any>} */
    let node = values;
    for (const seg of segments.slice(0, -1)) {
      if (!isMapping(node[seg])) node[seg] = {};
      node = node[seg];
    }
    node[segments[segments.length - 1]] = value;
  }
  return { values, layers };
}

/**
 * Typed value of a text entry, or why it is not one. Empty text is unset
 * (`value: undefined`).
 * @param {Record<string, any>} schema
 * @param {Kind} kind
 * @param {string} text
 * @returns {{ ok: true, value: unknown } | { ok: false, message: string }}
 */
export function parseEntry(schema, kind, text) {
  if (text.trim() === "") return { ok: true, value: undefined };
  if (kind === "enum") {
    const hit = (schema.enum ?? []).find(
      (/** @type {unknown} */ o) => String(o) === text,
    );
    return hit === undefined
      ? { ok: false, message: "Not one of the allowed values." }
      : { ok: true, value: hit };
  }
  if (kind === "boolean") {
    return text === "true" || text === "false"
      ? { ok: true, value: text === "true" }
      : { ok: false, message: "Choose true or false." };
  }
  if (kind === "number" || kind === "integer") {
    const n = Number(text);
    if (!Number.isFinite(n)) return { ok: false, message: "Not a number." };
    if (kind === "integer" && !Number.isInteger(n)) {
      return { ok: false, message: "Not a whole number." };
    }
    if (typeof schema.minimum === "number" && n < schema.minimum) {
      return { ok: false, message: `At least ${schema.minimum}.` };
    }
    if (typeof schema.maximum === "number" && n > schema.maximum) {
      return { ok: false, message: `At most ${schema.maximum}.` };
    }
    return { ok: true, value: n };
  }
  if (typeof schema.minLength === "number" && text.length < schema.minLength) {
    return { ok: false, message: `At least ${schema.minLength} characters.` };
  }
  if (typeof schema.maxLength === "number" && text.length > schema.maxLength) {
    return { ok: false, message: `At most ${schema.maxLength} characters.` };
  }
  if (typeof schema.pattern === "string") {
    try {
      if (!new RegExp(schema.pattern, "u").test(text)) {
        return { ok: false, message: "Not in the expected form." };
      }
    } catch {
      // A pattern the page cannot read is left to the server.
    }
  }
  return { ok: true, value: text };
}

/**
 * `value` without unset members: `undefined` entries and empty mappings go.
 * Lists are kept as they are (an empty list is a value).
 * @param {unknown} value
 * @returns {unknown}
 */
export function prune(value) {
  if (Array.isArray(value)) return value;
  if (!isMapping(value)) return value;
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const p = prune(v);
    if (p !== undefined) out[k] = p;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

/**
 * Whether two settings values are the same.
 * @param {unknown} a @param {unknown} b
 */
export function same(a, b) {
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}

/** @param {unknown} v @returns {unknown} */
function sorted(v) {
  if (Array.isArray(v)) return v.map(sorted);
  if (!isMapping(v)) return v;
  return Object.fromEntries(
    Object.keys(v)
      .sort()
      .map((k) => [k, sorted(v[k])]),
  );
}

/**
 * The `config.set` calls that turn the settings `before` into `after`: one
 * per top-level property that changed, with `null` to remove one that is now
 * unset.
 * @param {string} id The plugin id.
 * @param {Record<string, any>} before
 * @param {Record<string, any>} after
 * @returns {{ key: string, value: unknown }[]}
 */
export function saveCalls(id, before, after) {
  const calls = [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of [...keys].sort()) {
    const a = prune(after[key]);
    if (same(prune(before[key]), a)) continue;
    calls.push({
      key: `plugins.${id}.${key}`,
      value: a === undefined ? null : a,
    });
  }
  return calls;
}

/**
 * The server's refusal as messages by field path. `details.errors` lists
 * `{key, message}` with dotted keys under `plugins.<id>.`; the rest goes under
 * the empty path.
 * @param {string} id
 * @param {{ message: string, details?: Record<string, any> }} error
 * @returns {Map<string, string>}
 */
export function fieldErrors(id, error) {
  /** @type {Map<string, string>} */
  const out = new Map();
  const prefix = `plugins.${id}.`;
  const list = Array.isArray(error.details?.errors) ? error.details.errors : [];
  for (const e of list) {
    if (typeof e?.key === "string" && e.key.startsWith(prefix)) {
      const path = e.key.slice(prefix.length);
      if (!out.has(path)) out.set(path, String(e.message));
    }
  }
  if (out.size === 0) out.set("", error.message);
  return out;
}

/**
 * The plugin's secrets as rows: name, whether the store has a value, and
 * whether the plugin needs it.
 * @param {{ name: string, required: boolean, label?: string }[]} declared
 * @param {{ name: string, present: boolean }[]} listed `secret.list`
 */
export function secretRows(declared, listed) {
  const present = new Map(listed.map((s) => [s.name, s.present]));
  return declared.map((d) => ({
    name: d.name,
    ...(d.label ? { label: d.label } : {}),
    required: d.required,
    present: present.get(d.name) === true,
  }));
}
