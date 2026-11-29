import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  checkCoverage,
  extractScenarios,
  isScenarioMatch,
  scanTestFiles,
} from '../../../../scripts/check-coverage.js';

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'px-sk2-cov-'));
}

function cleanTempDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // best-effort cleanup on Windows
  }
}

test('plan:PD3 check-coverage extracts all behaviour scenario ids (208)', () => {
  const specDir = path.resolve('spec');
  const scenarios = extractScenarios(specDir);
  assert.equal(scenarios.behaviour.length, 208);
  for (const id of scenarios.behaviour) {
    assert.match(id, /^[A-Z]+-\d\d$/);
  }
});

test('plan:PD3 check-coverage extracts all api scenario ids (100)', () => {
  const specDir = path.resolve('spec');
  const scenarios = extractScenarios(specDir);
  assert.equal(scenarios.api.length, 100);
  assert.ok(scenarios.api.includes('R1'));
  assert.ok(scenarios.api.includes('C5'));
  assert.ok(scenarios.api.includes('V1'));
  assert.ok(scenarios.api.includes('CP1'));
  assert.ok(scenarios.api.includes('E4'));
});

test('plan:PD3 check-coverage extracts all kit scenario ids (66)', () => {
  const specDir = path.resolve('spec');
  const scenarios = extractScenarios(specDir);
  assert.equal(scenarios.kit.length, 66);
  // P1..P11 (11), M1..M12 (12), H1..H11 (11), R1..R8 (8), I1..I11 (11), S1..S8 (8), L-1..L-5 (5)
  assert.ok(scenarios.kit.includes('P1'));
  assert.ok(scenarios.kit.includes('P11'));
  assert.ok(scenarios.kit.includes('M1'));
  assert.ok(scenarios.kit.includes('M12'));
  assert.ok(scenarios.kit.includes('H1'));
  assert.ok(scenarios.kit.includes('H11'));
  assert.ok(scenarios.kit.includes('R1'));
  assert.ok(scenarios.kit.includes('R8'));
  assert.ok(scenarios.kit.includes('I1'));
  assert.ok(scenarios.kit.includes('I11'));
  assert.ok(scenarios.kit.includes('S1'));
  assert.ok(scenarios.kit.includes('S8'));
  assert.ok(scenarios.kit.includes('L-1'));
  assert.ok(scenarios.kit.includes('L-5'));
});

test('plan:PD3 check-coverage extracts all ux scenario ids (95)', () => {
  const specDir = path.resolve('spec');
  const scenarios = extractScenarios(specDir);
  assert.equal(scenarios.ux.length, 95);
  for (const id of scenarios.ux) {
    assert.match(id, /^UX-[A-Za-z0-9-]+$/);
  }
});

test('plan:PD3 check-coverage exact boundary matching api:C1 vs api:C11', () => {
  // isScenarioMatch(testName, 'api', 'C1')
  assert.equal(isScenarioMatch('api:C1', 'api', 'C1'), true);
  assert.equal(isScenarioMatch('api:C1 - verify forbidden', 'api', 'C1'), true);
  assert.equal(isScenarioMatch('api:C1: verify forbidden', 'api', 'C1'), true);
  assert.equal(isScenarioMatch('api:C1, forbidden', 'api', 'C1'), true);
  assert.equal(isScenarioMatch('api:C1 (agent check)', 'api', 'C1'), true);

  // Must not match api:C11 or api:C1a
  assert.equal(isScenarioMatch('api:C11', 'api', 'C1'), false);
  assert.equal(isScenarioMatch('api:C11 - mail send', 'api', 'C1'), false);
  assert.equal(isScenarioMatch('api:C1a', 'api', 'C1'), false);
  assert.equal(isScenarioMatch('api:C1_test', 'api', 'C1'), false);

  // Cross-prefix should not match
  assert.equal(isScenarioMatch('kit:C1', 'api', 'C1'), false);
  assert.equal(isScenarioMatch('api:P1', 'kit', 'P1'), false);
});

test('plan:PD3 check-coverage identifies covered vs missing scenarios', () => {
  const tmp = createTempDir();
  try {
    const testFile = path.join(tmp, 'sample.test.js');
    fs.writeFileSync(
      testFile,
      `
      test('behaviour:JOB-01 initial job start', () => {});
      test('api:C1 agent access forbidden', () => {});
      test('kit:P1 protocol describe', () => {});
      test('ux:UX-board-01 columns rendered', () => {});
      `,
      'utf8',
    );

    const testNames = scanTestFiles([tmp]);
    assert.ok(testNames.includes('behaviour:JOB-01 initial job start'));
    assert.ok(testNames.includes('api:C1 agent access forbidden'));

    const coverage = checkCoverage({
      specDir: path.resolve('spec'),
      testRoots: [tmp],
    });

    assert.equal(coverage.covered.has('behaviour:JOB-01'), true);
    assert.equal(coverage.covered.has('api:C1'), true);
    assert.equal(coverage.covered.has('kit:P1'), true);
    assert.equal(coverage.covered.has('ux:UX-board-01'), true);

    // Other scenarios must be in missing
    assert.equal(coverage.missing.has('api:C2'), true);
    assert.equal(coverage.missing.has('api:C11'), true);
    assert.equal(coverage.total, 208 + 100 + 66 + 95);
  } finally {
    cleanTempDir(tmp);
  }
});

test('plan:PD3 check-coverage reporting mode exits 0 by default when scenarios missing', () => {
  const tmp = createTempDir();
  try {
    const coverage = checkCoverage({
      specDir: path.resolve('spec'),
      testRoots: [tmp],
      strict: false,
    });
    assert.equal(coverage.exitCode, 0);
    assert.ok(coverage.missing.size > 0);
  } finally {
    cleanTempDir(tmp);
  }
});

test('plan:PD3 check-coverage strict mode exits 1 when scenarios missing', () => {
  const tmp = createTempDir();
  try {
    const coverage = checkCoverage({
      specDir: path.resolve('spec'),
      testRoots: [tmp],
      strict: true,
    });
    assert.equal(coverage.exitCode, 1);
    assert.ok(coverage.missing.size > 0);
  } finally {
    cleanTempDir(tmp);
  }
});
