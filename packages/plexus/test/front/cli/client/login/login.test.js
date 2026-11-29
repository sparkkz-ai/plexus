// PK-2: start at login (api cli.md section 6.2). Each platform's login item
// is written into a temporary home and removed again; `launchctl`,
// `systemctl` and PowerShell (`WScript.Shell`) are injected and stubbed, so
// no real login item is touched.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createLoginItem } from "../../../../../src/front/cli/client/login/index.js";
import { createTempFolders, onlyOn } from "../../../../helpers/index.js";

const NODE = "/opt/node/bin/node";
const BIN = "/opt/plexus/bin/plexus.js";

/** @param {string} file */
async function exists(file) {
  return fs.stat(file).then(
    () => true,
    () => false,
  );
}

/**
 * A temporary home, data and config folder and a login item for `platform`
 * whose system calls are recorded instead of run.
 * @param {import("node:test").TestContext} t
 * @param {NodeJS.Platform} platform
 */
async function setup(t, platform) {
  const folders = await createTempFolders(t);
  const home = path.join(folders.rootDir, "home");
  await fs.mkdir(home, { recursive: true });
  /** @type {Record<string, string>} */
  const env =
    platform === "win32" ? { APPDATA: path.join(home, "Roaming") } : {};
  /** @type {{ file: string, args: string[], input?: string }[]} */
  const calls = [];
  /**
   * @param {string} file
   * @param {string[]} args
   * @param {string} [input]
   */
  const run = async (file, args, input) => {
    calls.push({ file, args, input });
    // WScript.Shell saves the shortcut; the stub writes a placeholder.
    if (file === "powershell.exe" && input) {
      await fs.writeFile(JSON.parse(input).lnkPath, "lnk");
    }
    return { stdout: "", stderr: "" };
  };
  const item = createLoginItem({
    platform,
    homedir: home,
    env,
    run,
    nodePath: NODE,
    plexusBin: BIN,
    uid: 501,
  });
  const defaultConfig =
    platform === "darwin"
      ? path.join(home, "Library", "Application Support", "plexus")
      : platform === "win32"
        ? path.join(env.APPDATA, "plexus")
        : path.join(home, ".config", "plexus");
  const f = { data: folders.dataDir, config: defaultConfig };
  const custom = { data: folders.dataDir, config: folders.configDir };
  return { ...folders, home, env, calls, item, f, custom };
}

onlyOn(
  "darwin",
  "plan:PK-2-1 macOS: the launchd agent is written, bootstrapped and removed; re-runs are no-ops",
  async (/** @type {import("node:test").TestContext} */ t) => {
    const s = await setup(t, "darwin");
    const plist = path.join(
      s.home,
      "Library",
      "LaunchAgents",
      "plexus.server.plist",
    );

    assert.equal(await s.item.exists(s.f), false);
    await s.item.install(s.f);
    assert.equal(await exists(plist), true);
    assert.equal(await s.item.exists(s.f), true);
    assert.deepEqual(
      s.calls.map((c) => [c.file, ...c.args]),
      [["launchctl", "bootstrap", "gui/501", plist]],
    );

    await s.item.install(s.f);
    assert.equal(s.calls.length, 1);

    await s.item.remove(s.f);
    assert.equal(await exists(plist), false);
    assert.equal(await s.item.exists(s.f), false);
    assert.deepEqual(
      [s.calls[1].file, ...s.calls[1].args],
      ["launchctl", "bootout", "gui/501/plexus.server"],
    );

    await s.item.remove(s.f);
    assert.equal(s.calls.length, 2);
  },
);

onlyOn(
  "linux",
  "plan:PK-2-2 Linux: the systemd user unit is written, enabled and removed; re-runs are no-ops",
  async (/** @type {import("node:test").TestContext} */ t) => {
    const s = await setup(t, "linux");
    const unit = path.join(
      s.home,
      ".config",
      "systemd",
      "user",
      "plexus.service",
    );

    assert.equal(await s.item.exists(s.f), false);
    await s.item.install(s.f);
    assert.equal(await exists(unit), true);
    assert.equal(await s.item.exists(s.f), true);
    assert.deepEqual(
      s.calls.map((c) => [c.file, ...c.args]),
      [
        ["systemctl", "--user", "daemon-reload"],
        ["systemctl", "--user", "enable", "plexus.service"],
      ],
    );

    await s.item.install(s.f);
    assert.equal(s.calls.length, 2);

    await s.item.remove(s.f);
    assert.equal(await exists(unit), false);
    assert.equal(await s.item.exists(s.f), false);
    assert.deepEqual(
      s.calls.slice(2).map((c) => [c.file, ...c.args]),
      [
        ["systemctl", "--user", "disable", "plexus.service"],
        ["systemctl", "--user", "daemon-reload"],
      ],
    );

    await s.item.remove(s.f);
    assert.equal(s.calls.length, 4);
  },
);

