// Copies the schemas and the command registry from the main package into
// src/schemas for the published tarball. `prepack` runs it; `postpack` runs it
// with --clean, so the repository keeps one copy of each file.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CORE = path.resolve(KIT, "../plexus/src/core");
const TARGET = path.join(KIT, "src/schemas");

fs.rmSync(TARGET, { recursive: true, force: true });
if (!process.argv.includes("--clean")) {
  const files = [
    ["registry/registry.json", "api/registry.json"],
    ["schemas/defs/data/common.schema.json", "data/common.schema.json"],
    ["schemas/defs/data/job-type.schema.json", "data/job-type.schema.json"],
    ["schemas/defs/plugin", "plugin"],
  ];
  for (const [from, to] of files) {
    fs.cpSync(path.join(CORE, from), path.join(TARGET, to), {
      recursive: true,
    });
  }
}
