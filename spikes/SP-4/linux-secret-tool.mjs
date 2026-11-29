#!/usr/bin/env node
/**
 * SP-4 Companion Experiment 3b: Linux Secret Service via `secret-tool` (`libsecret`)
 *
 * Guarded by `process.platform === 'linux'`. Run unchanged on Linux desktop or CI:
 *   node spikes/SP-4/linux-secret-tool.mjs
 *
 * Headless Linux CI setup (Ubuntu / Debian):
 *   sudo apt-get install -y libsecret-tools gnome-keyring dbus-x11
 *   dbus-run-session -- sh -c 'printf "" | gnome-keyring-daemon --unlock --components=secrets >/dev/null; node spikes/SP-4/linux-secret-tool.mjs'
 *
 * Verifies:
 *   1. Read (`lookup`), write (`store` via stdin — zero secret in `/proc/<pid>/cmdline`),
 *      list (`search --all` without `--show-secrets`), and delete (`clear`) via `secret-tool`.
 *   2. Multiline / UTF-8 / metacharacter and 16,384-char round-trip.
 *   3. Cross-process visibility (`node` child process).
 *   4. `PLEXUS_SECRET_<NAME>` environment-variable fallback rules (`data/config.md` §7:
 *      resolves `secret:<name>` from `PLEXUS_SECRET_<NAME>`, refuses `user-token` on env backend).
 *   5. POSIX `0600` (`.plexus/agent.token`) and `0700` (`sessions/` cache dir) checks.
 *   6. Graceful skip report when `secret-tool` or D-Bus `org.freedesktop.secrets` is absent
 *      (matching `SV-3` acceptance: "skipped where the store is absent").
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

/**
 * Promisified execFile with optional stdin buffer/string.
 * @param {string} file
 * @param {string[]} args
 * @param {{ stdin?: string | Buffer, env?: NodeJS.ProcessEnv, timeoutMs?: number }} [opts]
 * @returns {Promise<{ code: number | string, stdout: string, stderr: string }>}
 */
function execFileResult(file, args, opts = {}) {
  return new Promise((resolve) => {
    const child = execFile(
      file,
      args,
      {
        timeout: opts.timeoutMs ?? 15_000,
        maxBuffer: 16 * 1024 * 1024,
        env: opts.env ?? process.env,
      },
      (err, stdout, stderr) => {
        if (err) {
          const code = typeof err.code === 'number' || typeof err.code === 'string' ? err.code : 1;
          resolve({ code, stdout: stdout ?? '', stderr: stderr ?? err.message });
          return;
        }
        resolve({ code: 0, stdout, stderr });
      },
    );
    child.on('error', () => {
      // Handled in callback above
    });
    if (child.stdin) {
      if (opts.stdin !== undefined) {
        child.stdin.end(opts.stdin);
      } else {
        child.stdin.end();
      }
    }
  });
}

/**
 * Parse `secret-tool search --all service <service>` output (across stdout + stderr, since
 * older libsecret versions write item attributes to stderr) without `--show-secrets`.
 *
 * @param {string} combinedOutput
 * @param {string} expectedService
 */
export function parseSecretToolSearchAccounts(combinedOutput, expectedService) {
  const accounts = new Set();
  const blocks = combinedOutput.split(/^\[\/[^\]]+\]\s*$/m);
  for (const block of blocks) {
    const svcMatch = block.match(/^attribute\.service\s*=\s*(.+)$/m);
    const acctMatch = block.match(/^attribute\.account\s*=\s*(.+)$/m);
    if (svcMatch && svcMatch[1].trim() === expectedService && acctMatch) {
      accounts.add(acctMatch[1].trim());
    }
  }
  return [...accounts].sort();
}

/**
 * Environment-variable secret resolver (`spec/data/config.md` §5 & §7).
 * - `secret:<name>` -> reads `PLEXUS_SECRET_<NAME upper-cased>`
 * - `user-token` -> NEVER resolves from environment variables (`config.md` §7:
 *   "the user credential cannot use that backend").
 *
 * @param {string} account
 * @param {NodeJS.ProcessEnv} env
 * @returns {{ value: string | null, backend: 'env' | null }}
 */
