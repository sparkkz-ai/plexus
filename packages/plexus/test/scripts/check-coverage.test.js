import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  checkCoverage,
  extractScenarios,
  isScenarioMatch,
  scanTestFiles,
} from "../../../../scripts/check-coverage.js";

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "px-sk2-cov-"));
}

function cleanTempDir(dir) {
  try {
    fs.rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  } catch {
    // best-effort cleanup on Windows
  }
}

test("plan:PD3 check-coverage extracts all behaviour scenario ids", () => {
  const specDir = path.resolve("spec");
  const scenarios = extractScenarios(specDir);
  assert.ok(scenarios.behaviour.length > 0);
  assert.equal(new Set(scenarios.behaviour).size, scenarios.behaviour.length);
  for (const id of scenarios.behaviour) {
    assert.match(id, /^[A-Z]+-\d\d$/);
  }
});

test("plan:PD3 check-coverage extracts all api scenario ids", () => {
  const specDir = path.resolve("spec");
  const scenarios = extractScenarios(specDir);
  assert.ok(scenarios.api.length > 0);
  assert.ok(scenarios.api.includes("R1"));
  assert.ok(scenarios.api.includes("C5"));
  assert.ok(scenarios.api.includes("V1"));
  assert.ok(scenarios.api.includes("CP1"));
  assert.ok(scenarios.api.includes("E4"));
});

test("plan:PD3 check-coverage extracts all kit scenario ids", () => {
  const specDir = path.resolve("spec");
  const scenarios = extractScenarios(specDir);
  assert.ok(scenarios.kit.length > 0);
  assert.equal(new Set(scenarios.kit).size, scenarios.kit.length);
  // At least P1..P11, M1..M12, H1..H11, R1..R8, I1..I11, S1..S8, L-1..L-5
  assert.ok(scenarios.kit.includes("P1"));
  assert.ok(scenarios.kit.includes("P11"));
  assert.ok(scenarios.kit.includes("M1"));
  assert.ok(scenarios.kit.includes("M12"));
  assert.ok(scenarios.kit.includes("H1"));
  assert.ok(scenarios.kit.includes("H11"));
  assert.ok(scenarios.kit.includes("R1"));
  assert.ok(scenarios.kit.includes("R8"));
  assert.ok(scenarios.kit.includes("I1"));
  assert.ok(scenarios.kit.includes("I11"));
  assert.ok(scenarios.kit.includes("S1"));
  assert.ok(scenarios.kit.includes("S8"));
  assert.ok(scenarios.kit.includes("L-1"));
  assert.ok(scenarios.kit.includes("L-5"));
});

test("plan:PD3 check-coverage extracts all ux scenario ids", () => {
  const specDir = path.resolve("spec");
  const scenarios = extractScenarios(specDir);
  assert.ok(scenarios.ux.length > 0);
  for (const id of scenarios.ux) {
    assert.match(id, /^UX-[A-Za-z0-9-]+$/);
  }
});

test("plan:PD3 check-coverage exact boundary matching api:C1 vs api:C11", () => {
  // isScenarioMatch(testName, 'api', 'C1')
  assert.equal(isScenarioMatch("api:C1", "api", "C1"), true);
  assert.equal(isScenarioMatch("api:C1 - verify forbidden", "api", "C1"), true);
  assert.equal(isScenarioMatch("api:C1: verify forbidden", "api", "C1"), true);
  assert.equal(isScenarioMatch("api:C1, forbidden", "api", "C1"), true);
  assert.equal(isScenarioMatch("api:C1 (agent check)", "api", "C1"), true);

  // Must not match api:C11 or api:C1a
  assert.equal(isScenarioMatch("api:C11", "api", "C1"), false);
  assert.equal(isScenarioMatch("api:C11 - mail send", "api", "C1"), false);
  assert.equal(isScenarioMatch("api:C1a", "api", "C1"), false);
  assert.equal(isScenarioMatch("api:C1_test", "api", "C1"), false);

  // Cross-prefix should not match
  assert.equal(isScenarioMatch("kit:C1", "api", "C1"), false);
  assert.equal(isScenarioMatch("api:P1", "kit", "P1"), false);
});

test("plan:PD3 check-coverage identifies covered vs missing scenarios", () => {
  const tmp = createTempDir();
  try {
    const testFile = path.join(tmp, "sample.test.js");
    fs.writeFileSync(
      testFile,
      `
      test('behaviour:JOB-01 initial job start', () => {});
      test('api:C1 agent access forbidden', () => {});
      test('kit:P1 protocol describe', () => {});
      test('ux:UX-board-01 columns rendered', () => {});
      `,
      "utf8",
    );

    const testNames = scanTestFiles([tmp]);
    assert.ok(testNames.includes("behaviour:JOB-01 initial job start"));
    assert.ok(testNames.includes("api:C1 agent access forbidden"));

    const coverage = checkCoverage({
      specDir: path.resolve("spec"),
      testRoots: [tmp],
    });

    assert.equal(coverage.covered.has("behaviour:JOB-01"), true);
    assert.equal(coverage.covered.has("api:C1"), true);
    assert.equal(coverage.covered.has("kit:P1"), true);
    assert.equal(coverage.covered.has("ux:UX-board-01"), true);

    // Other scenarios must be in missing
    assert.equal(coverage.missing.has("api:C2"), true);
    assert.equal(coverage.missing.has("api:C11"), true);
    const scenarios = extractScenarios(path.resolve("spec"));
    assert.equal(
      coverage.total,
      scenarios.behaviour.length +
        scenarios.api.length +
        scenarios.kit.length +
        scenarios.ux.length,
    );
  } finally {
    cleanTempDir(tmp);
  }
});

