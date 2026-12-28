// The config folder, the data folder and the OS cache folder (cli.md
// section 2; data config.md section 6).

import fs from "node:fs/promises";
import path from "node:path";
import { defaultDataDir } from "../../core/config/data-dir.js";

/**
 * @typedef {object} Place
 * @property {Record<string, string | undefined>} env
 * @property {string} platform
 * @property {string} homedir
 */

/** @param {Place} p */
export function configDir({ env, platform, homedir }) {
  if (env.PLEXUS_CONFIG_DIR) return env.PLEXUS_CONFIG_DIR;
  if (platform === "darwin") {
    return path.join(homedir, "Library", "Application Support", "plexus");
  }
  if (platform === "win32") {
    return path.join(
      env.APPDATA ?? path.join(homedir, "AppData", "Roaming"),
      "plexus",
    );
  }
  return path.join(
    env.XDG_CONFIG_HOME ?? path.join(homedir, ".config"),
    "plexus",
  );
}

/**
 * The data folder: `--data`, `PLEXUS_DATA`, `location.json`, else the
 * default.
 * @param {Place & { flag?: string, cwd: string }} p
 */
export async function dataDir(p) {
  if (p.flag) return path.resolve(p.cwd, p.flag);
  if (p.env.PLEXUS_DATA) return path.resolve(p.cwd, p.env.PLEXUS_DATA);
  try {
    const text = await fs.readFile(
      path.join(configDir(p), "location.json"),
      "utf8",
    );
    const data = JSON.parse(text)?.data;
    if (typeof data === "string" && data) return path.resolve(p.cwd, data);
  } catch {
    // No pointer file: the default.
  }
  return defaultDataDir(p.homedir);
}

/**
 * The session token cache folder, `<OS cache dir>/plexus/sessions`.
 * @param {Place} p
 */
export function sessionsDir({ env, platform, homedir }) {
  let base;
  if (platform === "darwin") base = path.join(homedir, "Library", "Caches");
  else if (platform === "win32") {
    base = env.LOCALAPPDATA ?? path.join(homedir, "AppData", "Local");
  } else base = env.XDG_CACHE_HOME ?? path.join(homedir, ".cache");
  return path.join(base, "plexus", "sessions");
}
