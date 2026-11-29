import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { extractTestNamesFromSource, tokenizeJs } from "../check-coverage.js";

function toPosixPath(p) {
  return p.trim().replace(/\\/g, "/");
}

/**
 * Checks whether a file path qualifies as a test file subject to freeze rules.
 * @param {string} relPath
 * @returns {boolean}
 */
export function isTestFile(relPath) {
  const posix = toPosixPath(relPath);
  if (!/\.[cm]?js$/.test(posix) || /(^|\/)fixtures?\//.test(posix)) {
    return false;
  }
  if (/(^|\/)test\/helpers\//.test(posix) || /(^|\/)helpers\//.test(posix)) {
    return /\.test\.[cm]?js$/.test(posix);
  }
  return (
    /(^|\/)(test|e2e)\/.*\.js$/.test(posix) || /\.test\.[cm]?js$/.test(posix)
  );
}

/**
 * Scans JavaScript source code for forbidden modifiers:
 * - test.skip, it.skip, describe.skip, <ident>.test.skip
 * - test.todo, it.todo, describe.todo, <ident>.test.todo
 * - test.only, it.only, describe.only, <ident>.test.only
 * - options objects in test/it containing skip, todo, or only unless literal false
 *
 * @param {string} source
 * @returns {Array<{ type: string, detail: string }>}
 */
export function findForbiddenModifiers(source) {
  const tokens = tokenizeJs(source);
  const violations = [];

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];

    // Pattern A: <caller>.<modifier>(...) where modifier is skip, todo, only
    if (
      token.type === "ident" &&
      (token.value === "skip" ||
        token.value === "todo" ||
        token.value === "only")
    ) {
      if (tokens[i - 1]?.value === ".") {
        const target = tokens[i - 2];
        if (target?.type === "ident") {
          let isMatch = false;
          let caller = target.value;
          if (
            (target.value === "it" || target.value === "describe") &&
            tokens[i - 3]?.value !== "."
          ) {
            isMatch = true;
          } else if (target.value === "test") {
            if (
              tokens[i - 3]?.value === "." &&
              tokens[i - 4]?.type === "ident"
            ) {
              isMatch = true;
              caller = `${tokens[i - 4].value}.test`;
            } else if (tokens[i - 3]?.value !== ".") {
              isMatch = true;
            }
          }

          if (isMatch && tokens[i + 1]?.value === "(") {
            violations.push({
              type: "modifier_call",
              detail: `${caller}.${token.value}(...)`,
            });
          }
        }
      }
    }

    // Pattern B: test/it/<ident>.test options object
    if (
      token.type === "ident" &&
      (token.value === "test" || token.value === "it")
    ) {
      let isCaller = false;
      let callerName = token.value;
      if (token.value === "it" && tokens[i - 1]?.value !== ".") {
        isCaller = true;
      } else if (token.value === "test") {
        if (tokens[i - 1]?.value === "." && tokens[i - 2]?.type === "ident") {
          isCaller = true;
          callerName = `${tokens[i - 2].value}.test`;
        } else if (tokens[i - 1]?.value !== ".") {
          isCaller = true;
        }
      }

      if (isCaller) {
        let cur = i + 1;
        if (tokens[cur]?.value === ".") cur += 2;
        if (tokens[cur]?.value === "(") {
          cur++;
          let parenDepth = 1;
          let bracketDepth = 0;
          let braceDepth = 0;

          while (cur < tokens.length && parenDepth > 0) {
            const t = tokens[cur];
            if (t.value === "(") parenDepth++;
            else if (t.value === ")") {
              parenDepth--;
              if (parenDepth === 0) break;
            } else if (t.value === "[") bracketDepth++;
            else if (t.value === "]") bracketDepth--;
            else if (t.value === "{") {
              if (parenDepth === 1 && bracketDepth === 0 && braceDepth === 0) {
                let objDepth = 1;
                let j = cur + 1;
                while (j < tokens.length && objDepth > 0) {
                  const ot = tokens[j];
                  if (ot.value === "{") objDepth++;
                  else if (ot.value === "}") objDepth--;
                  else if (objDepth === 1) {
                    if (
                      (ot.type === "ident" || ot.type === "string") &&
                      (ot.value === "skip" ||
                        ot.value === "todo" ||
                        ot.value === "only")
                    ) {
                      const next = tokens[j + 1];
                      if (
                        next?.value === ":" &&
                        tokens[j + 2]?.type === "ident" &&
                        tokens[j + 2].value === "false"
                      ) {
                        // Allowed { skip: false }
                      } else {
                        violations.push({
                          type: "option_property",
                          detail: `${callerName}(..., { ${ot.value} })`,
                        });
                      }
                    }
                  }
                  j++;
                }
              }
              braceDepth++;
            } else if (t.value === "}") braceDepth--;
            cur++;
          }
        }
      }
    }
  }

  return violations;
}

