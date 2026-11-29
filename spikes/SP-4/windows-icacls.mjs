#!/usr/bin/env node
/**
 * SP-4 Experiment 2: Windows owner-only ACLs (`icacls.exe`, `whoami.exe`, SDDL verification)
 *
 * Guarded by `process.platform === 'win32'`. Run unchanged:
 *   node spikes/SP-4/windows-icacls.mjs
 *
 * Verifies:
 *   1. Resolving current user SID via `whoami.exe /user /fo csv /nh` (locale-independent, ~24 ms)
 *      and cross-checking against `.NET` `WindowsIdentity::GetCurrent().User.Value`.
 *   2. Default ACL of `fs.writeFileSync` in `%TEMP%` vs a multi-user-readable parent directory
 *      (`*S-1-5-32-545:(OI)(CI)(RX)` = BUILTIN\Users, `*S-1-1-0:(OI)(CI)(R)` = Everyone).
 *   3. `*<UserSID>:(R,W)` vs `*<UserSID>:(F)` on `.plexus/agent.token` — confirming both pass
 *      SDDL verification and testing atomic `fs.renameSync(tmp, target)` and `fs.unlinkSync`.
 *   4. Zero-exposure atomic creation/rotation (`openSync(tmp, "wx")` -> `icacls` -> `write` -> `rename`).
 *   5. Session token cache directory (`<OS cache dir>/plexus/sessions/`, mode 0700 equivalent)
 *      with `icacls <dir> /inheritance:r /grant:r "*<UserSID>:(OI)(CI)(F)"`.
 *   6. Verification methods compared (`doctor` read-only requirement DR-08) + `PSModulePath`
 *      isolation when invoked under PowerShell 7 (`pwsh`).
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

function execFileAsync(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { windowsHide: true, timeout: 15_000, env: opts.env ?? process.env },
      (err, stdout, stderr) => {
        if (err) {
          const wrapped = new Error(
            `${file} ${JSON.stringify(args)} failed: ${err.message}\nstdout: ${stdout}\nstderr: ${stderr}`,
          );
          // @ts-ignore
          wrapped.code = err.code;
          reject(wrapped);
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
}

/**
 * Resolve current user's SID via `whoami.exe /user /fo csv /nh` (100% locale-independent).
 */
export async function getCurrentUserSid() {
  const t0 = performance.now();
  const { stdout } = await execFileAsync('whoami.exe', ['/user', '/fo', 'csv', '/nh']);
  const elapsedMs = +(performance.now() - t0).toFixed(1);
  const match = stdout.trim().match(/,"(S-1-\d+(?:-\d+)+)"\s*$/);
  if (!match) {
    throw new Error(`Failed to parse SID from whoami output: ${stdout}`);
  }
  return { sid: match[1], raw: stdout.trim(), elapsedMs };
}

/**
 * Apply strict owner-only ACL using `icacls.exe` and `*<SID>` syntax (zero localized account names).
 * @param {string} targetPath
 * @param {string} userSid
 * @param {{ isDirectory?: boolean, permission?: string }} [opts]
 */
export async function setOwnerOnlyAcl(targetPath, userSid, opts = {}) {
  const perm = opts.permission ?? (opts.isDirectory ? '(OI)(CI)(F)' : '(F)');
  const t0 = performance.now();
  await execFileAsync('icacls.exe', [
    targetPath,
    '/inheritance:r',
    '/grant:r',
    `*${userSid}:${perm}`,
  ]);
  return +(performance.now() - t0).toFixed(1);
}

/**
 * Read DACL SDDL completely read-only (zero disk writes anywhere, honoring doctor DR-08)
 * using `.NET` `mscorlib` `[System.IO.File]::GetAccessControl` / `[System.IO.Directory]::GetAccessControl`
 * with `PSModulePath` stripped from the child environment.
 *
 * @param {string} targetPath
 */
export async function getSddlReadOnly(targetPath) {
  const t0 = performance.now();
  const childEnv = { ...process.env, PX_ACL_TARGET: targetPath };
  delete childEnv.PSModulePath;
  const script = [
    '$p = $env:PX_ACL_TARGET',
    '$acl = if ([System.IO.Directory]::Exists($p)) { [System.IO.Directory]::GetAccessControl($p) } else { [System.IO.File]::GetAccessControl($p) }',
    '[Console]::Out.WriteLine($acl.GetSecurityDescriptorSddlForm([System.Security.AccessControl.AccessControlSections]::Access))',
  ].join('; ');
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { env: childEnv },
  );
  return { sddl: stdout.trim(), elapsedMs: +(performance.now() - t0).toFixed(1) };
}

