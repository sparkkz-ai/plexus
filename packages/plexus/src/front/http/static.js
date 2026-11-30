// Static files for `GET /` and `GET /assets/<file>` (spec/api/http.md 1).

import fs from "node:fs/promises";
import path from "node:path";

/** @type {Record<string, string>} */
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
};

/**
 * The decoded segments of a URL path, or null when one is empty, `.`, `..`
 * or holds a separator.
 * @param {string} rest The path after its route prefix, still encoded.
 * @returns {string[] | null}
 */
function segments(rest) {
  /** @type {string[]} */
  const parts = [];
  for (const raw of rest.split("/")) {
    let seg;
    try {
      seg = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (seg === "" || seg === "." || seg === ".." || /[\\/:\0]/.test(seg)) {
      return null;
    }
    parts.push(seg);
  }
  return parts;
}

/**
 * The package and file `GET /ext/<package>/<file>` names, or null when the
 * path names none (spec/api/http.md 1).
 * @param {string} pathname The URL path, still percent-encoded.
 * @returns {{ pkg: string, file: string } | null}
 */
export function extPath(pathname) {
  const parts = segments(pathname.slice("/ext/".length));
  if (!parts || parts.length < 2) return null;
  return { pkg: parts[0], file: parts.slice(1).join("/") };
}

/**
 * The file a static path names, or null when it names none. Only `/` and
 * files under `assets/` are served; a segment that is empty, `.`, `..` or
 * holds a separator names nothing.
 * @param {string} root The static folder.
 * @param {string} pathname The URL path, still percent-encoded.
 * @returns {string | null}
 */
export function staticFile(root, pathname) {
  if (pathname === "/") return path.join(root, "index.html");
  if (!pathname.startsWith("/assets/")) return null;
  const assets = path.resolve(root, "assets");
  const parts = segments(pathname.slice("/assets/".length));
  if (!parts) return null;
  const file = path.resolve(assets, ...parts);
  return file.startsWith(assets + path.sep) ? file : null;
}

/**
 * Reads a static file, or returns null when it is missing or not a file.
 * @param {string} file
 * @returns {Promise<{ body: Buffer, type: string } | null>}
 */
export async function readStatic(file) {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) return null;
    const body = await fs.readFile(file);
    const type =
      TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
    return { body, type };
  } catch (err) {
    const code = /** @type {{ code?: string }} */ (err).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR") {
      return null;
    }
    throw err;
  }
}