export function parseLabels(labelsInput) {
  if (!labelsInput) return [];
  if (Array.isArray(labelsInput)) {
    return labelsInput.map((l) => String(l).trim());
  }
  if (typeof labelsInput === "string") {
    const trimmed = labelsInput.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed.map((l) => String(l).trim());
      } catch {}
    }
    return trimmed
      .split(",")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
  }
  return [];
}

function resolveBaseRef(cwd, customBase, env) {
  if (customBase) return customBase;
  if (env.GITHUB_BASE_REF) {
    const originCandidate = `origin/${env.GITHUB_BASE_REF}`;
    try {
      execFileSync("git", ["rev-parse", "--verify", originCandidate], {
        cwd,
        stdio: "ignore",
      });
      return originCandidate;
    } catch {
      return env.GITHUB_BASE_REF;
    }
  }
  try {
    execFileSync("git", ["rev-parse", "--verify", "origin/main"], {
      cwd,
      stdio: "ignore",
    });
    return "origin/main";
  } catch {
    return "main";
  }
}

function resolveBranch(cwd, customBranch, env) {
  if (customBranch) return customBranch;
  if (env.GITHUB_HEAD_REF) return env.GITHUB_HEAD_REF;
  try {
    return execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd,
      encoding: "utf8",
    }).trim();
  } catch {
    return "";
  }
}

/**
 * Enforces the tests-frozen gate.
 * @param {{ cwd?: string, branch?: string, base?: string, labels?: unknown, env?: Record<string, string | undefined> }} [options={}]
 * @returns {Promise<{
 *   ok: boolean,
 *   reason?: string,
 *   file?: string,
 *   missing?: string[],
 *   violations?: Array<{ type: string, detail: string }>,
 *   overridden?: boolean,
 *   skipped?: boolean
 * }>}
 */
