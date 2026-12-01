// Run on Windows: node spikes/SP-6/run-windows.mjs [--with-test-signed]
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import {
  EXE_NAME,
  PRODUCT_NAME,
  TOAST_CLSID,
  appUserModelId,
  builderArgs,
  findConsoleChildren,
  interpretEvents,
  npmInvocation,
  parseResults,
  peSubsystem,
  renderMarkdown,
} from './lib.mjs';

const spikeDir = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(spikeDir, 'package.json'), 'utf8'));
const PS = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const propsScript = path.join(spikeDir, 'build', 'shortcut-props.ps1');
const appResultsDir = path.join(os.tmpdir(), 'plexus-sp6');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(file, args, options = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024, cwd: spikeDir, ...options }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout), stderr: String(stderr), error });
    });
  });
}

function powershell(command, env = {}) {
  // Started from PowerShell 7, the inherited PSModulePath hides Windows PowerShell's own modules (no Cert: drive).
  const childEnv = { ...process.env, ...env };
  delete childEnv.PSModulePath;
  return run(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], { env: childEnv });
}

async function retryRm(target) {
  for (let i = 0; i < 10; i++) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    } catch (error) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      await sleep(500);
    }
  }
}

async function build(kind) {
  const r = await run(process.execPath, builderArgs(kind, spikeDir));
  if (r.code !== 0) throw new Error(`build ${kind} failed:\n${r.stdout}\n${r.stderr}`);
}

async function sign(file, thumbprint) {
  const r = await powershell(
    "(Set-AuthenticodeSignature -FilePath $env:SP6_FILE -Certificate (Get-Item ('Cert:\\CurrentUser\\My\\' + $env:SP6_THUMB)) -HashAlgorithm SHA256).Status.ToString()",
    { SP6_FILE: file, SP6_THUMB: thumbprint },
  );
  return r.stdout.trim();
}

async function readShortcut(lnk) {
  const r = await run(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', propsScript, '-Mode', 'get', '-Link', lnk]);
  if (r.code !== 0) return { error: r.stderr.trim() || r.stdout.trim() };
  return JSON.parse(r.stdout);
}

async function listProcesses() {
  const r = await powershell('Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress');
  const parsed = JSON.parse(r.stdout || '[]');
  return Array.isArray(parsed) ? parsed : [parsed];
}

function latestResults() {
  if (!fs.existsSync(appResultsDir)) return null;
  const files = fs.readdirSync(appResultsDir).filter((f) => f.endsWith('.json')).sort();
  if (!files.length) return null;
  try {
    return { file: files.at(-1), events: parseResults(fs.readFileSync(path.join(appResultsDir, files.at(-1)), 'utf8')) };
  } catch {
    return null;
  }
}

async function waitFor(predicate, timeoutMs, stepMs = 1000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = predicate();
    if (value) return value;
    await sleep(stepMs);
  }
  return null;
}

async function killApp() {
  await run('taskkill.exe', ['/IM', EXE_NAME, '/F']);
  await sleep(1000);
}

