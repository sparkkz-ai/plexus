/**
 * Instruction assembler: each role's text from the resolved layers
 * (instructions README 2), and plugin config subtrees across the settings
 * layers (plugin layers.md 4).
 *
 * @typedef {import("./assemble.js").AssembleInput} AssembleInput
 * @typedef {import("./assemble.js").AssembledRole} AssembledRole
 * @typedef {import("./assemble.js").FooterValues} FooterValues
 * @typedef {import("./select.js").PlexusSelection} PlexusSelection
 * @typedef {import("../config/plugin-config.js").PluginConfigSource} PluginConfigSource
 * @typedef {import("../config/plugin-config.js").PluginConfig} PluginConfig
 * @typedef {import("../config/plugin-config.js").ConfigFailure} ConfigFailure
 * @typedef {import("../config/plugin-config.js").ConfigFinding} ConfigFinding
 * @typedef {import("../config/plugin-config.js").SchemaProblem} SchemaProblem
 */

export {
  checkConfigSchema,
  pluginConfigSchema,
  pluginPackageDefaults,
  pluginSettings,
  schemaDefaults,
} from "../config/plugin-config.js";
export { assembleRole, footerLines } from "./assemble.js";
export { selectLayers } from "./select.js";
