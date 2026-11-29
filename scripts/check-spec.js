import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkRegistry } from "./sync-registry.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const DEFAULT_CHECK_ALL = path.join(
  REPO_ROOT,
  "spec",
  "tools",
  "check-all.mjs",
);
const DEFAULT_DESIGN = path.join(REPO_ROOT, "docs", "design.html");
const DEFAULT_SOURCE_REGISTRY = path.join(
  REPO_ROOT,
  "spec",
  "api",
  "registry.json",
);
const DEFAULT_TARGET_REGISTRY = path.join(
  REPO_ROOT,
  "packages",
  "plexus",
  "src",
  "core",
  "registry",
  "registry.json",
);

/**
 * Run spec checks, git status check on spec/, and registry copy check.
 * @param {object} [options]
 * @param {string} [options.repoRoot]
 * @param {string} [options.checkAllPath]
 * @param {string} [options.designPath]
 * @param {string} [options.sourceRegistry]
 * @param {string} [options.targetRegistry]
 * @param {boolean} [options.runCheckAll]
 * @param {boolean} [options.verifyGitStatus]
 * @param {() => { stdout?: string, status?: number | null, error?: Error }} [options.gitStatusRunner]
 * @param {() => { stdout?: string, status?: number | null, error?: Error }} [options.checkAllRunner]
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function checkSpec(options = {}) {
  const repoRoot = path.resolve(options.repoRoot ?? REPO_ROOT);
  const checkAllPath = path.resolve(options.checkAllPath ?? DEFAULT_CHECK_ALL);
  const designPath = path.resolve(options.designPath ?? DEFAULT_DESIGN);
  const sourceRegistry = path.resolve(
    options.sourceRegistry ?? DEFAULT_SOURCE_REGISTRY,
  );
  const targetRegistry = path.resolve(
    options.targetRegistry ?? DEFAULT_TARGET_REGISTRY,
  );
  const shouldRunCheckAll = options.runCheckAll ?? true;
  const shouldVerifyGitStatus = options.verifyGitStatus ?? true;

  const errors = [];

  // 1. Registry copy check (PD2)
  const regCheck = checkRegistry({
    sourcePath: sourceRegistry,
    targetPath: targetRegistry,
  });
  if (!regCheck.ok) {
    errors.push(`Registry copy check failed: ${regCheck.message}`);
  }

  // 2. Run spec/tools/check-all.mjs with docs/design.html (must run before git status check)
  if (shouldRunCheckAll) {
    let checkAllResult;
    if (options.checkAllRunner) {
      checkAllResult = options.checkAllRunner();
    } else {
      console.log(`Running spec checks: ${checkAllPath} ${designPath}`);
      checkAllResult = spawnSync(process.execPath, [checkAllPath, designPath], {
        cwd: repoRoot,
        stdio: "inherit",
      });
    }

    if (checkAllResult.error || (checkAllResult.status ?? 0) !== 0) {
      errors.push(
        `spec/tools/check-all.mjs exited with non-zero status (${checkAllResult.status ?? checkAllResult.error?.message})`,
      );
    }
  }

  // 3. Git status check on spec/ (must remain clean / read-only after all checks run)
  if (shouldVerifyGitStatus) {
    const gitStatusResult = options.gitStatusRunner
      ? options.gitStatusRunner()
      : spawnSync("git", ["status", "--porcelain", "--", "spec/"], {
          cwd: repoRoot,
          encoding: "utf8",
        });

    if (gitStatusResult.error || (gitStatusResult.status ?? 0) !== 0) {
      errors.push(
        `Failed to check git status for spec/: ${gitStatusResult.error?.message ?? `exit code ${gitStatusResult.status}`}`,
      );
    } else if (
      gitStatusResult.stdout &&
      gitStatusResult.stdout.trim().length > 0
    ) {
      errors.push(
        `spec/ has uncommitted or untracked changes:\n${gitStatusResult.stdout.trim()}`,
      );
    }
  }

  return {
    ok: errors.length === 0,
    errors,
  };
}

// CLI execution
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const result = checkSpec();
  if (!result.ok) {
    console.error("\ncheck:spec FAILED:");
    for (const err of result.errors) {
      console.error(`- ${err}`);
    }
    process.exit(1);
  }
  console.log(
    "\ncheck:spec PASSED: All spec checks and registry sync checks passed.",
  );
  process.exit(0);
}
