import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * Resolves the base reference to diff against.
 *
 * @param {string} cwd
 * @param {string | undefined} customBase
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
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

/**
 * Resolves the branch name.
 *
 * @param {string} cwd
 * @param {string | undefined} customBranch
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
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
 * Checks whether an item/ branch modifies any file under spec/.
 * Non-item branches skip this check.
 *
 * @param {{ cwd?: string, branch?: string, base?: string, env?: Record<string, string | undefined> }} [options={}]
 * @returns {Promise<{ ok: boolean, files?: string[], skipped?: boolean }>}
 */
export async function checkSpecFrozen(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const env = { ...process.env, ...options.env };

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

  let commitCount = 0;
  try {
    const revList = execFileSync(
      "git",
      ["rev-list", `${mergeBase}..HEAD`, "--count"],
      { cwd, encoding: "utf8" },
    ).trim();
    commitCount = Number.parseInt(revList, 10) || 0;
  } catch {
    commitCount = 0;
  }

  if (commitCount === 0) {
    return { ok: true, skipped: true };
  }

  let diffOutput;
  try {
    diffOutput = execFileSync(
      "git",
      ["diff", "--name-only", `${mergeBase}..HEAD`, "--", "spec/"],
      { cwd, encoding: "utf8" },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to run git diff against merge-base: ${message}`);
  }

  const files = diffOutput
    .split("\n")
    .map((line) => line.trim().replace(/\\/g, "/"))
    .filter((line) => line.length > 0);

  if (files.length > 0) {
    return { ok: false, files };
  }

  return { ok: true, files: [] };
}

function runCli() {
  const args = process.argv.slice(2);
  const parsed = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--") && i + 1 < args.length) {
      parsed[args[i].slice(2)] = args[++i];
    }
  }

  checkSpecFrozen(parsed)
    .then((result) => {
      if (result.ok) {
        console.log(
          result.skipped
            ? "spec-frozen: skipped (non-item branch or 0 commits)"
            : "spec-frozen: passed (no spec/ modifications)",
        );
        process.exit(0);
      }
      console.error(
        "spec-frozen: FAILED - spec/ files cannot be modified on item/* branches:",
      );
      for (const file of result.files ?? []) {
        console.error(`  - ${file}`);
      }
      process.exit(1);
    })
    .catch((err) => {
      console.error("spec-frozen: unexpected error:", err);
      process.exit(1);
    });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runCli();
}
