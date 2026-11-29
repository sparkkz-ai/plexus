import YAML from "yaml";
import { validate } from "../schemas/index.js";
import {
  isBlank,
  normaliseHeading,
  normaliseLineEndings,
  parseResource,
  renderResource,
  resourceSha256,
  splitBlankLines,
  splitFrontMatter,
  withNewline,
} from "./sections.js";

/**
 * @typedef {import("./sections.js").ParsedResource} ParsedResource
 * @typedef {import("./sections.js").ResourceSection} ResourceSection
 *
 * @typedef {object} ProtectedEntry
 * @property {string} kind
 * @property {string} name Resource name, or "*" for every resource of the kind.
 * @property {string} heading
 *
 * @typedef {"replace" | "append" | "remove" | "add"} Operation
 *
 * @typedef {object} OverlayFrontMatter
 * @property {{ kind: string, name: string }} target
 * @property {"extend" | "replace"} mode
 * @property {{ version: string, sha256: string }} base
 * @property {Record<string, Operation>} [sections]
 * @property {string} [description]
 * @property {string} reason
 *
 * @typedef {object} ParsedOverlay
 * @property {OverlayFrontMatter} frontMatter
 * @property {string} preamble
 * @property {ResourceSection[]} sections Body sections.
 *
 * @typedef {object} SkippedOperation
 * @property {string} heading
 * @property {Operation} operation
 * @property {"missing" | "exists" | "duplicate"} reason
 *
 * @typedef {object} OverlayResult
 * @property {string} text The target after the overlay.
 * @property {string} input_sha256 Hash of the content the overlay applied to.
 * @property {boolean} drifted True when input_sha256 differs from base.sha256.
 * @property {boolean} base_current The opposite of drifted.
 * @property {string[]} missing_headings Headings the overlay names that the target lacks.
 * @property {SkippedOperation[]} skipped
 *
 * @typedef {object} OverlayTarget
 * @property {string} kind
 * @property {string} name
 * @property {string} text
 */

/** Error with API code `invalid`. */
export class LayerError extends Error {
  /**
   * @param {string} message
   * @param {string} rule Rule broken: "L1" to "L6", or a spec section.
   * @param {string} [path]
   */
  constructor(message, rule, path) {
    super(message);
    this.name = "LayerError";
    this.code = "invalid";
    this.rule = rule;
    this.path = path ?? null;
  }
}

const RULES_FRAGMENT = "core/rules";

/**
 * The YAML between the `---` lines of a front matter block.
 * @param {string} frontMatter
 */
export function frontMatterYaml(frontMatter) {
  return frontMatter.slice(4).replace(/---\n?$/, "");
}

/**
 * Parses and checks an overlay file on its own (layers.md 2.2, L6, schema).
 * @param {string} text
 * @returns {ParsedOverlay}
 */
export function parseOverlay(text) {
  const { frontMatter, rest } = splitFrontMatter(normaliseLineEndings(text));
  if (frontMatter === "") {
    throw new LayerError("overlay has no front matter", "schema overlay");
  }
  const doc = YAML.parseDocument(frontMatterYaml(frontMatter), {
    version: "1.2",
  });
  if (doc.errors.length > 0) {
    throw new LayerError(
      `overlay front matter: ${doc.errors[0].message}`,
      "schema overlay",
    );
  }
  const value = doc.toJS();
  const target = value?.target;
  if (target?.kind === "fragment" && target?.name === RULES_FRAGMENT) {
    throw new LayerError("an overlay may not target core/rules", "L6");
  }
  const result = validate("overlay", value);
  if (!result.ok) {
    const e = result.errors[0];
    throw new LayerError(
      `overlay front matter ${e.pointer || "/"}: ${e.message}`,
      "schema overlay",
    );
  }
  const fm = /** @type {OverlayFrontMatter} */ (value);
  const body = parseResource(rest);
  const seen = new Set();
  for (const s of body.sections) {
    if (seen.has(s.heading)) {
      throw new LayerError(
        `overlay has two sections headed ${s.heading}`,
        "layers.md 2.1",
      );
    }
    seen.add(s.heading);
  }
  if (fm.mode === "extend") {
    if (!isBlank(body.preamble)) {
      throw new LayerError(
        "an extend overlay has text before its first section",
        "layers.md 2.2",
      );
    }
    for (const [heading, op] of Object.entries(fm.sections ?? {})) {
      if (op !== "remove" && !seen.has(heading)) {
        throw new LayerError(
          `operation ${op} on ${heading} has no body section`,
          "layers.md 2.2",
        );
      }
    }
  }
  if (fm.description !== undefined && fm.target.kind !== "skill") {
    throw new LayerError(
      "description is changeable only on a skill",
      "layers.md 2.2",
    );
  }
  return { frontMatter: fm, preamble: body.preamble, sections: body.sections };
}

