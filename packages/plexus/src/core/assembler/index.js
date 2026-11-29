/**
 * Instruction assembler: each role's text from the resolved layers
 * (instructions README 2), and plugin config subtrees across the settings
 * layers (plugin layers.md 4).
 *
 * @typedef {import("./assemble.js").AssembleInput} AssembleInput
 * @typedef {import("./assemble.js").AssembledRole} AssembledRole
 * @typedef {import("./assemble.js").FooterValues} FooterValues
 * @typedef {import("./select.js").PlexusSelection} PlexusSelection
 * @typedef {import("./plugin-config.js").PluginConfigSource} PluginConfigSource
 * @typedef {import("./plugin-config.js").PluginConfig} PluginConfig
 * @typedef {import("./plugin-config.js").ConfigFailure} ConfigFailure
 * @typedef {import("./plugin-config.js").ConfigFinding} ConfigFinding
 * @typedef {import("./plugin-config.js").SchemaProblem} SchemaProblem
 */

export { assembleRole, footerLines } from "./assemble.js";
export {
  checkConfigSchema,
  pluginConfigSchema,
  pluginPackageDefaults,
  pluginSettings,
  schemaDefaults,
} from "./plugin-config.js";
export { selectLayers } from "./select.js";
