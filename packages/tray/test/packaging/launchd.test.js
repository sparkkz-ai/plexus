// fix:tray-launchd the tray's launchd agent restarts it unless it exited 0.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { renderPlist } from "../../launchd/install.mjs";

test("fix:tray-launchd the plist runs the app's own executable, restarts on a non-zero exit only, throttled to 30 s", async () => {
  const template = await readFile(
    fileURLToPath(
      new URL("../../launchd/plexus.tray.plist.template", import.meta.url),
    ),
    "utf8",
  );
  const plist = renderPlist(template, "/Users/u/Applications/PlexusV1.app");
  assert.match(plist, /<string>plexus\.tray<\/string>/);
  assert.match(
    plist,
    /<string>\/Users\/u\/Applications\/PlexusV1\.app\/Contents\/MacOS\/Plexus<\/string>/,
  );
  assert.match(plist, /RunAtLoad<\/key>\s*<true\/>/);
  assert.match(
    plist,
    /KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>/,
  );
  assert.match(plist, /ThrottleInterval<\/key>\s*<integer>30</);
  assert.ok(!plist.includes("{{"));
});
