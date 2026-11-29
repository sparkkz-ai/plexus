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
 * Check if a preceding token allows a regular expression literal.
 * @param {{ type: string, value: string } | null} prevToken
 * @returns {boolean}
 */
function canBeRegex(prevToken) {
  if (!prevToken) return true;
  if (prevToken.type === "punct") {
    return [
      "(",
      ",",
      "=",
      ":",
      "[",
      "!",
      "&",
      "|",
      "?",
      ";",
      "{",
      "}",
      "+",
      "-",
      "*",
      "^",
      "%",
      "<",
      ">",
      "~",
    ].includes(prevToken.value);
  }
  if (prevToken.type === "ident") {
    return [
      "return",
      "case",
      "throw",
      "yield",
      "await",
      "delete",
      "typeof",
      "void",
    ].includes(prevToken.value);
  }
  return false;
}

/**
 * Tokenize JavaScript source code into basic lexical tokens.
 * Skips // line comments and /* block comments.
 * @param {string} source
 * @returns {Array<{ type: string, value: string }>}
 */
export function tokenizeJs(source) {
  /** @type {Array<{ type: string, value: string }>} */
  const tokens = [];
  const len = source.length;
  let i = 0;
  /** @type {{ type: string, value: string } | null} */
  let prevToken = null;

  while (i < len) {
    const ch = source[i];

    // Whitespace
    if (ch <= " ") {
      i++;
      continue;
    }

    // Comments and regex literals
    if (ch === "/") {
      const next = source[i + 1];
      if (next === "/") {
        // Line comment
        i += 2;
        while (i < len && source[i] !== "\n") {
          i++;
        }
        continue;
      }
      if (next === "*") {
        // Block comment
        i += 2;
        while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
          i++;
        }
        i += 2;
        continue;
      }

      if (canBeRegex(prevToken)) {
        i++; // skip initial /
        let inClass = false;
        while (i < len) {
          if (source[i] === "\\") {
            i += 2;
          } else if (source[i] === "[" && !inClass) {
            inClass = true;
            i++;
          } else if (source[i] === "]" && inClass) {
            inClass = false;
            i++;
          } else if (source[i] === "/" && !inClass) {
            i++; // skip closing /
            while (i < len && /[a-z]/i.test(source[i])) {
              i++; // regex flags
            }
            break;
          } else {
            i++;
          }
        }
        prevToken = { type: "punct", value: "/" };
        continue;
      }
    }

    // Single-quote string literal
    if (ch === "'") {
      i++;
      let val = "";
      while (i < len && source[i] !== "'") {
        if (source[i] === "\\" && i + 1 < len) {
          val += source[i + 1];
          i += 2;
        } else {
          val += source[i];
          i++;
        }
      }
      if (i < len) i++; // consume closing '
      const t = { type: "string", value: val };
      tokens.push(t);
      prevToken = t;
      continue;
    }

    // Double-quote string literal
    if (ch === '"') {
      i++;
      let val = "";
      while (i < len && source[i] !== '"') {
        if (source[i] === "\\" && i + 1 < len) {
          val += source[i + 1];
          i += 2;
        } else {
          val += source[i];
          i++;
        }
      }
      if (i < len) i++; // consume closing "
      const t = { type: "string", value: val };
      tokens.push(t);
      prevToken = t;
      continue;
    }

    // Template literal
    if (ch === "`") {
      i++;
      let val = "";
      let hasExpr = false;
      while (i < len) {
        if (source[i] === "\\") {
          if (!hasExpr) val += source[i + 1] ?? "";
          i += 2;
        } else if (source[i] === "$" && source[i + 1] === "{") {
          hasExpr = true;
          i += 2;
          let braceDepth = 1;
          while (i < len && braceDepth > 0) {
            if (source[i] === "\\") {
              i += 2;
            } else if (source[i] === "'" || source[i] === '"') {
              const q = source[i];
              i++;
              while (i < len && source[i] !== q) {
                if (source[i] === "\\" && i + 1 < len) i += 2;
                else i++;
              }
              if (i < len) i++;
            } else if (source[i] === "`") {
              i++;
              let nestedDepth = 1;
              while (i < len && nestedDepth > 0) {
                if (source[i] === "\\") {
                  i += 2;
                } else if (source[i] === "`") {
                  nestedDepth--;
                  i++;
                } else if (source[i] === "$" && source[i + 1] === "{") {
                  i += 2;
                  let d = 1;
                  while (i < len && d > 0) {
                    if (source[i] === "\\") i += 2;
                    else if (source[i] === "{") {
                      d++;
                      i++;
                    } else if (source[i] === "}") {
                      d--;
                      i++;
                    } else i++;
                  }
                } else {
                  i++;
                }
              }
            } else if (source[i] === "/" && source[i + 1] === "/") {
              i += 2;
              while (i < len && source[i] !== "\n") i++;
            } else if (source[i] === "/" && source[i + 1] === "*") {
              i += 2;
              while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
                i++;
              }
              i += 2;
            } else if (source[i] === "{") {
              braceDepth++;
              i++;
            } else if (source[i] === "}") {
              braceDepth--;
              i++;
            } else {
              i++;
            }
          }
        } else if (source[i] === "`") {
          i++; // closing `
          break;
        } else {
          if (!hasExpr) {
            val += source[i];
          }
          i++;
        }
      }
      const t = { type: "string", value: val };
      tokens.push(t);
      prevToken = t;
      continue;
    }

    // Identifiers and keywords
    if (/[a-zA-Z_$]/.test(ch)) {
      let ident = "";
      while (i < len && /[a-zA-Z0-9_$]/.test(source[i])) {
        ident += source[i];
        i++;
      }
      const t = { type: "ident", value: ident };
      tokens.push(t);
      prevToken = t;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch)) {
      let num = "";
      while (i < len && /[0-9a-fA-FxX.eE_]/.test(source[i])) {
        num += source[i];
        i++;
      }
      const t = { type: "number", value: num };
      tokens.push(t);
      prevToken = t;
      continue;
    }

    // Punctuation and single symbols
    const punct = ch;
    i++;
    const t = { type: "punct", value: punct };
    tokens.push(t);
    prevToken = t;
  }

  return tokens;
}

