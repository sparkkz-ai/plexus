import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import {
  createAjv,
  firstError,
  getAjv,
  getRegistry,
  JOB_TYPE_ID,
  PLUGIN_BASE,
} from "./schemas.js";
import { satisfiesRange } from "./semver.js";

export const MANIFEST_FILE = "plexus-extension.yaml";

/** README 3.2: prefixes the server marks as session identity. */
export const SESSION_IDENTITY_PREFIXES = Object.freeze([
  "ORCA_",
  "CLAUDE",
  "TMUX",
  "TERM_SESSION_ID",
  "VSCODE_",
]);

/** The running version (plan section 2: one version for all packages). */
export const KIT_VERSION = JSON.parse(
  fs.readFileSync(
    path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "package.json",
    ),
    "utf8",
  ),
).version;

/**
 * @typedef {{rule: string, code: "invalid" | "conflict", reason: string, field?: string, disabled?: boolean}} Problem
 * @typedef {{ok: boolean, manifest: any, problems: Problem[]}} ManifestResult
 */

/**
 * Splits YAML front matter from a Markdown file.
 * @param {string} text
 * @returns {{data: any, error?: string}}
 */
export function frontMatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { data: null, error: "no front matter" };
  try {
    return { data: YAML.parse(m[1], { version: "1.2" }) };
  } catch (err) {
    return { data: null, error: /** @type {Error} */ (err).message };
  }
}

