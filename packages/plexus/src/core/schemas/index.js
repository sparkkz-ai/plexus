import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const Ajv2020 = require("ajv/dist/2020");
const addFormats = require("ajv-formats");

const Ajv = typeof Ajv2020 === "function" ? Ajv2020 : Ajv2020.default;
const addFmt =
  typeof addFormats === "function" ? addFormats : addFormats.default;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFS_DIR = path.join(__dirname, "defs");

/**
 * Mapping from clean kind names to canonical schema URIs or $defs pointers.
 * @type {Map<string, string>}
 */
const CLEAN_KIND_MAP = new Map([
  // Data document/file kinds
  ["job", "https://plexus.local/schemas/1/job.schema.json"],
  ["charter", "https://plexus.local/schemas/1/charter.schema.json"],
  ["brief", "https://plexus.local/schemas/1/brief.schema.json"],
  ["report", "https://plexus.local/schemas/1/report.schema.json"],
  ["run", "https://plexus.local/schemas/1/run.schema.json"],
  [
    "action-snapshot",
    "https://plexus.local/schemas/1/action-snapshot.schema.json",
  ],
  [
    "actionSnapshot",
    "https://plexus.local/schemas/1/action-snapshot.schema.json",
  ],
  ["plexus-yaml", "https://plexus.local/schemas/1/plexus-yaml.schema.json"],
  ["plexusYaml", "https://plexus.local/schemas/1/plexus-yaml.schema.json"],
  ["plexus.yaml", "https://plexus.local/schemas/1/plexus-yaml.schema.json"],
  ["settings", "https://plexus.local/schemas/1/settings.schema.json"],
  ["fragment", "https://plexus.local/schemas/1/fragment.schema.json"],
  ["job-type", "https://plexus.local/schemas/1/job-type.schema.json"],
  ["jobType", "https://plexus.local/schemas/1/job-type.schema.json"],
  ["common", "https://plexus.local/schemas/1/common.schema.json"],
  ["server-files", "https://plexus.local/schemas/1/server-files.schema.json"],
  [
    "serverJson",
    "https://plexus.local/schemas/1/server-files.schema.json#/$defs/serverJson",
  ],
  [
    "serverLock",
    "https://plexus.local/schemas/1/server-files.schema.json#/$defs/serverLock",
  ],
  [
    "locationJson",
    "https://plexus.local/schemas/1/server-files.schema.json#/$defs/locationJson",
  ],

  // Plugin kinds
  [
    "extension-manifest",
    "https://plexus.dev/schemas/plugin/extension-manifest.schema.json",
  ],
  [
    "extensionManifest",
    "https://plexus.dev/schemas/plugin/extension-manifest.schema.json",
  ],
  ["overlay", "https://plexus.dev/schemas/plugin/overlay.schema.json"],
  ["protocol", "https://plexus.dev/schemas/plugin/protocol.schema.json"],
  ["host", "https://plexus.dev/schemas/plugin/host.schema.json"],
  ["runtime", "https://plexus.dev/schemas/plugin/runtime.schema.json"],
  ["integration", "https://plexus.dev/schemas/plugin/integration.schema.json"],

  // UX kinds
  ["card-model", "https://plexus.dev/schemas/ux/card-model.v1.json"],
  ["cardModel", "https://plexus.dev/schemas/ux/card-model.v1.json"],
  ["board-config", "https://plexus.dev/schemas/ux/board-config.v1.json"],
  ["boardConfig", "https://plexus.dev/schemas/ux/board-config.v1.json"],
]);

/**
 * Mapping from schema filenames (bare or with directory prefix) to canonical schema URIs.
 * @type {Map<string, string>}
 */
