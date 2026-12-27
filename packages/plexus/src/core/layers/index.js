/**
 * Layer resolver: core, package and user layers, whole-file overrides and
 * protected sections.
 *
 * @typedef {import("./resolve.js").Layer} Layer
 * @typedef {import("./resolve.js").Resource} Resource
 * @typedef {import("./resolve.js").Resolution} Resolution
 * @typedef {import("./resolve.js").Finding} Finding
 * @typedef {import("./sections.js").ParsedResource} ParsedResource
 */

export { loadLayer, loadUserLayer } from "./load.js";
export { changedOverrides, recordOverrides } from "./overrides.ts";
export { LayerError, protectedProblem } from "./protected.ts";
export { resolveLayers } from "./resolve.js";
export {
  frontMatterYaml,
  normaliseHeading,
  normaliseLineEndings,
  parseResource,
  resourceSha256,
  splitFrontMatter,
} from "./sections.js";
