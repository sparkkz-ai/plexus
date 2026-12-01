'use strict';
const { appUserModelId } = require('./app-id.cjs');
const pkg = require('./package.json');

// electron-builder's NSIS template writes appId into the Start Menu shortcut as the
// AppUserModelID (WinShell::SetLnkAUMI). It has no option for the ToastActivatorCLSID;
// build/installer.nsh adds it after the shortcut exists.
module.exports = {
  appId: appUserModelId(pkg.name),
  productName: 'Plexus Tray Spike',
  directories: { output: 'dist', buildResources: 'build' },
  files: ['main.js', 'app-id.cjs', 'package.json'],
  win: { target: [{ target: 'nsis', arch: ['x64'] }], signAndEditExecutable: false },
  nsis: {
    oneClick: true,
    perMachine: false,
    runAfterFinish: false,
    artifactName: 'sp6-setup.exe',
    shortcutName: 'Plexus Tray Spike',
    deleteAppDataOnUninstall: true,
  },
  mac: { target: [{ target: 'dir', arch: [process.arch] }], identity: null },
};
