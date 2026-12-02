"use strict";
const { execFile } = require("node:child_process");
const path = require("node:path");

// electron-builder with `identity: null` leaves an ad-hoc signature whose
// identifier is "Electron", and macOS then refuses notifications (SP-6).
// Signing again with the bundle id as identifier fixes that; no Apple
// Developer account is needed.

/** @param {string} app @param {string} bundleId */
function codesignArgs(app, bundleId) {
  return ["--force", "--deep", "--sign", "-", "--identifier", bundleId, app];
}

/** @param {string} cmd @param {string[]} args @returns {Promise<void>} */
function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, (err, _out, stderr) =>
      err
        ? reject(new Error(`${cmd} failed: ${stderr || err.message}`))
        : resolve(),
    );
  });
}

/**
 * electron-builder `afterSign` hook; runs for the mac target only.
 * @param {any} context @param {{ run: (cmd: string, args: string[]) => unknown }} [deps]
 */
async function afterSign(context, deps = { run }) {
  if (context.electronPlatformName !== "darwin") return;
  const { id, productFilename } = context.packager.appInfo;
  const app = path.join(context.appOutDir, `${productFilename}.app`);
  await deps.run("codesign", codesignArgs(app, id));
}

module.exports = { codesignArgs, afterSign };
