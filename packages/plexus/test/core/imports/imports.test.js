// No module of the server imports in a circle. A module is a folder of
// `src/core/`, the HTTP front end, or the rest of `src/front/` (the command
// line and the MCP bridge, which start and call the server).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../../../src/", import.meta.url));
/** An import or re-export that is there at run time (not `import type`). */
const IMPORT =
  /^\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["'](\.[^"']+)["']/gm;

/** @param {string} file */
function moduleOf(file) {
  const parts = path.relative(SRC, file).split(path.sep);
  if (parts[0] === "core") return parts[1];
  return parts[1] === "http" ? "front/http" : parts[0];
}

/** @returns {Map<string, Map<string, string>>} Module to the modules it imports, each with one importing file. */
function moduleGraph() {
  /** @type {Map<string, Map<string, string>>} */
  const graph = new Map();
  for (const top of ["core", "front"]) {
    const dir = path.join(SRC, top);
    for (const rel of fs.readdirSync(dir, { recursive: true })) {
      const file = path.join(dir, String(rel));
      if (!/\.(js|ts)$/.test(file)) continue;
      const from = moduleOf(file);
      const out = graph.get(from) ?? new Map();
      graph.set(from, out);
      const text = fs
        .readFileSync(file, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "");
      for (const [, target] of text.matchAll(IMPORT)) {
        const to = moduleOf(path.resolve(path.dirname(file), target));
        if (to !== from) out.set(to, path.relative(SRC, file));
      }
    }
  }
  return graph;
}

test("arch:no-circles no module imports in a circle", () => {
  const graph = moduleGraph();
  assert.ok(graph.size > 20, "the modules were found");
  assert.ok((graph.get("server")?.size ?? 0) > 10, "imports were found");
  /** @type {Set<string>} */
  const done = new Set();
  /** @param {string} name @param {string[]} trail */
  const visit = (name, trail) => {
    const at = trail.indexOf(name);
    if (at !== -1) {
      const circle = [...trail.slice(at), name];
      const steps = circle
        .slice(1)
        .map(
          (to, i) => `${circle[i]} -> ${to} (${graph.get(circle[i])?.get(to)})`,
        );
      assert.fail(`modules import in a circle:\n${steps.join("\n")}`);
    }
    if (done.has(name)) return;
    for (const to of graph.get(name)?.keys() ?? []) visit(to, [...trail, name]);
    done.add(name);
  };
  for (const name of graph.keys()) visit(name, []);
});
