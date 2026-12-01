// The tray main process with its real dependencies: the data folder as the
// CLI resolves it, the core's secret store, the system clock and timers, and
// `plexus start` run with the core's own `bin/plexus.js`. The Electron side
// (icon, menu, notifications, log) is passed in as `shell` and `log`.
// Start at login is the core's login item (ux/tray.md section 9,
// constraint 6); the tray registers none of its own.

import { execFile } from "node:child_process";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { createSecretStore, dataDir } from "./core.js";
import { createTray } from "./tray.js";

const BIN = fileURLToPath(
  new URL("../../../plexus/bin/plexus.js", import.meta.url),
);

export { createLoginItem } from "./core.js";
export { createMenu } from "./menu.js";
export { STATES, statusLine } from "./states.js";
export { createTray } from "./tray.js";

/**
 * Runs `plexus start` for the data folder. Under Electron, `process.execPath`
 * is the Electron binary, which runs as Node with `ELECTRON_RUN_AS_NODE`.
 * @param {string} data
 * @param {Record<string, string | undefined>} env
 * @returns {Promise<import("./tray.js").StartResult>}
 */
export function runPlexusStart(data, env) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [BIN, "start", "--data", data],
      { env: { ...env, ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true },
      (err, stdout, stderr) => {
        const code =
          err && typeof (/** @type {any} */ (err).code) === "number"
            ? /** @type {any} */ (err).code
            : err
              ? 1
              : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

/**
 * @param {{ shell: import("./tray.js").Shell, log: (line: string) => void }} o
 */
export async function createTrayMain(o) {
  const env = process.env;
  const data = await dataDir({
    env,
    platform: process.platform,
    homedir: os.homedir(),
    cwd: process.cwd(),
  });
  const store = createSecretStore();
  const tray = createTray({
    data,
    secrets: { get: (account) => store.get(account) },
    clock: { nowMs: () => Date.now() },
    timers: {
      setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
      clearTimeout: (h) => clearTimeout(h),
    },
    shell: o.shell,
    log: o.log,
    runStart: () => runPlexusStart(data, env),
  });
  return { tray, data };
}
