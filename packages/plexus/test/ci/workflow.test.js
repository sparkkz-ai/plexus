import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import yaml from "yaml";
import { shardArgs } from "../../../../scripts/test-shard.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const WORKFLOW_PATH = path.join(REPO_ROOT, ".github", "workflows", "ci.yml");

function loadCiWorkflow() {
  assert.ok(
    fs.existsSync(WORKFLOW_PATH),
    `.github/workflows/ci.yml must exist at ${WORKFLOW_PATH}`,
  );
  const content = fs.readFileSync(WORKFLOW_PATH, "utf8");
  return yaml.parse(content);
}

test("plan:SK-3-01 workflow triggers on push to main and pull_request with required types", () => {
  const ci = loadCiWorkflow();
  assert.ok(ci.on, "workflow must define 'on'");

  // push to main
  assert.ok(ci.on.push, "workflow must trigger on push");
  const pushBranches = ci.on.push.branches;
  assert.ok(
    Array.isArray(pushBranches) && pushBranches.includes("main"),
    "push trigger must target main branch",
  );

  // pull_request types
  assert.ok(ci.on.pull_request, "workflow must trigger on pull_request");
  const prTypes = ci.on.pull_request.types;
  assert.ok(Array.isArray(prTypes), "pull_request.types must be an array");
  const requiredTypes = [
    "opened",
    "synchronize",
    "reopened",
    "labeled",
    "unlabeled",
  ];
  for (const t of requiredTypes) {
    assert.ok(
      prTypes.includes(t),
      `pull_request.types must include '${t}', found: ${JSON.stringify(prTypes)}`,
    );
  }
});

test("plan:SK-3-02 workflow defines all required jobs", () => {
  const ci = loadCiWorkflow();
  assert.ok(ci.jobs, "workflow must define jobs");

  const requiredJobKeys = [
    "lint",
    "typecheck",
    "check-docs",
    "unit",
    "contract-kit",
  ];
  for (const key of requiredJobKeys) {
    assert.ok(ci.jobs[key], `ci.jobs must define job '${key}'`);
  }
});

/** @param {string} text A `fromJSON(<pull request> || <main>)` expression. */
function byEvent(text) {
  const match = text.match(
    /^\$\{\{ fromJSON\(github\.event_name == 'pull_request' && '(.*)' \|\| '(.*)'\) \}\}$/,
  );
  assert.ok(match, `must choose its legs by event with fromJSON: ${text}`);
  return { pull: JSON.parse(match[1]), main: JSON.parse(match[2]) };
}

test("plan:SK-3-03 pull requests run the tests on Node 22.18.0 on Linux and Windows; main also on 22.x, and on macOS with 22.18.0", () => {
  const { unit, windows } = loadCiWorkflow().jobs;
  assert.equal(unit.strategy["fail-fast"], false);
  assert.equal(windows.strategy["fail-fast"], false);
  const legs = byEvent(unit.strategy.matrix.include);
  const keys = (/** @type {any[]} */ list) =>
    list.map((l) => `${l.os}|${l["node-version"]}`).sort();
  assert.deepEqual(keys(legs.pull), ["ubuntu-latest|22.18.0"]);
  assert.deepEqual(keys(legs.main), [
    "macos-latest|22.18.0",
    "ubuntu-latest|22.18.0",
    "ubuntu-latest|22.x",
  ]);
  assert.equal(windows["runs-on"], "windows-latest");
  assert.deepEqual(byEvent(windows.strategy.matrix["node-version"]), {
    pull: ["22.18.0"],
    main: ["22.18.0", "22.x"],
  });
});

test("the Windows machines share every test file, and one required check holds their result", () => {
  const { gate, windows, "windows-result": result } = loadCiWorkflow().jobs;
  const { shard } = windows.strategy.matrix;
  assert.deepEqual(
    shard,
    shard.map((_, /** @type {number} */ i) => `${i + 1}/${shard.length}`),
  );
  const step = windows.steps.at(-1);
  assert.equal(step.run, "node scripts/test-shard.mjs");
  assert.equal(step.env.SHARD, "${{ matrix.shard }}");
  assert.equal(windows.if, "needs.gate.outputs.run == 'true'");
  assert.ok(gate.outputs.run);
  // The ruleset of main requires this name.
  assert.equal(result.name, "unit (windows-latest, Node 22.18.0)");
  assert.equal(result.if, "always()");
  assert.deepEqual(result.needs, ["gate", "windows"]);
});

test("a shard runs the test script's own arguments, with the shard before the file pattern", () => {
  const { test: script } = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
  ).scripts;
  const args = shardArgs(script, "2/4");
  assert.deepEqual(args.slice(0, 2), ["--test", "--test-shard=2/4"]);
  assert.equal(
    ["node", ...args.filter((a) => a !== "--test-shard=2/4")].join(" "),
    script.replaceAll('"', ""),
  );
  for (const bad of ["", "0/4", "5/4", "2"]) {
    assert.throws(() => shardArgs(script, bad), /SHARD/);
  }
});

test("plan:SK-3-04 workflow uses setup-node with npm cache in jobs", () => {
  const ci = loadCiWorkflow();
  for (const [jobId, job] of Object.entries(ci.jobs)) {
    const steps = job.steps || [];
    for (const step of steps) {
      if (
        step.uses &&
        typeof step.uses === "string" &&
        step.uses.startsWith("actions/setup-node")
      ) {
        assert.equal(
          step.with?.cache,
          "npm",
          `Job '${jobId}' step '${step.name || step.uses}' must use cache: 'npm'`,
        );
      }
    }
  }
});

test("plan:SK-3-05 workflow contains no expression interpolation in run blocks", () => {
  const ci = loadCiWorkflow();
  for (const [jobId, job] of Object.entries(ci.jobs)) {
    const steps = job.steps || [];
    for (const step of steps) {
      if (step.run && typeof step.run === "string") {
        assert.ok(
          !/\$\{\{/.test(step.run),
          `Job '${jobId}' run block must not use \${{ ... }} interpolation: ${step.run}`,
        );
      }
    }
  }
});

test("plan:SK-3-07 workflow contract-kit job runs npm run test:contract", () => {
  const ci = loadCiWorkflow();
  const contractKit = ci.jobs["contract-kit"];
  assert.ok(contractKit, "contract-kit job must exist");
  const steps = contractKit.steps || [];
  const runStep = steps.find((s) => s.run?.includes("npm run test:contract"));
  assert.ok(runStep, "contract-kit must run 'npm run test:contract'");
});

test("plan:SK-3-08 every CI job has timeout-minutes and the test script has a per-test timeout", () => {
  const ci = loadCiWorkflow();
  for (const [jobId, job] of Object.entries(ci.jobs)) {
    const limit = job["timeout-minutes"];
    assert.ok(
      Number.isInteger(limit) && limit > 0,
      `Job '${jobId}' must set a positive integer timeout-minutes`,
    );
    assert.equal(
      limit,
      ["unit", "windows"].includes(jobId) ? 30 : 10,
      `Job '${jobId}' timeout-minutes`,
    );
  }

  const pkg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
  );
  assert.match(
    pkg.scripts.test,
    /--test-timeout=\d+/,
    "root package.json test script must pass --test-timeout",
  );
});
