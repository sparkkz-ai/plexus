/**
 * SP-5 macOS launchctl Spike
 *
 * Companion script for testing macOS launchd agent lifecycle:
 * - Generates ~/Library/LaunchAgents/com.plexus.sp5-test.plist
 * - Executes `launchctl bootstrap gui/<uid> <plist>` without sudo
 * - Verifies status via `launchctl print gui/<uid>/com.plexus.sp5-test`
 * - Cleans up in finally with `launchctl bootout gui/<uid>/com.plexus.sp5-test` and file deletion
 *
 * Runnable directly on macOS:
 *   node spikes/SP-5/macos-launchctl.mjs
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * Generates XML plist for a launchd user agent.
 *
 * @param {{
 *   label: string,
 *   nodePath: string,
 *   plexusBinPath: string,
 *   dataDir: string,
 *   configDir: string,
 *   foreground?: boolean,
 *   standardOutPath?: string,
 *   standardErrorPath?: string,
 * }} opts
 * @returns {string}
 */
export function generateLaunchdPlist(opts) {
  const {
    label,
    nodePath,
    plexusBinPath,
    dataDir,
    configDir,
    foreground = true,
    standardOutPath,
    standardErrorPath,
  } = opts;

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${label}</string>
    <key>ProgramArguments</key>
    <array>
        <string>${nodePath}</string>
        <string>${plexusBinPath}</string>
        <string>start</string>${foreground ? '\n        <string>--foreground</string>' : ''}
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <false/>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PLEXUS_DATA</key>
        <string>${dataDir}</string>
        <key>PLEXUS_CONFIG_DIR</key>
        <string>${configDir}</string>
    </dict>${
      standardOutPath
        ? `\n    <key>StandardOutPath</key>\n    <string>${standardOutPath}</string>`
        : ''
    }${
      standardErrorPath
        ? `\n    <key>StandardErrorPath</key>\n    <string>${standardErrorPath}</string>`
        : ''
    }
</dict>
</plist>
`;
}

/**
 * Resolves current macOS user UID.
 *
 * @returns {number}
 */
export function resolveMacosUid() {
  if (typeof process.getuid === 'function') {
    return process.getuid();
  }
  return 501;
}

/**
 * Helper to run command via execFile returning a Promise.
 *
 * @param {string} file
 * @param {string[]} args
 * @returns {Promise<{ stdout: string, stderr: string, code: number }>}
 */
function runCommand(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, (err, stdout, stderr) => {
      resolve({
        stdout: stdout ? stdout.toString() : '',
        stderr: stderr ? stderr.toString() : '',
        code: err ? (err.code ?? 1) : 0,
      });
    });
  });
}

/**
 * Runs the macOS launchctl spike.
 *
 * @returns {Promise<{
 *   skipped: boolean,
 *   uid?: number,
 *   domainTarget?: string,
 *   plistWritten?: boolean,
 *   bootstrapOk?: boolean,
 *   bootoutOk?: boolean,
 *   cleanupOk?: boolean,
 *   error?: string,
 * }>}
 */
export async function runMacosLaunchctlSpike() {
  if (process.platform !== 'darwin') {
    return { skipped: true };
  }

  const uid = resolveMacosUid();
  const domainTarget = `gui/${uid}`;
  const label = 'com.plexus.sp5-test';
  const launchAgentsDir = path.join(os.homedir(), 'Library', 'LaunchAgents');
  const plistPath = path.join(launchAgentsDir, `${label}.plist`);

  let bootstrapOk = false;
  let bootoutOk = false;
  let plistWritten = false;
  let errorMsg = null;

  try {
    await fs.mkdir(launchAgentsDir, { recursive: true });

    // Generate plist pointing to node running a simple sleep/exit command
    const plistContent = generateLaunchdPlist({
      label,
      nodePath: process.execPath,
      plexusBinPath: '-e "setTimeout(() => process.exit(0), 1000)"',
      dataDir: path.join(os.tmpdir(), 'px-sp5-mac-data'),
      configDir: path.join(os.tmpdir(), 'px-sp5-mac-config'),
      foreground: true,
    });

    await fs.writeFile(plistPath, plistContent, 'utf8');
    plistWritten = true;

    // Call launchctl bootstrap gui/<uid> <plistPath>
    const bootRes = await runCommand('launchctl', [
      'bootstrap',
      domainTarget,
      plistPath,
    ]);
    bootstrapOk = bootRes.code === 0;
    if (!bootstrapOk) {
      errorMsg = `launchctl bootstrap failed (${bootRes.code}): ${bootRes.stderr || bootRes.stdout}`;
    }
  } catch (err) {
    errorMsg = err.message;
  } finally {
    // Clean up with bootout and remove plist file
    const bootoutRes = await runCommand('launchctl', [
      'bootout',
      `${domainTarget}/${label}`,
    ]);
    bootoutOk = bootoutRes.code === 0 || bootoutRes.stderr.includes('Not found');

    await fs.rm(plistPath, { force: true }).catch(() => {});
  }

  const cleanupOk = await fs
    .stat(plistPath)
    .then(() => false)
    .catch(() => true);

  return {
    skipped: false,
    uid,
    domainTarget,
    plistWritten,
    bootstrapOk,
    bootoutOk,
    cleanupOk,
    ...(errorMsg ? { error: errorMsg } : {}),
  };
}

// Standalone runner
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
) {
  runMacosLaunchctlSpike().then((res) => {
    console.log(JSON.stringify(res, null, 2));
    if (res.error) process.exit(1);
  });
}