const FILENAME_MAP = new Map([
  // data schemas
  [
    "action-snapshot.schema.json",
    "https://plexus.local/schemas/1/action-snapshot.schema.json",
  ],
  [
    "data/action-snapshot.schema.json",
    "https://plexus.local/schemas/1/action-snapshot.schema.json",
  ],
  ["brief.schema.json", "https://plexus.local/schemas/1/brief.schema.json"],
  [
    "data/brief.schema.json",
    "https://plexus.local/schemas/1/brief.schema.json",
  ],
  ["charter.schema.json", "https://plexus.local/schemas/1/charter.schema.json"],
  [
    "data/charter.schema.json",
    "https://plexus.local/schemas/1/charter.schema.json",
  ],
  ["common.schema.json", "https://plexus.local/schemas/1/common.schema.json"],
  [
    "data/common.schema.json",
    "https://plexus.local/schemas/1/common.schema.json",
  ],
  [
    "fragment.schema.json",
    "https://plexus.local/schemas/1/fragment.schema.json",
  ],
  [
    "data/fragment.schema.json",
    "https://plexus.local/schemas/1/fragment.schema.json",
  ],
  [
    "job-type.schema.json",
    "https://plexus.local/schemas/1/job-type.schema.json",
  ],
  [
    "data/job-type.schema.json",
    "https://plexus.local/schemas/1/job-type.schema.json",
  ],
  ["job.schema.json", "https://plexus.local/schemas/1/job.schema.json"],
  ["data/job.schema.json", "https://plexus.local/schemas/1/job.schema.json"],
  [
    "plexus-yaml.schema.json",
    "https://plexus.local/schemas/1/plexus-yaml.schema.json",
  ],
  [
    "data/plexus-yaml.schema.json",
    "https://plexus.local/schemas/1/plexus-yaml.schema.json",
  ],
  ["report.schema.json", "https://plexus.local/schemas/1/report.schema.json"],
  [
    "data/report.schema.json",
    "https://plexus.local/schemas/1/report.schema.json",
  ],
  ["run.schema.json", "https://plexus.local/schemas/1/run.schema.json"],
  ["data/run.schema.json", "https://plexus.local/schemas/1/run.schema.json"],
  [
    "server-files.schema.json",
    "https://plexus.local/schemas/1/server-files.schema.json",
  ],
  [
    "data/server-files.schema.json",
    "https://plexus.local/schemas/1/server-files.schema.json",
  ],
  [
    "settings.schema.json",
    "https://plexus.local/schemas/1/settings.schema.json",
  ],
  [
    "data/settings.schema.json",
    "https://plexus.local/schemas/1/settings.schema.json",
  ],

  // plugin schemas
  [
    "extension-manifest.schema.json",
    "https://plexus.dev/schemas/plugin/extension-manifest.schema.json",
  ],
  [
    "plugin/extension-manifest.schema.json",
    "https://plexus.dev/schemas/plugin/extension-manifest.schema.json",
  ],
  ["host.schema.json", "https://plexus.dev/schemas/plugin/host.schema.json"],
  [
    "plugin/host.schema.json",
    "https://plexus.dev/schemas/plugin/host.schema.json",
  ],
  [
    "integration.schema.json",
    "https://plexus.dev/schemas/plugin/integration.schema.json",
  ],
  [
    "plugin/integration.schema.json",
    "https://plexus.dev/schemas/plugin/integration.schema.json",
  ],
  [
    "overlay.schema.json",
    "https://plexus.dev/schemas/plugin/overlay.schema.json",
  ],
  [
    "plugin/overlay.schema.json",
    "https://plexus.dev/schemas/plugin/overlay.schema.json",
  ],
  [
    "protocol.schema.json",
    "https://plexus.dev/schemas/plugin/protocol.schema.json",
  ],
  [
    "plugin/protocol.schema.json",
    "https://plexus.dev/schemas/plugin/protocol.schema.json",
  ],
  [
    "runtime.schema.json",
    "https://plexus.dev/schemas/plugin/runtime.schema.json",
  ],
  [
    "plugin/runtime.schema.json",
    "https://plexus.dev/schemas/plugin/runtime.schema.json",
  ],

  // ux schemas
  [
    "board-config.schema.json",
    "https://plexus.dev/schemas/ux/board-config.v1.json",
  ],
  [
    "ux/board-config.schema.json",
    "https://plexus.dev/schemas/ux/board-config.v1.json",
  ],
  [
    "card-model.schema.json",
    "https://plexus.dev/schemas/ux/card-model.v1.json",
  ],
  [
    "ux/card-model.schema.json",
    "https://plexus.dev/schemas/ux/card-model.v1.json",
  ],
]);

/**
 * Global Ajv instance holding all compiled bundled schemas.
 */
const ajv = new Ajv({ allErrors: true, strict: false });
addFmt(ajv);

/** @type {object[]} */
const bundledSchemas = [];

// Load and register all 20 bundled schemas
for (const sub of ["data", "plugin", "ux"]) {
  const dir = path.join(DEFS_DIR, sub);
  if (fs.existsSync(dir)) {
    for (const file of fs.readdirSync(dir)) {
      if (file.endsWith(".schema.json")) {
        const content = fs.readFileSync(path.join(dir, file), "utf8");
        const schema = JSON.parse(content);
        bundledSchemas.push(schema);
        ajv.addSchema(schema, schema.$id);
      }
    }
  }
}

/**
 * Cache of compiled schema validators by input kind string.
 * @type {Map<string, import("ajv").ValidateFunction>}
 */
const validatorCache = new Map();

/**
 * Resolves a kind string to its target schema URI with optional fragment.
 * @param {string} kind
 * @returns {string}
 */
