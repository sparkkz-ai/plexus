"use strict";
// The Windows AppUserModelID. ux/tray.md section 9 says only "derived from the
// package name": drop the leading "@" of a scoped name and turn "/" into ".",
// so `@sparkkz-ai/plexus-tray` gives `sparkkz-ai.plexus-tray`.

/** @param {string} packageName */
function appUserModelId(packageName) {
  return String(packageName).replace(/^@/, "").replace(/\//g, ".");
}

exports.appUserModelId = appUserModelId;