/**
 * Protected headings of one resource.
 * @param {ProtectedEntry[]} entries
 * @param {string} kind
 * @param {string} name
 * @returns {Set<string>}
 */
export function protectedHeadings(entries, kind, name) {
  return new Set(
    entries
      .filter((e) => e.kind === kind && (e.name === name || e.name === "*"))
      .map((e) => e.heading),
  );
}

/**
 * True when the resource has a section under a protected heading.
 * @param {ProtectedEntry[]} entries
 * @param {string} kind
 * @param {string} name
 * @param {string} text
 */
export function hasProtectedSection(entries, kind, name, text) {
  const headings = protectedHeadings(entries, kind, name);
  if (headings.size === 0) return false;
  return parseResource(text).sections.some((s) => headings.has(s.heading));
}

/**
 * @param {ParsedResource} parsed
 * @param {string} heading
 */
function indexesOf(parsed, heading) {
  /** @type {number[]} */
  const found = [];
  parsed.sections.forEach((s, i) => {
    if (s.heading === heading) found.push(i);
  });
  return found;
}

/**
 * Makes the resource end with a newline so a section can follow.
 * @param {ParsedResource} parsed
 */
function terminate(parsed) {
  const last = parsed.sections[parsed.sections.length - 1];
  if (last) {
    if (last.content === "") last.line = withNewline(last.line);
    else last.content = withNewline(last.content);
  } else if (parsed.preamble !== "") {
    parsed.preamble = withNewline(parsed.preamble);
  } else {
    parsed.frontMatter = withNewline(parsed.frontMatter);
  }
}

/**
 * Replaces the `description` key of the front matter block.
 * @param {string} frontMatter
 * @param {string} description
 */
function setDescription(frontMatter, description) {
  const parsed = YAML.parseDocument(frontMatterYaml(frontMatter), {
    version: "1.2",
  });
  /** @type {YAML.Document} */
  const doc = YAML.isMap(parsed.contents)
    ? parsed
    : new YAML.Document({}, { version: "1.2" });
  doc.set("description", description);
  return `---\n${withNewline(doc.toString())}---\n`;
}

/**
 * Applies one overlay to its target (layers.md 2.2, 2.3, 3).
 * Throws LayerError when the overlay is invalid as a whole; skipped
 * operations are reported in the result.
 * @param {OverlayTarget} target
 * @param {string | ParsedOverlay} overlay
 * @param {{ protected?: ProtectedEntry[] }} [options]
 * @returns {OverlayResult}
 */