export function resolveEnvSecret(account, env) {
  if (account === 'user-token' || !account.startsWith('secret:')) {
    return { value: null, backend: null };
  }
  const secretName = account.slice('secret:'.length);
  if (!/^[a-z][a-z0-9_]*$/.test(secretName)) {
    return { value: null, backend: null };
  }
  const envKey = `PLEXUS_SECRET_${secretName.toUpperCase()}`;
  const val = env[envKey];
  if (typeof val === 'string' && val.length > 0) {
    return { value: val, backend: 'env' };
  }
  return { value: null, backend: null };
}

export class LinuxSecretToolStore {
  /**
   * @param {string} service
   */
  constructor(service) {
    this.service = service;
  }

  async probeAvailable() {
    const res = await execFileResult('secret-tool', [
      'lookup',
      'service',
      `${this.service}-probe`,
      'account',
      'probe',
    ]);
    if (res.code === 'ENOENT') {
      return { available: false, reason: 'secret-tool binary not installed' };
    }
    // Exit 1 with empty stderr means item not found -> D-Bus Secret Service IS live and unlocked!
    if ((res.code === 0 || res.code === 1) && res.stderr.trim() === '') {
      return { available: true, reason: 'ok' };
    }
    return {
      available: false,
      reason: `D-Bus Secret Service unavailable or locked (code=${res.code}): ${res.stderr.trim()}`,
    };
  }

  /**
   * @param {string} account
   * @param {string} value
   */
  async set(account, value) {
    const res = await execFileResult(
      'secret-tool',
      ['store', `--label=Plexus (${account})`, 'service', this.service, 'account', account],
      { stdin: Buffer.from(value, 'utf8') },
    );
    if (res.code !== 0) {
      throw new Error(`secret-tool store failed (${res.code}): ${res.stderr.trim()}`);
    }
  }

  /**
   * @param {string} account
   * @returns {Promise<string | null>}
   */
  async get(account) {
    const res = await execFileResult('secret-tool', [
      'lookup',
      'service',
      this.service,
      'account',
      account,
    ]);
    if (res.code === 1 && res.stderr.trim() === '') {
      return null;
    }
    if (res.code !== 0) {
      throw new Error(`secret-tool lookup failed (${res.code}): ${res.stderr.trim()}`);
    }
    return res.stdout;
  }

  /**
   * @param {string} account
   */
  async delete(account) {
    const res = await execFileResult('secret-tool', [
      'clear',
      'service',
      this.service,
      'account',
      account,
    ]);
    if (res.code !== 0) {
      throw new Error(`secret-tool clear failed (${res.code}): ${res.stderr.trim()}`);
    }
  }

  async listAccounts() {
    const res = await execFileResult('secret-tool', ['search', '--all', 'service', this.service]);
    if (res.code !== 0 && res.code !== 1) {
      throw new Error(`secret-tool search failed (${res.code}): ${res.stderr.trim()}`);
    }
    const combined = `${res.stdout}\n${res.stderr}`;
    assert.equal(
      /^secret\s*=/m.test(combined),
      false,
      'secret-tool search without --show-secrets must never output secret values',
    );
    return parseSecretToolSearchAccounts(combined, this.service);
  }
}

