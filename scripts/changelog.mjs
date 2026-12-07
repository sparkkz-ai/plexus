// Changelog fragments. Each change adds `changes/<name>.md` (front matter
// `section: added|changed|fixed`, the bullet text as body). This script folds
// them into `## [Unreleased]` of CHANGELOG.md and deletes them; `--check` only
// validates them.
// Usage: node scripts/changelog.mjs [--check] [--root <repo>]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";

export const SECTIONS = ["added", "changed", "fixed"];
const FRAGMENT_DIR = "changes";
const FRONT_MATTER = /^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/;

/**
 * @param {string} name file name, for messages
 * @param {string} raw file text
 * @returns {{ section: string } & { text: string } | { error: string }}
 */
export function parseFragment(name, raw) {
  const m = FRONT_MATTER.exec(raw.replace(/\r\n/g, "\n"));
  if (!m) return { error: `${name}: missing front matter` };
  let meta;
  try {
    meta = parse(m[1]);
  } catch {
    return { error: `${name}: front matter is not valid YAML` };
  }
  const section = meta && typeof meta === "object" ? meta.section : undefined;
  if (typeof section !== "string" || !SECTIONS.includes(section)) {
    return {
      error: `${name}: section must be one of ${SECTIONS.join(", ")}, got ${JSON.stringify(section)}`,
    };
  }
  const text = (m[2] ?? "").trim();
  if (!text) return { error: `${name}: no text` };
  return { section, text };
}

/** @param {string} root */
function listFragments(root) {
  const dir = path.join(root, FRAGMENT_DIR);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md") && f.toLowerCase() !== "readme.md")
    .sort();
}

const heading = (section) =>
  `### ${section[0].toUpperCase()}${section.slice(1)}`;
const bullet = (text) =>
  text
    .split("\n")
    .map((line, i) => (i === 0 ? `- ${line}` : line ? `  ${line}` : ""))
    .join("\n");

/**
 * Inserts bullets into the Unreleased section of a changelog.
 * @param {string} changelog CHANGELOG.md text
 * @param {Record<string, string[]>} bySection bullet texts per section
 * @returns {string}
 */
export function foldInto(changelog, bySection) {
  const lines = changelog.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((l) => /^## \[Unreleased\]/i.test(l));
  if (start < 0)
    throw new Error("CHANGELOG.md has no `## [Unreleased]` heading");
  let end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  if (end < 0) end = lines.length;
  for (const section of SECTIONS) {
    const items = bySection[section];
    if (!items?.length) continue;
    const added = items.map(bullet).join("\n").split("\n");
    const at = lines.findIndex(
      (l, i) => i > start && i < end && l.trim() === heading(section),
    );
    if (at >= 0) {
      let next = lines.findIndex(
        (l, i) => i > at && i < end && /^### /.test(l),
      );
      if (next < 0) next = end;
      let last = next;
      while (last > at + 1 && lines[last - 1].trim() === "") last--;
      lines.splice(last, 0, ...added);
      end += added.length;
    } else {
      // A new section goes before the first later-ordered one, else at the end.
      const later = SECTIONS.slice(SECTIONS.indexOf(section) + 1).map(heading);
      let pos = lines.findIndex(
        (l, i) => i > start && i < end && later.includes(l.trim()),
      );
      if (pos < 0) {
        pos = end;
        while (pos > start + 1 && lines[pos - 1].trim() === "") pos--;
      }
      const block = ["", heading(section), "", ...added];
      if (pos < end && lines[pos].startsWith("### ")) block.shift();
      if (pos < end && lines[pos].startsWith("### ")) block.push("");
      lines.splice(pos, 0, ...block);
      end += block.length;
    }
  }
  return lines.join("\n");
}

/**
 * @param {string} root repository root
 * @param {{ check?: boolean }} [opts]
 * @returns {{ ok: boolean, errors: string[], folded: string[] }}
 */
export function run(root, opts = {}) {
  const files = listFragments(root);
  const errors = [];
  const bySection = /** @type {Record<string, string[]>} */ ({});
  for (const f of files) {
    const r = parseFragment(
      `${FRAGMENT_DIR}/${f}`,
      fs.readFileSync(path.join(root, FRAGMENT_DIR, f), "utf8"),
    );
    if ("error" in r) errors.push(r.error);
    else {
      bySection[r.section] ??= [];
      bySection[r.section].push(r.text);
    }
  }
  if (errors.length || opts.check || files.length === 0) {
    return { ok: errors.length === 0, errors, folded: [] };
  }
  const file = path.join(root, "CHANGELOG.md");
  fs.writeFileSync(
    file,
    foldInto(fs.readFileSync(file, "utf8"), bySection),
    "utf8",
  );
  for (const f of files) fs.rmSync(path.join(root, FRAGMENT_DIR, f));
  return { ok: true, errors, folded: files };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2);
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const rootAt = args.indexOf("--root");
  if (rootAt >= 0) root = path.resolve(args.splice(rootAt, 2)[1]);
  const r = run(root, { check: args.includes("--check") });
  for (const e of r.errors) process.stderr.write(`${e}\n`);
  if (r.folded.length) {
    process.stdout.write(
      `Folded ${r.folded.length} fragment(s) into CHANGELOG.md\n`,
    );
  }
  process.exit(r.ok ? 0 : 1);
}
