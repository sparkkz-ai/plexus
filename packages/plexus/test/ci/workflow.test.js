import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import yaml from "yaml";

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
    "check-spec",
    "unit",
    "spec-frozen",
    "tests-frozen",
    "contract-kit",
  ];
  for (const key of requiredJobKeys) {
    assert.ok(ci.jobs[key], `ci.jobs must define job '${key}'`);
  }

  // check-spec must have name "check:spec" for status check matching
  const checkSpecJob = ci.jobs["check-spec"];
  assert.equal(
    checkSpecJob.name,
    "check:spec",
    "check-spec job display name must be 'check:spec'",
  );
});

test("plan:SK-3-03 workflow unit job matrix: pull requests run Node 22.13.0 on Linux and Windows, main runs five legs (Linux and Windows on both Node versions, macOS on 22.13.0), fail-fast false", () => {
  const ci = loadCiWorkflow();
  const unit = ci.jobs.unit;
  assert.ok(unit, "unit job must exist");
  assert.ok(unit.strategy, "unit job must have strategy");
  assert.equal(
    unit.strategy["fail-fast"],
    false,
    "unit strategy fail-fast must be false",
  );

  const include = unit.strategy.matrix?.include;
  assert.equal(
    typeof include,
    "string",
    "matrix.include must be an expression",
  );
  const match = include.match(
    /^\$\{\{ fromJSON\(github\.event_name == 'pull_request' && '(.*)' \|\| '(.*)'\) \}\}$/,
  );
  assert.ok(
    match,
    "matrix.include must choose its legs by event with fromJSON",
  );
  const pull = JSON.parse(match[1]);
  const main = JSON.parse(match[2]);
  const keys = (legs) => legs.map((l) => `${l.os}|${l["node-version"]}`).sort();

  assert.deepEqual(keys(pull), [
    "ubuntu-latest|22.13.0",
    "windows-latest|22.13.0",
  ]);
  const expectedMain = [];
  for (const os of ["ubuntu-latest", "macos-latest", "windows-latest"]) {
    for (const node of ["22.13.0", "22.x"]) {
      // macOS runs only Node 22.13.0, to reduce demand on scarce runners.
      if (os === "macos-latest" && node === "22.x") continue;
      expectedMain.push(`${os}|${node}`);
    }
  }
  assert.deepEqual(keys(main), expectedMain.sort());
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

test("plan:SK-3-06 workflow spec-frozen and tests-frozen gate configurations", () => {
  const ci = loadCiWorkflow();

  const specFrozen = ci.jobs["spec-frozen"];
  assert.ok(specFrozen, "spec-frozen job must exist");
  assert.equal(
    specFrozen.if,
    "github.event_name == 'pull_request'",
    "spec-frozen job must run only on pull_request",
  );
  const sfSteps = specFrozen.steps || [];
  const sfCheckout = sfSteps.find((s) =>
    s.uses?.startsWith("actions/checkout"),
  );
  assert.ok(sfCheckout, "spec-frozen must use actions/checkout");
  assert.equal(
    sfCheckout.with?.["fetch-depth"],
    0,
    "spec-frozen checkout must specify fetch-depth: 0",
  );
  const sfRun = sfSteps.find((s) =>
    s.run?.includes("scripts/ci/spec-frozen.js"),
  );
  assert.ok(sfRun, "spec-frozen must execute scripts/ci/spec-frozen.js");
  assert.ok(
    sfRun.env?.GITHUB_HEAD_REF,
    "spec-frozen must pass GITHUB_HEAD_REF in env",
  );
  assert.ok(
    sfRun.env?.GITHUB_BASE_REF,
    "spec-frozen must pass GITHUB_BASE_REF in env",
  );

  const testsFrozen = ci.jobs["tests-frozen"];
  assert.ok(testsFrozen, "tests-frozen job must exist");
  assert.equal(
    testsFrozen.if,
    "github.event_name == 'pull_request'",
    "tests-frozen job must run only on pull_request",
  );
  const tfSteps = testsFrozen.steps || [];
  const tfCheckout = tfSteps.find((s) =>
    s.uses?.startsWith("actions/checkout"),
  );
  assert.ok(tfCheckout, "tests-frozen must use actions/checkout");
  assert.equal(
    tfCheckout.with?.["fetch-depth"],
    0,
    "tests-frozen checkout must specify fetch-depth: 0",
  );
  const tfRun = tfSteps.find((s) =>
    s.run?.includes("scripts/ci/tests-frozen.js"),
  );
  assert.ok(tfRun, "tests-frozen must execute scripts/ci/tests-frozen.js");
  assert.ok(
    tfRun.env?.GITHUB_HEAD_REF,
    "tests-frozen must pass GITHUB_HEAD_REF in env",
  );
  assert.ok(
    tfRun.env?.GITHUB_BASE_REF,
    "tests-frozen must pass GITHUB_BASE_REF in env",
  );
  assert.ok(
    tfRun.env?.GITHUB_PR_LABELS,
    "tests-frozen must pass GITHUB_PR_LABELS in env",
  );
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
      jobId === "unit" ? 15 : 10,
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
