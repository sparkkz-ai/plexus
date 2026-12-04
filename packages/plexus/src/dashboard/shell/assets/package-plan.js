// Settings > Plugins and packages (ux/settings.md section 1.2): the texts of
// a plugin row and of a package plan.

/**
 * @typedef {{ id: string, interface: string, package: string, version: string, protocol: number | null, state: string, crashes_10m: number, last_error: string | null, config_schema?: Record<string, any> | null, secrets?: { name: string, required: boolean }[] }} Plugin
 * @typedef {{ id: string, version: string, source: string, plugins: string[], secrets: string[], installed: string }} Package
 * @typedef {{ interval: string | null, cron: string | null }} Timing
 */

/** Warnings the plan shows beside each part (settings.md 1.2, step 3). */
export const PLAN_TEXT = {
  plugins: "This package runs code as you. It is not sandboxed.",
  secrets: "These secrets will be passed to the plugin.",
  renderers: "These modules run in this page with your session.",
  env: "These variables from your environment will be passed to the plugin.",
  schedules: "These run agent sessions on a schedule.",
  overlays: "These change the text of skills or role instructions.",
};

/**
 * The note at the end of a plugin row: its crashes, else its protocol.
 * @param {Plugin} plugin
 */
export function pluginNote(plugin) {
  const n = plugin.crashes_10m;
  if (n > 0) return `${n} ${n === 1 ? "crash" : "crashes"} in 10 min`;
  return plugin.protocol === null ? "" : `protocol ${plugin.protocol}`;
}

/**
 * A plugin's log, under the data folder's `.plexus/` (which `file.open`
 * refuses, so the row offers the path to copy).
 * @param {string} id
 */
export function logPath(id) {
  return `.plexus/logs/plugins/${id}.log`;
}

/**
 * A scheduled agent's timing.
 * @param {Timing} schedule
 */
export function timing(schedule) {
  if (schedule.interval) return `every ${schedule.interval}`;
  return schedule.cron ? `cron ${schedule.cron}` : "";
}
