// Assembles the npm packages as they are published:
//   node scripts/stage-packages.mjs <out>   writes <out>/packages/<name>/
// Node runs the repository's `.ts` files directly but refuses to inside
// `node_modules`, so published code must be plain JavaScript. The test kit
// also gets its copy of the main package's schemas and command registry.
// Uses only Node: the release job installs nothing.

import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES = ["plugin-sdk", "plugin-testkit", "plexus"];
const KIT_FILES = [
  ["registry/registry.json", "api/registry.json"],
  ["schemas/defs/data/common.schema.json", "data/common.schema.json"],
  ["schemas/defs/data/job-type.schema.json", "data/job-type.schema.json"],
  ["schemas/defs/plugin", "plugin"],
];

// The specifier of an import, export, import() or new URL() of a local file.
const LOCAL_TS =
  /(\bfrom\s*|\bimport\s*\(?\s*|\bnew URL\(\s*)(["'])(\.{1,2}\/[^"'\n]+)\.ts\2/g;

/** Turns every `.ts` file under `dir` into `.js`, and the imports of them. @param {string} dir */
export function toJavaScript(dir) {
  for (const entry of fs.readdirSync(dir, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile() || !/\.(ts|js|mjs)$/.test(entry.name)) continue;
    const file = path.join(entry.parentPath, entry.name);
    const source = fs.readFileSync(file, "utf8");
    const isTs = file.endsWith(".ts");
    const code = (isTs ? stripTypeScriptTypes(source) : source).replace(
      LOCAL_TS,
      "$1$2$3.js$2",
    );
    if (isTs) fs.rmSync(file);
    if (isTs || code !== source) {
      fs.writeFileSync(isTs ? file.replace(/\.ts$/, ".js") : file, code);
    }
  }
}

/** @param {string} out An absolute path, emptied first. */
export function stagePackages(out) {
  fs.rmSync(out, { recursive: true, force: true, maxRetries: 5 });
  for (const name of PACKAGES) {
    const from = path.join(ROOT, "packages", name);
    const to = path.join(out, "packages", name);
    fs.cpSync(from, to, {
      recursive: true,
      filter: (src) =>
        !/(^|[\\/])(test|node_modules)([\\/]|$)/.test(path.relative(from, src)),
    });
    toJavaScript(to);
  }
  for (const [from, to] of KIT_FILES) {
    fs.cpSync(
      path.join(ROOT, "packages/plexus/src/core", from),
      path.join(out, "packages/plugin-testkit/src/schemas", to),
      { recursive: true },
    );
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (!process.argv[2]) {
    console.error("usage: node scripts/stage-packages.mjs <out>");
    process.exit(2);
  }
  stagePackages(path.resolve(process.argv[2]));
}