onlyOn(
  "win32",
  "plan:PK-2-3 Windows: Plexus.lnk and its launcher are written and removed; re-runs are no-ops",
  async (/** @type {import("node:test").TestContext} */ t) => {
    const s = await setup(t, "win32");
    const lnk = path.join(
      s.env.APPDATA,
      "Microsoft",
      "Windows",
      "Start Menu",
      "Programs",
      "Startup",
      "Plexus.lnk",
    );
    const launcher = path.join(s.f.data, ".plexus", "start-login.mjs");

    assert.equal(await s.item.exists(s.f), false);
    await s.item.install(s.f);
    assert.equal(await exists(lnk), true);
    assert.equal(await exists(launcher), true);
    assert.equal(await s.item.exists(s.f), true);
    assert.equal(s.calls.length, 1);
    assert.equal(s.calls[0].file, "powershell.exe");
    const payload = JSON.parse(s.calls[0].input ?? "{}");
    assert.equal(payload.lnkPath, lnk);
    assert.equal(payload.targetPath, NODE);
    assert.equal(payload.arguments, `"${launcher}"`);
    assert.equal(payload.windowStyle, 7);

    await s.item.install(s.f);
    assert.equal(s.calls.length, 1);

    await s.item.remove(s.f);
    assert.equal(await exists(lnk), false);
    assert.equal(await exists(launcher), false);
    assert.equal(await s.item.exists(s.f), false);

    await s.item.remove(s.f);
    assert.equal(s.calls.length, 1);
  },
);

test("plan:PK-2-4 the macOS agent runs plexus start --foreground with PLEXUS_DATA, and PLEXUS_CONFIG_DIR only when set", async (t) => {
  const s = await setup(t, "darwin");
  const plist = path.join(
    s.home,
    "Library",
    "LaunchAgents",
    "plexus.server.plist",
  );
  await s.item.install(s.f);
  let text = await fs.readFile(plist, "utf8");
  assert.match(text, /<key>Label<\/key>\s*<string>plexus\.server<\/string>/);
  assert.match(
    text,
    /<string>\/opt\/node\/bin\/node<\/string>\s*<string>\/opt\/plexus\/bin\/plexus\.js<\/string>\s*<string>start<\/string>\s*<string>--foreground<\/string>/,
  );
  assert.match(text, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(text, /<key>KeepAlive<\/key>\s*<false\/>/);
  assert.ok(text.includes("<key>PLEXUS_DATA</key>"));
  assert.ok(text.includes(`<string>${s.f.data}</string>`));
  assert.ok(!text.includes("PLEXUS_CONFIG_DIR"));

  await s.item.remove(s.f);
  await s.item.install(s.custom);
  text = await fs.readFile(plist, "utf8");
  assert.ok(text.includes("<key>PLEXUS_CONFIG_DIR</key>"));
  assert.ok(text.includes(`<string>${s.configDir}</string>`));
});

test("plan:PK-2-5 the systemd unit runs plexus start --foreground with PLEXUS_DATA, and PLEXUS_CONFIG_DIR only when set", async (t) => {
  const s = await setup(t, "linux");
  const unit = path.join(
    s.home,
    ".config",
    "systemd",
    "user",
    "plexus.service",
  );
  // Fixed POSIX folders with a space: the unit is the only place they appear,
  // and the expected text does not depend on the runner's path separator.
  const data = "/srv/plexus data";
  const defaults = { data, config: s.f.config };
  await s.item.install(defaults);
  let text = await fs.readFile(unit, "utf8");
  assert.ok(
    text.includes(`ExecStart="${NODE}" "${BIN}" start --foreground\n`),
    text,
  );
  assert.ok(
    text.includes(`Environment="PLEXUS_DATA=/srv/plexus data"\n`),
    text,
  );
  assert.ok(!text.includes("PLEXUS_CONFIG_DIR"));
  assert.ok(text.includes("WantedBy=default.target"));

  await s.item.remove(defaults);
  await s.item.install({ data, config: "/srv/plexus config" });
  text = await fs.readFile(unit, "utf8");
  assert.ok(
    text.includes(`Environment="PLEXUS_CONFIG_DIR=/srv/plexus config"\n`),
    text,
  );
});

test("plan:PK-2-6 the Windows launcher sets PLEXUS_DATA, PLEXUS_CONFIG_DIR when set, and runs plexus start", async (t) => {
  const s = await setup(t, "win32");
  const launcher = path.join(s.f.data, ".plexus", "start-login.mjs");
  await s.item.install(s.f);
  let text = await fs.readFile(launcher, "utf8");
  assert.ok(
    text.includes(`process.env.PLEXUS_DATA = ${JSON.stringify(s.f.data)};`),
    text,
  );
  assert.ok(!text.includes("PLEXUS_CONFIG_DIR"));
  assert.ok(text.includes(JSON.stringify(pathToFileURL(BIN).href)), text);
  assert.ok(text.includes(`"start"`));
  assert.ok(!text.includes("--foreground"));

  await s.item.remove(s.f);
  await s.item.install(s.custom);
  text = await fs.readFile(launcher, "utf8");
  assert.ok(
    text.includes(
      `process.env.PLEXUS_CONFIG_DIR = ${JSON.stringify(s.configDir)};`,
    ),
    text,
  );
});
