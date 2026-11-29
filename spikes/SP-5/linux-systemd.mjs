/**
 * SP-5 Linux systemd Spike
 *
 * Companion script for testing Linux systemd user service lifecycle:
 * - Generates ~/.config/systemd/user/com.plexus.sp5-test.service
 * - Executes `systemctl --user enable` without sudo
 * - Verifies status via `systemctl --user is-enabled`
 * - Cleans up in finally with `systemctl --user disable` and file deletion
 *
 * Runnable directly on Linux:
 *   node spikes/SP-5/linux-systemd.mjs
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * Generates systemd user service unit definition.
 *
 * @param {{
 *   description: string,
 *   nodePath: string,
 *   plexusBinPath: string,
 *   dataDir: string,
 *   configDir: string,
 *   foreground?: boolean,
 * }} opts
 * @returns {string}
 */
export function generateSystemdServiceUnit(opts) {
  const {
    description,
    nodePath,
    plexusBinPath,
    dataDir,
    configDir,
    foreground = true,
  } = opts;

  return `[Unit]
Description=${description}

[Service]
Type=exec
Environment="PLEXUS_DATA=${dataDir}"
Environment="PLEXUS_CONFIG_DIR=${configDir}"
ExecStart=${nodePath} ${plexusBinPath} start${foreground ? ' --foreground' : ''}
Restart=no

[Install]
WantedBy=default.target
`;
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
 * Runs the Linux systemd spike.
 *
 * @returns {Promise<{
 *   skipped: boolean,
 *   unitPath?: string,
 *   unitWritten?: boolean,
 *   enableOk?: boolean,
 *   isEnabled?: boolean,
 *   disableOk?: boolean,
 *   cleanupOk?: boolean,
 *   error?: string,
 * }>}
 */
export async function runLinuxSystemdSpike() {
  if (process.platform !== 'linux') {
    return { skipped: true };
  }

  const unitName = 'com.plexus.sp5-test.service';
  const systemdUserDir = path.join(os.homedir(), '.config', 'systemd', 'user');
  const unitPath = path.join(systemdUserDir, unitName);

  let unitWritten = false;
  let enableOk = false;
  let isEnabled = false;
  let disableOk = false;
  let errorMsg = null;

  try {
    await fs.mkdir(systemdUserDir, { recursive: true });

    const unitContent = generateSystemdServiceUnit({
      description: 'Plexus test user service',
      nodePath: process.execPath,
      plexusBinPath: '-e "setTimeout(() => process.exit(0), 1000)"',
      dataDir: path.join(os.tmpdir(), 'px-sp5-linux-data'),
      configDir: path.join(os.tmpdir(), 'px-sp5-linux-config'),
      foreground: true,
    });

    await fs.writeFile(unitPath, unitContent, 'utf8');
    unitWritten = true;

    await runCommand('systemctl', ['--user', 'daemon-reload']);

    // Enable user unit (without sudo)
    const enableRes = await runCommand('systemctl', [
      '--user',
      'enable',
      unitName,
    ]);
    enableOk = enableRes.code === 0;

    const checkRes = await runCommand('systemctl', [
      '--user',
      'is-enabled',
      unitName,
    ]);
    isEnabled = checkRes.stdout.trim() === 'enabled';
  } catch (err) {
    errorMsg = err.message;
  } finally {
    const disableRes = await runCommand('systemctl', [
      '--user',
      'disable',
      unitName,
    ]);
    disableOk = disableRes.code === 0;

    await fs.rm(unitPath, { force: true }).catch(() => {});
    await runCommand('systemctl', ['--user', 'daemon-reload']);
  }

  const cleanupOk = await fs
    .stat(unitPath)
    .then(() => false)
    .catch(() => true);

  return {
    skipped: false,
    unitPath,
    unitWritten,
    enableOk,
    isEnabled,
    disableOk,
    cleanupOk,
    ...(errorMsg ? { error: errorMsg } : {}),
  };
}

// Standalone runner
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
) {
  runLinuxSystemdSpike().then((res) => {
    console.log(JSON.stringify(res, null, 2));
    if (res.error) process.exit(1);
  });
}
