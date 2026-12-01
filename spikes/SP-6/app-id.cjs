'use strict';
// The spec says only "derived from the package name" (ux/tray.md section 9).
// Rule used here: drop the leading "@" of a scoped name and turn "/" into ".".
function appUserModelId(packageName) {
  return String(packageName).replace(/^@/, '').replace(/\//g, '.');
}
module.exports = { appUserModelId };
