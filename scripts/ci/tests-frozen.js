import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractTestNamesFromSource, tokenizeJs } from "../check-coverage.js";

/**
 * Runs git with an argument array and returns stdout; stderr is captured, not printed.
 *
 * @param {string} cwd
 * @param {string[]} args
 * @returns {string}
 */
function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * @param {unknown} err
 * @returns {string}
 */
function errorDetail(err) {
  if (err && typeof err === "object" && "stderr" in err && err.stderr) {
    return String(err.stderr).trim();
  }
  return err instanceof Error ? err.message : String(err);
}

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

const MODIFIERS = new Set(["skip", "todo", "only"]);
const PLATFORM_CALLERS = new Set(["onlyOn", "skipOn"]);

/**
 * Identifies a test-declaring call at token index `i`.
 * Matches `test`, `<ident>.test`, `it`, `describe`, `onlyOn` and `skipOn`.
 *
 * @param {Array<{ type: string, value: string }>} tokens
 * @param {number} i
 * @returns {string | null} caller name for messages, or null
 */
function testCallerAt(tokens, i) {
  const token = tokens[i];
  if (token?.type !== "ident") return null;
  const prev = tokens[i - 1];
  if (token.value === "test") {
    if (prev?.value === "." && tokens[i - 2]?.type === "ident") {
      return `${tokens[i - 2].value}.test`;
    }
    return prev?.value === "." ? null : "test";
  }
  if (
    token.value === "it" ||
    token.value === "describe" ||
    PLATFORM_CALLERS.has(token.value)
  ) {
    return prev?.value === "." ? null : token.value;
  }
  return null;
}

/**
 * Scans an object literal starting at `tokens[start]` (`{`) and reports
 * top-level property keys named skip, todo or only, unless the value is the
 * literal `false`. Values are never inspected for the names.
 *
 * @param {Array<{ type: string, value: string }>} tokens
 * @param {number} start
 * @param {string} caller
 * @param {Array<{ type: string, detail: string }>} violations
 */
function scanOptionsObject(tokens, start, caller, violations) {
  let depth = 0;
  for (let j = start; j < tokens.length; j++) {
    const t = tokens[j];
    if (t.value === "{" || t.value === "[" || t.value === "(") {
      depth++;
      continue;
    }
    if (t.value === "}" || t.value === "]" || t.value === ")") {
      depth--;
      if (depth === 0) return;
      continue;
    }
    if (depth !== 1) continue;
    const prev = tokens[j - 1];
    const isKeyPosition = j - 1 === start || prev?.value === ",";
    if (
      !isKeyPosition ||
      (t.type !== "ident" && t.type !== "string") ||
      !MODIFIERS.has(t.value)
    ) {
      continue;
    }
    const next = tokens[j + 1]?.value;
    if (next === ":") {
      const value = tokens[j + 2];
      const after = tokens[j + 3]?.value;
      if (
        value?.type === "ident" &&
        value.value === "false" &&
        (after === "," || after === "}")
      ) {
        continue;
      }
    } else if (next !== "," && next !== "}" && next !== "(") {
      continue;
    }
    violations.push({
      type: "option_property",
      detail: `${caller}(..., { ${t.value} })`,
    });
  }
}

/**
 * Scans JavaScript source code for forbidden modifiers:
 * - `.skip`, `.todo` or `.only` called on test, <ident>.test, it, describe,
 *   onlyOn or skipOn
 * - an options object argument of those calls with a skip, todo or only
 *   property, unless its value is the literal `false`
 *
 * @param {string} source
 * @returns {Array<{ type: string, detail: string }>}
 */
export function findForbiddenModifiers(source) {
  const tokens = tokenizeJs(source);
  /** @type {Array<{ type: string, detail: string }>} */
  const violations = [];

  for (let i = 0; i < tokens.length; i++) {
    const caller = testCallerAt(tokens, i);
    if (!caller) continue;

    let cur = i + 1;
    if (tokens[cur]?.value === "." && tokens[cur + 1]?.type === "ident") {
      const modifier = tokens[cur + 1].value;
      if (MODIFIERS.has(modifier) && tokens[cur + 2]?.value === "(") {
        violations.push({
          type: "modifier_call",
          detail: `${caller}.${modifier}(...)`,
        });
      }
      cur += 2;
    }
    if (tokens[cur]?.value !== "(") continue;

    // Walk the call's arguments; an options object is a `{` that starts an
    // argument at the call's top level (directly after `(` or `,`).
    let depth = 0;
    for (; cur < tokens.length; cur++) {
      const t = tokens[cur];
      if (t.value === "(" || t.value === "[" || t.value === "{") {
        const prev = tokens[cur - 1]?.value;
        if (t.value === "{" && depth === 1 && (prev === "(" || prev === ",")) {
          scanOptionsObject(tokens, cur, caller, violations);
        }
        depth++;
      } else if (t.value === ")" || t.value === "]" || t.value === "}") {
        depth--;
        if (depth === 0) break;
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
 *   detail?: string,
 *   violations?: Array<{ type: string, detail: string }>,
 *   overridden?: boolean,
 *   skipped?: boolean
 * }>}
 */
export async function checkTestsFrozen(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;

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
  let commits;
  try {
    mergeBase = git(cwd, ["merge-base", baseRef, "HEAD"]).trim();
    commits = git(cwd, ["rev-list", "--reverse", `${mergeBase}..HEAD`])
      .split("\n")
      .map((c) => c.trim())
      .filter((c) => c.length > 0);
  } catch (err) {
    return {
      ok: false,
      reason: "git_error",
      detail: `cannot compare HEAD with base ${baseRef}: ${errorDetail(err)}`,
    };
  }

  if (commits.length === 0) {
    return { ok: true, skipped: true };
  }

  const firstCommit = commits[0];

  // 1. Identify test files in firstCommit
  const firstCommitFilesRaw = git(cwd, [
    "diff-tree",
    "--no-commit-id",
    "--name-only",
    "--no-renames",
    "-r",
    "--diff-filter=AM",
    firstCommit,
  ]);

  const firstCommitTestFiles = firstCommitFilesRaw
    .split("\n")
    .map(toPosixPath)
    .filter((f) => f.length > 0 && isTestFile(f));

  // Check 1: Deleted file check and removed test name check from firstCommit
  for (const testFile of firstCommitTestFiles) {
    let contentFirst = "";
    try {
      contentFirst = git(cwd, ["show", `${firstCommit}:${testFile}`]);
    } catch (err) {
      throw new Error(
        `Failed to read content for ${testFile}: ${errorDetail(err)}`,
      );
    }

    let contentHead = "";
    try {
      contentHead = git(cwd, ["show", `HEAD:${testFile}`]);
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
  // --no-renames reports a renamed file as added, so its content is scanned.
  const branchFilesRaw = git(cwd, [
    "diff",
    "--name-only",
    "--no-renames",
    "--diff-filter=AM",
    `${mergeBase}..HEAD`,
  ]);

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
      contentHead = git(cwd, ["show", `HEAD:${testFile}`]);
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
      if (result.detail) console.error(`  ${result.detail}`);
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

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  runCli();
}
