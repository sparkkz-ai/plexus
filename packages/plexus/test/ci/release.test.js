import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import yaml from "yaml";
import { packedFiles, REPO_ROOT } from "./pack-smoke.js";

const WORKFLOW = path.join(REPO_ROOT, ".github", "workflows", "release.yml");
const SCRIPT = path.join(REPO_ROOT, "scripts", "check-release-version.mjs");
const PACKAGES = [
  ["plexus-plugin-sdk", "packages/plugin-sdk"],
  ["plexus-plugin-testkit", "packages/plugin-testkit"],
  ["@sparkkz-ai/plexus", "packages/plexus"],
];

function loadWorkflow() {
  assert.ok(
    fs.existsSync(WORKFLOW),
    ".github/workflows/release.yml must exist",
  );
  const text = fs.readFileSync(WORKFLOW, "utf8");
  return { text, doc: yaml.parse(text) };
}

function publishSteps(doc) {
  const steps = Object.values(doc.jobs).flatMap((j) => j.steps ?? []);
  return steps.filter((s) => /npm publish/.test(s.run ?? ""));
}

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), "utf8"));
}

test("plan:OS-5-1 triggers are v* tags and workflow_dispatch with dry_run defaulting to true", () => {
  const { doc } = loadWorkflow();
  assert.deepEqual(Object.keys(doc.on).sort(), ["push", "workflow_dispatch"]);
  assert.deepEqual(doc.on.push, { tags: ["v*"] });
  const input = doc.on.workflow_dispatch.inputs.dry_run;
  assert.equal(input.type, "boolean");
  assert.equal(input.default, true);
});

test("plan:OS-5-2 permissions: contents read by default, id-token and contents write only at the publishing job", () => {
  const { doc } = loadWorkflow();
  assert.deepEqual(doc.permissions, { contents: "read" });
  const jobs = Object.values(doc.jobs);
  const publishing = jobs.filter((j) => publishSteps({ jobs: { j } }).length);
  assert.equal(publishing.length, 1);
  assert.deepEqual(publishing[0].permissions, {
    "id-token": "write",
    contents: "write",
  });
  for (const j of jobs) {
    if (j === publishing[0]) continue;
    const p = j.permissions ?? {};
    assert.notEqual(p["id-token"], "write");
    assert.notEqual(p.contents, "write");
  }
});

test("plan:OS-5-3 no token or secret is named anywhere", () => {
  const { text } = loadWorkflow();
  assert.doesNotMatch(text, /secrets\./);
  assert.doesNotMatch(text, /NPM_TOKEN|NODE_AUTH_TOKEN|_authToken/);
  assert.doesNotMatch(text, /registry-url/);
});

test("plan:OS-5-4 packages publish in order SDK, test kit, main package", () => {
  const { doc } = loadWorkflow();
  const order = publishSteps(doc).map((s) =>
    PACKAGES.findIndex(([, dir]) => s.run.includes(dir)),
  );
  assert.deepEqual(order, [0, 1, 2]);
});

test("plan:OS-5-5 every publish step passes --access public and --provenance, and --dry-run only when dry", () => {
  const { doc, text } = loadWorkflow();
  const steps = publishSteps(doc);
  assert.equal(steps.length, 3);
  for (const s of steps) {
    assert.match(s.run, /--access public/);
    assert.match(s.run, /--provenance/);
  }
  assert.match(text, /dry_run/);
  assert.match(text, /--dry-run/);
  const dry = Object.values(doc.jobs)[0].env.DRY_RUN;
  assert.match(dry, /github\.ref_type != 'tag'/);
  assert.match(dry, /inputs\.dry_run/);
});

test("plan:OS-5-14 the publishing job installs nothing, uses no cache and keeps no checkout credentials", () => {
  const { doc, text } = loadWorkflow();
  const steps = Object.values(doc.jobs).flatMap((j) => j.steps);
  assert.ok(
    !steps.some((s) => /npm (ci|install\b(?!\s+-g))/.test(s.run ?? "")),
  );
  assert.doesNotMatch(text, /cache:/);
  const checkout = steps.find((s) => /actions\/checkout/.test(s.uses ?? ""));
  assert.equal(checkout.with["persist-credentials"], false);
});

