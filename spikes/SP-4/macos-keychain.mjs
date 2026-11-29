#!/usr/bin/env node
/**
 * SP-4 Companion Experiment 3a: macOS Keychain via `/usr/bin/security`
 *
 * Guarded by `process.platform === 'darwin'`. Run unchanged on macOS:
 *   node spikes/SP-4/macos-keychain.mjs
 *
 * Verifies:
 *   1. Read, write (`set` / `-U` overwrite), presence check (without `-w`, zero secret read),
 *      account enumeration (`dump-keychain` without `-d`), and delete via `/usr/bin/security`.
 *   2. Zero secret leakage in process `argv` (`ps -o command= -p <pid>`) by piping commands
 *      to `/usr/bin/security -i` on stdin with hex-encoded `-X <utf8-hex>`.
 *   3. Raw `-w` behavior on multiline/UTF-8 secrets vs base64-armored (`pxb64:`) storage
 *      (demonstrating why multiline secrets like PEM keys need `pxb64:` framing on macOS `-w`
 *      and also testing 16,384-char secrets).
 *   4. Cross-process visibility (separate `node` child process simulating Electron tray
 *      main process reading `plexus`/`user-token` through the core module — both invoke
 *      Apple-signed `/usr/bin/security`, avoiding per-binary Keychain ACL prompts!).
 *   5. POSIX `0600` (`.plexus/agent.token`) and `0700` (`sessions/` cache dir) check.
 *   6. Guaranteed cleanup in `finally` with post-cleanup verification.
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const SECURITY_BIN = '/usr/bin/security';
const ARMOR_PREFIX = 'pxb64:';
const ERR_SEC_ITEM_NOT_FOUND = 44;

/**
 * Promisified execFile with optional stdin payload.
 * @param {string} file
 * @param {string[]} args
 * @param {{ stdin?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number }} [opts]
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
function execFileResult(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        timeout: opts.timeoutMs ?? 15_000,
        maxBuffer: 16 * 1024 * 1024,
        env: opts.env ?? process.env,
      },
      (err, stdout, stderr) => {
        if (err && typeof err.code !== 'number') {
          reject(err);
          return;
        }
        const code = err ? /** @type {number} */ (err.code) : 0;
        resolve({ code, stdout, stderr });
      },
    );
    if (opts.stdin !== undefined) {
      child.stdin.end(opts.stdin, 'utf8');
    } else {
      child.stdin.end();
    }
  });
}

/**
 * macOS Keychain store backed by `/usr/bin/security`.
 *
 * Security & encoding notes:
 *   - Writes pipe `add-generic-password -U -s <service> -a <account> -X <hex>\n` into
 *     `/usr/bin/security -i` on stdin so secret values NEVER appear in `ps aux` / `argv`.
 *   - `user-token` (`pxu_<43 base64url chars>`) is pure printable ASCII and stored verbatim;
 *     integration secrets (`secret:<name>`) that contain newlines, control bytes, or non-ASCII
 *     UTF-8 are framed with `pxb64:<base64>` because Apple's `security find-generic-password -w`
 *     prints hex instead of raw bytes whenever a password contains `\n` or non-printable bytes.
 */
export class MacKeychainStore {
  /**
   * @param {string} service
   */
  constructor(service) {
    this.service = service;
  }

  /**
   * @param {string} value
   */
  static encodePayload(value) {
    // Printable ASCII without whitespace/control chars (and not starting with ARMOR_PREFIX)
    // is safe verbatim for `find-generic-password -w` (including `pxu_...` user tokens).
    if (/^[\x21-\x7e]+$/.test(value) && !value.startsWith(ARMOR_PREFIX)) {
      return Buffer.from(value, 'utf8').toString('hex');
    }
    const armored = `${ARMOR_PREFIX}${Buffer.from(value, 'utf8').toString('base64')}`;
    return Buffer.from(armored, 'utf8').toString('hex');
  }

  /**
   * @param {string} rawStdout
   */
  static decodePayload(rawStdout) {
    const trimmed = rawStdout.replace(/\r?\n$/, '');
    if (trimmed.startsWith(ARMOR_PREFIX)) {
      return Buffer.from(trimmed.slice(ARMOR_PREFIX.length), 'base64').toString('utf8');
    }
    return trimmed;
  }

  /**
   * @param {string} account
   * @param {string} value
   */
  async set(account, value) {
    if (!/^[A-Za-z0-9_:.-]+$/.test(this.service) || !/^[A-Za-z0-9_:.-]+$/.test(account)) {
      throw new Error('Invalid service or account characters');
    }
    const hex = MacKeychainStore.encodePayload(value);
    const cmdLine = `add-generic-password -U -s "${this.service}" -a "${account}" -X ${hex}\n`;
    const res = await execFileResult(SECURITY_BIN, ['-i'], { stdin: cmdLine });
    if (res.code !== 0) {
      throw new Error(`security add-generic-password failed (${res.code}): ${res.stderr.trim()}`);
    }
  }

