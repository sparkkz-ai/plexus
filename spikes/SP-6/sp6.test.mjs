import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  TOAST_CLSID,
  appUserModelId,
  builderArgs,
  findConsoleChildren,
  interpretEvents,
  npmInvocation,
  parseResults,
  peSubsystem,
} from './lib.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

test('spike:SP-6-6 a toast button arrives as a click with its arguments, a body click does not', () => {
  const button = [{ event: 'handleActivation', detail: { type: 'click', arguments: 'approve' } }];
  const body = [{ event: 'handleActivation', detail: { type: 'click', arguments: 'body' } }];
  assert.equal(interpretEvents(button).toastButtonsReachHandleActivation, 'yes');
  assert.equal(interpretEvents(body).toastButtonsReachHandleActivation, 'partly');
});

test('spike:SP-6-1 AppUserModelID is derived from the package name and used as appId', () => {
  assert.equal(appUserModelId('@plexus/tray'), 'plexus.tray');
  assert.equal(appUserModelId('plexus-tray'), 'plexus-tray');
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  assert.equal(require('./electron-builder.config.cjs').appId, appUserModelId(pkg.name));
});

test('spike:SP-6-2 installer include carries the same ToastActivatorCLSID as the runner checks', () => {
  const nsh = fs.readFileSync(path.join(dir, 'build', 'installer.nsh'), 'utf8');
  assert.ok(nsh.includes(`"${TOAST_CLSID}"`));
  assert.ok(nsh.includes('!macro customInstall'));
});

test('spike:SP-6-3 build and npm command lines are argument arrays without a shell', () => {
  const args = builderArgs('signed-installer', dir);
  assert.equal(args[0], path.join(dir, 'node_modules', 'electron-builder', 'cli.js'));
  assert.ok(args.includes('--prepackaged'));
  assert.ok(args.includes(path.join('dist', 'signed-app', 'win-unpacked')));
  assert.throws(() => builderArgs('nope', dir));
  const npm = npmInvocation('/x/bin/node', ['ci']);
  assert.equal(npm.file, '/x/bin/node');
  assert.deepEqual(npm.args.slice(1), ['ci']);
  assert.ok(npm.args[0].endsWith(path.join('node_modules', 'npm', 'bin', 'npm-cli.js')));
});

test('spike:SP-6-4 PE subsystem and console child detection', () => {
  const buf = Buffer.alloc(0x200);
  buf.writeUInt16LE(0x5a4d, 0);
  buf.writeUInt32LE(0x80, 0x3c);
  buf.write('PE\0\0', 0x80, 'latin1');
  buf.writeUInt16LE(2, 0x80 + 24 + 68);
  assert.equal(peSubsystem(buf), 2);
  assert.equal(peSubsystem(Buffer.from('nope')), null);

  const procs = [
    { ProcessId: 10, ParentProcessId: 1, Name: 'Tray.exe' },
    { ProcessId: 11, ParentProcessId: 10, Name: 'Tray.exe' },
    { ProcessId: 12, ParentProcessId: 10, Name: 'conhost.exe' },
    { ProcessId: 13, ParentProcessId: 99, Name: 'conhost.exe' },
  ];
  const found = findConsoleChildren(procs, 'tray.exe');
  assert.deepEqual(found.appPids, [10, 11]);
  assert.deepEqual(found.consoleChildren.map((p) => p.ProcessId), [12]);
});

test('spike:SP-6-5 results file is parsed and interpreted', () => {
  const sample = JSON.stringify([
    { t: 'a', event: 'start', detail: null },
    { t: 'b', event: 'notification shown', detail: null },
    { t: 'c', event: 'handleActivation', detail: { type: 'action', arguments: 'approve' } },
    { t: 'd', event: 'tray right-click', detail: null },
  ]);
  const events = parseResults(sample);
  assert.equal(events.length, 4);
  assert.deepEqual(interpretEvents(events), {
    toastButtonsReachHandleActivation: 'yes',
    leftClickReachesTrayWithContextMenu: 'no',
  });
  assert.equal(interpretEvents([]).toastButtonsReachHandleActivation, 'not tested');
  assert.equal(
    interpretEvents([{ event: 'notification shown' }], { ownerClickedApprove: true }).toastButtonsReachHandleActivation,
    'no',
  );
  assert.throws(() => parseResults('{}'));
});
