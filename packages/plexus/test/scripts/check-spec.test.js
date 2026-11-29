import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkSpec } from '../../../../scripts/check-spec.js';

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'px-sk2-spec-'));
}

function cleanTempDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // best-effort cleanup on Windows
  }
}

test('plan:PD2 check-spec fails when registry copy differs', () => {
  const tmp = createTempDir();
  try {
    const src = path.join(tmp, 'spec-registry.json');
    const target = path.join(tmp, 'core-registry.json');
    fs.writeFileSync(src, '{"a":1}', 'utf8');
    fs.writeFileSync(target, '{"a":2}', 'utf8');

    // Run checkSpec with custom registry paths and mock runner
    const result = checkSpec({
      sourceRegistry: src,
      targetRegistry: target,
      runCheckAll: false,
      verifyGitStatus: false,
    });

    assert.equal(result.ok, false);
    assert.match(result.errors.join(' '), /registry/i);
  } finally {
    cleanTempDir(tmp);
  }
});

test('plan:PD2 check-spec passes registry check when copies match byte-for-byte', () => {
  const tmp = createTempDir();
  try {
    const src = path.join(tmp, 'spec-registry.json');
    const target = path.join(tmp, 'core-registry.json');
    const buf = Buffer.from('{"canonical": true}\n');
    fs.writeFileSync(src, buf);
    fs.writeFileSync(target, buf);

    const result = checkSpec({
      sourceRegistry: src,
      targetRegistry: target,
      runCheckAll: false,
      verifyGitStatus: false,
    });

    assert.equal(result.ok, true);
    assert.equal(result.errors.length, 0);
  } finally {
    cleanTempDir(tmp);
  }
});

test('plan:PD2 check-spec fails when git status reports changes in spec', () => {
  const result = checkSpec({
    runCheckAll: false,
    verifyGitStatus: true,
    gitStatusRunner: () => ({ stdout: ' M spec/api/registry.json\n', status: 0 }),
    sourceRegistry: path.resolve('spec/api/registry.json'),
    targetRegistry: path.resolve('spec/api/registry.json'),
  });

  assert.equal(result.ok, false);
  assert.match(result.errors.join(' '), /spec.*uncommitted|git status/i);
});
