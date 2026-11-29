// Loads the registry copy (`registry.json`, checked against `spec/api/` by
// PD2) and compiles each command's `args` schema.

import fs from "node:fs";
import { createRequire } from "node:module";
import { escapeJsonPointer } from "../schemas/index.js";

const require = createRequire(import.meta.url);
const Ajv2020Module = require("ajv/dist/2020");
const addFormatsModule = require("ajv-formats");
/** @type {typeof import("ajv").default} */
const Ajv =
  typeof Ajv2020Module === "function" ? Ajv2020Module : Ajv2020Module.default;
const addFormats =
  typeof addFormatsModule === "function"
    ? addFormatsModule
    : addFormatsModule.default;

/** The `$id` the shared `$defs` are registered under. */
const DEFS_ID = "https://plexus.local/api/1/registry-defs.json";

/**
 * @typedef {"read" | "local" | "review" | "user" | "client"} Effect
 * @typedef {"agent" | "reviewer" | "user"} CredentialKind
 * @typedef {"cli" | "mcp" | "http"} Transport
 *
 * @typedef {object} CommandEntry One `commands[]` entry (API README 1.1).
 * @property {string} name
 * @property {string} group
 * @property {string} cli
 * @property {string[]} positional
 * @property {string} summary
 * @property {Effect} effect
 * @property {CredentialKind[]} [callers]
 * @property {Transport[]} transport
 * @property {Record<string, any>} args
 * @property {Record<string, any>} result
 * @property {{ code: string, when: string }[]} errors
 * @property {"yes" | "keyed" | "no"} idempotent
 * @property {boolean} paginated
 * @property {string} since
 * @property {{ input: Record<string, unknown>, output: unknown }} example
 *
 * @typedef {object} Registry
 * @property {number} api
 * @property {string} version
 * @property {Record<string, string[]>} effects
 * @property {Record<string, { http: number, http_unauthenticated?: number, exit: number }>} errors
 * @property {Record<string, unknown>} groups
 * @property {Record<string, unknown>} $defs
 * @property {CommandEntry[]} commands
 *
 * @typedef {object} ArgsError
 * @property {string} path JSON Pointer into the input.
 * @property {string} message
 */

/** @param {any} value @returns {any} */
function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

/** @type {Registry} */
export const REGISTRY = deepFreeze(
  JSON.parse(
    fs.readFileSync(new URL("./registry.json", import.meta.url), "utf8"),
  ),
);

/**
 * Rewrites `#/$defs/...` references to the registered `$defs` document.
 * @param {any} schema
 * @returns {any}
 */
function rebase(schema) {
  if (Array.isArray(schema)) return schema.map(rebase);
  if (!schema || typeof schema !== "object") return schema;
  /** @type {Record<string, any>} */
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    out[k] =
      k === "$ref" && typeof v === "string" && v.startsWith("#/")
        ? `${DEFS_ID}${v}`
        : rebase(v);
  }
  return out;
}

/**
 * The credential kinds a command accepts: its `callers`, which are derived
 * from `effect` unless the entry states an exception (1.1).
 * @param {Registry} registry
 * @param {CommandEntry} entry
 * @returns {readonly string[]}
 */
export function callersOf(registry, entry) {
  return entry.callers ?? registry.effects[entry.effect] ?? [];
}

/**
 * Indexes a registry and compiles validators on first use.
 * @param {Registry} [registry]
 */
export function loadRegistry(registry = REGISTRY) {
  /** @type {Map<string, CommandEntry>} */
  const byName = new Map(registry.commands.map((c) => [c.name, c]));
  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);
  ajv.addSchema(rebase({ $defs: registry.$defs }), DEFS_ID);
  /** @type {Map<string, import("ajv").ValidateFunction>} */
  const validators = new Map();

  /** @param {CommandEntry} entry */
  function validatorOf(entry) {
    let fn = validators.get(entry.name);
    if (!fn) {
      fn = ajv.compile(rebase(entry.args));
      validators.set(entry.name, fn);
    }
    return fn;
  }

  return {
    registry,
    /** @param {unknown} name */
    get(name) {
      return typeof name === "string" ? byName.get(name) : undefined;
    },
    /** @returns {CommandEntry[]} */
    list() {
      return registry.commands;
    },
    /** @param {CommandEntry} entry */
    callers(entry) {
      return callersOf(registry, entry);
    },
    /**
     * Step 5: checks an input against the command's `args`.
     * @param {CommandEntry} entry
     * @param {unknown} input
     * @returns {ArgsError[]} Empty when the input is valid.
     */
    validateArgs(entry, input) {
      const fn = validatorOf(entry);
      if (fn(input)) return [];
      return (fn.errors ?? []).map((err) => {
        let pointer = err.instancePath ?? "";
        const p = /** @type {Record<string, unknown>} */ (err.params ?? {});
        if (
          err.keyword === "required" &&
          typeof p.missingProperty === "string"
        ) {
          pointer = `${pointer}/${escapeJsonPointer(p.missingProperty)}`;
        } else if (
          err.keyword === "additionalProperties" &&
          typeof p.additionalProperty === "string"
        ) {
          pointer = `${pointer}/${escapeJsonPointer(p.additionalProperty)}`;
        }
        return { path: pointer, message: err.message ?? "is not valid" };
      });
    },
  };
}

/** @typedef {ReturnType<typeof loadRegistry>} LoadedRegistry */
