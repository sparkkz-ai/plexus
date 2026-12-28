// The default data folder (data config.md section 6).

import fs from "node:fs";
import nodePath from "node:path";

/**
 * The data folder when nothing names one: `~/plexus/data`, so that all of an
 * install is in one folder. It is `~/plexus-data`, the default until
 * December 2026, when that is a data folder already, or when `~/plexus` is
 * itself a git checkout, such as one of this repository. `plexus init` writes
 * the folder to `location.json`, so the answer is only needed before that.
 * @param {string} home
 * @param {Pick<typeof nodePath, "join">} [path]
 */
export function defaultDataDir(home, path = nodePath) {
  const old = path.join(home, "plexus-data");
  const parent = path.join(home, "plexus");
  const isRepo = (/** @type {string} */ dir) =>
    fs.existsSync(path.join(dir, ".git"));
  return isRepo(old) || isRepo(parent) ? old : path.join(parent, "data");
}
