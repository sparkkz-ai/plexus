// Plugin environment (plugin README section 3.2) and plugin folder (3.3).

import path from "node:path";

/** Names passed from the server's environment, where set (README 3.2). */
export const PLUGIN_ENV_ALLOW = Object.freeze([
  "PATH",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "SystemRoot",
  "ComSpec",
  "PATHEXT",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
]);

/** Name prefixes the server marks as session identity (README 3.2). */
export const SESSION_IDENTITY_PREFIXES = Object.freeze([
  "ORCA_",
  "CLAUDE",
  "TMUX",
  "TERM_SESSION_ID",
  "VSCODE_",
]);

/**
 * Names Node's process launcher (libuv) adds on Windows when the given
 * environment lacks them, beyond the allow-list (SCR-016, pending owner).
 */
export const LIBUV_WINDOWS_ENV = Object.freeze([
  "HOMEDRIVE",
  "HOMEPATH",
  "LOGONSERVER",
  "SYSTEMDRIVE",
  "USERDOMAIN",
  "USERNAME",
  "WINDIR",
]);

const NEVER = "PLEXUS_TOKEN";

/** @param {string} name */
export function isRefusedEnvName(name) {
  const upper = name.toUpperCase();
  return (
    upper === NEVER ||
    SESSION_IDENTITY_PREFIXES.some((p) => upper.startsWith(p.toUpperCase()))
  );
}

/**
 * The plugin's environment, built only from the allow-list, the plugin's
 * `env_passthrough` names and the three `PLEXUS_PLUGIN_*`/`PLEXUS_PROTOCOL`
 * values. Names compare case-insensitively on Windows (SCR-016) and keep the
 * server's spelling.
 *
 * @param {{
 *   env: Record<string, string | undefined>,
 *   platform: NodeJS.Platform,
 *   plugin: {id: string, env_passthrough?: string[]},
 *   pluginDir: string,
 *   electron?: boolean,
 * }} options
 * `electron`: the server itself runs as Electron-as-node (the tray starts it),
 * so a Node plugin launched with `process.execPath` needs the same switch or
 * Electron starts its app instead.
 * @returns {Record<string, string>}
 */
export function buildPluginEnv({
  env,
  platform,
  plugin,
  pluginDir,
  electron = Boolean(process.versions.electron || env.ELECTRON_RUN_AS_NODE),
}) {
  const caseless = platform === "win32";
  /** @type {Record<string, string>} */
  const out = {};
  const names = [...PLUGIN_ENV_ALLOW, ...(plugin.env_passthrough ?? [])];
  for (const name of names) {
    if (isRefusedEnvName(name)) continue;
    const key = caseless
      ? Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase())
      : Object.hasOwn(env, name)
        ? name
        : undefined;
    if (key === undefined || isRefusedEnvName(key)) continue;
    const value = env[key];
    if (typeof value === "string") out[key] = value;
  }
  out.PLEXUS_PLUGIN_ID = plugin.id;
  out.PLEXUS_PLUGIN_DIR = pluginDir;
  out.PLEXUS_PROTOCOL = "1";
  if (electron) out.ELECTRON_RUN_AS_NODE = "1";
  return out;
}

/**
 * `<OS cache folder>/plexus/plugins/<plugin id>` (README 3.2).
 * @param {string} cacheDir the OS cache folder
 * @param {string} pluginId
 */
export function pluginDirFor(cacheDir, pluginId) {
  return path.join(cacheDir, "plexus", "plugins", pluginId);
}

/**
 * The OS cache folder: `%LOCALAPPDATA%` on Windows, `~/Library/Caches` on
 * macOS, `$XDG_CACHE_HOME` or `~/.cache` elsewhere.
 *
 * @param {{env: Record<string, string | undefined>, platform: NodeJS.Platform, home: string}} options
 */
export function osCacheDir({ env, platform, home }) {
  if (platform === "win32") {
    return env.LOCALAPPDATA ?? path.win32.join(home, "AppData", "Local");
  }
  if (platform === "darwin") return path.join(home, "Library", "Caches");
  return env.XDG_CACHE_HOME || path.join(home, ".cache");
}