const paths = {
  shortcut: path.join(process.env.APPDATA ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${PRODUCT_NAME}.lnk`),
  installDir: path.join(process.env.LOCALAPPDATA ?? '', 'Programs', pkg.name.replace('/', '')),
};


/** Registered installs of the spike (HKCU uninstall keys), so a stale key left by an earlier run is visible and removable. */
async function registeredInstalls({ remove = false } = {}) {
  const script = `$k = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
$found = @()
Get-ChildItem $k -ErrorAction SilentlyContinue | ForEach-Object {
  $p = Get-ItemProperty $_.PSPath
  if ($p.DisplayName -eq $env:SP6_NAME) {
    $found += [pscustomobject]@{ key = $_.PSChildName; installLocation = $p.InstallLocation; uninstallString = $p.UninstallString }
    if ($env:SP6_REMOVE -eq '1') { Remove-Item $_.PSPath -Recurse -Force }
  }
}
ConvertTo-Json -InputObject @($found) -Compress`;
  const out = await powershell(script, { SP6_NAME: PRODUCT_NAME, SP6_REMOVE: remove ? '1' : '0' });
  try {
    return JSON.parse(out.stdout.trim() || '[]');
  } catch {
    return [{ unreadable: out.stdout.trim().slice(0, 300) }];
  }
}

/** Where the spike exe actually is, if the installer put it somewhere unexpected. */
async function findExe() {
  const out = await powershell(
    `Get-ChildItem -Path $env:LOCALAPPDATA, $env:ProgramFiles -Recurse -Filter $env:SP6_EXE -ErrorAction SilentlyContinue | Select-Object -First 5 -ExpandProperty FullName`,
    { SP6_EXE: EXE_NAME },
  );
  return out.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

async function uninstall() {
  await killApp();
  const uninstaller = path.join(paths.installDir, `Uninstall ${PRODUCT_NAME}.exe`);
  if (fs.existsSync(uninstaller)) {
    await run(uninstaller, ['/S']);
    await waitFor(() => !fs.existsSync(path.join(paths.installDir, EXE_NAME)), 30000);
  }
  await retryRm(paths.installDir);
  await retryRm(paths.shortcut);
  await registeredInstalls({ remove: true });
}

/** Install one variant, check it, start it, and return the evidence. */
async function exerciseVariant(label, installer, { interactive, ask }) {
  const evidence = { label };
  fs.rmSync(appResultsDir, { recursive: true, force: true });
  evidence.registeredBeforeInstall = await registeredInstalls();
  const inst = await run(installer, ['/S']);
  evidence.installExitCode = inst.code;
  evidence.installerFile = installer;
  evidence.installerStdout = (inst.stdout ?? '').slice(0, 500);
  evidence.installerStderr = (inst.stderr ?? '').slice(0, 500);
  await waitFor(() => fs.existsSync(paths.shortcut), 60000);
  evidence.registeredAfterInstall = await registeredInstalls();
  if (!fs.existsSync(path.join(paths.installDir, EXE_NAME))) evidence.exeFoundElsewhere = await findExe();
  evidence.shortcutExists = fs.existsSync(paths.shortcut);
  evidence.installedExeExists = fs.existsSync(path.join(paths.installDir, EXE_NAME));
  if (evidence.shortcutExists) {
    evidence.shortcut = await readShortcut(paths.shortcut);
    evidence.shortcutHasAppUserModelId = evidence.shortcut.appUserModelId === appUserModelId(pkg.name);
    evidence.shortcutHasToastActivatorClsid = evidence.shortcut.toastActivatorClsid?.toUpperCase() === TOAST_CLSID;
  }
  const installedExe = path.join(paths.installDir, EXE_NAME);
  if (evidence.installedExeExists) {
    evidence.peSubsystem = peSubsystem(fs.readFileSync(installedExe));
    evidence.peSubsystemMeaning = evidence.peSubsystem === 2 ? 'Windows GUI: no console window' : 'console or unknown';
    const sig = await powershell('(Get-AuthenticodeSignature -LiteralPath $env:SP6_FILE).Status.ToString()', { SP6_FILE: installedExe });
    evidence.signatureStatus = sig.stdout.trim();
  }

  if (interactive) {
    console.log('\nThe app is installed. When you start it, a blue square icon appears in the tray (look under the ^ arrow if hidden).');
    console.log('About 5 seconds later a notification with Approve and Reject buttons appears. It stays until dismissed and repeats every 25 seconds.');
    console.log('Your two jobs: (1) click Approve on the notification, (2) left-click the blue tray icon. Then right-click it and choose Show test notification, to see the menu work (optional).');
    console.log('You have 5 minutes, and nothing is asked until then or until all three are done.');
    await ask('Press Enter when you are ready to start: ');
  }
  // Start the way a user would: open the Start Menu shortcut through Explorer.
  await run('explorer.exe', [paths.shortcut]);
  const started = await waitFor(() => latestResults()?.events.some((e) => e.event === 'start'), 20000);
  evidence.started = Boolean(started);
  const procs = await listProcesses();
  const { appPids, consoleChildren } = findConsoleChildren(procs, EXE_NAME);
  evidence.processCheck = { appPids, consoleChildren, how: 'Win32_Process: conhost, OpenConsole or cmd child of the app process' };
  evidence.noConsoleWindow = evidence.started && evidence.peSubsystem === 2 && consoleChildren.length === 0;

  let answers = {};
  if (interactive) {
    console.log('\nRunning. If no notification appears, open the Notification Center and check Do not disturb or Focus is off.');
    const seen = () => {
      const names = (latestResults()?.events ?? []).map((e) => e.event);
      const answered = names.includes('action') || names.includes('handleActivation');
      return answered && names.includes('tray click');
    };
    await waitFor(seen, 300000);
    let events = latestResults()?.events ?? [];
    const flags = {};
    if (!events.some((e) => e.event === 'action' || e.event === 'handleActivation')) {
      flags.ownerClickedApprove = /^y/i.test(await ask('No button click was recorded. Did you click Approve on the notification? [y/N] '));
    }
    if (!events.some((e) => e.event === 'tray click')) {
      flags.ownerLeftClicked = /^y/i.test(await ask('No left click on the tray icon was recorded. Did you left-click it? [y/N] '));
    }
    answers = interpretEvents(events, flags);
    evidence.appEvents = events;
    evidence.ownerFlags = flags;
  } else {
    evidence.appEvents = latestResults()?.events ?? [];
  }
  await killApp();
  evidence.startedAndStayedAliveUntilKill = evidence.started;
  await uninstall();
  evidence.cleanedUp = !fs.existsSync(paths.shortcut) && !fs.existsSync(path.join(paths.installDir, EXE_NAME));
  return { evidence, answers };
}

async function main() {
  const withSigned = process.argv.includes('--with-test-signed');
  if (process.platform !== 'win32') throw new Error('run-windows.mjs must run on Windows.');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => rl.question(q).catch(() => '');
  console.log('SP-6 Windows run. It builds, installs per-user (no admin), asks for a few clicks, then uninstalls.');
  if (withSigned) {
    console.log('--with-test-signed: it creates a self-signed code-signing certificate in your CurrentUser store.');
    console.log('To trust it, it imports the certificate into CurrentUser Root; Windows shows a security dialog (no admin needed). You may decline.');
  }
  if (fs.existsSync(paths.shortcut) || fs.existsSync(paths.installDir) || (await run('tasklist.exe', ['/FI', `IMAGENAME eq ${EXE_NAME}`])).stdout.includes(EXE_NAME)) {
    console.log('A previous spike install or process was found. Removing it first.');
    await uninstall();
  }

  console.log('\nInstalling dependencies in spikes/SP-6 (this can take a few minutes)...');
  if (!fs.existsSync(path.join(spikeDir, 'node_modules', 'electron-builder'))) {
    const npm = npmInvocation(process.execPath, ['ci']);
    const r = await run(npm.file, npm.args);
    if (r.code !== 0) throw new Error(`npm ci failed:\n${r.stdout}\n${r.stderr}`);
  }
  const electronVersion = JSON.parse(fs.readFileSync(path.join(spikeDir, 'node_modules', 'electron', 'package.json'), 'utf8')).version;

  const report = {
    hostname: os.hostname(),
    date: new Date().toISOString().slice(0, 10),
    osRelease: os.release(),
    node: process.version,
    electron: electronVersion,
    appUserModelId: appUserModelId(pkg.name),
    toastActivatorClsid: TOAST_CLSID,
    answers: {
      toastButtonsReachHandleActivation: 'not tested',
      leftClickReachesTrayWithContextMenu: 'not tested',
      unsignedBuildInstallsAndStartsWithoutConsole: 'not tested',
      testSignedBuildInstallsAndStartsWithoutConsole: withSigned ? 'not tested' : 'not tested (flag --with-test-signed not given)',
    },
    evidence: {},
  };
  let cert;
  try {
    console.log('\nBuilding the unsigned installer...');
    await build('unsigned');
    const unsigned = path.join(spikeDir, 'dist', 'unsigned', 'sp6-setup.exe');
    const out = await exerciseVariant('unsigned', unsigned, { interactive: true, ask });
    report.evidence.unsigned = out.evidence;
    Object.assign(report.answers, out.answers);
    const u = out.evidence;
    report.answers.unsignedBuildInstallsAndStartsWithoutConsole =
      u.installExitCode === 0 && u.shortcutExists && u.started ? (u.noConsoleWindow ? 'yes' : 'no') : 'no';
    report.answers.shortcutCarriesAppUserModelIdAndToastActivatorClsid =
      u.shortcutHasAppUserModelId && u.shortcutHasToastActivatorClsid ? 'yes' : u.shortcutExists ? 'partly' : 'no';

    if (withSigned) {
      console.log('\nBuilding the test-signed installer...');
      const created = await powershell(
        "$c = New-SelfSignedCertificate -Subject 'CN=Plexus SP-6 Test' -Type CodeSigningCert -CertStoreLocation Cert:\\CurrentUser\\My; $c.Thumbprint",
      );
      const thumbprint = created.stdout.trim();
      if (!/^[0-9A-F]{40}$/i.test(thumbprint)) throw new Error(`could not create certificate: ${created.stderr}`);
      cert = thumbprint;
      const trustAnswer = await ask('Trust the test certificate (Windows will show a security dialog)? [y/N] ');
      const trusted = /^y/i.test(trustAnswer);
      if (trusted) {
        await powershell(
          "$p = Join-Path $env:TEMP 'sp6-test.cer'; Export-Certificate -Cert ('Cert:\\CurrentUser\\My\\' + $env:SP6_THUMB) -FilePath $p | Out-Null; Import-Certificate -FilePath $p -CertStoreLocation Cert:\\CurrentUser\\Root | Out-Null; Import-Certificate -FilePath $p -CertStoreLocation Cert:\\CurrentUser\\TrustedPublisher | Out-Null; Remove-Item $p",
          { SP6_THUMB: thumbprint },
        );
      }
      await build('signed-app');
      const appSig = await sign(path.join(spikeDir, 'dist', 'signed-app', 'win-unpacked', EXE_NAME), thumbprint);
      await build('signed-installer');
      const setup = path.join(spikeDir, 'dist', 'signed', 'sp6-setup.exe');
      const setupSig = await sign(setup, thumbprint);
      const s = await exerciseVariant('test-signed', setup, { interactive: false, ask });
      s.evidence.trustedByOwner = trusted ? 'yes' : 'skipped: owner declined trust (no admin needed, only a dialog)';
      s.evidence.signStatus = { appExe: appSig, installer: setupSig };
      report.evidence.testSigned = s.evidence;
      report.answers.testSignedBuildInstallsAndStartsWithoutConsole =
        s.evidence.installExitCode === 0 && s.evidence.shortcutExists && s.evidence.started ? (s.evidence.noConsoleWindow ? 'yes' : 'no') : 'no';
    }
  } catch (error) {
    report.error = error.message;
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await uninstall().catch(() => {});
    if (cert) {
      await powershell(
        "foreach ($s in 'My','Root','TrustedPublisher') { Remove-Item ('Cert:\\CurrentUser\\' + $s + '\\' + $env:SP6_THUMB) -ErrorAction SilentlyContinue }",
        { SP6_THUMB: cert },
      );
    }
    rl.close();
  }

  const stem = `windows-${report.hostname}-${report.date}`;
  fs.mkdirSync(path.join(spikeDir, 'results'), { recursive: true });
  fs.writeFileSync(path.join(spikeDir, 'results', `${stem}.json`), `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(path.join(spikeDir, 'results', `${stem}.md`), renderMarkdown(report));
  console.log('\nSummary');
  for (const [k, v] of Object.entries(report.answers)) console.log(`  ${k}: ${v}`);
  console.log(`\nResults written to spikes/SP-6/results/${stem}.json and .md. Now git add them and push.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
