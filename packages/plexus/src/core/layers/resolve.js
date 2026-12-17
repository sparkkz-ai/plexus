import YAML from "yaml";
import { validate } from "../schemas/index.js";
import {
  applyOverlay,
  checkProtectedSections,
  hasProtectedSection,
  LayerError,
  parseOverlay,
} from "./overlay.js";
import { normaliseHeading, parseResource, resourceSha256 } from "./sections.js";

/**
 * @typedef {import("./overlay.js").ProtectedEntry} ProtectedEntry
 * @typedef {import("./overlay.js").SkippedOperation} SkippedOperation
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
 * @typedef {object} OverlaySource
 * @property {string} path
 * @property {string} text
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
 * @property {NamedSource[]} [roles] Core only.
 * @property {NamedSource[]} [skills]
 * @property {FragmentSource[]} [fragments] In manifest order, or file name order for the user layer.
 * @property {OverlaySource[]} [overlays]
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
 * @property {string} text After overlays.
 * @property {string} sha256 Hash of the input to the user layer's overlays.
 * @property {LayerError | null} error Set when rule L5 fails; the text must not be used.
 * @property {string[]} [roles] Fragments only.
 * @property {string[]} [job_types] Fragments only; absent means any job type.
 * @property {string[]} [modes] Fragments only; absent means any run mode.
 * @property {unknown} [value] Job types only: the parsed YAML.
 *
 * @typedef {object} OverlayStatus
 * @property {string} path
 * @property {string} layer
 * @property {string | null} target "<kind>:<name>"
 * @property {boolean} applied
 * @property {boolean} drifted
 * @property {boolean} base_current
 * @property {string[]} missing_headings
 * @property {SkippedOperation[]} skipped
 * @property {string | null} input_sha256
 * @property {{ rule: string, message: string } | null} error
 *
 * @typedef {object} Finding
 * @property {"overlays" | null} check Doctor check id, where the spec names one.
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
 * @property {Resource[]} fragments In resolver order (layers.md 1.1).
 * @property {OverlayStatus[]} overlays In the order applied.
 * @property {Finding[]} findings
 */

/**
 * Defence in depth for L4: the first protected heading that has more
 * sections in `after` than in `before`, or null. A non-core fragment has
 * none before (it is refused at load), so this is also the L4 fragment check.
 * @param {Set<string>} headings Normalised protected headings.
 * @param {string} before
 * @param {string} after
 * @returns {string | null}
 */
function addedProtectedHeading(headings, before, after) {
  /** @param {string} text */
  const count = (text) => {
    /** @type {Map<string, number>} */
    const n = new Map();
    for (const s of parseResource(text).sections) {
      const h = normaliseHeading(s.heading);
      if (headings.has(h)) n.set(h, (n.get(h) ?? 0) + 1);
    }
    return n;
  };
  const was = count(before);
  for (const [heading, n] of count(after)) {
    if (n > (was.get(heading) ?? 0)) {
      const added = parseResource(after).sections.filter(
        (s) => normaliseHeading(s.heading) === heading,
      );
      return added[added.length - 1].heading;
    }
  }
  return null;
}

/**
 * Resolves resources across layers, lowest first: core, packages, user
 * (layers.md 1.1), applying overlays and protected-section rules (2, 3).
 * @param {Layer[]} layers
 * @returns {Resolution}
 */
