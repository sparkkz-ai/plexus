// TR-4a: packaging, tested without Electron or electron-builder: the
// AppUserModelID rule, the package pins, the electron-builder config, the
// staged app layout and the two workflows.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";

const require = createRequire(import.meta.url);
const tray = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const root = path.resolve(tray, "../..");
const pkg = require("../../package.json");
const { appUserModelId } = require("../../src/app-id.cjs");
const config = require("../../build/electron-builder.config.cjs");
const { TOAST_ACTIVATOR_CLSID } = require("../../build/constants.cjs");

/** @param {string} file */
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("plan:TR-4a-1 the AppUserModelID drops the leading @ and turns / into a dot", () => {
  assert.equal(
    appUserModelId("@sparkkz-ai/plexus-tray"),
    "sparkkz-ai.plexus-tray",
  );
  assert.equal(appUserModelId("plexus-tray"), "plexus-tray");
  assert.equal(appUserModelId(pkg.name), "sparkkz-ai.plexus-tray");
});

test("plan:TR-4a-2 package.json: main, build script and exact pins of the SP-6 versions", () => {
  assert.equal(pkg.main, "src/electron.js");
  assert.match(pkg.scripts.build, /^node build\/build\.mjs/);
  assert.equal(pkg.devDependencies.electron, "45.5.0");
  assert.equal(pkg.devDependencies["electron-builder"], "26.18.0");
  assert.equal(/** @type {any} */ (pkg).dependencies, undefined);
});

test("plan:TR-4a-3 builder config: per-user NSIS, appId is the AppUserModelID, mac dmg and zip unsigned", () => {
  assert.equal(config.appId, appUserModelId(pkg.name));
  assert.equal(config.productName, "Plexus");
  assert.equal(config.electronVersion, pkg.devDependencies.electron);
  assert.equal(config.directories.buildResources, "build");
  assert.equal(config.publish, null);
  assert.deepEqual(config.win.target, [{ target: "nsis", arch: ["x64"] }]);
  assert.equal(config.nsis.oneClick, true);
  assert.equal(config.nsis.perMachine, false);
  assert.equal(config.nsis.runAfterFinish, true);
  assert.equal(config.nsis.shortcutName, "Plexus");
  assert.equal(config.mac.identity, null);
  assert.deepEqual(
    config.mac.target.map((/** @type {any} */ t) => t.target),
    ["dmg", "zip"],
  );
});

test("plan:TR-4a-4 the installer adds the ToastActivatorCLSID to the Start Menu shortcut", () => {
  const nsh = fs.readFileSync(
    path.join(tray, "build", "installer.nsh"),
    "utf8",
  );
  assert.ok(nsh.includes(`"${TOAST_ACTIVATOR_CLSID}"`));
  assert.match(nsh, /customInstall/);
  assert.match(nsh, /shortcut-props\.ps1/);
  assert.match(nsh, /\$newStartMenuLink/);
  assert.match(TOAST_ACTIVATOR_CLSID, /^\{[0-9A-F-]{36}\}$/);
  assert.ok(fs.existsSync(path.join(tray, "build", "shortcut-props.ps1")));
});

test("plan:TR-4a-5 the build script picks electron-builder's arguments by platform, never publishing", async () => {
  const { builderArgs } = await import("../../build/build.mjs");
  const mac = builderArgs("darwin");
  assert.deepEqual(mac.slice(0, 3), ["--mac", "dmg", "zip"]);
  const win = builderArgs("win32");
  assert.deepEqual(win.slice(0, 3), ["--win", "nsis", "--x64"]);
  for (const args of [mac, win]) {
    assert.ok(args.join(" ").includes("--publish never"));
    assert.ok(args.includes("build/electron-builder.config.cjs"));
  }
});

