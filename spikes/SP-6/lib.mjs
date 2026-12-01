// Pure helpers shared by run-windows.mjs, run-macos.mjs and the offline test.
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
export const { appUserModelId } = require('./app-id.cjs');

export const PRODUCT_NAME = 'Plexus Tray Spike';
export const EXE_NAME = `${PRODUCT_NAME}.exe`;
export const TOAST_CLSID = '{7D4F1C2E-8A53-4B6E-9C1D-5E2A6F0B3D17}';

/** electron-builder CLI arguments for the three build steps (argument arrays, no shell). */
export function builderArgs(kind, spikeDir) {
  const cli = path.join(spikeDir, 'node_modules', 'electron-builder', 'cli.js');
  const config = ['--config', 'electron-builder.config.cjs', '--publish', 'never'];
  const out = (name) => `--config.directories.output=dist/${name}`;
  const kinds = {
    unsigned: ['--win', 'nsis', '--x64', out('unsigned'), ...config],
    'signed-app': ['--win', 'dir', '--x64', out('signed-app'), ...config],
    'signed-installer': [
      '--prepackaged',
      path.join('dist', 'signed-app', 'win-unpacked'),
      '--win',
      'nsis',
      '--x64',
      out('signed'),
      ...config,
    ],
    'mac-dir': ['--mac', 'dir', out('mac'), ...config],
  };
  if (!kinds[kind]) throw new Error(`unknown build kind: ${kind}`);
  return [cli, ...kinds[kind]];
}

/** Run npm without a shell: node + npm-cli.js next to the node binary. */
export function npmInvocation(nodeExecPath, args) {
  const cli = path.join(
    path.dirname(nodeExecPath),
    'node_modules',
    'npm',
    'bin',
    'npm-cli.js',
  );
  return { file: nodeExecPath, args: [cli, ...args] };
}

/** PE subsystem: 2 = Windows GUI (no console window), 3 = console. */
export function peSubsystem(buf) {
  if (buf.length < 0x40 || buf.readUInt16LE(0) !== 0x5a4d) return null;
  const pe = buf.readUInt32LE(0x3c);
  if (buf.toString('latin1', pe, pe + 4) !== 'PE\0\0') return null;
  return buf.readUInt16LE(pe + 24 + 68);
}

/** Console host processes that are children of the app's own processes. */
export function findConsoleChildren(processes, exeName) {
  const wanted = exeName.toLowerCase();
  const pids = new Set(
    processes.filter((p) => p.Name?.toLowerCase() === wanted).map((p) => p.ProcessId),
  );
  const consoleNames = new Set(['conhost.exe', 'openconsole.exe', 'cmd.exe']);
  return {
    appPids: [...pids],
    consoleChildren: processes.filter(
      (p) => pids.has(p.ParentProcessId) && consoleNames.has(p.Name?.toLowerCase()),
    ),
  };
}

/** Turn the app's event array into yes/no/partly/not tested answers. */
export function interpretEvents(events, { ownerClickedApprove, ownerLeftClicked } = {}) {
  const names = events.map((e) => e.event);
  const has = (n) => names.includes(n);
  const activation = events.filter((e) => e.event === 'handleActivation');
  // Windows reports a toast button as type 'click' with the button's arguments; the toast body has 'body'.
  const isButton = (e) => e.detail?.type === 'action' || ['approve', 'reject'].includes(e.detail?.arguments);
  const actionActivated = activation.some(isButton);
  const bodyActivated = activation.some((e) => e.detail?.type === 'click' && !isButton(e));
  let toast = 'not tested';
  if (actionActivated) toast = 'yes';
  else if (bodyActivated) toast = 'partly';
  else if (has('failed')) toast = 'no';
  else if (has('notification shown') && ownerClickedApprove) toast = 'no';
  let leftClick = 'not tested';
  if (has('tray click')) leftClick = 'yes';
  else if (has('tray right-click') || ownerLeftClicked) leftClick = 'no';
  return {
    toastButtonsReachHandleActivation: toast,
    leftClickReachesTrayWithContextMenu: leftClick,
  };
}

export function parseResults(text) {
  const data = JSON.parse(text);
  if (!Array.isArray(data)) throw new Error('results file is not an array');
  return data;
}

export function renderMarkdown(report) {
  const lines = [
    `# SP-6 Windows results: ${report.hostname}, ${report.date}`,
    '',
    `Windows ${report.osRelease}, Node ${report.node}, Electron ${report.electron}`,
    '',
    '| Question | Answer |',
    '|---|---|',
  ];
  for (const [k, v] of Object.entries(report.answers)) lines.push(`| ${k} | ${v} |`);
  lines.push('', '## Evidence', '', '```json', JSON.stringify(report.evidence, null, 2), '```', '');
  return lines.join('\n');
}