export async function checkTestsFrozen(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const env = { ...process.env, ...options.env };

  const labels = parseLabels(options.labels ?? env.GITHUB_PR_LABELS);
  if (labels.includes("test-change-approved")) {
    return { ok: true, overridden: true };
  }

  const branch = resolveBranch(cwd, options.branch, env);
  if (!branch.startsWith("item/")) {
    return { ok: true, skipped: true };
  }

  const baseRef = resolveBaseRef(cwd, options.base, env);

  let mergeBase;
  try {
    mergeBase = execFileSync("git", ["merge-base", baseRef, "HEAD"], {
      cwd,
      encoding: "utf8",
    }).trim();
  } catch {
    mergeBase = baseRef;
  }

  let commits = [];
  try {
    const revListOutput = execFileSync(
      "git",
      ["rev-list", "--reverse", `${mergeBase}..HEAD`],
      { cwd, encoding: "utf8" },
    );
    commits = revListOutput
      .split("\n")
      .map((c) => c.trim())
      .filter((c) => c.length > 0);
  } catch {
    commits = [];
  }

  if (commits.length === 0) {
    return { ok: true, skipped: true };
  }

  const firstCommit = commits[0];

  // 1. Identify test files in firstCommit
  const firstCommitFilesRaw = execFileSync(
    "git",
    [
      "diff-tree",
      "--no-commit-id",
      "--name-only",
      "-r",
      "--diff-filter=AM",
      firstCommit,
    ],
    { cwd, encoding: "utf8" },
  );

  const firstCommitTestFiles = firstCommitFilesRaw
    .split("\n")
    .map(toPosixPath)
    .filter((f) => f.length > 0 && isTestFile(f));

  // Check 1: Deleted file check and removed test name check from firstCommit
  for (const testFile of firstCommitTestFiles) {
    let contentFirst = "";
    try {
      contentFirst = execFileSync(
        "git",
        ["show", `${firstCommit}:${testFile}`],
        { cwd, encoding: "utf8" },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to read content for ${testFile}: ${msg}`);
    }

    let contentHead = "";
    try {
      contentHead = execFileSync("git", ["show", `HEAD:${testFile}`], {
        cwd,
        encoding: "utf8",
      });
    } catch {
      return { ok: false, reason: "deleted_test_file", file: testFile };
    }

    const namesAtFirst = extractTestNamesFromSource(contentFirst);
    const namesAtHead = extractTestNamesFromSource(contentHead);
    const missing = namesAtFirst.filter((name) => !namesAtHead.includes(name));
    if (missing.length > 0) {
      return {
        ok: false,
        reason: "removed_test_name",
        file: testFile,
        missing,
      };
    }
  }

  // Check 2: Forbidden skip/todo/only across the branch (mergeBase..HEAD)
  const branchFilesRaw = execFileSync(
    "git",
    ["diff", "--name-only", "--diff-filter=AM", `${mergeBase}..HEAD`],
    { cwd, encoding: "utf8" },
  );

  const branchTestFiles = branchFilesRaw
    .split("\n")
    .map(toPosixPath)
    .filter((f) => f.length > 0 && isTestFile(f));

  for (const testFile of branchTestFiles) {
    if (
      testFile === "packages/plexus/test/helpers/platform.js" ||
      testFile.endsWith("/test/helpers/platform.js")
    ) {
      continue;
    }

    let contentHead = "";
    try {
      contentHead = execFileSync("git", ["show", `HEAD:${testFile}`], {
        cwd,
        encoding: "utf8",
      });
    } catch {
      continue;
    }

    const violations = findForbiddenModifiers(contentHead);
    if (violations.length > 0) {
      return {
        ok: false,
        reason: "forbidden_modifier",
        file: testFile,
        violations,
      };
    }
  }

  return { ok: true };
}

function runCli() {
  const args = process.argv.slice(2);
  const parsed = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--") && i + 1 < args.length) {
      parsed[args[i].slice(2)] = args[++i];
    }
  }

  checkTestsFrozen(parsed)
    .then((result) => {
      if (result.ok) {
        if (result.overridden) {
          console.log(
            "tests-frozen: passed (overridden by test-change-approved label)",
          );
        } else if (result.skipped) {
          console.log("tests-frozen: skipped (non-item branch or 0 commits)");
        } else {
          console.log("tests-frozen: passed (all test gates verified)");
        }
        process.exit(0);
      }
      console.error(`tests-frozen: FAILED - ${result.reason}`);
      if (result.file) console.error(`  File: ${result.file}`);
      if (result.missing) {
        console.error("  Missing test names:");
        for (const m of result.missing) console.error(`    - ${m}`);
      }
      if (result.violations) {
        console.error("  Forbidden modifiers detected:");
        for (const v of result.violations) console.error(`    - ${v.detail}`);
      }
      process.exit(1);
    })
    .catch((err) => {
      console.error("tests-frozen: unexpected error:", err);
      process.exit(1);
    });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runCli();
}
