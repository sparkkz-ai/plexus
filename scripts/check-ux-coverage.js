// Lists every `UX-` scenario id in `spec/ux/` and whether a test named
// `ux:<id>` exists (plan README PD3). Reports only; exits 0 when ids are
// missing. Options: `--spec <dir>` and `--tests <dir>` (repeatable).

import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractScenarios,
  getDefaultTestRoots,
  isScenarioMatch,
  scanTestFiles,
} from "./check-coverage.js";

const __filename = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(__filename), "..");

/**
 * @param {{ specDir?: string, testRoots?: string[] }} [options]
 * @returns {{ id: string, covered: boolean }[]}
 */
export function uxCoverage(options = {}) {
  const specDir = options.specDir ?? path.join(REPO_ROOT, "spec");
  const roots = options.testRoots ?? getDefaultTestRoots(REPO_ROOT);
  const names = scanTestFiles(roots);
  return extractScenarios(specDir).ux.map((id) => ({
    id,
    covered: names.some((name) => isScenarioMatch(name, "ux", id)),
  }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const args = process.argv.slice(2);
  /** @type {string | undefined} */
  let specDir;
  /** @type {string[]} */
  const testRoots = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--spec") specDir = path.resolve(args[++i]);
    else if (args[i] === "--tests") testRoots.push(path.resolve(args[++i]));
  }
  const rows = uxCoverage({
    specDir,
    testRoots: testRoots.length > 0 ? testRoots : undefined,
  });
  console.log("UX scenario coverage:");
  for (const row of rows) {
    console.log(`  ${row.covered ? "covered" : "missing"}  ${row.id}`);
  }
  const covered = rows.filter((r) => r.covered).length;
  console.log(`${covered} of ${rows.length} UX scenarios have a test.`);
}