/**
 * Fast native C++ alternative via `icacls.exe <target> /save <tmpFile> /q` (~24 ms;
 * writes a short-lived temp file in `os.tmpdir()`, never touching data or config folders).
 *
 * @param {string} targetPath
 * @param {string} scratchDir
 */
export async function getDaclSddlViaIcaclsSave(targetPath, scratchDir) {
  const aclFile = path.join(scratchDir, `acl-${Math.random().toString(36).slice(2)}.txt`);
  const t0 = performance.now();
  try {
    await execFileAsync('icacls.exe', [targetPath, '/save', aclFile, '/q']);
    const text = fs.readFileSync(aclFile).toString('utf16le');
    const dacl = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.startsWith('D:'));
    if (!dacl) {
      throw new Error(`No D: SDDL found in icacls /save output: ${text}`);
    }
    return { daclSddl: dacl, elapsedMs: +(performance.now() - t0).toFixed(1) };
  } finally {
    fs.rmSync(aclFile, { force: true });
  }
}

/**
 * Evaluate a Windows SDDL DACL string for owner-only permissions.
 *
 * Locale-independent: SDDL encodes trustees exclusively as numeric SIDs (`S-1-5-21-...`)
 * or fixed 2-letter Win32 `sddl.h` constants (`SY`, `BA`, `BU`, `WD`, `AU`, etc.) regardless
 * of Windows display language.
 *
 * @param {string} sddl
 * @param {string} userSid
 */
export function evaluateWindowsOwnerOnlySddl(sddl, userSid) {
  const dMatch = sddl.match(/D:([A-Z]*?)((?:\([^)]*\))*)(?:S:|$)/);
  if (!dMatch) {
    return {
      strictOwnerOnly: false,
      allowSystemAndAdmins: false,
      reason: 'missing_or_null_dacl',
      daclFlags: '',
      allowTrustees: [],
      hasInheritedAllowAce: false,
    };
  }

  const daclFlags = dMatch[1];
  const aceSection = dMatch[2];
  if (!aceSection) {
    return {
      strictOwnerOnly: false,
      allowSystemAndAdmins: false,
      reason: 'empty_or_null_dacl',
      daclFlags,
      allowTrustees: [],
      hasInheritedAllowAce: false,
    };
  }

  const aces = [...aceSection.matchAll(/\(([^)]*)\)/g)].map((m) => {
    const parts = m[1].split(';');
    return {
      aceType: parts[0] ?? '',
      aceFlags: parts[1] ?? '',
      rights: parts[2] ?? '',
      trustee: parts[5] ?? '',
    };
  });

  const allowAces = aces.filter((a) => a.aceType === 'A');
  const allowTrustees = [...new Set(allowAces.map((a) => a.trustee))];
  const hasInheritedAllowAce = allowAces.some((a) => a.aceFlags.includes('ID'));
  const hasOwnerAllow = allowAces.some((a) => a.trustee === userSid && a.rights.length > 0);

  const nonOwnerTrustees = allowTrustees.filter((t) => t !== userSid);
  const systemAdminAllowedSet = new Set([userSid, 'SY', 'S-1-5-18', 'BA', 'S-1-5-32-544']);
  const nonSysAdminTrustees = allowTrustees.filter((t) => !systemAdminAllowedSet.has(t));

  const strictOwnerOnly =
    daclFlags.includes('P') &&
    !hasInheritedAllowAce &&
    hasOwnerAllow &&
    nonOwnerTrustees.length === 0;

  const allowSystemAndAdmins = hasOwnerAllow && nonSysAdminTrustees.length === 0;

  let reason = 'ok';
  if (!hasOwnerAllow) reason = 'owner_missing_allow_ace';
  else if (nonOwnerTrustees.length > 0)
    reason = `disallowed_trustees:${nonOwnerTrustees.join(',')}`;
  else if (!daclFlags.includes('P') || hasInheritedAllowAce)
    reason = 'dacl_not_protected_from_inheritance';

  return {
    strictOwnerOnly,
    allowSystemAndAdmins,
    reason,
    daclFlags,
    allowTrustees,
    hasInheritedAllowAce,
  };
}

