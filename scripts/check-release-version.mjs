// Release version check. Every publishable package must have the same version,
// that version must match the tag when one is given, and the main package must
// depend on exactly the SDK's own version.
// Usage: node scripts/check-release-version.mjs [<tag, e.g. v0.1.0>] [--root <repo>]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SDK = "plexus-plugin-sdk";
const PACKAGES = [
  ["packages/plugin-sdk", SDK],
  ["packages/plugin-testkit", "plexus-plugin-testkit"],
  ["packages/plexus", "@sparkkz-ai/plexus"],
];

/**
 * @param {string} root repository root
 * @param {string} [tag] release tag such as `v0.1.0`
 * @returns {string[]} problems, empty when the release is consistent
 */
export function checkReleaseVersion(root, tag) {
  const problems = [];
  const pkgs = PACKAGES.map(([dir, name]) => {
    const file = path.join(root, dir, "package.json");
    return { name, pkg: JSON.parse(fs.readFileSync(file, "utf8")) };
  });
  const sdk = pkgs[0].pkg;
  const expected = tag === undefined ? sdk.version : tag.replace(/^v/, "");
  for (const { name, pkg } of pkgs) {
    if (pkg.version !== expected) {
      problems.push(
        `${name} is at version ${pkg.version}, expected ${expected}`,
      );
    }
  }
  const dep = pkgs[2].pkg.dependencies?.[SDK];
  if (dep !== sdk.version) {
    problems.push(
      `@sparkkz-ai/plexus depends on ${SDK} ${dep}, but ${SDK} is at ${sdk.version}`,
    );
  }
  return problems;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2);
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const rootAt = args.indexOf("--root");
  if (rootAt >= 0) root = path.resolve(args.splice(rootAt, 2)[1]);
  const problems = checkReleaseVersion(root, args[0] || undefined);
  for (const p of problems) process.stderr.write(`${p}\n`);
  process.exit(problems.length ? 1 : 0);
}