function resolveSchemaUri(kind) {
  if (typeof kind !== "string" || kind.trim() === "") {
    throw new RangeError(`Unknown schema kind: "${kind}"`);
  }

  // 1. Exact match in clean kind map
  if (CLEAN_KIND_MAP.has(kind)) {
    return CLEAN_KIND_MAP.get(kind);
  }

  const hashIdx = kind.indexOf("#");
  const basePart = hashIdx !== -1 ? kind.slice(0, hashIdx) : kind;
  const fragment = hashIdx !== -1 ? kind.slice(hashIdx) : "";

  // 2. Base part in clean kind map
  if (hashIdx !== -1 && CLEAN_KIND_MAP.has(basePart)) {
    const baseUri = CLEAN_KIND_MAP.get(basePart);
    if (baseUri.includes("#")) {
      throw new RangeError(`Unknown schema kind: "${kind}"`);
    }
    return baseUri + fragment;
  }

  // 3. Base part in filename map
  if (FILENAME_MAP.has(basePart)) {
    return FILENAME_MAP.get(basePart) + fragment;
  }

  // 4. Return as-is (e.g., full URI or direct schema $id)
  return kind;
}

/**
 * Retrieves or compiles the validator function for a given kind.
 * @param {string} kind
 * @returns {import("ajv").ValidateFunction}
 */
function getValidator(kind) {
  let validator = validatorCache.get(kind);
  if (validator) {
    return validator;
  }

  const uri = resolveSchemaUri(kind);
  if (Object.hasOwn(Object.prototype, uri)) {
    throw new RangeError(`Unknown schema kind: "${kind}"`);
  }

  try {
    validator = ajv.getSchema(uri);
  } catch {
    validator = undefined;
  }
  if (!validator) {
    throw new RangeError(`Unknown schema kind: "${kind}"`);
  }

  validatorCache.set(kind, validator);
  return validator;
}

/**
 * Escapes a property segment according to RFC 6901 JSON Pointer syntax.
 * @param {string} segment
 * @returns {string}
 */
export function escapeJsonPointer(segment) {
  return String(segment).replace(/~/g, "~0").replace(/\//g, "~1");
}

/**
 * @typedef {object} ValidationError
 * @property {string} pointer RFC 6901 JSON Pointer pointing to failing property/element
 * @property {string} path Alias identical to pointer
 * @property {string} instancePath Raw instancePath from Ajv
 * @property {string} schemaPath Path in the schema that triggered the error
 * @property {string} keyword Ajv validation keyword
 * @property {string} message Human-readable error message
 * @property {Record<string, unknown>} params Keyword parameters from Ajv
 */

/**
 * @typedef {object} ValidationResult
 * @property {boolean} ok True if valid, false if invalid
 * @property {ValidationError[]} errors Structured validation errors
 */

/**
 * Formats raw Ajv errors into structured ValidationError entries.
 * @param {import("ajv").ErrorObject[] | null | undefined} rawErrors
 * @returns {ValidationError[]}
 */
function formatErrors(rawErrors) {
  if (!rawErrors || rawErrors.length === 0) {
    return [];
  }

  return rawErrors.map((err) => {
    let pointer = err.instancePath ?? "";
    if (
      err.keyword === "required" &&
      typeof err.params?.missingProperty === "string"
    ) {
      pointer = `${pointer}/${escapeJsonPointer(err.params.missingProperty)}`;
    } else if (
      err.keyword === "additionalProperties" &&
      typeof err.params?.additionalProperty === "string"
    ) {
      pointer = `${pointer}/${escapeJsonPointer(err.params.additionalProperty)}`;
    }

    return {
      pointer,
      path: pointer,
      instancePath: err.instancePath ?? "",
      schemaPath: err.schemaPath ?? "",
      keyword: err.keyword ?? "",
      message: err.message ?? "validation failed",
      params: err.params ?? {},
    };
  });
}

/**
 * Validates a value against a schema identified by kind.
 *
 * @param {string} kind Clean kind name, schema filename, or full URI (with optional #/$defs/...)
 * @param {unknown} value Value to validate
 * @returns {ValidationResult} Structured validation result
 * @throws {RangeError} If kind does not resolve to a known schema
 */
export function validate(kind, value) {
  const validator = getValidator(kind);
  const ok = validator(value);

  if (ok) {
    return { ok: true, errors: [] };
  }

  return {
    ok: false,
    errors: formatErrors(validator.errors),
  };
}

/**
 * Compiles a custom JSON Schema (Draft 2020-12) and returns a validator function.
 *
 * @param {object | boolean} schemaObject JSON Schema object
 * @returns {(value: unknown) => ValidationResult} Validator function
 */
export function compileCustomSchema(schemaObject) {
  const customAjv = new Ajv({ allErrors: true, strict: false });
  addFmt(customAjv);

  for (const s of bundledSchemas) {
    customAjv.addSchema(s, s.$id);
  }

  const validateFn = customAjv.compile(schemaObject);

  return (value) => {
    const ok = validateFn(value);
    if (ok) {
      return { ok: true, errors: [] };
    }
    return {
      ok: false,
      errors: formatErrors(validateFn.errors),
    };
  };
}

/**
 * Alias for compileCustomSchema.
 */
export const createValidator = compileCustomSchema;
