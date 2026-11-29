import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

/**
 * Check if a test name matches <source>:<id> with strict boundary checks.
 * Followed by end-of-string, whitespace, colon, dash, or punctuation.
 * E.g., 'api:C1' matches 'api:C1' or 'api:C1 - test' but NOT 'api:C11'.
 *
 * @param {string} testName
 * @param {string} source
 * @param {string} id
 * @returns {boolean}
 */
export function isScenarioMatch(testName, source, id) {
  const prefix = `${source}:${id}`;
  if (!testName.startsWith(prefix)) {
    return false;
  }
  const rest = testName.slice(prefix.length);
  if (rest.length === 0) {
    return true;
  }
  return /^[\s:;.,!?'"`)\-/]/.test(rest);
}

/**
 * Extract all scenario IDs from spec documents.
 * @param {string} [specDir]
 * @returns {{ behaviour: string[], api: string[], kit: string[], ux: string[] }}
 */
export function extractScenarios(specDir = path.join(REPO_ROOT, "spec")) {
  const resolvedSpec = path.resolve(specDir);

  // 1. behaviour/*.md -> ^([A-Z]+-\d\d)\.
  const behDir = path.join(resolvedSpec, "behaviour");
  const behaviourIds = [];
  if (fs.existsSync(behDir)) {
    const behFiles = fs
      .readdirSync(behDir)
      .filter((f) => f.endsWith(".md"))
      .sort();
    for (const f of behFiles) {
      const content = fs.readFileSync(path.join(behDir, f), "utf8");
      const matches = content.matchAll(/^([A-Z]+-\d\d)\. /gm);
      for (const m of matches) {
        behaviourIds.push(m[1]);
      }
    }
  }

  // 2. api/acceptance.md -> markdown tables with | <id> |
  const apiFile = path.join(resolvedSpec, "api", "acceptance.md");
  const apiIds = [];
  if (fs.existsSync(apiFile)) {
    const content = fs.readFileSync(apiFile, "utf8");
    for (const line of content.split("\n")) {
      const m = line.match(/^\|\s*([A-Z0-9]+)\s*\|/);
      if (m && m[1] !== "#") {
        apiIds.push(m[1]);
      }
    }
  }

  // 3. plugin/contract-tests.md and plugin/layers.md (plus plugin/README.md for M1-M12)
  const kitIds = [];
  const contractTestsFile = path.join(
    resolvedSpec,
    "plugin",
    "contract-tests.md",
  );
  if (fs.existsSync(contractTestsFile)) {
    const content = fs.readFileSync(contractTestsFile, "utf8");
    // Section 5 starts at "## 5. Tests"
    const sec5Idx = content.indexOf("## 5. Tests");
    if (sec5Idx !== -1) {
      const sec5Text = content.slice(sec5Idx);
      // P1..P11, H1..H11, R1..R8, I1..I11, S1..S8, L-1..L-5
      const tableMatches = [
        ...sec5Text.matchAll(/^\|\s*([A-Za-z0-9-]+)\s*\|/gm),
      ].map((m) => m[1]);
      const validKitIdRegex = /^(?:[PHRIS]\d+|L-\d+)$/;
      for (const id of tableMatches) {
        if (id !== "#" && validKitIdRegex.test(id) && !kitIds.includes(id)) {
          kitIds.push(id);
        }
      }
    }
  }

  // Manifest tests M1..M12 from spec/plugin/README.md section 2.5
  const pluginReadme = path.join(resolvedSpec, "plugin", "README.md");
  if (fs.existsSync(pluginReadme)) {
    const content = fs.readFileSync(pluginReadme, "utf8");
    const sec25Idx = content.indexOf("### 2.5 Validation");
    if (sec25Idx !== -1) {
      const sec25Text = content.slice(
        sec25Idx,
        content.indexOf("### 2.6", sec25Idx),
      );
      const mMatches = [...sec25Text.matchAll(/^\|\s*(M\d+)\s*\|/gm)].map(
        (m) => m[1],
      );
      for (const id of mMatches) {
        if (!kitIds.includes(id)) {
          kitIds.push(id);
        }
      }
    }
  }

  // If M1..M12 were not in plugin/README or contract-tests directly, ensure fallback
  if (!kitIds.some((id) => id.startsWith("M"))) {
    for (let i = 1; i <= 12; i++) {
      kitIds.push(`M${i}`);
    }
  }

  // 4. ux/*.md -> ^(UX-[A-Za-z0-9-]+)\.
  const uxDir = path.join(resolvedSpec, "ux");
  const uxIds = [];
  if (fs.existsSync(uxDir)) {
    const uxFiles = fs
      .readdirSync(uxDir)
      .filter((f) => f.endsWith(".md"))
      .sort();
    for (const f of uxFiles) {
      const content = fs.readFileSync(path.join(uxDir, f), "utf8");
      const matches = content.matchAll(/^(UX-[A-Za-z0-9-]+)\. /gm);
      for (const m of matches) {
        uxIds.push(m[1]);
      }
    }
  }

  return {
    behaviour: behaviourIds,
    api: apiIds,
    kit: kitIds,
    ux: uxIds,
  };
}

/**
 * Recursively find all test files under directories.
 * @param {string} dir
 * @returns {string[]}
 */
function findFilesRecursively(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && entry.name !== ".git") {
        results.push(...findFilesRecursively(fullPath));
      }
    } else if (
      entry.isFile() &&
      /\.(?:test\.[cm]?js|[cm]?js)$/.test(entry.name)
    ) {
      results.push(fullPath);
    }
  }
  return results;
}