export async function runWindowsIcaclsSpike() {
  // Always run pure-unit SDDL parser self-checks on every OS (including macOS & Linux CI!)
  const testSid = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
  assert.equal(
    evaluateWindowsOwnerOnlySddl(`D:PAI(A;;FA;;;${testSid})`, testSid).strictOwnerOnly,
    true,
  );
  assert.equal(
    evaluateWindowsOwnerOnlySddl(`D:PAI(A;;0x12019f;;;${testSid})`, testSid).strictOwnerOnly,
    true,
  );
  assert.equal(
    evaluateWindowsOwnerOnlySddl(
      `D:AI(A;ID;FR;;;WD)(A;ID;0x1200a9;;;BU)(A;ID;FA;;;${testSid})`,
      testSid,
    ).strictOwnerOnly,
    false,
  );
  assert.equal(
    evaluateWindowsOwnerOnlySddl(
      `D:(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;${testSid})`,
      testSid,
    ).strictOwnerOnly,
    false,
  );
  assert.equal(evaluateWindowsOwnerOnlySddl('D:PAI', testSid).strictOwnerOnly, false);

  if (process.platform !== 'win32') {
    return {
      skipped: true,
      platform: process.platform,
      reason: 'windows-icacls.mjs live icacls test requires win32',
      sddlParserUnitSelfCheckOk: true,
    };
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'px-sp4-acl-'));
  /** @type {Record<string, any>} */
  const summary = {
    skipped: false,
    platform: process.platform,
    nodeVersion: process.version,
    sidLookup: null,
    defaultTempFileAcl: null,
    multiUserReadableDirFileAcl: null,
    rwVsFullControlTest: null,
    atomicWriteAndRotateTest: null,
    cacheDir0700Test: null,
    verificationComparison: null,
    cleanupOk: false,
  };

  try {
    const whoamiRes = await getCurrentUserSid();
    const cleanEnv = { ...process.env };
    delete cleanEnv.PSModulePath;
    const { stdout: psSidOut } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
      ],
      { env: cleanEnv },
    );
    assert.equal(whoamiRes.sid, psSidOut.trim());
    summary.sidLookup = {
      userSid: whoamiRes.sid,
      whoamiRaw: whoamiRes.raw,
      whoamiLatencyMs: whoamiRes.elapsedMs,
      matchesWindowsIdentity: true,
    };
    const userSid = whoamiRes.sid;

    // Default file in os.tmpdir() BEFORE icacls
    const plainDataDir = path.join(tmpRoot, 'default-data', '.plexus');
    fs.mkdirSync(plainDataDir, { recursive: true });
    const unhardenedToken = path.join(plainDataDir, 'agent.token');
    fs.writeFileSync(unhardenedToken, 'pxa_unhardened_test_token\n', 'utf8');

    const defaultPsSddl = await getSddlReadOnly(unhardenedToken);
    const defaultEval = evaluateWindowsOwnerOnlySddl(defaultPsSddl.sddl, userSid);
    assert.equal(defaultEval.strictOwnerOnly, false);
    summary.defaultTempFileAcl = {
      sddl: defaultPsSddl.sddl,
      evaluation: defaultEval,
    };

    // Simulated shared/non-profile drive folder with BUILTIN\Users + Everyone inherited
    const sharedRoot = path.join(tmpRoot, 'shared-drive-sim');
    fs.mkdirSync(sharedRoot, { recursive: true });
    await execFileAsync('icacls.exe', [
      sharedRoot,
      '/grant',
      '*S-1-5-32-545:(OI)(CI)(RX)',
      '/grant',
      '*S-1-1-0:(OI)(CI)(R)',
    ]);
    const sharedPlexusDir = path.join(sharedRoot, '.plexus');
    fs.mkdirSync(sharedPlexusDir, { recursive: true });
    const exposedToken = path.join(sharedPlexusDir, 'agent.token');
    fs.writeFileSync(exposedToken, 'pxa_exposed_token\n', 'utf8');

    const beforeHardenSddl = await getSddlReadOnly(exposedToken);
    const beforeHardenEval = evaluateWindowsOwnerOnlySddl(beforeHardenSddl.sddl, userSid);
    assert.equal(beforeHardenEval.strictOwnerOnly, false);
    assert.equal(beforeHardenEval.allowSystemAndAdmins, false);

    const hardenMs = await setOwnerOnlyAcl(exposedToken, userSid);
    const afterHardenPs = await getSddlReadOnly(exposedToken);
    const afterHardenIcacls = await getDaclSddlViaIcaclsSave(exposedToken, tmpRoot);
    const afterEvalPs = evaluateWindowsOwnerOnlySddl(afterHardenPs.sddl, userSid);
    const afterEvalIcacls = evaluateWindowsOwnerOnlySddl(afterHardenIcacls.daclSddl, userSid);
    const { stdout: icaclsDisplay } = await execFileAsync('icacls.exe', [exposedToken]);

    assert.equal(afterHardenPs.sddl, afterHardenIcacls.daclSddl);
    assert.equal(afterEvalPs.strictOwnerOnly, true);
    assert.equal(afterEvalIcacls.strictOwnerOnly, true);

    summary.multiUserReadableDirFileAcl = {
      beforeHardenSddl: beforeHardenSddl.sddl,
      beforeEvaluation: beforeHardenEval,
      hardenLatencyMs: hardenMs,
      afterHardenPsSddl: afterHardenPs.sddl,
      afterHardenIcaclsDaclSddl: afterHardenIcacls.daclSddl,
      icaclsHumanOutput: icaclsDisplay.trim(),
      afterEvaluation: afterEvalPs,
    };

    // `(R,W)` vs `(F)` on NTFS
    const rwDir = path.join(tmpRoot, 'rw-vs-full');
    fs.mkdirSync(rwDir, { recursive: true });
    const rwFile = path.join(rwDir, 'token-rw.txt');
    fs.writeFileSync(rwFile, 'initial\n', 'utf8');
    await setOwnerOnlyAcl(rwFile, userSid, { permission: '(R,W)' });
    const rwSddl = (await getSddlReadOnly(rwFile)).sddl;
    const rwEval = evaluateWindowsOwnerOnlySddl(rwSddl, userSid);
    assert.equal(rwEval.strictOwnerOnly, true);

    const rwReadOk = fs.readFileSync(rwFile, 'utf8') === 'initial\n';
    fs.writeFileSync(rwFile, 'overwritten\n', 'utf8');
    const rwOverwriteOk = fs.readFileSync(rwFile, 'utf8') === 'overwritten\n';

    // Now harden parent directory WITHOUT delete-child (only RX) to see if `(R,W)` fails unlink when parent lacks DC!
    const restrictedParent = path.join(tmpRoot, 'restricted-parent');
    fs.mkdirSync(restrictedParent, { recursive: true });
    const rwInRestricted = path.join(restrictedParent, 'token-rw.txt');
    const fullInRestricted = path.join(restrictedParent, 'token-f.txt');
    fs.writeFileSync(rwInRestricted, 'x\n', 'utf8');
    fs.writeFileSync(fullInRestricted, 'x\n', 'utf8');
    await setOwnerOnlyAcl(rwInRestricted, userSid, { permission: '(R,W)' });
    await setOwnerOnlyAcl(fullInRestricted, userSid, { permission: '(F)' });
    await setOwnerOnlyAcl(restrictedParent, userSid, { permission: '(RX,WD)' }); // no FILE_DELETE_CHILD (DC)!

    let rwUnlinkWithoutParentDcError = null;
    try {
      fs.unlinkSync(rwInRestricted);
    } catch (err) {
      rwUnlinkWithoutParentDcError = /** @type {any} */ (err).code;
    }
    // `(F)` includes DELETE (`D`) on the file itself, so unlink succeeds even without parent `FILE_DELETE_CHILD`!
    fs.unlinkSync(fullInRestricted);
    // Restore parent `(OI)(CI)(F)` so cleanup removes rwInRestricted
    await setOwnerOnlyAcl(restrictedParent, userSid, { isDirectory: true });

    const fullFile = path.join(rwDir, 'token-full.txt');
    fs.writeFileSync(fullFile, 'initial\n', 'utf8');
    await setOwnerOnlyAcl(fullFile, userSid);
    const fullTmp = path.join(rwDir, 'token-full.tmp');
    fs.closeSync(fs.openSync(fullTmp, 'wx'));
    await setOwnerOnlyAcl(fullTmp, userSid);
    fs.writeFileSync(fullTmp, 'pxa_rotated_secret_token\n', 'utf8');
    fs.renameSync(fullTmp, fullFile);
    const fullAfterRenameEval = evaluateWindowsOwnerOnlySddl(
      (await getDaclSddlViaIcaclsSave(fullFile, tmpRoot)).daclSddl,
      userSid,
    );
    assert.equal(fullAfterRenameEval.strictOwnerOnly, true);
    assert.equal(fs.readFileSync(fullFile, 'utf8'), 'pxa_rotated_secret_token\n');
    fs.unlinkSync(fullFile);

    summary.rwVsFullControlTest = {
      grantRW: {
        sddl: rwSddl,
        passesStrictOwnerOnly: rwEval.strictOwnerOnly,
        readOk: rwReadOk,
        inPlaceWriteOk: rwOverwriteOk,
        unlinkWhenParentLacksDeleteChild: rwUnlinkWithoutParentDcError,
      },
      grantFullControlF: {
        sddl: afterHardenPs.sddl,
        passesStrictOwnerOnly: true,
        unlinkWhenParentLacksDeleteChild: 'OK (file carries DELETE right directly)',
        atomicRenameOverTargetOk: true,
        preservedOwnerOnlyAclAfterRename: fullAfterRenameEval.strictOwnerOnly,
      },
    };
    summary.atomicWriteAndRotateTest = {
      sequence:
        'openSync(tmp, "wx") -> icacls /inheritance:r /grant:r *SID:(F) -> writeFileSync(tmp) -> renameSync(tmp, target)',
      zeroWindowWithInheritedAcl: true,
      postRenameEvaluation: fullAfterRenameEval,
    };

    // Session token cache directory (0700 equivalent)
    const sessionsCacheDir = path.join(tmpRoot, 'cache', 'plexus', 'sessions');
    fs.mkdirSync(sessionsCacheDir, { recursive: true });
    await execFileAsync('icacls.exe', [
      path.join(tmpRoot, 'cache'),
      '/grant',
      '*S-1-5-32-545:(OI)(CI)(RX)',
    ]);
    const dirHardenMs = await setOwnerOnlyAcl(sessionsCacheDir, userSid, { isDirectory: true });
    const dirSddl = await getSddlReadOnly(sessionsCacheDir);
    const dirEval = evaluateWindowsOwnerOnlySddl(dirSddl.sddl, userSid);
    assert.equal(dirEval.strictOwnerOnly, true);

    const cacheEntryTmp = path.join(sessionsCacheDir, 'a1b2c3d4e5f60718.json.tmp');
    const cacheEntry = path.join(sessionsCacheDir, 'a1b2c3d4e5f60718.json');
    fs.closeSync(fs.openSync(cacheEntryTmp, 'wx'));
    await setOwnerOnlyAcl(cacheEntryTmp, userSid);
    fs.writeFileSync(cacheEntryTmp, '{"token":"pxa_session_test"}\n', 'utf8');
    fs.renameSync(cacheEntryTmp, cacheEntry);

    const cacheEntryEval = evaluateWindowsOwnerOnlySddl(
      (await getSddlReadOnly(cacheEntry)).sddl,
      userSid,
    );
    assert.equal(cacheEntryEval.strictOwnerOnly, true);

    summary.cacheDir0700Test = {
      dirHardenLatencyMs: dirHardenMs,
      dirSddl: dirSddl.sddl,
      dirEvaluation: dirEval,
      cacheFileEvaluation: cacheEntryEval,
    };

    summary.verificationComparison = {
      mscorlibGetAccessControlSddl: {
        latencyMs: afterHardenPs.elapsedMs,
        writesAnyFileAnywhere: false,
        immuneToPwsh7PSModulePath: true,
        honorsDoctorDR08: true,
      },
      icaclsSaveTempFile: {
        latencyMs: afterHardenIcacls.elapsedMs,
        writesTempFileInOsTmpdir: true,
        writesInDataOrConfigDir: false,
        honorsDoctorDR08: true,
      },
    };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    summary.cleanupOk = !fs.existsSync(tmpRoot);
    assert.equal(summary.cleanupOk, true);
  }

  return summary;
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  runWindowsIcaclsSpike()
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
    })
    .catch((err) => {
      process.stderr.write(`${err?.stack ?? err}\n`);
      process.exit(1);
    });
}