export function applyOverlay(target, overlay, options = {}) {
  const ov = typeof overlay === "string" ? parseOverlay(overlay) : overlay;
  const fm = ov.frontMatter;
  if (fm.target.kind !== target.kind || fm.target.name !== target.name) {
    throw new LayerError(
      `overlay targets ${fm.target.kind}:${fm.target.name}, not ${target.kind}:${target.name}`,
      "layers.md 2",
    );
  }
  const entries = options.protected ?? [];
  const own = protectedHeadings(entries, target.kind, target.name);
  // L4 compares normalised headings.
  const all = new Set(entries.map((e) => normaliseHeading(e.heading)));
  const input = normaliseLineEndings(target.text);
  const parsed = parseResource(input);
  const inputSha = resourceSha256(input);
  const drifted = inputSha !== fm.base.sha256;

  /** @type {SkippedOperation[]} */
  const skipped = [];
  if (fm.mode === "replace") {
    if (parsed.sections.some((s) => own.has(s.heading))) {
      throw new LayerError(
        "replace mode on a target with a protected section",
        "L2",
      );
    }
    // Every section of a replace-mode body is new text, so a protected
    // heading in it is an add under that heading (L4).
    const added = ov.sections.find((s) => all.has(normaliseHeading(s.heading)));
    if (added) {
      throw new LayerError(
        `add of a section under protected heading ${added.heading}`,
        "L4",
      );
    }
    parsed.frontMatter = withNewline(parsed.frontMatter);
    parsed.preamble = ov.preamble;
    parsed.sections = ov.sections.map((s) => ({ ...s }));
  } else {
    const listed = fm.sections ?? {};
    /** @type {{ heading: string, operation: Operation, section: ResourceSection | null }[]} */
    const ops = ov.sections.map((s) => ({
      heading: s.heading,
      operation:
        listed[s.heading] ??
        (indexesOf(parsed, s.heading).length > 0 ? "replace" : "add"),
      section: s,
    }));
    for (const [heading, operation] of Object.entries(listed)) {
      if (!ov.sections.some((s) => s.heading === heading)) {
        ops.push({ heading, operation, section: null });
      }
    }
    for (const op of ops) {
      if (own.has(op.heading)) {
        throw new LayerError(
          `operation ${op.operation} on protected heading ${op.heading}`,
          "L1",
        );
      }
    }
    for (const op of ops) {
      if (op.operation === "add" && all.has(normaliseHeading(op.heading))) {
        throw new LayerError(
          `add of a section under protected heading ${op.heading}`,
          "L4",
        );
      }
    }
    for (const op of ops) {
      const found = indexesOf(parsed, op.heading);
      const add = op.operation === "add";
      if (add ? found.length > 0 : found.length !== 1) {
        skipped.push({
          heading: op.heading,
          operation: op.operation,
          reason: add ? "exists" : found.length === 0 ? "missing" : "duplicate",
        });
        continue;
      }
      const from = op.section ? splitBlankLines(op.section.content) : null;
      if (op.operation === "remove") {
        parsed.sections.splice(found[0], 1);
      } else if (op.operation === "add" && op.section && from) {
        terminate(parsed);
        parsed.sections.push({
          heading: op.heading,
          line: withNewline(op.section.line),
          content: withNewline(from.lead + from.body),
        });
      } else if (from) {
        const section = parsed.sections[found[0]];
        const to = splitBlankLines(section.content);
        section.line = withNewline(section.line);
        section.content =
          op.operation === "replace"
            ? to.lead + withNewline(from.body) + to.trail
            : to.lead +
              withNewline(to.body) +
              withNewline(from.lead + from.body) +
              to.trail;
      }
    }
  }
  if (fm.description !== undefined) {
    parsed.frontMatter = setDescription(parsed.frontMatter, fm.description);
  }
  return {
    text: renderResource(parsed),
    input_sha256: inputSha,
    drifted,
    base_current: !drifted,
    missing_headings: skipped
      .filter((s) => s.reason === "missing")
      .map((s) => s.heading),
    skipped,
  };
}

/**
 * Rule L5: each protected section of the core text is unchanged after
 * resolution. Blank lines around the section body are not compared.
 * @param {ProtectedEntry[]} entries
 * @param {string} kind
 * @param {string} name
 * @param {string} coreText
 * @param {string} resolvedText
 */
export function checkProtectedSections(
  entries,
  kind,
  name,
  coreText,
  resolvedText,
) {
  const headings = protectedHeadings(entries, kind, name);
  if (headings.size === 0) return;
  const core = parseResource(coreText);
  const resolved = parseResource(resolvedText);
  for (const heading of headings) {
    const before = core.sections.filter((s) => s.heading === heading);
    if (before.length !== 1) continue;
    const after = resolved.sections.filter((s) => s.heading === heading);
    const text = (/** @type {ResourceSection} */ s) =>
      withNewline(s.line) + splitBlankLines(s.content).body.replace(/\n$/, "");
    if (after.length !== 1 || text(after[0]) !== text(before[0])) {
      throw new LayerError(
        `protected section ${heading} of ${kind}:${name} differs from the core`,
        "L5",
      );
    }
  }
}
