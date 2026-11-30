// Dashboard contributions of installed packages (SCR-091; plugin
// `dashboard.md`, ux `contributions.md` 1): the list `board.show` returns
// and the files `GET /ext/<package>/<file>` serves.

import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import { actionProblem, MANIFEST_FILE } from "./validate.js";

/** Package id (plugin README 1). */
const PACKAGE_ID = /^[a-z0-9][a-z0-9-]{1,62}$/;
/** Module name of a `cardRenderer` (manifest schema). */
const MODULE = /^ui\/[A-Za-z0-9._/-]+\.m?js$/;
const KEYS = {
  cardRenderer: ["type", "kind", "module"],
  action: ["type", "kind", "label", "command", "params", "confirm"],
};
const TOKENS = "ui/tokens.css";
const OPEN_FLAGS =
  constants.O_RDONLY |
  (constants.O_NOFOLLOW ?? 0) |
  (constants.O_NONBLOCK ?? 0);

/** @type {Record<string, string>} */
const TYPES = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

/**
 * @typedef {{ dataDir: string, configDir: string }} Folders
 * @typedef {{ id: string, dir: string, dashboard: any[] }} Installed
 */

/**
 * The packages of `packages:` in plexus.yaml that are installed, in that
 * order (the package layers, lowest first). One whose manifest cannot be
 * read is left out.
 * @param {Folders} folders
 * @returns {Promise<Installed[]>}
 */
async function installed(folders) {
  let js;
  try {
    js = YAML.parse(
      await fs.readFile(path.join(folders.configDir, "plexus.yaml"), "utf8"),
      { version: "1.2" },
    );
  } catch {
    return [];
  }
  /** @type {Installed[]} */
  const out = [];
  for (const entry of Array.isArray(js?.packages) ? js.packages : []) {
    const id = typeof entry === "string" ? entry : entry?.id;
    if (typeof id !== "string" || !PACKAGE_ID.test(id)) continue;
    const dir = path.join(folders.dataDir, ".plexus", "packages", id);
    try {
      const m = YAML.parse(
        await fs.readFile(path.join(dir, MANIFEST_FILE), "utf8"),
        { version: "1.2" },
      );
      const dashboard = Array.isArray(m?.dashboard) ? m.dashboard : [];
      out.push({ id, dir, dashboard });
    } catch {
      // Not installed or unreadable: doctor reports it.
    }
  }
  return out;
}

/**
 * The `board.show` `contributions`: each manifest contribution plus
 * `package`, and `url` for a `cardRenderer`; an action M10 refuses carries
 * `disabled: true`. Lowest layer first, so on equal specificity the later
 * entry wins.
 * @param {Folders} folders
 * @returns {Promise<Record<string, any>[]>}
 */
export async function listContributions(folders) {
  /** @type {Record<string, any>[]} */
  const out = [];
  for (const p of await installed(folders)) {
    for (const c of p.dashboard) {
      if (!c || typeof c !== "object") continue;
      const keys = Object.hasOwn(KEYS, c.type) ? KEYS[c.type] : null;
      if (!keys) continue;
      if (
        c.type === "cardRenderer" &&
        (typeof c.module !== "string" ||
          !MODULE.test(c.module) ||
          c.module.includes(".."))
      ) {
        continue;
      }
      /** @type {Record<string, any>} */
      const entry = {
        ...Object.fromEntries(keys.filter((k) => k in c).map((k) => [k, c[k]])),
        package: p.id,
      };
      if (c.type === "cardRenderer") entry.url = `/ext/${p.id}/${c.module}`;
      if (actionProblem(c)) entry.disabled = true;
      out.push(entry);
    }
  }
  return out;
}

/**
 * A file `GET /ext/<pkg>/<file>` serves: a `cardRenderer` module the
 * installed package declares, or its `ui/tokens.css`. Null for anything
 * else, and for a file that is not a regular file with one name inside the
 * package's real `ui/` folder (no symbolic or hard links).
 * @param {Folders} folders
 * @param {string} pkg
 * @param {string} file Relative to the package folder, with "/".
 * @returns {Promise<{ body: Buffer, type: string } | null>}
 */
export async function readExtFile(folders, pkg, file) {
  const p = (await installed(folders)).find((x) => x.id === pkg);
  if (!p) return null;
  const allowed = p.dashboard
    .filter((c) => c?.type === "cardRenderer" && typeof c.module === "string")
    .map((c) => c.module);
  allowed.push(TOKENS);
  const type = TYPES[path.extname(file).toLowerCase()];
  if (!type || !allowed.includes(file)) return null;
  try {
    if (!(await fs.lstat(p.dir)).isDirectory()) return null;
    const ui = path.join(p.dir, "ui");
    const target = path.resolve(p.dir, ...file.split("/"));
    if (!target.startsWith(ui + path.sep)) return null;
    const realUi = path.join(await fs.realpath(p.dir), "ui");
    if (
      (await fs.realpath(target)) !==
      path.join(realUi, path.relative(ui, target))
    ) {
      return null;
    }
    const fh = await fs.open(target, OPEN_FLAGS);
    try {
      const stat = await fh.stat();
      if (!stat.isFile() || stat.nlink > 1) return null;
      return { body: await fh.readFile(), type };
    } finally {
      await fh.close();
    }
  } catch (err) {
    const code = /** @type {any} */ (err)?.code;
    if (
      ["ENOENT", "ENOTDIR", "ELOOP", "EISDIR", "ENXIO", "EMLINK"].includes(code)
    ) {
      return null;
    }
    throw err;
  }
}