export function resolveLayers(layers) {
  const entries = layers.find((l) => l.type === "core")?.protected ?? [];
  // L4 compares normalised headings (layers.md 3).
  const allProtected = new Set(entries.map((e) => normaliseHeading(e.heading)));
  /** @type {Finding[]} */
  const findings = [];
  /**
   * @param {Layer} layer
   * @param {string} path
   * @param {Finding["severity"]} severity
   * @param {string | null} rule
   * @param {string} message
   * @param {Finding["check"]} [check]
   */
  const report = (layer, path, severity, rule, message, check = null) =>
    findings.push({ check, severity, rule, layer: layer.id, path, message });

  /** @type {Map<string, Resource>} */
  const roles = new Map();
  /** @type {Map<string, Resource>} */
  const skills = new Map();
  /** @type {Map<string, Resource>} */
  const jobTypes = new Map();
  /** @type {Resource[]} */
  const fragments = [];
  /** @type {Map<Resource, string>} */
  const coreText = new Map();

  /**
   * @param {Layer} layer
   * @param {Resource["kind"]} kind
   * @param {{ name: string, text: string, path: string }} source
   * @returns {Resource}
   */
  const resource = (layer, kind, source) => {
    const r = {
      kind,
      name: source.name,
      layer: layer.id,
      version: layer.version,
      path: source.path,
      overrides: null,
      text: source.text.replace(/\r\n?/g, "\n"),
      sha256: "",
      error: null,
    };
    if (layer.type === "core") coreText.set(r, r.text);
    return r;
  };

  /**
   * Highest layer wins, unless the lower one has a protected section (L3).
   * @param {Map<string, Resource>} map
   * @param {Layer} layer
   * @param {Resource} next
   */
  const shadow = (map, layer, next) => {
    const lower = map.get(next.name);
    if (lower) {
      const kind = lower.kind === "job_type" ? "job type" : lower.kind;
      if (hasProtectedSection(entries, lower.kind, lower.name, lower.text)) {
        report(
          layer,
          next.path,
          "error",
          "L3",
          `${kind} ${next.name} would shadow a resource with a protected section; the ${lower.layer} one is used`,
        );
        return;
      }
      next.overrides = lower.layer;
      report(
        layer,
        next.path,
        "info",
        null,
        `${kind} ${next.name} from ${layer.id} shadows ${lower.layer}`,
      );
    }
    map.set(next.name, next);
  };

  for (const layer of layers) {
    for (const p of layer.problems ?? []) {
      report(layer, p.path, "error", p.rule, p.message);
    }
    for (const role of layer.roles ?? []) {
      if (layer.type !== "core") {
        report(
          layer,
          role.path,
          "error",
          "layers.md 1.1",
          `role ${role.name} may change only by overlay`,
        );
        continue;
      }
      roles.set(role.name, resource(layer, "role", role));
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

  /**
   * @param {string} kind
   * @param {string} name
   */
  const findTarget = (kind, name) => {
    if (kind === "role") return roles.get(name);
    if (kind === "skill") return skills.get(name);
    if (kind === "fragment") return fragments.find((f) => f.name === name);
    return undefined;
  };
  const all = () => [
    ...roles.values(),
    ...skills.values(),
    ...fragments,
    ...jobTypes.values(),
  ];

  /** @type {OverlayStatus[]} */
  const overlays = [];
  let hashed = false;
  for (const layer of layers) {
    if (layer.type === "user" && !hashed) {
      for (const r of all()) r.sha256 = resourceSha256(r.text);
      hashed = true;
    }
    const list = [...(layer.overlays ?? [])];
    if (layer.type === "user") {
      list.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    }
    for (const source of list) {
      /** @type {OverlayStatus} */
      const status = {
        path: source.path,
        layer: layer.id,
        target: null,
        applied: false,
        drifted: false,
        base_current: true,
        missing_headings: [],
        skipped: [],
        input_sha256: null,
        error: null,
      };
      overlays.push(status);
      try {
        const parsed = parseOverlay(source.text);
        const { kind, name } = parsed.frontMatter.target;
        status.target = `${kind}:${name}`;
        const target = findTarget(kind, name);
        if (!target) {
          throw new LayerError(
            `target ${kind}:${name} not found`,
            "layers.md 2",
          );
        }
        const out = applyOverlay({ kind, name, text: target.text }, parsed, {
          protected: entries,
        });
        const added = addedProtectedHeading(
          allProtected,
          target.text,
          out.text,
        );
        if (added) {
          throw new LayerError(
            `add of a section under protected heading ${added}`,
            "L4",
          );
        }
        target.text = out.text;
        Object.assign(status, {
          applied: true,
          drifted: out.drifted,
          base_current: out.base_current,
          missing_headings: out.missing_headings,
          skipped: out.skipped,
          input_sha256: out.input_sha256,
        });
        if (out.drifted) {
          report(
            layer,
            source.path,
            "warn",
            null,
            "target changed since overlay base",
            "overlays",
          );
        }
        for (const s of out.skipped) {
          report(
            layer,
            source.path,
            "warn",
            null,
            s.reason === "missing"
              ? `heading no longer exists: ${s.heading}`
              : s.reason === "exists"
                ? `heading already exists, add skipped: ${s.heading}`
                : `heading appears twice in the target, ${s.operation} skipped: ${s.heading}`,
            "overlays",
          );
        }
      } catch (e) {
        if (!(e instanceof LayerError)) throw e;
        status.error = { rule: e.rule, message: e.message };
        report(layer, source.path, "error", e.rule, e.message, "overlays");
      }
    }
  }
  if (!hashed) for (const r of all()) r.sha256 = resourceSha256(r.text);

  for (const [r, original] of coreText) {
    if (r.kind === "job_type") continue;
    try {
      checkProtectedSections(entries, r.kind, r.name, original, r.text);
    } catch (e) {
      if (!(e instanceof LayerError)) throw e;
      r.error = e;
      findings.push({
        check: null,
        severity: "error",
        rule: e.rule,
        layer: r.layer,
        path: r.path,
        message: e.message,
      });
    }
  }

  // A job type may come from any layer, so names are checked once all are in.
  for (const f of fragments) {
    for (const type of f.job_types ?? []) {
      if (type === "task" || jobTypes.has(type)) continue;
      findings.push({
        check: null,
        severity: "warn",
        rule: "schema fragment",
        layer: f.layer,
        path: f.path,
        message: `job_types names unknown job type ${type}`,
      });
    }
  }

  return { roles, skills, jobTypes, fragments, overlays, findings };
}
