/**
 * Document kinds of `spec/data/documents.md` section 2 that use the
 * front matter and section grammar. Kind names are the spec's Kind column.
 *
 * @typedef {"required" | "optional" | "none"} FrontMatterRule
 *
 * @typedef {object} KindSpec
 * @property {FrontMatterRule} frontMatter
 * @property {string | null} schema Schema kind passed to `validate`.
 * @property {boolean} sections False when the body is content, not sections.
 *
 * @typedef {object} JobTypeSection
 * @property {string} name
 * @property {string} mode "replace" or "append".
 * @property {number} [limit]
 * @property {number} [keep]
 *
 * @typedef {object} KindOptions
 * @property {{ sections?: JobTypeSection[] }} [jobType] The job's resolved job type.
 */

/** @type {Record<string, KindSpec>} */
export const KINDS = {
  "Job card": { frontMatter: "required", schema: "job", sections: true },
  Charter: { frontMatter: "required", schema: "charter", sections: true },
  History: { frontMatter: "none", schema: null, sections: true },
  Note: { frontMatter: "none", schema: null, sections: true },
  "Work file": { frontMatter: "none", schema: null, sections: true },
  Brief: { frontMatter: "optional", schema: "brief", sections: true },
  Report: { frontMatter: "required", schema: "report", sections: true },
  "Action snapshot": {
    frontMatter: "required",
    schema: "action-snapshot",
    sections: false,
  },
  "Journal day": { frontMatter: "none", schema: null, sections: false },
  Handover: { frontMatter: "none", schema: null, sections: true },
  Profile: { frontMatter: "none", schema: null, sections: true },
  Overlay: { frontMatter: "required", schema: "overlay", sections: true },
  Fragment: { frontMatter: "required", schema: "fragment", sections: true },
  "Change list": { frontMatter: "none", schema: null, sections: false },
  // run.json: JSON text, checked against its schema by the runs module.
  "Run record": { frontMatter: "none", schema: null, sections: false },
};

export const REPORT_SECTIONS = [
  "Result",
  "What was done",
  "Evidence",
  "Open questions",
  "Proposed outward actions",
  "Context",
];

/**
 * @param {string} kind
 * @returns {KindSpec}
 */
export function kindSpec(kind) {
  const spec = KINDS[kind];
  if (!spec) throw new RangeError(`Unknown document kind: ${kind}`);
  return spec;
}

/**
 * @param {KindOptions} [options]
 * @returns {JobTypeSection[]}
 */
export function typeSections(options) {
  return options?.jobType?.sections ?? [];
}

/**
 * Known section names in canonical order (empty for free-form kinds).
 * @param {string} kind
 * @param {KindOptions} [options]
 * @returns {string[]}
 */
export function canonicalOrder(kind, options) {
  const types = typeSections(options);
  switch (kind) {
    case "Job card":
      return [
        "Card",
        "Summary",
        "Where I am",
        "Next steps",
        "Files",
        ...types.map((s) => s.name),
        "Decisions",
        "Sessions",
        "Log",
      ];
    case "Charter":
      return ["Instructions", "Current state", "Sessions"];
    case "History":
      return [
        "Decisions",
        "Log",
        ...types.filter((s) => s.mode === "append").map((s) => s.name),
      ];
    case "Brief":
      return ["Goal"];
    case "Report":
      return REPORT_SECTIONS;
    default:
      return [];
  }
}

/**
 * Sections whose body is an entry list (documents.md 1.4).
 * @param {string} kind
 * @param {KindOptions} [options]
 * @returns {string[]}
 */
export function entryListSections(kind, options) {
  const appends = typeSections(options)
    .filter((s) => s.mode === "append")
    .map((s) => s.name);
  switch (kind) {
    case "Job card":
      return ["Decisions", "Sessions", "Log", ...appends];
    case "Charter":
      return ["Sessions"];
    case "History":
      return ["Decisions", "Log", ...appends];
    default:
      return [];
  }
}
