// Runs one share of `npm test` for a CI job that splits it over machines:
// SHARD=2/4 runs the second quarter of the test files. It is the `test` script
// of package.json with one option more, so both always run the same files.
// `npm test -- --test-shard=2/4` would not do: Node ignores an option that
// comes after the file pattern, and runs everything.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * @param {string} script The `test` script of package.json.
 * @param {string} shard
 * @returns {string[]} The arguments for node.
 */
export function shardArgs(script, shard) {
  const [index, total] = /^(\d+)\/(\d+)$/.exec(shard)?.slice(1).map(Number) ?? [
    0, 0,
  ];
  if (index < 1 || index > total) throw new Error(`SHARD is "${shard}"`);
  const [node, ...args] = [...script.matchAll(/"([^"]*)"|(\S+)/g)].map(
    (m) => m[1] ?? m[2],
  );
  if (node !== "node" || args[0] !== "--test") {
    throw new Error(`The test script is not "node --test": ${script}`);
  }
  return [args[0], `--test-shard=${shard}`, ...args.slice(1)];
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const root = new URL("../", import.meta.url);
  const pkg = JSON.parse(
    fs.readFileSync(new URL("package.json", root), "utf8"),
  );
  const args = shardArgs(pkg.scripts.test, process.env.SHARD ?? "");
  const res = spawnSync(process.execPath, args, {
    cwd: root,
    stdio: "inherit",
  });
  process.exitCode = res.status ?? 1;
}
