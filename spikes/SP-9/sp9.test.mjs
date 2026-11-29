import assert from 'node:assert/strict';
import test from 'node:test';
import { runGlobalBinSpike } from './probe-npm-and-global-bin.mjs';

test('spike:SP-9-global-bin-shim', async () => {
  const result = await runGlobalBinSpike();

  assert.equal(result.success, true);
  assert.ok(result.prefixDir);
  assert.equal(result.tarballName.includes('sparkkz-ai-plexus'), true);

  if (process.platform === 'win32') {
    assert.equal(
      result.windowsShims.cmdExists,
      true,
      'plexus.cmd shim should exist on Windows',
    );
    assert.equal(
      result.windowsShims.ps1Exists,
      true,
      'plexus.ps1 shim should exist on Windows',
    );
    assert.equal(
      result.windowsShims.bashExists,
      true,
      'plexus bash shim should exist on Windows',
    );
    assert.equal(
      result.cmdExecution.stdout.trim(),
      'plexus-ok',
      'cmd.exe PATH execution must print plexus-ok',
    );
    assert.equal(
      result.directCmdExecution.stdout.trim(),
      'plexus-ok',
      'direct plexus.cmd execution must print plexus-ok',
    );
    if (result.pwshExecution) {
      assert.equal(
        result.pwshExecution.stdout.trim(),
        'plexus-ok',
        'pwsh PATH execution must print plexus-ok',
      );
    }
  } else {
    assert.equal(
      result.posixShim.binExists,
      true,
      'bin/plexus should exist on POSIX',
    );
    assert.equal(
      result.posixShim.isSymlink,
      true,
      'bin/plexus should be a symlink',
    );
    assert.equal(
      result.posixExecution.stdout.trim(),
      'plexus-ok',
      'PATH execution must print plexus-ok',
    );
  }
});