test("the packages are staged as JavaScript before the first publish, and published from there", () => {
  const { doc } = loadWorkflow();
  const steps = Object.values(doc.jobs).flatMap((j) => j.steps);
  const stage = steps.findIndex((s) =>
    /stage-packages\.mjs \.tmp\/publish/.test(s.run ?? ""),
  );
  const first = steps.findIndex((s) => /npm publish/.test(s.run ?? ""));
  assert.ok(stage >= 0 && stage < first);
  for (const s of publishSteps(doc)) {
    assert.match(s.run, /npm publish \.\/\.tmp\/publish\/packages\//);
  }
});

test("plan:OS-5-6 version check runs before the first publish and the Release is created for tags only", () => {
  const { doc } = loadWorkflow();
  const steps = Object.values(doc.jobs).flatMap((j) => j.steps);
  const check = steps.findIndex((s) =>
    /check-release-version\.mjs/.test(s.run ?? ""),
  );
  const first = steps.findIndex((s) => /npm publish/.test(s.run ?? ""));
  assert.ok(check >= 0 && check < first);
  const release = steps.find((s) => /gh release create/.test(s.run ?? ""));
  assert.ok(release, "a gh release create step is required");
  assert.match(release.run, /--generate-notes/);
  assert.match(String(release.if), /github\.ref_type == 'tag'/);
  assert.match(String(release.if), /env\.DRY_RUN == ''/);
});

test("plan:OS-5-7 each publishable package has files, publishConfig and repository with directory", () => {
  for (const [name, dir] of PACKAGES) {
    const pkg = readJson(`${dir}/package.json`);
    assert.equal(pkg.name, name);
    assert.ok(Array.isArray(pkg.files) && pkg.files.length > 0, name);
    assert.deepEqual(pkg.publishConfig, { access: "public", provenance: true });
    assert.equal(pkg.repository.directory, dir);
    assert.match(pkg.repository.url, /sparkkz-ai\/plexus/);
  }
  assert.equal(readJson("packages/tray/package.json").private, true);
});

test("plan:OS-5-8 npm pack --dry-run includes sources and no tests for the SDK and the test kit", () => {
  for (const [, dir] of PACKAGES.slice(0, 2)) {
    const files = packedFiles(path.basename(dir));
    assert.ok(files.includes("package.json"));
    assert.ok(
      files.some((f) => f.startsWith("src/")),
      dir,
    );
    assert.ok(
      !files.some((f) => f.startsWith("test/") || /\.test\.js$/.test(f)),
      `${dir} must not ship tests`,
    );
  }
});

/** Writes a fake repository with the three publishable package.json files. */
function fixture(versions = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "plexus-os5-"));
  const v = {
    sdk: "1.2.3",
    kit: "1.2.3",
    main: "1.2.3",
    dep: "1.2.3",
    ...versions,
  };
  const write = (dir, pkg) => {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(root, dir, "package.json"), JSON.stringify(pkg));
  };
  write("packages/plugin-sdk", { name: "plexus-plugin-sdk", version: v.sdk });
  write("packages/plugin-testkit", {
    name: "plexus-plugin-testkit",
    version: v.kit,
  });
  write("packages/plexus", {
    name: "@sparkkz-ai/plexus",
    version: v.main,
    dependencies: { "plexus-plugin-sdk": v.dep },
  });
  return root;
}

function run(root, ...args) {
  return spawnSync(process.execPath, [SCRIPT, ...args, "--root", root], {
    encoding: "utf8",
    timeout: 30000,
    windowsHide: true,
  });
}

test("plan:OS-5-9 check-release-version passes when the tag and every version agree", () => {
  const root = fixture();
  try {
    assert.equal(run(root, "v1.2.3").status, 0);
    assert.equal(run(root).status, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("plan:OS-5-10 check-release-version fails when the tag differs from a package version", () => {
  const root = fixture({ kit: "1.2.4" });
  const other = fixture({ sdk: "9.9.9" });
  try {
    const r = run(root, "v1.2.3");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /plexus-plugin-testkit/);
    assert.notEqual(run(other, "v1.2.3").status, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
});

test("plan:OS-5-11 check-release-version fails when the main package depends on another SDK version", () => {
  const root = fixture({ dep: "1.2.0" });
  try {
    const r = run(root, "v1.2.3");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /plexus-plugin-sdk/);
    assert.notEqual(run(root).status, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("plan:OS-5-12 the real repository passes check-release-version", async () => {
  const mod = await import(pathToFileURL(SCRIPT).href);
  assert.deepEqual(mod.checkReleaseVersion(REPO_ROOT, "v0.1.0"), []);
  execFileSync(process.execPath, [SCRIPT], {
    cwd: REPO_ROOT,
    windowsHide: true,
  });
});

test("plan:OS-5-13 release docs and changelog exist with the required sections", () => {
  const docs = fs.readFileSync(
    path.join(REPO_ROOT, "docs", "release.md"),
    "utf8",
  );
  assert.match(docs, /trusted publisher/i);
  assert.match(docs, /release\.yml/);
  const log = fs.readFileSync(path.join(REPO_ROOT, "CHANGELOG.md"), "utf8");
  assert.match(log, /## \[?Unreleased/);
  assert.match(log, /## \[?0\.1\.0/);
});