/** @param {string} name */
function escapePointer(name) {
  return name.replace(/~/g, "~0").replace(/\//g, "~1");
}

/**
 * Turns Ajv errors into one problem per field.
 * @param {any[]} errors
 * @returns {{field: string, message: string}[]}
 */
function schemaProblems(errors) {
  /** @type {Map<string, string>} */
  const byField = new Map();
  for (const err of errors) {
    let field = err.instancePath;
    if (err.keyword === "additionalProperties") {
      field = `${field}/${escapePointer(err.params.additionalProperty)}`;
    }
    if (!byField.has(field))
      byField.set(field, `${field || "/"} ${err.message}`);
  }
  return [...byField].map(([field, message]) => ({ field, message }));
}

/**
 * Whether `child` is `parent` or inside it.
 * @param {string} parent @param {string} child
 */
export function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Validates a package manifest against README 2.5, rules M1 to M12.
 * @param {string} pkgDir
 * @param {{plexusVersion?: string, installedPluginIds?: string[], core?: boolean}} [options]
 * @returns {ManifestResult}
 */
export function validateManifest(pkgDir, options = {}) {
  const plexusVersion = options.plexusVersion ?? KIT_VERSION;
  /** @type {Problem[]} */
  const problems = [];
  /**
   * @param {string} rule @param {string} reason @param {string} [field]
   * @param {Partial<Problem>} [extra]
   */
  const add = (rule, reason, field, extra = {}) => {
    problems.push({
      rule,
      code: rule === "M5" ? "conflict" : "invalid",
      reason,
      ...(field === undefined ? {} : { field }),
      ...extra,
    });
  };
  const done = () => ({
    ok: problems.every((p) => p.rule === "M10"),
    manifest,
    problems,
  });

  /** @type {any} */
  let manifest = null;

  // M1: parse and schema.
  let text;
  try {
    text = fs.readFileSync(path.join(pkgDir, MANIFEST_FILE), "utf8");
  } catch {
    add("M1", `${MANIFEST_FILE} not found`, "");
    return done();
  }
  const doc = YAML.parseDocument(text, { version: "1.2", prettyErrors: false });
  if (doc.errors.length > 0) {
    add("M1", `YAML: ${doc.errors[0].message}`, "");
    return done();
  }
  manifest = doc.toJS();
  const validate = getAjv().getSchema(
    `${PLUGIN_BASE}extension-manifest.schema.json`,
  );
  if (!validate(manifest)) {
    for (const { field, message } of schemaProblems(validate.errors ?? [])) {
      add(/^\/fragments\/\d+\/roles/.test(field) ? "M7" : "M1", message, field);
    }
    return done();
  }
  const plugins = /** @type {any[]} */ (manifest.plugins ?? []);
  plugins.forEach((plugin, i) => {
    (plugin.env_passthrough ?? []).forEach((/** @type {string} */ name, j) => {
      if (SESSION_IDENTITY_PREFIXES.some((p) => name.startsWith(p))) {
        add(
          "M1",
          `env_passthrough ${name} has a session-identity prefix`,
          `/plugins/${i}/env_passthrough/${j}`,
        );
      }
    });
  });
  if (problems.length > 0) return done();

  // M2: requires.plexus.
  const range = manifest.requires.plexus;
  const satisfied = satisfiesRange(plexusVersion, range);
  if (satisfied === null) {
    add(
      "M2",
      `requires.plexus is not a valid range: ${range}`,
      "/requires/plexus",
    );
  } else if (!satisfied) {
    add("M2", `needs Plexus ${range}`, "/requires/plexus");
  }

  // M3: paths.
  let pkgReal;
  try {
    pkgReal = fs.realpathSync(pkgDir);
  } catch {
    pkgReal = path.resolve(pkgDir);
  }
  /** @type {[string, string, "file" | "dir"][]} */
  const paths = [];
  (manifest.skills ?? []).forEach((/** @type {string} */ p, i) => {
    paths.push([`/skills/${i}`, p, "dir"]);
  });
  (manifest.fragments ?? []).forEach((/** @type {any} */ f, i) => {
    paths.push([`/fragments/${i}/file`, f.file, "file"]);
  });
  (manifest.overlays ?? []).forEach((/** @type {string} */ p, i) => {
    paths.push([`/overlays/${i}`, p, "file"]);
  });
  (manifest.job_types ?? []).forEach((/** @type {string} */ p, i) => {
    paths.push([`/job_types/${i}`, p, "file"]);
  });
  if (manifest.config_schema) {
    paths.push(["/config_schema", manifest.config_schema, "file"]);
  }
  plugins.forEach((plugin, i) => {
    const key = plugin.entry.node !== undefined ? "node" : "command";
    paths.push([`/plugins/${i}/entry/${key}`, plugin.entry[key], "file"]);
    if (plugin.config_schema) {
      paths.push([`/plugins/${i}/config_schema`, plugin.config_schema, "file"]);
    }
  });
  (manifest.dashboard ?? []).forEach((/** @type {any} */ c, i) => {
    if (c.type === "cardRenderer")
      paths.push([`/dashboard/${i}/module`, c.module, "file"]);
  });
  /** @type {Map<string, string>} */
  const resolved = new Map();
  for (const [field, rel, kind] of paths) {
    if (
      path.isAbsolute(rel) ||
      /^[A-Za-z]:/.test(rel) ||
      rel.split(/[/\\]/).includes("..")
    ) {
      add("M3", `${rel} must be relative without ..`, field);
      continue;
    }
    let real;
    try {
      real = fs.realpathSync(path.join(pkgReal, rel));
    } catch {
      add("M3", `${rel} does not exist`, field);
      continue;
    }
    if (!isInside(pkgReal, real)) {
      add("M3", `${rel} resolves outside the package`, field);
      continue;
    }
    const stat = fs.statSync(real);
    if (kind === "dir" ? !stat.isDirectory() : !stat.isFile()) {
      add("M3", `${rel} is not a ${kind === "dir" ? "folder" : "file"}`, field);
      continue;
    }
    resolved.set(field, real);
  }

  // M4: plugin id prefix.
  plugins.forEach((plugin, i) => {
    if (plugin.id.split("-")[0] !== plugin.interface) {
      add(
        "M4",
        `plugin id ${plugin.id} does not start with ${plugin.interface}-`,
        `/plugins/${i}/id`,
      );
    }
  });

  // M5: plugin ids unique here and across installed packages.
  const installed = new Set(options.installedPluginIds ?? []);
  /** @type {Set<string>} */
  const seen = new Set();
  plugins.forEach((plugin, i) => {
    if (seen.has(plugin.id)) {
      add("M5", `plugin id ${plugin.id} appears twice`, `/plugins/${i}/id`);
    } else if (installed.has(plugin.id)) {
      add(
        "M5",
        `plugin id ${plugin.id} is provided by another installed package`,
        `/plugins/${i}/id`,
      );
    }
    seen.add(plugin.id);
  });

  // M6: skills.
  (manifest.skills ?? []).forEach((/** @type {string} */ rel, i) => {
    const dir = resolved.get(`/skills/${i}`);
    if (!dir) return;
    const name = path.basename(dir);
    let body;
    try {
      body = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");
    } catch {
      add("M6", `${rel} has no SKILL.md`, `/skills/${i}`);
      return;
    }
    const { data, error } = frontMatter(body);
    if (error || !data || typeof data !== "object") {
      add(
        "M6",
        `${rel}/SKILL.md front matter: ${error ?? "not a mapping"}`,
        `/skills/${i}`,
      );
    } else if (data.name !== name) {
      add("M6", `${rel}/SKILL.md name must be ${name}`, `/skills/${i}`);
    } else if (
      typeof data.description !== "string" ||
      data.description.trim() === ""
    ) {
      add(
        "M6",
        `${rel}/SKILL.md needs a non-empty description`,
        `/skills/${i}`,
      );
    }
  });

  // M7: fragment files are Markdown (roles were checked by the schema).
  (manifest.fragments ?? []).forEach((/** @type {any} */ f, i) => {
    if (!/\.md$/i.test(f.file)) {
      add(
        "M7",
        `fragment ${f.file} is not a Markdown file`,
        `/fragments/${i}/file`,
      );
    }
  });

  // M8: config schemas.
  /** @type {[string, string][]} */
  const configSchemas = [];
  if (manifest.config_schema)
    configSchemas.push(["/config_schema", manifest.config_schema]);
  plugins.forEach((plugin, i) => {
    if (plugin.config_schema) {
      configSchemas.push([`/plugins/${i}/config_schema`, plugin.config_schema]);
    }
  });
  for (const [field, rel] of configSchemas) {
    const file = resolved.get(field);
    if (!file) continue;
    const reason = configSchemaError(file);
    if (reason) add("M8", `${rel}: ${reason}`, field);
  }

  // M9: plugin secrets are a subset of package secrets.
  const declared = new Set(
    (manifest.secrets ?? []).map((/** @type {any} */ s) =>
      typeof s === "string" ? s : s.name,
    ),
  );
  plugins.forEach((plugin, i) => {
    (plugin.secrets ?? []).forEach((/** @type {string} */ name, j) => {
      if (!declared.has(name)) {
        add(
          "M9",
          `secret ${name} is not declared by the package`,
          `/plugins/${i}/secrets/${j}`,
        );
      }
    });
  });

  // M10: action contributions.
  const registry = getRegistry();
  (manifest.dashboard ?? []).forEach((/** @type {any} */ c, i) => {
    if (c.type !== "action") return;
    const cmd = registry.commands.find(
      (/** @type {any} */ x) => x.name === c.command,
    );
    if (!cmd) {
      add("M10", `${c.command} is not a registry command`, `/dashboard/${i}`, {
        disabled: true,
      });
      return;
    }
    const callers = cmd.callers ?? registry.effects[cmd.effect] ?? [];
    if (!["read", "local"].includes(cmd.effect) || !callers.includes("user")) {
      add(
        "M10",
        `${c.command} has effect ${cmd.effect}; an action needs read or local with caller user`,
        `/dashboard/${i}`,
        { disabled: true },
      );
    }
  });

  // M11: protected only in the core manifest.
  if (manifest.protected !== undefined && !options.core) {
    add("M11", "protected is allowed only in the core manifest", "/protected");
  }

  // M12: overlays and job types.
  (manifest.overlays ?? []).forEach((/** @type {string} */ rel, i) => {
    const file = resolved.get(`/overlays/${i}`);
    if (!file) return;
    const { data, error } = frontMatter(fs.readFileSync(file, "utf8"));
    if (error) {
      add("M12", `${rel}: ${error}`, `/overlays/${i}`);
      return;
    }
    const err = firstError("overlay.schema.json", data);
    if (err) add("M12", `${rel}: ${err.message}`, `/overlays/${i}`);
  });
  (manifest.job_types ?? []).forEach((/** @type {string} */ rel, i) => {
    const file = resolved.get(`/job_types/${i}`);
    if (!file) return;
    let data;
    try {
      data = YAML.parse(fs.readFileSync(file, "utf8"), { version: "1.2" });
    } catch (err) {
      add(
        "M12",
        `${rel}: ${/** @type {Error} */ (err).message}`,
        `/job_types/${i}`,
      );
      return;
    }
    const err = firstError(JOB_TYPE_ID, data);
    if (err) {
      add("M12", `${rel}: ${err.message}`, `/job_types/${i}`);
    } else if (data.name !== path.basename(file).replace(/\.ya?ml$/, "")) {
      add("M12", `${rel}: name must equal the file name`, `/job_types/${i}`);
    }
  });

  return done();
}

/**
 * Why a config schema file is unusable, or null when it is fine (M8).
 * @param {string} file
 * @returns {string | null}
 */
export function configSchemaError(file) {
  let schema;
  try {
    schema = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    return `not JSON: ${/** @type {Error} */ (err).message}`;
  }
  const ajv = createAjv();
  if (!ajv.validateSchema(schema)) {
    return `not valid JSON Schema 2020-12: ${ajv.errorsText(ajv.errors)}`;
  }
  try {
    ajv.compile(schema);
  } catch (err) {
    return `does not compile: ${/** @type {Error} */ (err).message}`;
  }
  if (
    schema === null ||
    typeof schema !== "object" ||
    schema.type !== "object"
  ) {
    return "root type must be object";
  }
  return null;
}
