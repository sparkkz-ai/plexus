import YAML from "yaml";
import { validate } from "../schemas/index.js";
import { protectedProblem } from "./protected.ts";
import {
  normaliseHeading,
  normaliseLineEndings,
  parseResource,
} from "./sections.js";

/**
 * @typedef {import("./protected.ts").ProtectedEntry} ProtectedEntry
 * @typedef {import("./overrides.ts").Override} Override
 *
 * @typedef {object} NamedSource
 * @property {string} name
 * @property {string} text
 * @property {string} path Relative to the package folder, or to the config folder for the user layer.
 *
 * @typedef {object} FragmentSource
 * @property {string} stem
 * @property {string[]} roles
 * @property {string[]} [job_types] Load only for a job of one of these types.
 * @property {string[]} [modes] Load only for a run in one of these modes.
 * @property {string} text
 * @property {string} path
 *
 * @typedef {object} LayerProblem
 * @property {string} path
 * @property {string} rule
 * @property {string} message
 *
 * @typedef {object} Layer
 * @property {string} id "core", a package id, or "user".
 * @property {"core" | "package" | "user"} type
 * @property {string | null} version
 * @property {ProtectedEntry[]} [protected] Core only.
 * @property {NamedSource[]} [roles] Core and user only.
 * @property {NamedSource[]} [skills]
 * @property {FragmentSource[]} [fragments] In manifest order, or file name order for the user layer.
 * @property {NamedSource[]} [jobTypes]
 * @property {LayerProblem[]} [problems] Files the loader could not read as resources.
 *
 * @typedef {object} Resource
 * @property {"role" | "skill" | "fragment" | "job_type"} kind
 * @property {string} name
 * @property {string} layer Id of the layer that supplied the base.
 * @property {string | null} version
 * @property {string} path
 * @property {string | null} overrides Id of the layer whose definition this one shadows.
 * @property {string} text
 * @property {string[]} [roles] Fragments only.
 * @property {string[]} [job_types] Fragments only; absent means any job type.
 * @property {string[]} [modes] Fragments only; absent means any run mode.
 * @property {unknown} [value] Job types only: the parsed YAML.
 *
 * @typedef {object} Finding
 * @property {"error" | "warn" | "info"} severity
 * @property {string | null} rule
 * @property {string} layer
 * @property {string} path
 * @property {string} message
 *
 * @typedef {object} Resolution
 * @property {Map<string, Resource>} roles
 * @property {Map<string, Resource>} skills
 * @property {Map<string, Resource>} jobTypes
 * @property {Resource[]} fragments In resolver order.
 * @property {Override[]} overrides The user's versions of lower resources, used or refused.
 * @property {Finding[]} findings
 */

/**
 * Resolves resources across layers, lowest first: core, packages, user. A
 * higher skill, role or job type replaces the whole lower one, as long as it
 * keeps the protected sections.
 * @param {Layer[]} layers
 * @returns {Resolution}
 */