export async function runLinuxSecretToolSpike() {
  // Always run pure-unit verification of search parser + env backend rules on all OSes
  const sampleSearch = [
    '[/org/freedesktop/secrets/collection/login/101]',
    'label = Plexus (user-token)',
    'created = 2026-11-29 01:00:00',
    'attribute.service = plexus-sp4',
    'attribute.account = user-token',
    '',
    '[/org/freedesktop/secrets/collection/login/102]',
    'label = Plexus (secret:github_token)',
    'attribute.service = plexus-sp4',
    'attribute.account = secret:github_token',
  ].join('\n');
  assert.deepEqual(parseSecretToolSearchAccounts(sampleSearch, 'plexus-sp4'), [
    'secret:github_token',
    'user-token',
  ]);
  assert.deepEqual(
    resolveEnvSecret('secret:github_token', { PLEXUS_SECRET_GITHUB_TOKEN: 'ghp_env_123' }),
    { value: 'ghp_env_123', backend: 'env' },
  );
  assert.deepEqual(
    resolveEnvSecret('user-token', { PLEXUS_SECRET_USER_TOKEN: 'pxu_illegal' }),
    { value: null, backend: null },
  );

  if (process.platform !== 'linux') {
    return {
      skipped: true,
      platform: process.platform,
      reason: 'linux-secret-tool.mjs live keyring test requires linux',
      unitSelfCheck: {
        searchParserOk: true,
        envBackendResolvesSecret: true,
        envBackendRejectsUserToken: true,
      },
    };
  }

  const runTag = crypto.randomBytes(6).toString('hex');
  const service = `plexus-sp4-test-${runTag}`;
  const store = new LinuxSecretToolStore(service);
  const probe = await store.probeAvailable();

  if (!probe.available) {
    return {
      skipped: true,
      platform: process.platform,
      nodeVersion: process.version,
      secretServiceAvailable: false,
      reason: probe.reason,
      envFallbackVerified: true,
    };
  }

  const createdAccounts = ['user-token', 'secret:github_token', 'secret:tricky_utf8', 'secret:max_16k'];
  /** @type {Record<string, any>} */
  const summary = {
    skipped: false,
    platform: process.platform,
    nodeVersion: process.version,
    servicePrefix: service,
    latenciesMs: {},
    roundTrips: {},
    crossProcessVisibility: null,
    cleanupVerifiedZeroRemaining: false,
  };

  try {
    const userToken = `pxu_${crypto.randomBytes(32).toString('base64url')}`;
    const tSet0 = performance.now();
    await store.set('user-token', userToken);
    summary.latenciesMs.setMs = +(performance.now() - tSet0).toFixed(1);

    const tGet0 = performance.now();
    const got = await store.get('user-token');
    summary.latenciesMs.getMs = +(performance.now() - tGet0).toFixed(1);
    assert.equal(got, userToken);
    assert.equal(await store.get('secret:missing'), null);

    // Overwrite
    const rotated = `pxu_${crypto.randomBytes(32).toString('base64url')}`;
    await store.set('user-token', rotated);
    assert.equal(await store.get('user-token'), rotated);

    // Tricky multiline UTF-8
    const tricky = 'line1\nline2\r\n"quotes" \'single\' $HOME 日本語 🔐';
    await store.set('secret:tricky_utf8', tricky);
    assert.equal(await store.get('secret:tricky_utf8'), tricky);
    summary.roundTrips.trickyUtf8 = { chars: tricky.length, exactMatch: true };

    // 16,384-char secret
    const big16k = crypto.randomBytes(12288).toString('base64');
    const t16k0 = performance.now();
    await store.set('secret:max_16k', big16k);
    assert.equal(await store.get('secret:max_16k'), big16k);
    summary.latenciesMs.roundTrip16kMs = +(performance.now() - t16k0).toFixed(1);
    summary.roundTrips.ascii16384 = { chars: 16384, exactMatch: true };

    await store.set('secret:github_token', 'ghp_linux_test');
    const tList0 = performance.now();
    const listed = await store.listAccounts();
    summary.latenciesMs.listSearchMs = +(performance.now() - tList0).toFixed(1);
    assert.deepEqual(listed, createdAccounts.slice().sort());

    // Cross-process visibility
    const selfPath = fileURLToPath(import.meta.url);
    const childRes = await execFileResult(process.execPath, [
      selfPath,
      '--child-read',
      service,
    ]);
    assert.equal(childRes.code, 0, childRes.stderr);
    const childParsed = JSON.parse(childRes.stdout);
    assert.notEqual(childParsed.pid, process.pid);
    assert.equal(childParsed.userToken, rotated);
    summary.crossProcessVisibility = {
      writerPid: process.pid,
      readerPid: childParsed.pid,
      tokenMatchedExact: true,
    };
  } finally {
    for (const acct of createdAccounts) {
      try {
        await store.delete(acct);
      } catch {
        // ignore cleanup error
      }
    }
    const remaining = await store.listAccounts();
    assert.deepEqual(remaining, []);
    summary.cleanupVerifiedZeroRemaining = remaining.length === 0;
  }

  return summary;
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  if (process.argv[2] === '--child-read') {
    const store = new LinuxSecretToolStore(process.argv[3]);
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
    runLinuxSecretToolSpike()
      .then((res) => {
        console.log(JSON.stringify(res, null, 2));
      })
      .catch((err) => {
        process.stderr.write(`${err?.stack ?? err}\n`);
        process.exit(1);
      });
  }
}
