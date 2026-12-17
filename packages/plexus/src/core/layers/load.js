import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import { validate } from "../schemas/index.js";
import { frontMatterYaml, LayerError } from "./overlay.js";
import { normaliseLineEndings, splitFrontMatter } from "./sections.js";

/**
 * @typedef {import("./resolve.js").Layer} Layer
 * @typedef {import("./resolve.js").NamedSource} NamedSource
 * @typedef {import("./resolve.js").FragmentSource} FragmentSource
 * @typedef {import("./resolve.js").OverlaySource} OverlaySource
 * @typedef {import("./resolve.js").LayerProblem} LayerProblem
 */

const MANIFEST = "plexus-extension.yaml";
const ROLES = [
  "orchestrator",
  "job_orchestrator",
  "worker",
  "poll",
  "reviewer",
];

/**
 * Joins a relative path with "/" whatever the platform.
 * @param {...string} parts
 */
function rel(...parts) {
  return path.posix.join(...parts.map((p) => p.replace(/\\/g, "/")));
}

/** @param {string} file */
async function readText(file) {
  return fs.readFile(file, "utf8");
}

/** @param {unknown} e */
function isMissing(e) {
  const code = /** @type {{ code?: string }} */ (e)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * Lists entries of a folder in file name order; empty when it is missing.
 * @param {string} dir
 */
async function list(dir) {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries.sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
  } catch (e) {
    if (isMissing(e)) return [];
    throw e;
  }
}

/** @param {string} file */
function stem(file) {
  return path.posix.basename(file).replace(/\.(md|ya?ml)$/, "");
}

/**
 * Loads the core or a package layer from its folder and manifest
 * (plugin README.md 2.1; instructions README.md 2.4 for the core).
 * @param {string} dir
 * @returns {Promise<Layer>}
 */
export async function loadLayer(dir) {
  let manifest;
  try {
    manifest = YAML.parse(await readText(path.join(dir, MANIFEST)), {
      version: "1.2",
    });
  } catch (e) {
    if (isMissing(e)) {
      throw new LayerError(`${MANIFEST} not found`, "M1", MANIFEST);
    }
    throw new LayerError(`${MANIFEST}: ${String(e)}`, "M1", MANIFEST);
  }
  const result = validate("extension-manifest", manifest);
  if (!result.ok) {
    const e = result.errors[0];
    throw new LayerError(
      `${MANIFEST} ${e.pointer || "/"}: ${e.message}`,
      "M1",
      MANIFEST,
    );
  }
  const isCore = manifest.id === "core";
  if (!isCore && manifest.protected !== undefined) {
    throw new LayerError(
      "protected appears only in the core manifest",
      "M11",
      MANIFEST,
    );
  }
  /** @param {string} p */
  const read = (p) => readText(path.join(dir, ...p.split("/")));

  /** @type {NamedSource[]} */
  const skills = [];
  for (const folder of manifest.skills ?? []) {
    const p = rel(folder, "SKILL.md");
    skills.push({
      name: path.posix.basename(rel(folder)),
      text: await read(p),
      path: p,
    });
  }
  /** @type {FragmentSource[]} */
  const fragments = [];
  for (const f of manifest.fragments ?? []) {
    const p = rel(f.file);
    fragments.push({
      stem: stem(p),
      roles: f.roles,
      ...(f.job_types ? { job_types: f.job_types } : {}),
      ...(f.modes ? { modes: f.modes } : {}),
      text: await read(p),
      path: p,
    });
  }
  /** @type {OverlaySource[]} */
  const overlays = [];
  for (const o of manifest.overlays ?? []) {
    const p = rel(o);
    overlays.push({ path: p, text: await read(p) });
  }
  /** @type {NamedSource[]} */
  const jobTypes = [];
  for (const j of manifest.job_types ?? []) {
    const p = rel(j);
    jobTypes.push({ name: stem(p), text: await read(p), path: p });
  }
  /** @type {NamedSource[]} */
  const roles = [];
  if (isCore) {
    for (const role of ROLES) {
      const p = rel("roles", `${role}.md`);
      try {
        roles.push({ name: role, text: await read(p), path: p });
      } catch (e) {
        if (!isMissing(e)) throw e;
      }
    }
  }
  return {
    id: manifest.id,
    type: isCore ? "core" : "package",
    version: manifest.version,
    ...(isCore ? { protected: manifest.protected ?? [], roles } : {}),
    skills,
    fragments,
    overlays,
    jobTypes,
  };
}

/**
 * Loads the user layer from `custom/` in the config folder (data
 * documents.md 12; layers.md 1). Paths are relative to the config folder.
 * @param {string} configDir
 * @returns {Promise<Layer>}
 */
export async function loadUserLayer(configDir) {
  const custom = path.join(configDir, "custom");
  /** @type {LayerProblem[]} */
  const problems = [];

  /** @type {NamedSource[]} */
  const skills = [];
  for (const entry of await list(path.join(custom, "skills"))) {
    if (!entry.isDirectory()) continue;
    const p = rel("custom", "skills", entry.name, "SKILL.md");
    try {
      skills.push({
        name: entry.name,
        text: await readText(
          path.join(custom, "skills", entry.name, "SKILL.md"),
        ),
        path: p,
      });
    } catch (e) {
      if (!isMissing(e)) throw e;
      problems.push({
        path: p,
        rule: "documents.md 12",
        message: "SKILL.md not found",
      });
    }
  }

  /** @type {FragmentSource[]} */
  const fragments = [];
  for (const entry of await list(path.join(custom, "fragments"))) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const p = rel("custom", "fragments", entry.name);
    const text = await readText(path.join(custom, "fragments", entry.name));
    const { frontMatter } = splitFrontMatter(normaliseLineEndings(text));
    let value;
    try {
      value = YAML.parse(frontMatterYaml(frontMatter), { version: "1.2" });
    } catch (e) {
      problems.push({ path: p, rule: "schema fragment", message: String(e) });
      continue;
    }
    const result = validate("fragment", value);
    if (frontMatter === "" || !result.ok) {
      const e = result.errors[0];
      problems.push({
        path: p,
        rule: "schema fragment",
        message: e ? `${e.pointer || "/"}: ${e.message}` : "no front matter",
      });
      continue;
    }
    fragments.push({
      stem: stem(p),
      roles: value.roles,
      ...(value.job_types ? { job_types: value.job_types } : {}),
      ...(value.modes ? { modes: value.modes } : {}),
      text,
      path: p,
    });
  }

  /** @type {OverlaySource[]} */
  const overlays = [];
  for (const kinds of ["roles", "skills", "fragments"]) {
    for (const entry of await list(path.join(custom, "overlays", kinds))) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      overlays.push({
        path: rel("custom", "overlays", kinds, entry.name),
        text: await readText(path.join(custom, "overlays", kinds, entry.name)),
      });
    }
  }
  overlays.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  /** @type {NamedSource[]} */
  const jobTypes = [];
  for (const entry of await list(path.join(custom, "job-types"))) {
    if (!entry.isFile() || !entry.name.endsWith(".yaml")) continue;
    jobTypes.push({
      name: stem(entry.name),
      text: await readText(path.join(custom, "job-types", entry.name)),
      path: rel("custom", "job-types", entry.name),
    });
  }

  return {
    id: "user",
    type: "user",
    version: null,
    skills,
    fragments,
    overlays,
    jobTypes,
    problems,
  };
}
