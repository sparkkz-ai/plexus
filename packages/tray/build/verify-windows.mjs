// Windows install check for CI, no prompts: installs the built NSIS installer
// silently, reads the Start Menu shortcut's AppUserModelID and
// ToastActivatorCLSID back, checks the exe is a GUI program and that the app
// started by itself when the installer finished (and stays running), then
// uninstalls. From spikes/SP-6/run-windows.mjs.
//   node packages/tray/build/verify-windows.mjs

import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const tray = path.resolve(here, "..");
const { appUserModelId } = require("../src/app-id.cjs");
const {
  EXE_NAME,
  PRODUCT_NAME,
  TOAST_ACTIVATOR_CLSID,
} = require("./constants.cjs");
const pkg = require("../package.json");

const env = (/** @type {string} */ name) => process.env[name] ?? "";
const POWERSHELL = path.join(
  env("SystemRoot"),
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);
const shortcut = path.join(
  env("APPDATA"),
  "Microsoft",
  "Windows",
  "Start Menu",
  "Programs",
  `${PRODUCT_NAME}.lnk`,
);
const installDir = path.join(env("LOCALAPPDATA"), "Programs", PRODUCT_NAME);
const sleep = (/** @type {number} */ ms) =>
  new Promise((r) => setTimeout(r, ms));

/** @param {string} file @param {string[]} args */
function run(file, args) {
  const childEnv = { ...process.env };
  delete childEnv.PSModulePath;
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { windowsHide: true, env: childEnv, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error
          ? typeof (/** @type {any} */ (error).code) === "number"
            ? /** @type {any} */ (error).code
            : 1
          : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

/** @param {() => unknown} predicate @param {number} ms */
async function waitFor(predicate, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
    if (await predicate()) return true;
  }
  return false;
}

/** PE subsystem: 2 is a Windows GUI program (no console window), 3 a console one. @param {Buffer} buf */
function peSubsystem(buf) {
  const pe = buf.readUInt32LE(0x3c);
  return buf.toString("latin1", pe, pe + 4) === "PE\0\0"
    ? buf.readUInt16LE(pe + 24 + 68)
    : null;
}

const isRunning = async () =>
  (await run("tasklist.exe", ["/FI", `IMAGENAME eq ${EXE_NAME}`, "/NH"])).stdout
    .toLowerCase()
    .includes(EXE_NAME.toLowerCase());

async function uninstall() {
  await run("taskkill.exe", ["/IM", EXE_NAME, "/F"]);
  const uninstaller = path.join(installDir, `Uninstall ${PRODUCT_NAME}.exe`);
  if (fs.existsSync(uninstaller)) {
    await run(uninstaller, ["/S"]);
    await waitFor(() => !fs.existsSync(path.join(installDir, EXE_NAME)), 30000);
  }
}

async function main() {
  const out = path.join(tray, "dist");
  const installer = fs
    .readdirSync(out)
    .find((n) => /^Plexus-Setup-.*\.exe$/.test(n));
  if (!installer) throw new Error(`no installer in ${out}`);
  /** @type {Record<string, unknown>} */
  const evidence = { installer };
  const failures = [];
  await uninstall();
  try {
    // --force-run starts the app after a silent install, as the finish page does.
    const inst = /** @type {any} */ (
      await run(path.join(out, installer), ["/S", "--force-run"])
    );
    evidence.installExitCode = inst.code;
    if (inst.code !== 0) failures.push(`installer exit code ${inst.code}`);
    if (!(await waitFor(() => fs.existsSync(shortcut), 60000)))
      failures.push("no Start Menu shortcut");
    else {
      const r = /** @type {any} */ (
        await run(POWERSHELL, [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          path.join(here, "shortcut-props.ps1"),
          "-Mode",
          "get",
          "-Link",
          shortcut,
        ])
      );
      const props = JSON.parse(r.stdout || "{}");
      evidence.shortcut = props;
      if (props.appUserModelId !== appUserModelId(pkg.name))
        failures.push(`AppUserModelID is ${props.appUserModelId}`);
      if (
        String(props.toastActivatorClsid).toUpperCase() !==
        TOAST_ACTIVATOR_CLSID
      )
        failures.push(`ToastActivatorCLSID is ${props.toastActivatorClsid}`);
    }
    const exe = path.join(installDir, EXE_NAME);
    if (!fs.existsSync(exe)) failures.push(`no ${exe}`);
    else {
      evidence.peSubsystem = peSubsystem(fs.readFileSync(exe));
      if (evidence.peSubsystem !== 2) failures.push("exe is not a GUI program");
    }
    evidence.appStarted = await waitFor(isRunning, 30000);
    if (!evidence.appStarted) {
      failures.push("the app did not start after the install");
    } else {
      await sleep(10000);
      evidence.appAliveAfter10s = await isRunning();
      if (!evidence.appAliveAfter10s) {
        failures.push("the app exited within 10 seconds of starting");
      }
    }
  } finally {
    await uninstall();
  }
  console.log(JSON.stringify({ ...evidence, failures }, null, 2));
  if (failures.length > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