/**
 * Check if an options object literal has a skip or todo property.
 * @param {Array<{ type: string, value: string }>} tokens
 * @param {number} openBraceIdx
 * @returns {boolean}
 */
function hasSkipOrTodoOption(tokens, openBraceIdx) {
  let depth = 1;
  let j = openBraceIdx + 1;
  while (j < tokens.length && depth > 0) {
    const t = tokens[j];
    if (t.value === "{") {
      depth++;
    } else if (t.value === "}") {
      depth--;
    } else if (depth === 1) {
      if (
        (t.type === "ident" || t.type === "string") &&
        (t.value === "skip" || t.value === "todo")
      ) {
        if (tokens[j + 1]?.value === ":") {
          const valToken = tokens[j + 2];
          if (
            valToken &&
            valToken.type === "ident" &&
            valToken.value === "false"
          ) {
            // skip: false is not skipped
          } else {
            return true;
          }
        } else {
          // Shorthand { skip } or { todo }
          return true;
        }
      }
    }
    j++;
  }
  return false;
}

/**
 * Extract test names from JS source code using a lexical scanner.
 * Only recognizes live calls to test/it/<ident>.test/onlyOn/skipOn.
 * Rejects .skip and .todo modifiers and options.
 * @param {string} source
 * @returns {string[]}
 */
