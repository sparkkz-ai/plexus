// Manifest validation, rules M1 to M12 (plugin README 2.5). The rules match
// plexus-plugin-testkit/src/manifest.js, which package authors run; the core
// keeps its own copy because it cannot depend on the kit at run time.

import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import { compileCustomSchema, validate } from "../schemas/index.js";
import { satisfiesRange } from "./semver.js";

export const MANIFEST_FILE = "plexus-extension.yaml";

/** README 3.2: prefixes the server marks as session identity. */
const SESSION_IDENTITY_PREFIXES = [
  "ORCA_",
  "CLAUDE",
  "TMUX",
  "TERM_SESSION_ID",
  "VSCODE_",
];

const REGISTRY = JSON.parse(
  await fs.readFile(
    new URL("../registry/registry.json", import.meta.url),
    "utf8",
  ),
);

/**
 * @typedef {{rule: string, code: "invalid" | "conflict", reason: string, field: string, disabled?: boolean}} Problem
 * @typedef {{ok: boolean, manifest: any, problems: Problem[]}} ManifestResult
 */

/**
 * YAML front matter of a Markdown file.
 * @param {string} text
 * @returns {{data: any, error?: string}}
 */
function frontMatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { data: null, error: "no front matter" };
  try {
    return { data: YAML.parse(m[1], { version: "1.2" }) };
  } catch (err) {
    return { data: null, error: /** @type {Error} */ (err).message };
  }
}

/**
 * Whether `child` is `parent` or inside it.
 * @param {string} parent @param {string} child
 */
export function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** @param {string} file */
async function readOptional(file) {
  try {
    return await fs.readFile(file, "utf8");
  } catch {
    return undefined;
  }
}

/** @param {any} s */
/**
 * Why M10 disables a dashboard contribution, or null when it does not: an
 * `action` must bind a registry command of effect `read` or `local` that
 * `user` may call.
 * @param {any} c
 * @returns {string | null}
 */
export function actionProblem(c) {
  if (c?.type !== "action") return null;
  const cmd = REGISTRY.commands.find(
    (/** @type {any} */ x) => x.name === c.command,
  );
  if (!cmd) return `${c.command} is not a registry command`;
  const callers = cmd.callers ?? REGISTRY.effects[cmd.effect] ?? [];
  if (!["read", "local"].includes(cmd.effect) || !callers.includes("user")) {
    return `${c.command} has effect ${cmd.effect}; an action needs read or local with caller user`;
  }
  return null;
}

export const secretName = (s) => (typeof s === "string" ? s : s.name);

/**
 * Validates the package in `pkgDir` against README 2.5, rules M1 to M12.
 * `ok` is false when any rule other than M10 fails (M10 only disables the
 * contribution).
 * @param {string} pkgDir
 * @param {{plexusVersion: string, installedPluginIds?: Iterable<string>, core?: boolean}} options
 * @returns {Promise<ManifestResult>}
 */
