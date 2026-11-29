import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseSecretToolSearchAccounts,
  resolveEnvSecret,
  runLinuxSecretToolSpike,
} from './linux-secret-tool.mjs';
import { MacKeychainStore, runMacosKeychainSpike } from './macos-keychain.mjs';
import {
  CRED_MAX_BYTES,
  runWindowsCredmanSpike,
  sanitizeWindowsPowerShellEnv,
} from './windows-credman.mjs';
import { evaluateWindowsOwnerOnlySddl, runWindowsIcaclsSpike } from './windows-icacls.mjs';

test('spike:SP-4-wincred', async () => {
  assert.equal(CRED_MAX_BYTES, 2560);
  const env = sanitizeWindowsPowerShellEnv({ PATH: 'x', PSModulePath: 'y' });
  assert.equal('PSModulePath' in env, false);

  const res = await runWindowsCredmanSpike();
  if (process.platform === 'win32') {
    assert.equal(res.skipped, false);
    assert.equal(res.zeroUiPrompt, true);
    assert.equal(res.commandLineLeakAudit.containsRawSecret, false);
    assert.equal(res.commandLineLeakAudit.containsBase64Secret, false);
    assert.equal(res.boundaryTests.rawCredWrite.bytes2560.ok, true);
    assert.equal(res.boundaryTests.rawCredWrite.bytes2561.ok, false);
    assert.equal(res.roundTrips.trickyUtf8.exactMatch, true);
    assert.equal(res.roundTrips.ascii16384.exactMatch, true);
    assert.equal(res.roundTrips.utf8Max65536Bytes.exactMatch, true);
    assert.equal(res.crossProcessTraySim.tokenMatchedExact, true);
    assert.equal(res.cleanupVerifiedZeroRemaining, true);
  } else {
    assert.equal(res.skipped, true);
  }
});

test('spike:SP-4-icacls', async () => {
  const sid = 'S-1-5-21-100-200-300-1001';
  assert.equal(evaluateWindowsOwnerOnlySddl(`D:PAI(A;;FA;;;${sid})`, sid).strictOwnerOnly, true);
  assert.equal(
    evaluateWindowsOwnerOnlySddl(`D:PAI(A;;0x12019f;;;${sid})`, sid).strictOwnerOnly,
    true,
  );
  assert.equal(
    evaluateWindowsOwnerOnlySddl(`D:AI(A;ID;FR;;;BU)(A;ID;FA;;;${sid})`, sid).strictOwnerOnly,
    false,
  );
  assert.equal(
    evaluateWindowsOwnerOnlySddl(`D:AI(A;ID;FR;;;WD)(A;ID;FA;;;${sid})`, sid).strictOwnerOnly,
    false,
  );

  const res = await runWindowsIcaclsSpike();
  if (process.platform === 'win32') {
    assert.equal(res.skipped, false);
    assert.equal(res.sidLookup.matchesWindowsIdentity, true);
    assert.equal(res.defaultTempFileAcl.evaluation.strictOwnerOnly, false);
    assert.equal(res.multiUserReadableDirFileAcl.beforeEvaluation.strictOwnerOnly, false);
    assert.equal(res.multiUserReadableDirFileAcl.afterEvaluation.strictOwnerOnly, true);
    assert.equal(res.atomicWriteAndRotateTest.postRenameEvaluation.strictOwnerOnly, true);
    assert.equal(res.cacheDir0700Test.dirEvaluation.strictOwnerOnly, true);
    assert.equal(res.cacheDir0700Test.cacheFileEvaluation.strictOwnerOnly, true);
    assert.equal(res.cleanupOk, true);
  } else {
    assert.equal(res.skipped, true);
  }
});

test('spike:SP-4-macos-keychain', async () => {
  const plainHex = MacKeychainStore.encodePayload('pxu_1234567890abcdef');
  assert.equal(
    MacKeychainStore.decodePayload(`${Buffer.from(plainHex, 'hex').toString('utf8')}\n`),
    'pxu_1234567890abcdef',
  );
  const mlHex = MacKeychainStore.encodePayload('-----BEGIN-----\n日本語 🔐\n-----END-----');
  assert.equal(
    MacKeychainStore.decodePayload(`${Buffer.from(mlHex, 'hex').toString('utf8')}\n`),
    '-----BEGIN-----\n日本語 🔐\n-----END-----',
  );

  const res = await runMacosKeychainSpike();
  if (process.platform === 'darwin') {
    assert.equal(res.skipped, false);
    assert.equal(res.roundTrips.trickyUtf8.exactMatch, true);
    assert.equal(res.roundTrips.ascii16384.exactMatch, true);
    assert.equal(res.crossProcessTraySim.tokenMatchedExact, true);
    assert.equal(res.cleanupVerifiedZeroRemaining, true);
  } else {
    assert.equal(res.skipped, true);
  }
});

test('spike:SP-4-linux-secret-tool', async () => {
  assert.deepEqual(
    resolveEnvSecret('secret:slack_token', { PLEXUS_SECRET_SLACK_TOKEN: 'xoxb-1' }),
    { value: 'xoxb-1', backend: 'env' },
  );
  assert.deepEqual(resolveEnvSecret('user-token', { PLEXUS_SECRET_USER_TOKEN: 'pxu_no' }), {
    value: null,
    backend: null,
  });
  assert.deepEqual(
    parseSecretToolSearchAccounts(
      '[/org/freedesktop/secrets/collection/login/1]\nattribute.service = plexus\nattribute.account = secret:a\n',
      'plexus',
    ),
    ['secret:a'],
  );

  const res = await runLinuxSecretToolSpike();
  if (process.platform === 'linux' && !res.skipped) {
    assert.equal(res.roundTrips.trickyUtf8.exactMatch, true);
    assert.equal(res.roundTrips.ascii16384.exactMatch, true);
    assert.equal(res.crossProcessVisibility.tokenMatchedExact, true);
    assert.equal(res.cleanupVerifiedZeroRemaining, true);
  } else {
    assert.equal(res.skipped, true);
  }
});
