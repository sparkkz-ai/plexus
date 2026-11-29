import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const DEFAULT_SOURCE = path.join(REPO_ROOT, "spec", "api", "registry.json");
const DEFAULT_TARGET = path.join(
  REPO_ROOT,
  "packages",
  "plexus",
  "src",
  "core",
  "registry",
  "registry.json",
);

/**
 * Sync registry from source to target.
 * @param {{ sourcePath?: string, targetPath?: string }} [options]
 * @returns {{ ok: boolean, sourcePath: string, targetPath: string }}
 */
export function syncRegistry(options = {}) {
  const sourcePath = path.resolve(options.sourcePath ?? DEFAULT_SOURCE);
  const targetPath = path.resolve(options.targetPath ?? DEFAULT_TARGET);

  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Source registry file does not exist: ${sourcePath}`);
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.copyFileSync(sourcePath, targetPath);

  return { ok: true, sourcePath, targetPath };
}

/**
 * Check that source and target registry files exist and match byte-for-byte.
 * @param {{ sourcePath?: string, targetPath?: string }} [options]
 * @returns {{ ok: boolean, message: string }}
 */
export function checkRegistry(options = {}) {
  const sourcePath = path.resolve(options.sourcePath ?? DEFAULT_SOURCE);
  const targetPath = path.resolve(options.targetPath ?? DEFAULT_TARGET);

  if (!fs.existsSync(sourcePath)) {
    return {
      ok: false,
      message: `Source registry does not exist: ${sourcePath}`,
    };
  }

  if (!fs.existsSync(targetPath)) {
    return {
      ok: false,
      message: `Target registry does not exist: ${targetPath}. Run "npm run sync:registry" to sync.`,
    };
  }

  const srcBytes = fs.readFileSync(sourcePath);
  const targetBytes = fs.readFileSync(targetPath);

  if (!srcBytes.equals(targetBytes)) {
    return {
      ok: false,
      message: `Registry copy (${targetPath}) does not match spec (${sourcePath}) byte-for-byte. Run "npm run sync:registry" to update.`,
    };
  }

  return {
    ok: true,
    message: `Registry copy matches spec/api/registry.json byte-for-byte.`,
  };
}

// CLI execution
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const args = process.argv.slice(2);
  const isCheck = args.includes("--check");

  let sourcePath = DEFAULT_SOURCE;
  let targetPath = DEFAULT_TARGET;

  const srcIndex = args.indexOf("--source");
  if (srcIndex !== -1 && args[srcIndex + 1]) {
    sourcePath = path.resolve(args[srcIndex + 1]);
  }

  const targetIndex = args.indexOf("--target");
  if (targetIndex !== -1 && args[targetIndex + 1]) {
    targetPath = path.resolve(args[targetIndex + 1]);
  }

  if (isCheck) {
    const result = checkRegistry({ sourcePath, targetPath });
    if (!result.ok) {
      console.error(`FAIL: ${result.message}`);
      process.exit(1);
    }
    console.log(`ok: ${result.message}`);
    process.exit(0);
  } else {
    try {
      const result = syncRegistry({ sourcePath, targetPath });
      console.log(`Synced ${result.sourcePath} -> ${result.targetPath}`);
      process.exit(0);
    } catch (err) {
      console.error(`FAIL: ${err.message}`);
      process.exit(1);
    }
  }
}