export async function validateManifest(pkgDir, options) {
  /** @type {Problem[]} */
  const problems = [];
  /**
   * @param {string} rule @param {string} reason @param {string} field
   * @param {Partial<Problem>} [extra]
   */
  const add = (rule, reason, field, extra = {}) => {
    problems.push({
      rule,
      code: rule === "M5" ? "conflict" : "invalid",
      reason,
      field,
      ...extra,
    });
  };
  /** @type {any} */
  let manifest = null;
  const done = () => ({
    ok: problems.every((p) => p.rule === "M10"),
    manifest,
    problems,
  });

  // M1: parse and schema.
  const text = await readOptional(path.join(pkgDir, MANIFEST_FILE));
  if (text === undefined) {
    add("M1", `${MANIFEST_FILE} not found`, "");
    return done();
  }
  const doc = YAML.parseDocument(text, { version: "1.2", prettyErrors: false });
  if (doc.errors.length > 0) {
    add("M1", `YAML: ${doc.errors[0].message}`, "");
    return done();
  }
  manifest = doc.toJS();
  const schema = validate("extension-manifest", manifest);
  if (!schema.ok) {
    /** @type {Set<string>} */
    const seen = new Set();
    for (const e of schema.errors) {
      if (seen.has(e.pointer)) continue;
      seen.add(e.pointer);
      const rule = /^\/fragments\/\d+\/(?:roles|job_types|modes)/.test(
        e.pointer,
      )
        ? "M7"
        : "M1";
      add(rule, `${e.pointer || "/"} ${e.message}`, e.pointer);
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
  const satisfied = satisfiesRange(options.plexusVersion, range);
  if (satisfied === null) {
    add(
      "M2",
      `requires.plexus is not a valid range: ${range}`,
      "/requires/plexus",
    );
  } else if (!satisfied) {
    add("M2", `needs Plexus ${range}`, "/requires/plexus");
  }

  // M3: paths are relative, inside the package after symlinks, and exist.
  const pkgReal = await fs.realpath(pkgDir);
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
    if (c.type === "cardRenderer") {
      paths.push([`/dashboard/${i}/module`, c.module, "file"]);
    }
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
      real = await fs.realpath(path.join(pkgReal, ...rel.split(/[/\\]/)));
    } catch {
      add("M3", `${rel} does not exist`, field);
      continue;
    }
    if (!isInside(pkgReal, real)) {
      add("M3", `${rel} resolves outside the package`, field);
      continue;
    }
    const stat = await fs.stat(real);
    if (kind === "dir" ? !stat.isDirectory() : !stat.isFile()) {
      add("M3", `${rel} is not a ${kind === "dir" ? "folder" : "file"}`, field);
      continue;
    }
    resolved.set(field, real);
  }

  // M4: plugin id prefix equals interface.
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
  for (const [i, rel] of (manifest.skills ?? []).entries()) {
    const dir = resolved.get(`/skills/${i}`);
    if (!dir) continue;
    const name = path.basename(dir);
    const body = await readOptional(path.join(dir, "SKILL.md"));
    if (body === undefined) {
      add("M6", `${rel} has no SKILL.md`, `/skills/${i}`);
      continue;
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
  }

  // M7: fragment files are Markdown (roles, job_types and modes were checked by the schema).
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
  if (manifest.config_schema) {
    configSchemas.push(["/config_schema", manifest.config_schema]);
  }
  plugins.forEach((plugin, i) => {
    if (plugin.config_schema) {
      configSchemas.push([`/plugins/${i}/config_schema`, plugin.config_schema]);
    }
  });
  for (const [field, rel] of configSchemas) {
    const file = resolved.get(field);
    if (!file) continue;
    const reason = await configSchemaError(file);
    if (reason) add("M8", `${rel}: ${reason}`, field);
  }

  // M9: plugin secrets are a subset of package secrets.
  const declared = new Set((manifest.secrets ?? []).map(secretName));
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

  // M10: action contributions bind read or local commands callable by user.
  (manifest.dashboard ?? []).forEach((/** @type {any} */ c, i) => {
    const reason = actionProblem(c);
    if (reason) add("M10", reason, `/dashboard/${i}`, { disabled: true });
  });

  // M11: protected only in the core manifest.
  if (manifest.protected !== undefined && !options.core) {
    add("M11", "protected is allowed only in the core manifest", "/protected");
  }

  // M12: overlays and job types validate against their schemas.
  for (const [i, rel] of (manifest.overlays ?? []).entries()) {
    const file = resolved.get(`/overlays/${i}`);
    if (!file) continue;
    const { data, error } = frontMatter(await fs.readFile(file, "utf8"));
    const res = error ? null : validate("overlay", data);
    if (error || !res?.ok) {
      add(
        "M12",
        `${rel}: ${error ?? res?.errors[0]?.message ?? "invalid"}`,
        `/overlays/${i}`,
      );
    }
  }
  for (const [i, rel] of (manifest.job_types ?? []).entries()) {
    const file = resolved.get(`/job_types/${i}`);
    if (!file) continue;
    let data;
    try {
      data = YAML.parse(await fs.readFile(file, "utf8"), { version: "1.2" });
    } catch (err) {
      add(
        "M12",
        `${rel}: ${/** @type {Error} */ (err).message}`,
        `/job_types/${i}`,
      );
      continue;
    }
    const res = validate("job-type", data);
    if (!res.ok) {
      const e = res.errors[0];
      add("M12", `${rel}: ${e.pointer || "/"} ${e.message}`, `/job_types/${i}`);
    } else if (data.name !== path.basename(file).replace(/\.ya?ml$/, "")) {
      add("M12", `${rel}: name must equal the file name`, `/job_types/${i}`);
    }
  }

  return done();
}

/**
 * Why a config schema file is unusable, or null when it is fine (M8).
 * @param {string} file
 * @returns {Promise<string | null>}
 */
async function configSchemaError(file) {
  let schema;
  try {
    schema = JSON.parse(await fs.readFile(file, "utf8"));
  } catch (err) {
    return `not JSON: ${/** @type {Error} */ (err).message}`;
  }
  try {
    compileCustomSchema(schema);
  } catch (err) {
    return `not valid JSON Schema 2020-12: ${/** @type {Error} */ (err).message}`;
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
