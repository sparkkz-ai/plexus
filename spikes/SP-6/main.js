'use strict';
// SP-6 spike app: tray events and notification buttons. No window, no product code.
const { app, Tray, Menu, Notification, nativeImage } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const APP_USER_MODEL_ID = require('./app-id.cjs').appUserModelId(
  require('./package.json').name,
);
const TIMEOUT_MS = Number(process.env.SP6_TIMEOUT_MS) || 300_000;
const resultsDir =
  process.env.SP6_RESULTS_DIR || path.join(os.tmpdir(), 'plexus-sp6');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const resultsFile = path.join(resultsDir, `${process.platform}-${stamp}.json`);
const events = [];

function log(event, detail) {
  events.push({ t: new Date().toISOString(), event, detail: detail ?? null });
  fs.mkdirSync(resultsDir, { recursive: true });
  const tmp = `${resultsFile}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(events, null, 2)}\n`);
  fs.renameSync(tmp, resultsFile);
}

function crc32(buf) {
  let c;
  let crc = 0xffffffff;
  for (const byte of buf) {
    c = (crc ^ byte) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function solidPng(size, [r, g, b, a]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const row = Buffer.concat([
    Buffer.from([0]),
    Buffer.from(Array.from({ length: size }, () => [r, g, b, a]).flat()),
  ]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function toastXml() {
  return [
    '<toast activationType="foreground" launch="body" scenario="reminder">',
    '<visual><binding template="ToastGeneric">',
    '<text>SP-6 spike</text><text>Click Approve or Reject</text>',
    '</binding></visual>',
    '<actions>',
    '<action content="Approve" arguments="approve" activationType="foreground"/>',
    '<action content="Reject" arguments="reject" activationType="foreground"/>',
    '</actions></toast>',
  ].join('');
}

let current;
function showNotification() {
  const isWin = process.platform === 'win32';
  current = new Notification(
    isWin
      ? { toastXml: toastXml() }
      : {
          title: 'SP-6 spike',
          body: 'Click Approve or Reject',
          actions: [
            { type: 'button', text: 'Approve' },
            { type: 'button', text: 'Reject' },
          ],
        },
  );
  current.on('show', () => log('notification shown'));
  current.on('click', () => log('body clicked', { via: 'instance click' }));
  current.on('action', (_e, index) =>
    log('action', { index, button: ['Approve', 'Reject'][index] ?? null }),
  );
  current.on('close', () => log('closed'));
  current.on('failed', (_e, error) => log('failed', { error: String(error) }));
  try {
    current.show();
  } catch (error) {
    log('failed', { error: String(error), thrown: true });
  }
}

function finish(reason) {
  log('exit', { reason });
  app.exit(0);
}

app.setAppUserModelId(APP_USER_MODEL_ID);
if (app.dock) app.dock.hide();

app.whenReady().then(() => {
  log('start', {
    electron: process.versions.electron,
    platform: process.platform,
    arch: process.arch,
    appUserModelId: APP_USER_MODEL_ID,
    execPath: process.execPath,
    isPackaged: app.isPackaged,
    notificationSupported: Notification.isSupported(),
    resultsFile,
  });

  if (process.platform === 'win32') {
    Notification.handleActivation((details) => {
      log('handleActivation', details);
      if (details.type === 'click') log('body clicked', { via: 'handleActivation' });
      if (details.type === 'action')
        log('action', { arguments: details.arguments, actionIndex: details.actionIndex });
    });
  }

  const tray = new Tray(
    nativeImage.createFromBuffer(solidPng(32, [30, 120, 220, 255])),
  );
  tray.setToolTip('SP-6 spike');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: 'Show test notification',
        click: () => {
          log('menu item clicked', { item: 'Show test notification' });
          showNotification();
        },
      },
      { label: 'Quit', click: () => finish('quit') },
    ]),
  );
  for (const name of ['click', 'right-click', 'double-click']) {
    tray.on(name, (_e, bounds) => log(`tray ${name}`, { bounds }));
  }

  // A reminder toast stays until dismissed; repeat it so a missed one can be tried again.
  setTimeout(showNotification, 5000);
  for (let i = 1; i <= 8; i += 1) setTimeout(showNotification, 5000 + i * 25_000);
  setTimeout(() => finish('timeout'), TIMEOUT_MS);
});