export function extractTestNamesFromSource(source) {
  const tokens = tokenizeJs(source);
  const testNames = new Set();

  for (let idx = 0; idx < tokens.length; idx++) {
    const token = tokens[idx];
    if (token.type !== "ident") continue;

    // Pattern 1: test(name, ...) or it(name, ...) or <ident>.test(name, ...)
    if (token.value === "test" || token.value === "it") {
      const prev = tokens[idx - 1];
      if (prev?.value === ".") {
        // If preceded by '.', only allow <ident>.test (e.g. t.test)
        if (token.value !== "test") continue;
        const prevIdent = tokens[idx - 2];
        if (prevIdent?.type !== "ident") continue;
      }

      let cur = idx + 1;
      // Check for modifiers (e.g. test.skip, test.todo, test.only)
      if (tokens[cur]?.value === ".") {
        cur++;
        const mod = tokens[cur];
        if (mod?.type !== "ident") continue;
        if (mod.value === "skip" || mod.value === "todo") {
          continue; // rejected modifier
        }
        cur++;
      }

      if (tokens[cur]?.value !== "(") continue;
      cur++; // consume '('

      const nameToken = tokens[cur];
      if (nameToken?.type !== "string") continue;
      const testName = nameToken.value;
      cur++; // consume string

      // Check for options object: test(name, { skip: ... }, ...)
      if (tokens[cur]?.value === ",") {
        cur++;
        if (tokens[cur]?.value === "{") {
          if (hasSkipOrTodoOption(tokens, cur)) {
            continue;
          }
        }
      }

      testNames.add(testName);
      continue;
    }

    // Pattern 2: onlyOn(platforms, name, ...) or skipOn(platforms, name, ...)
    if (token.value === "onlyOn" || token.value === "skipOn") {
      const prev = tokens[idx - 1];
      if (prev?.value === ".") continue; // must be direct function call

      let cur = idx + 1;
      if (tokens[cur]?.value === ".") {
        cur++;
        const mod = tokens[cur];
        if (mod?.type !== "ident") continue;
        if (mod.value === "skip" || mod.value === "todo") {
          continue;
        }
        cur++;
      }

      if (tokens[cur]?.value !== "(") continue;
      cur++; // consume '('

      // Scan past argument 1 (platforms) to comma at depth 0
      let depthParen = 0;
      let depthBracket = 0;
      let depthBrace = 0;
      let foundComma = false;
      while (cur < tokens.length) {
        const t = tokens[cur];
        if (t.value === "(") depthParen++;
        else if (t.value === ")") {
          if (depthParen === 0) break;
          depthParen--;
        } else if (t.value === "[") depthBracket++;
        else if (t.value === "]") depthBracket--;
        else if (t.value === "{") depthBrace++;
        else if (t.value === "}") depthBrace--;
        else if (
          t.value === "," &&
          depthParen === 0 &&
          depthBracket === 0 &&
          depthBrace === 0
        ) {
          foundComma = true;
          cur++; // move past comma to argument 2
          break;
        }
        cur++;
      }

      if (!foundComma) continue;

      const nameToken = tokens[cur];
      if (nameToken?.type !== "string") continue;
      const testName = nameToken.value;
      cur++;

      // Check for argument 3 options
      if (tokens[cur]?.value === ",") {
        cur++;
        if (tokens[cur]?.value === "{") {
          if (hasSkipOrTodoOption(tokens, cur)) {
            continue;
          }
        }
      }

      testNames.add(testName);
    }
  }

  return Array.from(testNames);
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
      const names = extractTestNamesFromSource(content);
      for (const name of names) {
        testNames.add(name);
      }
    }
  }

  return Array.from(testNames);
}

/**
 * Get default test roots: packages/<pkg>/test, test, e2e.
 * @param {string} [repoRoot]
 * @returns {string[]}
 */
export function getDefaultTestRoots(repoRoot = REPO_ROOT) {
  const roots = [];
  const packagesDir = path.join(repoRoot, "packages");
  if (fs.existsSync(packagesDir)) {
    const entries = fs.readdirSync(packagesDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        roots.push(path.join(packagesDir, entry.name, "test"));
      }
    }
  }
  roots.push(path.join(repoRoot, "test"));
  roots.push(path.join(repoRoot, "e2e"));
  return roots;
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
      testRoots = getDefaultTestRoots(REPO_ROOT);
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