test("plan:PD3 check-coverage reporting mode exits 0 by default when scenarios missing", () => {
  const tmp = createTempDir();
  try {
    const coverage = checkCoverage({
      specDir: path.resolve("spec"),
      testRoots: [tmp],
      strict: false,
    });
    assert.equal(coverage.exitCode, 0);
    assert.ok(coverage.missing.size > 0);
  } finally {
    cleanTempDir(tmp);
  }
});

test("plan:PD3 check-coverage strict mode exits 1 when scenarios missing", () => {
  const tmp = createTempDir();
  try {
    const coverage = checkCoverage({
      specDir: path.resolve("spec"),
      testRoots: [tmp],
      strict: true,
    });
    assert.equal(coverage.exitCode, 1);
    assert.ok(coverage.missing.size > 0);
  } finally {
    cleanTempDir(tmp);
  }
});

test("plan:PD3 check-coverage lexical scanner rejects comments, fixtures, plain strings and skipped tests", () => {
  const tmp = createTempDir();
  try {
    const testFile = path.join(tmp, "lexical-sample.test.js");
    fs.writeFileSync(
      testFile,
      `
      // Plain string literals that must NOT count as covered:
      const id1 = "api:C11";
      const id2 = "kit:P1";

      // Template-literal test fixtures that must NOT count as covered:
      const fixture = \`
        test('behaviour:JOB-04 fixture', () => {});
        it('behaviour:JOB-05 fixture', () => {});
      \`;

      // Single-line and multi-line comments that must NOT count as covered:
      // test('api:C1 commented line', () => {});
      /*
        test('api:C2 commented block', () => {});
        it('api:C3 commented block', () => {});
      */

      // Skipped and todo modifier tests that must NOT count as covered:
      test.skip('api:C4 skipped', () => {});
      test.todo('api:C5 todo');
      it.skip('api:C6 it-skipped', () => {});
      it.todo('api:C7 it-todo');
      t.test.skip('api:C8 t-skipped', () => {});
      t.test.todo('api:C9 t-todo');

      // Options with skip or todo that must NOT count as covered:
      test('api:C10 skip option', { skip: true }, () => {});
      test('api:C12 skip reason', { skip: "not supported" }, () => {});
      it('api:C13 todo option', { todo: true }, () => {});

      // LIVE TESTS that MUST count as covered:
      test('api:C1 live test', () => {});
      t.test('api:C2 live subtest', () => {});
      onlyOn('win32', 'api:C3 live onlyOn test', () => {});
      `,
      "utf8",
    );

    const coverage = checkCoverage({
      specDir: path.resolve("spec"),
      testRoots: [tmp],
    });

    // Verify rejected items are NOT covered:
    assert.equal(coverage.covered.has("api:C11"), false);
    assert.equal(coverage.covered.has("kit:P1"), false);
    assert.equal(coverage.covered.has("behaviour:JOB-04"), false);
    assert.equal(coverage.covered.has("behaviour:JOB-05"), false);
    assert.equal(coverage.covered.has("api:C4"), false);
    assert.equal(coverage.covered.has("api:C5"), false);
    assert.equal(coverage.covered.has("api:C6"), false);
    assert.equal(coverage.covered.has("api:C7"), false);
    assert.equal(coverage.covered.has("api:C8"), false);
    assert.equal(coverage.covered.has("api:C9"), false);
    assert.equal(coverage.covered.has("api:C10"), false);
    assert.equal(coverage.covered.has("api:C12"), false);
    assert.equal(coverage.covered.has("api:C13"), false);

    // Verify live tests ARE covered:
    assert.equal(coverage.covered.has("api:C1"), true);
    assert.equal(coverage.covered.has("api:C2"), true);
    assert.equal(coverage.covered.has("api:C3"), true);
  } finally {
    cleanTempDir(tmp);
  }
});

test("plan:PD3 check-coverage reports scenario coverage correctly", () => {
  const scenarios = extractScenarios(path.resolve("spec"));
  const expectedTotal =
    scenarios.behaviour.length +
    scenarios.api.length +
    scenarios.kit.length +
    scenarios.ux.length;
  assert.ok(expectedTotal > 0);

  // (a) Against an empty temp testRoots directory, nothing is covered.
  const emptyTmp = createTempDir();
  try {
    const emptyCoverage = checkCoverage({
      specDir: path.resolve("spec"),
      testRoots: [emptyTmp],
    });
    assert.equal(emptyCoverage.total, expectedTotal);
    assert.equal(emptyCoverage.covered.size, 0);
    assert.equal(emptyCoverage.missing.size, expectedTotal);
  } finally {
    cleanTempDir(emptyTmp);
  }

  // (b) Against the live repository default testRoots, covered and missing
  // partition the total, and api:V7 is covered.
  const coverage = checkCoverage({
    specDir: path.resolve("spec"),
  });
  assert.equal(coverage.total, expectedTotal);
  assert.equal(coverage.covered.size + coverage.missing.size, expectedTotal);
  assert.equal(coverage.covered.has("api:V7"), true);
});
