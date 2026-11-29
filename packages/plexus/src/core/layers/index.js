/**
 * Layer resolver: core, package and user layers, heading-keyed overlays,
 * protected sections and drift (plugin/layers.md 1 to 3).
 *
 * @typedef {import("./resolve.js").Layer} Layer
 * @typedef {import("./resolve.js").Resource} Resource
 * @typedef {import("./resolve.js").Resolution} Resolution
 * @typedef {import("./resolve.js").OverlayStatus} OverlayStatus
 * @typedef {import("./resolve.js").Finding} Finding
 * @typedef {import("./overlay.js").ProtectedEntry} ProtectedEntry
 * @typedef {import("./overlay.js").OverlayResult} OverlayResult
 * @typedef {import("./sections.js").ParsedResource} ParsedResource
 */

export { loadLayer, loadUserLayer } from "./load.js";
export {
  applyOverlay,
  checkProtectedSections,
  hasProtectedSection,
  LayerError,
  parseOverlay,
  protectedHeadings,
} from "./overlay.js";
export { resolveLayers } from "./resolve.js";
export {
  normaliseHeading,
  normaliseLineEndings,
  parseResource,
  renderResource,
  resourceSha256,
} from "./sections.js";