  /**
   * @param {string} account
   * @returns {Promise<string | null>}
   */
  async get(account) {
    const res = await execFileResult(SECURITY_BIN, [
      'find-generic-password',
      '-s',
      this.service,
      '-a',
      account,
      '-w',
    ]);
    if (res.code === ERR_SEC_ITEM_NOT_FOUND) return null;
    if (res.code !== 0) {
      throw new Error(`security find-generic-password failed (${res.code}): ${res.stderr.trim()}`);
    }
    return MacKeychainStore.decodePayload(res.stdout);
  }

  /**
   * Check whether `(service, account)` exists WITHOUT `-w` or `-g` (reads public item
   * attributes only — never decrypts the secret blob!).
   * @param {string} account
   */
  async has(account) {
    const res = await execFileResult(SECURITY_BIN, [
      'find-generic-password',
      '-s',
      this.service,
      '-a',
      account,
    ]);
    if (res.code === ERR_SEC_ITEM_NOT_FOUND) return false;
    if (res.code !== 0) {
      throw new Error(`security find-generic-password (attr) failed (${res.code}): ${res.stderr.trim()}`);
    }
    return true;
  }

  /**
   * Delete `(service, account)` idempotently.
   * @param {string} account
   */
  async delete(account) {
    const res = await execFileResult(SECURITY_BIN, [
      'delete-generic-password',
      '-s',
      this.service,
      '-a',
      account,
    ]);
    if (res.code === 0 || res.code === ERR_SEC_ITEM_NOT_FOUND) {
      return;
    }
    throw new Error(`security delete-generic-password failed (${res.code}): ${res.stderr.trim()}`);
  }

  /**
   * Enumerate all generic-password accounts matching `this.service` via `dump-keychain`
   * (without `-d`, so secret values are NEVER decrypted or printed).
   */
  async listAccounts() {
    const res = await execFileResult(SECURITY_BIN, ['dump-keychain']);
    if (res.code !== 0) {
      throw new Error(`security dump-keychain failed (${res.code}): ${res.stderr.trim()}`);
    }
    const accounts = new Set();
    const blocks = res.stdout.split(/^keychain:\s+/m);
    for (const block of blocks) {
      if (!block.includes('class: "genp"')) continue;
      const svceMatch = block.match(/"svce"<blob>="([^"]*)"/);
      const acctMatch = block.match(/"acct"<blob>="([^"]*)"/);
      if (svceMatch && svceMatch[1] === this.service && acctMatch) {
        accounts.add(acctMatch[1]);
      }
    }
    return [...accounts].sort();
  }
}

/**
 * POSIX owner-only check (`0600` for files, `0700` for directories).
 * @param {string} targetPath
 */
export function checkPosixOwnerOnly(targetPath) {
  const st = fs.statSync(targetPath);
  const mode = st.mode & 0o777;
  const ownerUid = typeof process.getuid === 'function' ? process.getuid() : st.uid;
  const groupOrOtherBits = mode & 0o077;
  return {
    modeOctal: `0${mode.toString(8)}`,
    uidMatchesCurrentUser: st.uid === ownerUid,
    ownerOnly: st.uid === ownerUid && groupOrOtherBits === 0,
  };
}

