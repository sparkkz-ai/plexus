import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import yaml from "yaml";
import { PACKAGE_DIR, packBoth, packedFiles, REPO_ROOT } from "./pack-smoke.js";

/** @param {string} file */
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const pkg = () => readJson(path.join(PACKAGE_DIR, "package.json"));
const PLUGINS = fs
  .readdirSync(path.join(PACKAGE_DIR, "plugins"), { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name);

test("plan:PK-5-1 package.json names the package, the command, Node and publishing", () => {
  const p = pkg();
  assert.equal(p.name, "@sparkkz-ai/plexus");
  assert.deepEqual(p.bin, { plexus: "./bin/plexus.js" });
  assert.deepEqual(p.engines, { node: ">=22.18" });
  assert.deepEqual(p.publishConfig, { access: "public", provenance: true });
  assert.equal(
    p.repository?.url,
    "git+https://github.com/sparkkz-ai/plexus.git",
  );
  assert.equal(p.repository?.directory, "packages/plexus");
  for (const dir of ["bin/", "src/", "content/", "migrations/", "plugins/"]) {
    assert.ok(p.files?.includes(dir), `files must include ${dir}`);
  }
  const sdk = readJson(
    path.join(REPO_ROOT, "packages", "plugin-sdk", "package.json"),
  );
  assert.equal(
    p.dependencies?.["plexus-plugin-sdk"],
    sdk.version,
    "the core and the first-party plugins import plexus-plugin-sdk",
  );
});

test("plan:PK-5-2 the tarball holds the command, the core, content, migrations and every first-party plugin, and no tests", () => {
  const files = packedFiles();
  const has = (/** @type {string} */ f) => files.includes(f);
  for (const f of [
    "package.json",
    "bin/plexus.js",
    "src/index.js",
    "src/front/cli/index.js",
    "src/core/registry/registry.json",
    "migrations/0001-initial.mjs",
    "content/plexus-extension.yaml",
  ]) {
    assert.ok(has(f), `tarball must hold ${f}`);
  }
  assert.ok(PLUGINS.length >= 6, "first-party plugins found");
  for (const plugin of PLUGINS) {
    for (const f of [
      "plexus-extension.yaml",
      "config.schema.json",
      "src/index.js",
    ]) {
      assert.ok(
        has(`plugins/${plugin}/${f}`),
        `tarball must hold plugins/${plugin}/${f}`,
      );
    }
  }
  assert.deepEqual(
    files.filter((f) => f.endsWith(".ts")),
    [],
    "Node does not run .ts files inside node_modules",
  );
  const tests = files.filter(
    (f) => f.startsWith("test/") || f.includes("/test/"),
  );
  assert.deepEqual(tests, [], "tarball must hold no tests");
});

test("plan:PK-5-3 CI package job installs the tarball on ubuntu and windows for pull requests and on all three for main", () => {
  const ci = yaml.parse(
    fs.readFileSync(
      path.join(REPO_ROOT, ".github", "workflows", "ci.yml"),
      "utf8",
    ),
  );
  const job = ci.jobs.package;
  assert.ok(job, "ci.jobs.package must exist");
  assert.equal(job["timeout-minutes"], 10);
  assert.equal(job.strategy?.["fail-fast"], false);
  const os = String(job.strategy?.matrix?.os);
  assert.match(os, /github\.event_name == 'pull_request'/);
  const lists = [...os.matchAll(/'(\[[^']*\])'/g)].map((m) => JSON.parse(m[1]));
  assert.deepEqual(lists, [
    ["ubuntu-latest", "windows-latest"],
    ["ubuntu-latest", "macos-latest", "windows-latest"],
  ]);
  const runs = (job.steps ?? []).map((/** @type {any} */ s) =>
    String(s.run ?? ""),
  );
  assert.ok(
    runs.some((r) => r.includes("npm ci")),
    "package job runs npm ci",
  );
  assert.ok(
    runs.some((r) => r.includes("node packages/plexus/test/ci/pack-smoke.js")),
    "package job runs the pack smoke script",
  );
});

// The registry install and the `plexus` shim are checked by the CI `package`
// job (pack-smoke.js). Here the packed files run with links to only the
// dependencies they declare, so nothing comes from the network.
test("plan:PK-5-4 the packed tarball runs plexus --version", {
  timeout: 120000,
}, async (t) => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "px-"));
  /** @type {string[]} */
  const links = [];
  t.after(() => {
    for (const link of links) {
      try {
        fs.unlinkSync(link);
      } catch {}
    }
    fs.rmSync(work, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  });
  const { main } = packBoth(work);
  // Relative names: GNU tar reads `C:` in a path as a remote host.
  execFileSync("tar", ["-xzf", path.basename(main)], {
    cwd: work,
    stdio: "ignore",
    windowsHide: true,
  });
  const packed = readJson(path.join(work, "package", "package.json"));
  // A dependency's own dependencies resolve from the repository, through the
  // link's real path.
  for (const name of Object.keys(packed.dependencies ?? {})) {
    const link = path.join(work, "node_modules", ...name.split("/"));
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(
      fs.realpathSync(path.join(REPO_ROOT, "node_modules", name)),
      link,
      "junction",
    );
    links.push(link);
  }
  const r = spawnSync(
    process.execPath,
    [path.join(work, "package", "bin", "plexus.js"), "--version"],
    { encoding: "utf8", timeout: 60000, windowsHide: true },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.match(
    r.stdout,
    new RegExp(`^plexus ${pkg().version.replace(/\./g, "\\.")} api \\d+`),
  );
});
