// Installs the tray's launchd agent (macOS): `node install.mjs [app path]`.
// The agent restarts the tray whenever it exits non-zero (see app.js), and
// leaves it quit after the menu Quit (exit 0).

import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export const LABEL = "plexus.tray";

/** @param {string} s */
const xml = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** @param {string} homedir */
export const defaultApp = (homedir) =>
  path.join(homedir, "Applications", "PlexusV1.app");

/**
 * @param {string} template
 * @param {string} app the .app bundle
 */
export function renderPlist(template, app) {
  const exe = path.posix.join(app, "Contents", "MacOS", "Plexus");
  return template.replace("{{EXECUTABLE}}", xml(exe));
}

/** @param {{ app?: string, homedir?: string, uid?: number }} [o] */
export async function install(o = {}) {
  const homedir = o.homedir ?? os.homedir();
  const uid = o.uid ?? process.getuid?.() ?? 0;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const template = await readFile(
    path.join(here, "plexus.tray.plist.template"),
    "utf8",
  );
  const plist = path.join(homedir, "Library", "LaunchAgents", `${LABEL}.plist`);
  await mkdir(path.dirname(plist), { recursive: true });
  await writeFile(plist, renderPlist(template, o.app ?? defaultApp(homedir)));
  const run = promisify(execFile);
  // Not loaded yet on a first install: bootout then fails, which is fine.
  await run("launchctl", ["bootout", `gui/${uid}/${LABEL}`]).catch(() => {});
  await run("launchctl", ["bootstrap", `gui/${uid}`, plist]);
  return plist;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(await install({ app: process.argv[2] }));
}
