// Files that belong to a job (`job.addFile`, `job.removeFile`), and the one
// containment check every file the server opens or shows goes through
// (`file.open`, the `/view` page).
//
// A registered file is a line `- <label>: <path>` of the card's Files
// section. The path is relative to the job folder, so it moves with the job
// when the job is archived; a leading `/` means relative to the data folder.

import fs from "node:fs/promises";
import path from "node:path";
import { CommandError } from "../registry/errors.js";

export const FILES_SECTION = "Files";
export const MAX_FILES = 50;
const MAX_LABEL = 80;

/**
 * @param {string} platform
 * @param {string} dataDir
 * @param {string} rel A path relative to the data folder, `/` or `\`.
 * @param {(why: string) => Error} invalid
 * @returns {string} The absolute path, checked to be inside the folder.
 */
function lexical(platform, dataDir, rel, invalid) {
  if (path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) {
    throw invalid("is not a path relative to the folder");
  }
  const root = path.resolve(dataDir);
  const abs = path.resolve(root, ...rel.split(/[\\/]/));
  contain(platform, root, abs, invalid);
  return abs;
}

/**
 * Throws when `target` is not strictly inside `base`, or is in a part no
 * file is opened or shown from.
 * @param {string} platform
 * @param {string} base
 * @param {string} target
 * @param {(why: string) => Error} invalid
 */
function contain(platform, base, target, invalid) {
  const fold = platform === "darwin" || platform === "win32";
  const rel = path.relative(base, target);
  const parts = rel.split(path.sep).map((p) => (fold ? p.toLowerCase() : p));
  if (rel === "" || parts[0] === ".." || path.isAbsolute(rel)) {
    throw invalid("leaves the folder");
  }
  if (parts[0] === ".plexus" || parts[0] === ".git") {
    throw invalid(`is under ${parts[0]}/`);
  }
  if (parts.some((p, i) => p === "runs" && parts[i + 2] === "attachments")) {
    throw invalid("is under a run's attachments/");
  }
}

/**
 * A regular file of the data folder: lexically inside it, and after links
 * are followed still inside it and not in a refused part.
 * @param {{ dataDir: string, platform?: string }} deps
 * @param {string} rel Path relative to the data folder.
 * @returns {Promise<{ abs: string, real: string }>}
 * @throws {CommandError} `invalid`, or `not_found` when there is no file.
 */
export async function resolveDataFile(deps, rel) {
  const platform = deps.platform ?? process.platform;
  const invalid = (/** @type {string} */ why) =>
    new CommandError("invalid", `${rel} ${why}.`);
  const abs = lexical(platform, deps.dataDir, rel, invalid);
  let real;
  let stat;
  try {
    real = await fs.realpath(abs);
    stat = await fs.stat(real);
  } catch {
    throw new CommandError("not_found", `${rel} does not exist.`);
  }
  contain(
    platform,
    await fs.realpath(path.resolve(deps.dataDir)),
    real,
    invalid,
  );
  if (!stat.isFile()) throw invalid("is not a regular file");
  return { abs, real };
}

/**
 * The data-folder path of a registered or given file path.
 * @param {string} jobDir The job folder relative to the data folder, with `/`.
 * @param {string} given Relative to the job folder, or `/` and then relative
 *   to the data folder.
 * @returns {string}
 */
export function dataPathOf(jobDir, given) {
  const joined = given.startsWith("/")
    ? given.slice(1)
    : path.posix.join(jobDir, given.replaceAll("\\", "/"));
  return path.posix.normalize(joined);
}

/**
 * The files of a card's Files section.
 * @param {string} body
 * @returns {{ label: string, path: string }[]}
 */
export function parseFiles(body) {
  /** @type {{ label: string, path: string }[]} */
  const out = [];
  for (const line of body.split("\n")) {
    const m = /^[-*]\s+(.+?): (\S.*)$/.exec(line.trim());
    if (m) out.push({ label: m[1], path: m[2].trim() });
  }
  return out;
}

/**
 * @param {{ label: string, path: string }[]} files
 * @returns {string}
 */
export function renderFiles(files) {
  return files.map((f) => `- ${f.label}: ${f.path}`).join("\n");
}

/**
 * The form a file is stored in: relative to the job folder when it is inside
 * it, else `/` and the path relative to the data folder.
 * @param {string} jobDir The job folder relative to the data folder.
 * @param {string} dataRel The file relative to the data folder.
 */
export function storedPath(jobDir, dataRel) {
  return dataRel.startsWith(`${jobDir}/`)
    ? dataRel.slice(jobDir.length + 1)
    : `/${dataRel}`;
}

/**
 * Checks a path a caller gives and returns it in stored form.
 * @param {{ dataDir: string, platform?: string }} deps
 * @param {string} jobDir The job folder relative to the data folder, with `/`.
 * @param {string} given
 * @returns {Promise<string>}
 */
export async function checkedStoredPath(deps, jobDir, given) {
  const root = path.resolve(deps.dataDir);
  const invalid = (/** @type {string} */ why) =>
    new CommandError("invalid", `${given} ${why}.`);
  const inside = path.relative(root, path.resolve(given));
  /** @type {string} */
  let dataRel;
  if (
    path.isAbsolute(given) &&
    inside !== "" &&
    !inside.startsWith("..") &&
    !path.isAbsolute(inside)
  ) {
    dataRel = inside.split(path.sep).join("/");
  } else if (
    /^[A-Za-z]:|^[\\/]{2}/.test(given) ||
    (path.isAbsolute(given) && (await fs.stat(given).catch(() => null)))
  ) {
    // An operating system path outside the folder, not a `/` data path.
    throw invalid("leaves the folder");
  } else {
    dataRel = dataPathOf(jobDir, given);
  }
  await resolveDataFile(deps, dataRel);
  return storedPath(jobDir, dataRel);
}

/**
 * A label on one line without the `: ` the line format splits at.
 * @param {string | undefined} label
 * @param {string} fallback
 */
export function cleanLabel(label, fallback) {
  const text = (label ?? "")
    .replace(/\s+/g, " ")
    .replaceAll(": ", " - ")
    .trim();
  return (text || fallback).slice(0, MAX_LABEL);
}
