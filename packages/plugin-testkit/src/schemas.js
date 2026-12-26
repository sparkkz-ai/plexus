import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const Ajv2020Module = require("ajv/dist/2020");
const addFormatsModule = require("ajv-formats");

/** @type {any} */
const Ajv2020 =
  typeof Ajv2020Module === "function" ? Ajv2020Module : Ajv2020Module.default;
/** @type {any} */
const addFormats =
  typeof addFormatsModule === "function"
    ? addFormatsModule
    : addFormatsModule.default;

// The published kit holds its own copy (scripts/copy-schemas.js, run by
// `npm pack`); in the repository the kit reads the main package's files.
const BUNDLED = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "schemas",
);
const CORE = path.resolve(BUNDLED, "../../../plexus/src/core");
const DIRS = fs.existsSync(BUNDLED)
  ? {
      api: path.join(BUNDLED, "api"),
      data: path.join(BUNDLED, "data"),
      plugin: path.join(BUNDLED, "plugin"),
    }
  : {
      api: path.join(CORE, "registry"),
      data: path.join(CORE, "schemas/defs/data"),
      plugin: path.join(CORE, "schemas/defs/plugin"),
    };

export const PLUGIN_BASE = "https://plexus.dev/schemas/plugin/";
export const JOB_TYPE_ID =
  "https://plexus.local/schemas/1/job-type.schema.json";

/**
 * @param {"api" | "data" | "plugin"} kind
 * @param {string} file
 */
function readJson(kind, file) {
  return JSON.parse(fs.readFileSync(path.join(DIRS[kind], file), "utf8"));
}

/** @type {any} */
let ajv;

/** Creates a fresh 2020-12 validator with the formats plugin. */
export function createAjv() {
  const instance = new Ajv2020({ allErrors: true, strict: false });
  addFormats(instance);
  return instance;
}

/** The shared validator holding every bundled schema. */
export function getAjv() {
  if (!ajv) {
    ajv = createAjv();
    for (const file of fs.readdirSync(DIRS.plugin).sort()) {
      if (file.endsWith(".schema.json"))
        ajv.addSchema(readJson("plugin", file));
    }
    ajv.addSchema(readJson("data", "common.schema.json"));
    ajv.addSchema(readJson("data", "job-type.schema.json"));
  }
  return ajv;
}

/** @type {Map<string, any>} */
const compiled = new Map();

/**
 * A compiled validator for a schema reference such as
 * `protocol.schema.json#/$defs/response`.
 * @param {string} ref
 * @returns {any}
 */
export function validatorFor(ref) {
  const uri = ref.startsWith("https:") ? ref : `${PLUGIN_BASE}${ref}`;
  let fn = compiled.get(uri);
  if (!fn) {
    fn = getAjv().compile({ $ref: uri });
    compiled.set(uri, fn);
  }
  return fn;
}

/**
 * Validates and returns the first error as `{field, message}`, or null.
 * @param {string} ref
 * @param {unknown} value
 */
export function firstError(ref, value) {
  const fn = validatorFor(ref);
  if (fn(value)) return null;
  const err = fn.errors?.[0];
  const extra =
    err?.keyword === "additionalProperties"
      ? ` (${err.params.additionalProperty})`
      : "";
  return {
    field: err?.instancePath ?? "",
    message: `${err?.instancePath || "/"} ${err?.message ?? "is invalid"}${extra}`,
    errors: fn.errors ?? [],
  };
}

/** @type {any} */
let registry;

/** The command registry. */
export function getRegistry() {
  if (!registry) registry = readJson("api", "registry.json");
  return registry;
}

/**
 * Resolves a JSON pointer `$ref` inside the bundled plugin schemas.
 * @param {string} ref e.g. `host.schema.json#/$defs/spawnParams`
 * @param {string} [base] file the ref is relative to
 * @returns {{schema: any, file: string} | null}
 */
export function resolveRef(ref, base = "protocol.schema.json") {
  const [file, pointer = ""] = ref.split("#");
  const target = file || base;
  let node = readCached(target);
  for (const part of pointer.split("/").filter(Boolean)) {
    node = node?.[part.replace(/~1/g, "/").replace(/~0/g, "~")];
  }
  return node === undefined ? null : { schema: node, file: target };
}

/** @type {Map<string, any>} */
const raw = new Map();

/** @param {string} file */
function readCached(file) {
  let doc = raw.get(file);
  if (!doc) {
    doc = readJson("plugin", file);
    raw.set(file, doc);
  }
  return doc;
}
