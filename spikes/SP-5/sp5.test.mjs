import assert from 'node:assert/strict';
import test from 'node:test';
import {
  generateSystemdServiceUnit,
  runLinuxSystemdSpike,
} from './linux-systemd.mjs';
import {
  generateLaunchdPlist,
  resolveMacosUid,
  runMacosLaunchctlSpike,
} from './macos-launchctl.mjs';
import {
  buildWindowsStartupLauncher,
  createWindowsShortcut,
  readWindowsShortcut,
  resolveWindowsStartupFolder,
  runDetachedServerSpike,
  runWindowsStartupSpike,
  sanitizeWindowsPowerShellEnv,
} from './windows-startup-lnk.mjs';

test('spike:SP-5-windows-lnk', async () => {
  const env = sanitizeWindowsPowerShellEnv({ PATH: 'x', PSModulePath: 'y' });
  assert.equal('PSModulePath' in env, false);
  assert.equal(env.PATH, 'x');

  const startupFolder = resolveWindowsStartupFolder({
    APPDATA: 'C:\\Users\\TestUser\\AppData\\Roaming',
  });
  assert.equal(
    startupFolder,
    'C:\\Users\\TestUser\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup',
  );

  const res = await runWindowsStartupSpike();
  if (process.platform === 'win32') {
    assert.equal(res.skipped, false);
    assert.equal(res.realStartupPathMatchesDotNet, true);
    assert.equal(res.shortcutCreated, true);
    assert.equal(res.shortcutProperties.windowStyle, 7);
    assert.equal(res.shortcutProperties.argumentsValid, true);
    assert.equal(res.shortcutProperties.workingDirectoryValid, true);
    assert.equal(res.shortcutProperties.targetPathValid, true);
    assert.equal(res.envTransmissionViaLauncher.dataPassed, true);
    assert.equal(res.envTransmissionViaLauncher.configPassed, true);
    assert.equal(res.shortcutRemoved, true);
    assert.equal(res.cleanupVerified, true);
  } else {
    assert.equal(res.skipped, true);
  }
});

test('spike:SP-5-detached-headless', async () => {
  const res = await runDetachedServerSpike();
  if (process.platform === 'win32') {
    assert.equal(res.skipped, false);
    assert.equal(res.launcherExitedCleanly, true);
    assert.equal(res.serverAliveAfterLauncherExit, true);
    assert.equal(res.serverReceivedPlexusData, true);
    assert.equal(res.serverReceivedPlexusConfigDir, true);
    assert.equal(res.serverStoppedCleanly, true);
    assert.equal(res.cleanupVerified, true);
  } else {
    // POSIX can also run the detached headless check or mark skipped
    assert.equal(typeof res.skipped, 'boolean');
  }
});

test('spike:SP-5-posix-units', async () => {
  // macOS launchd plist generator checks
  const plistXml = generateLaunchdPlist({
    label: 'plexus.server',
    nodePath: '/usr/local/bin/node',
    plexusBinPath: '/usr/local/lib/node_modules/plexus/bin/plexus.js',
    dataDir: '/Users/test/plexus-data',
    configDir: '/Users/test/.config/plexus',
    foreground: true,
  });

  assert.match(plistXml, /<key>Label<\/key>\s*<string>plexus\.server<\/string>/);
  assert.match(plistXml, /<string>\/usr\/local\/bin\/node<\/string>/);
  assert.match(plistXml, /<string>start<\/string>/);
  assert.match(plistXml, /<string>--foreground<\/string>/);
  assert.match(plistXml, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(plistXml, /<key>KeepAlive<\/key>\s*<false\/>/);
  assert.match(plistXml, /<key>PLEXUS_DATA<\/key>\s*<string>\/Users\/test\/plexus-data<\/string>/);
  assert.match(plistXml, /<key>PLEXUS_CONFIG_DIR<\/key>\s*<string>\/Users\/test\/\.config\/plexus<\/string>/);

  const uid = resolveMacosUid();
  assert.equal(typeof uid, 'number');

  // Linux systemd unit generator checks
  const unitText = generateSystemdServiceUnit({
    description: 'Plexus local work assistant server',
    nodePath: '/usr/bin/node',
    plexusBinPath: '/usr/lib/node_modules/plexus/bin/plexus.js',
    dataDir: '/home/test/plexus-data',
    configDir: '/home/test/.config/plexus',
    foreground: true,
  });

  assert.match(unitText, /\[Unit\]/);
  assert.match(unitText, /Description=Plexus local work assistant server/);
  assert.match(unitText, /Type=exec/);
  assert.match(unitText, /Environment="PLEXUS_DATA=\/home\/test\/plexus-data"/);
  assert.match(unitText, /Environment="PLEXUS_CONFIG_DIR=\/home\/test\/\.config\/plexus"/);
  assert.match(unitText, /ExecStart=\/usr\/bin\/node \/usr\/lib\/node_modules\/plexus\/bin\/plexus\.js start --foreground/);
  assert.match(unitText, /\[Install\]/);
  assert.match(unitText, /WantedBy=default\.target/);

  // Companion script runs (guarded by platform)
  const macRes = await runMacosLaunchctlSpike();
  if (process.platform === 'darwin') {
    assert.equal(macRes.skipped, false);
  } else {
    assert.equal(macRes.skipped, true);
  }

  const linuxRes = await runLinuxSystemdSpike();
  if (process.platform === 'linux') {
    assert.equal(linuxRes.skipped, false);
  } else {
    assert.equal(linuxRes.skipped, true);
  }
});