test("plan:TR-4a-6 the staged app has the tray, the core and their dependencies, and its entry imports", async (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "px-"));
  t.after(() =>
    fs.rmSync(out, { recursive: true, force: true, maxRetries: 5 }),
  );
  const { stageApp } = await import("../../build/stage.mjs");
  stageApp({ root, out });
  const has = (/** @type {string} */ p) => fs.existsSync(path.join(out, p));
  const main = JSON.parse(
    fs.readFileSync(path.join(out, "package.json"), "utf8"),
  );
  assert.equal(main.main, "packages/tray/src/electron.js");
  assert.equal(main.name, "Plexus");
  assert.equal(main.version, pkg.version);
  for (const p of [
    "packages/tray/package.json",
    "packages/tray/src/electron.js",
    "packages/plexus/bin/plexus.js",
    "packages/plexus/package.json",
    "node_modules/yaml/package.json",
    "node_modules/ajv/package.json",
    "node_modules/plexus-plugin-sdk/package.json",
  ]) {
    assert.ok(has(p), p);
  }
  assert.equal(
    fs
      .lstatSync(path.join(out, "node_modules/plexus-plugin-sdk"))
      .isSymbolicLink(),
    false,
  );
  for (const p of [
    "packages/tray/test",
    "packages/plexus/test",
    "node_modules/electron",
  ]) {
    assert.equal(has(p), false, p);
  }
  const entry = pathToFileURL(
    path.join(out, "packages/tray/src/main/index.js"),
  ).href;
  await new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ["--input-type=module", "-e", `await import(${JSON.stringify(entry)})`],
      { cwd: out, timeout: 60000 },
      (err, _stdout, stderr) =>
        err ? reject(new Error(stderr)) : resolve(null),
    );
  });
});

test("plan:TR-4a-7 tray.yml builds both platforms on dispatch, v tags and tray PRs; ci.yml skips the Electron binary", () => {
  const wf = parse(read(".github/workflows/tray.yml"));
  assert.ok("workflow_dispatch" in wf.on);
  assert.deepEqual(wf.on.push.tags, ["v*"]);
  assert.ok(wf.on.pull_request.paths.includes("packages/tray/**"));
  const text = read(".github/workflows/tray.yml");
  assert.doesNotMatch(text, /ELECTRON_SKIP_BINARY_DOWNLOAD/);
  assert.match(text, /upload-artifact/);
  assert.match(text, /verify-windows\.mjs/);
  const runners = Object.values(wf.jobs).map(
    (j) => /** @type {any} */ (j)["runs-on"],
  );
  assert.ok(runners.some((r) => /^macos/.test(r)));
  assert.ok(runners.some((r) => /^windows/.test(r)));
  const ci = parse(read(".github/workflows/ci.yml"));
  assert.equal(ci.env.ELECTRON_SKIP_BINARY_DOWNLOAD, "1");
});

test("plan:FU-32-1 the mac afterSign hook runs codesign ad hoc with the appId as identifier, as an argument array", async () => {
  const { codesignArgs, afterSign } = require("../../build/adhoc-sign.cjs");
  assert.equal(
    path.basename(config.afterSign),
    "adhoc-sign.cjs",
    "afterSign is wired in the config",
  );
  assert.deepEqual(codesignArgs("/x/Plexus.app", "a.b"), [
    "--force",
    "--deep",
    "--sign",
    "-",
    "--identifier",
    "a.b",
    "/x/Plexus.app",
  ]);
  /** @type {Array<[string, string[]]>} */
  const calls = [];
  const context = (/** @type {string} */ platform) => ({
    electronPlatformName: platform,
    appOutDir: "/out",
    packager: {
      appInfo: { id: config.appId, productFilename: "Plexus" },
    },
  });
  await afterSign(context("darwin"), {
    run: (/** @type {string} */ cmd, /** @type {string[]} */ args) =>
      calls.push([cmd, args]),
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "codesign");
  assert.equal(
    calls[0][1][calls[0][1].indexOf("--identifier") + 1],
    config.appId,
  );
  assert.equal(calls[0][1].at(-1), path.join("/out", "Plexus.app"));
});

test("plan:FU-32-2 the hook does nothing for the Windows build", async () => {
  const { afterSign } = require("../../build/adhoc-sign.cjs");
  let ran = false;
  await afterSign(
    { electronPlatformName: "win32", appOutDir: "/out", packager: {} },
    {
      run: () => {
        ran = true;
      },
    },
  );
  assert.equal(ran, false);
});
