"use strict";
const path = require("node:path");
const { appUserModelId } = require("../src/app-id.cjs");
const pkg = require("../package.json");
const { PRODUCT_NAME } = require("./constants.cjs");

// electron-builder's NSIS template writes appId into the Start Menu shortcut as
// the AppUserModelID; build/installer.nsh adds the ToastActivatorCLSID. The
// per-user install folder comes from the staged package.json `name`
// (build/stage.mjs), not from this file.
module.exports = {
  appId: appUserModelId(pkg.name),
  productName: PRODUCT_NAME,
  electronVersion: pkg.devDependencies.electron,
  // `directories.app` is the staged app; build.mjs passes it.
  directories: { output: "dist", buildResources: "build" },
  asar: false,
  publish: null,
  afterSign: path.join(__dirname, "adhoc-sign.cjs"),
  win: {
    target: [{ target: "nsis", arch: ["x64"] }],
    signAndEditExecutable: false,
  },
  nsis: {
    oneClick: true,
    perMachine: false,
    runAfterFinish: true,
    shortcutName: PRODUCT_NAME,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: an electron-builder macro
    artifactName: "Plexus-Setup-${version}.${ext}",
  },
  mac: {
    category: "public.app-category.productivity",
    target: [{ target: "dmg" }, { target: "zip" }],
    identity: null,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: an electron-builder macro
    artifactName: "Plexus-${version}-${arch}.${ext}",
  },
};