/**
 * Scan test files and extract all test names.
 * @param {string[]} roots
 * @returns {string[]}
 */
export function scanTestFiles(roots) {
  const testNames = new Set();

  for (const root of roots) {
    const resolvedRoot = path.resolve(root);
    const files = findFilesRecursively(resolvedRoot);
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");

      // 1. Match test('name', ...) / it('name', ...) / describe('name', ...)
      const fnMatches = content.matchAll(
        /(?:test|it|describe)(?:\.[a-zA-Z]+)?\s*\(\s*(['"`])((?:\\.|(?!\1).)*)\1/gs,
      );
      for (const m of fnMatches) {
        testNames.add(m[2]);
      }

      // 2. Also match any string literals starting with known scenario prefixes
      const strMatches = content.matchAll(
        /(['"`])((?:behaviour|api|kit|ux):[A-Za-z0-9_-]+(?:\\.|(?!\1).)*)\1/g,
      );
      for (const m of strMatches) {
        testNames.add(m[2]);
      }
    }
  }

  return Array.from(testNames);
}

/**
 * Check scenario coverage across spec documents and test files.
 * @param {object} [options]
 * @param {string} [options.specDir]
 * @param {string[]} [options.testRoots]
 * @param {string[]} [options.testNames]
 * @param {boolean} [options.strict]
 * @returns {{
 *   total: number,
 *   covered: Set<string>,
 *   missing: Set<string>,
 *   countsBySource: Record<string, { total: number, covered: number, missing: number }>,
 *   scenariosBySource: { behaviour: string[], api: string[], kit: string[], ux: string[] },
 *   exitCode: number
 * }}
 */
export function checkCoverage(options = {}) {
  const specDir = options.specDir ?? path.join(REPO_ROOT, "spec");
  const scenariosBySource = extractScenarios(specDir);

  let testNames = options.testNames;
  if (!testNames) {
    let testRoots = options.testRoots;
    if (!testRoots) {
      testRoots = [
        path.join(REPO_ROOT, "packages"),
        path.join(REPO_ROOT, "test"),
        path.join(REPO_ROOT, "e2e"),
      ];
    }
    testNames = scanTestFiles(testRoots);
  }

  const covered = new Set();
  const missing = new Set();
  /** @type {Record<string, { total: number, covered: number, missing: number }>} */
  const countsBySource = {};

  let totalCount = 0;

  for (const [source, ids] of Object.entries(scenariosBySource)) {
    let sourceCovered = 0;
    for (const id of ids) {
      totalCount++;
      const fullScenarioId = `${source}:${id}`;
      const hasMatch = testNames.some((name) =>
        isScenarioMatch(name, source, id),
      );
      if (hasMatch) {
        covered.add(fullScenarioId);
        sourceCovered++;
      } else {
        missing.add(fullScenarioId);
      }
    }
    countsBySource[source] = {
      total: ids.length,
      covered: sourceCovered,
      missing: ids.length - sourceCovered,
    };
  }

  const isStrict = options.strict ?? false;
  const exitCode = isStrict && missing.size > 0 ? 1 : 0;

  return {
    total: totalCount,
    covered,
    missing,
    countsBySource,
    scenariosBySource,
    exitCode,
  };
}

// CLI execution
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const args = process.argv.slice(2);
  const isStrict = args.includes("--strict");

  const coverage = checkCoverage({ strict: isStrict });

  console.log("Scenario coverage summary:");
  for (const [source, stat] of Object.entries(coverage.countsBySource)) {
    const pct =
      stat.total > 0 ? Math.round((stat.covered / stat.total) * 100) : 0;
    const padSource = `${source}:`.padEnd(12);
    console.log(`  ${padSource} ${stat.covered}/${stat.total} (${pct}%)`);
  }
  const totalPct =
    coverage.total > 0
      ? Math.round((coverage.covered.size / coverage.total) * 100)
      : 0;
  console.log(
    `Total:       ${coverage.covered.size}/${coverage.total} (${totalPct}%)\n`,
  );

  if (coverage.missing.size > 0) {
    console.log(`Missing scenarios (${coverage.missing.size}):`);
    for (const id of coverage.missing) {
      console.log(`  ${id}`);
    }
    console.log();
  }

  if (isStrict && coverage.missing.size > 0) {
    console.error(
      `FAIL: ${coverage.missing.size} scenarios missing in strict mode.`,
    );
    process.exit(1);
  }

  console.log("Coverage report complete.");
  process.exit(0);
}