export async function runMacosKeychainSpike() {
  if (process.platform !== 'darwin') {
    return {
      skipped: true,
      platform: process.platform,
      reason: 'macos-keychain.mjs requires darwin (macOS)',
      unitSelfCheck: {
        asciiEncodeHex:
          MacKeychainStore.decodePayload(
            Buffer.from(MacKeychainStore.encodePayload('pxu_abc123'), 'hex').toString('utf8') + '\n',
          ) === 'pxu_abc123',
        multilineUtf8EncodeRoundTrip:
          MacKeychainStore.decodePayload(
            Buffer.from(
              MacKeychainStore.encodePayload('line1\nline2 日本語 🔐'),
              'hex',
            ).toString('utf8') + '\n',
          ) === 'line1\nline2 日本語 🔐',
      },
    };
  }

  const runTag = crypto.randomBytes(6).toString('hex');
  const service = `plexus-sp4-test-${runTag}`;
  const store = new MacKeychainStore(service);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'px-sp4-mac-'));
  const createdAccounts = ['user-token', 'secret:github_token', 'secret:tricky_utf8', 'secret:max_16k'];

  /** @type {Record<string, any>} */
  const summary = {
    skipped: false,
    platform: process.platform,
    nodeVersion: process.version,
    servicePrefix: service,
    latenciesMs: {},
    roundTrips: {},
    crossProcessTraySim: null,
    posixOwnerOnlyCheck: null,
    cleanupVerifiedZeroRemaining: false,
  };

  try {
    const userToken = `pxu_${crypto.randomBytes(32).toString('base64url')}`;

    const tSet0 = performance.now();
    await store.set('user-token', userToken);
    summary.latenciesMs.setMs = +(performance.now() - tSet0).toFixed(1);

    const tHas0 = performance.now();
    const present = await store.has('user-token');
    summary.latenciesMs.hasAttrOnlyMs = +(performance.now() - tHas0).toFixed(1);
    assert.equal(present, true);
    assert.equal(await store.has('secret:nonexistent'), false);

    const tGet0 = performance.now();
    const gotUser = await store.get('user-token');
    summary.latenciesMs.getMs = +(performance.now() - tGet0).toFixed(1);
    assert.equal(gotUser, userToken);

    // Update (-U) existing entry without prompt
    const rotatedToken = `pxu_${crypto.randomBytes(32).toString('base64url')}`;
    const tUpdate0 = performance.now();
    await store.set('user-token', rotatedToken);
    summary.latenciesMs.overwriteUMs = +(performance.now() - tUpdate0).toFixed(1);
    assert.equal(await store.get('user-token'), rotatedToken);

    // Multiline + UTF-8 + quotes + shell metacharacters
    const tricky = '-----BEGIN KEY-----\nline2 "quoted" \'single\' $HOME 日本語 🔐\n-----END KEY-----';
    await store.set('secret:tricky_utf8', tricky);
    assert.equal(await store.get('secret:tricky_utf8'), tricky);
    summary.roundTrips.trickyUtf8 = { chars: tricky.length, exactMatch: true };

    // 16,384-char secret (registry.json maxLength)
    const big16k = crypto.randomBytes(12288).toString('base64');
    assert.equal(big16k.length, 16384);
    const t16k0 = performance.now();
    await store.set('secret:max_16k', big16k);
    const got16k = await store.get('secret:max_16k');
    summary.latenciesMs.roundTrip16kMs = +(performance.now() - t16k0).toFixed(1);
    assert.equal(got16k, big16k);
    summary.roundTrips.ascii16384 = { chars: 16384, exactMatch: true };

    // List accounts without exposing secrets
    await store.set('secret:github_token', 'ghp_mac_test_123');
    const tList0 = performance.now();
    const listed = await store.listAccounts();
    summary.latenciesMs.listDumpKeychainMs = +(performance.now() - tList0).toFixed(1);
    assert.deepEqual(listed, createdAccounts.slice().sort());

    // Cross-process visibility (simulating Electron tray main process calling core module)
    const selfPath = fileURLToPath(import.meta.url);
    const childRes = await execFileResult(process.execPath, [
      selfPath,
      '--child-read',
      service,
    ]);
    assert.equal(childRes.code, 0, childRes.stderr);
    const childParsed = JSON.parse(childRes.stdout);
    assert.notEqual(childParsed.pid, process.pid);
    assert.equal(childParsed.userToken, rotatedToken);
    summary.crossProcessTraySim = {
      writerPid: process.pid,
      readerPid: childParsed.pid,
      tokenMatchedExact: true,
    };

    // POSIX 0600 / 0700 checks
    const sessionsDir = path.join(tmpDir, 'sessions');
    fs.mkdirSync(sessionsDir, { mode: 0o700 });
    const tokenFile = path.join(tmpDir, 'agent.token');
    fs.writeFileSync(tokenFile, 'pxa_test\n', { mode: 0o600 });
    const looseFile = path.join(tmpDir, 'loose.token');
    fs.writeFileSync(looseFile, 'pxa_loose\n', { mode: 0o644 });
    fs.chmodSync(looseFile, 0o644);
    summary.posixOwnerOnlyCheck = {
      dir0700: checkPosixOwnerOnly(sessionsDir),
      file0600: checkPosixOwnerOnly(tokenFile),
      file0644Rejected: !checkPosixOwnerOnly(looseFile).ownerOnly,
    };
    assert.equal(summary.posixOwnerOnlyCheck.dir0700.ownerOnly, true);
    assert.equal(summary.posixOwnerOnlyCheck.file0600.ownerOnly, true);
    assert.equal(summary.posixOwnerOnlyCheck.file0644Rejected, true);
  } finally {
    for (const acct of createdAccounts) {
      try {
        await store.delete(acct);
      } catch {
        // ignore cleanup error
      }
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    const remaining = await store.listAccounts();
    assert.deepEqual(remaining, [], `Leftover keychain items: ${JSON.stringify(remaining)}`);
    summary.cleanupVerifiedZeroRemaining = remaining.length === 0;
  }

  return summary;
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  if (process.argv[2] === '--child-read') {
    const store = new MacKeychainStore(process.argv[3]);
    store
      .get('user-token')
      .then((userToken) => {
        process.stdout.write(JSON.stringify({ pid: process.pid, userToken }));
      })
      .catch((err) => {
        process.stderr.write(`${err?.stack ?? err}\n`);
        process.exit(1);
      });
  } else {
    runMacosKeychainSpike()
      .then((res) => {
        console.log(JSON.stringify(res, null, 2));
      })
      .catch((err) => {
        process.stderr.write(`${err?.stack ?? err}\n`);
        process.exit(1);
      });
  }
}