export function resolveLayers(layers) {
  const entries = layers.find((l) => l.type === "core")?.protected ?? [];
  const allProtected = new Set(entries.map((e) => normaliseHeading(e.heading)));
  /** @type {Finding[]} */
  const findings = [];
  /**
   * @param {Layer} layer
   * @param {string} path
   * @param {Finding["severity"]} severity
   * @param {string | null} rule
   * @param {string} message
   */
  const report = (layer, path, severity, rule, message) =>
    findings.push({ severity, rule, layer: layer.id, path, message });

  /** @type {Map<string, Resource>} */
  const roles = new Map();
  /** @type {Map<string, Resource>} */
  const skills = new Map();
  /** @type {Map<string, Resource>} */
  const jobTypes = new Map();
  /** @type {Resource[]} */
  const fragments = [];
  /** @type {Override[]} */
  const overrides = [];

  /**
   * @param {Layer} layer
   * @param {Resource["kind"]} kind
   * @param {{ name: string, text: string, path: string }} source
   * @returns {Resource}
   */
  const resource = (layer, kind, source) => ({
    kind,
    name: source.name,
    layer: layer.id,
    version: layer.version,
    path: source.path,
    overrides: null,
    text: normaliseLineEndings(source.text),
  });

  /**
   * Highest layer wins, unless it breaks a protected section of the lower one
   * (L3, L4).
   * @param {Map<string, Resource>} map
   * @param {Layer} layer
   * @param {Resource} next
   */
  const shadow = (map, layer, next) => {
    // Both would be installed as one folder where names ignore case.
    const twin = [...map.keys()].find(
      (n) => n !== next.name && n.toLowerCase() === next.name.toLowerCase(),
    );
    if (twin) {
      report(
        layer,
        next.path,
        "error",
        "name",
        `${next.name} differs from ${twin} only in upper and lower case`,
      );
      return;
    }
    const lower = map.get(next.name);
    if (lower) {
      const what = `${lower.kind.replace("_", " ")} ${next.name}`;
      // A job type is YAML and has no sections.
      const problem =
        lower.kind === "job_type"
          ? null
          : protectedProblem(entries, lower, next.text);
      if (layer.type === "user") {
        overrides.push({
          path: next.path,
          text: next.text,
          base: lower.text,
          problem: problem?.message ?? null,
        });
      }
      if (problem) {
        report(
          layer,
          next.path,
          "error",
          problem.rule,
          `this version of ${what} is not used, the ${lower.layer} one is: ${problem.message}`,
        );
        return;
      }
      next.overrides = lower.layer;
      report(
        layer,
        next.path,
        "info",
        null,
        `${what} from ${layer.id} shadows ${lower.layer}`,
      );
    }
    map.set(next.name, next);
  };

  for (const layer of layers) {
    for (const p of layer.problems ?? []) {
      report(layer, p.path, "error", p.rule, p.message);
    }
    for (const role of layer.roles ?? []) {
      const refusal =
        layer.type === "package"
          ? "a package may not replace a role"
          : layer.type === "user" && !roles.has(role.name)
            ? `there is no role ${role.name}; the roles are ${[...roles.keys()].join(", ")}`
            : null;
      if (refusal) report(layer, role.path, "error", "roles", refusal);
      else shadow(roles, layer, resource(layer, "role", role));
    }
    for (const skill of layer.skills ?? []) {
      shadow(skills, layer, resource(layer, "skill", skill));
    }
    for (const jobType of layer.jobTypes ?? []) {
      const r = resource(layer, "job_type", jobType);
      let value;
      try {
        value = YAML.parse(r.text, { version: "1.2" });
      } catch (e) {
        report(layer, r.path, "error", "schema job-type", String(e));
        continue;
      }
      const result = validate("job-type", value);
      if (!result.ok || value.name !== r.name) {
        const message = result.ok
          ? `name ${value.name} does not equal the file name ${r.name}`
          : `${result.errors[0].pointer || "/"}: ${result.errors[0].message}`;
        report(layer, r.path, "error", "schema job-type", message);
        continue;
      }
      r.value = value;
      shadow(jobTypes, layer, r);
    }
    for (const fragment of layer.fragments ?? []) {
      const r = resource(layer, "fragment", {
        name: `${layer.id}/${fragment.stem}`,
        text: fragment.text,
        path: fragment.path,
      });
      if (layer.type !== "core") {
        const bad = parseResource(r.text).sections.find((s) =>
          allProtected.has(normaliseHeading(s.heading)),
        );
        if (bad) {
          report(
            layer,
            r.path,
            "error",
            "L4",
            `fragment contains a section under protected heading ${bad.heading}`,
          );
          continue;
        }
      }
      r.roles = [...fragment.roles];
      if (fragment.job_types) r.job_types = [...fragment.job_types];
      if (fragment.modes) r.modes = [...fragment.modes];
      fragments.push(r);
    }
  }

  // A job type may come from any layer, so names are checked once all are in.
  for (const f of fragments) {
    for (const type of f.job_types ?? []) {
      if (type === "task" || jobTypes.has(type)) continue;
      findings.push({
        severity: "warn",
        rule: "schema fragment",
        layer: f.layer,
        path: f.path,
        message: `job_types names unknown job type ${type}`,
      });
    }
  }

  return { roles, skills, jobTypes, fragments, overrides, findings };
}
