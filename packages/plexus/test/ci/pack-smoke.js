// PK-5: packs `@sparkkz-ai/plexus` and `plexus-plugin-sdk`, installs both
// tarballs into a fresh prefix and runs the installed `plexus`. The SDK is
// packed too because it is published separately at the same version and is
// not on the registry yet. Run as a script (the CI `package` job), it also
// runs `plexus init --yes` and `plexus doctor` against temporary folders,
// then stops the server it started.

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stagePackages } from "../../../../scripts/stage-packages.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "../../../..");
export const PACKAGE_DIR = path.join(REPO_ROOT, "packages", "plexus");
const NAME = "@sparkkz-ai/plexus";
const TIMEOUT_MS = 180000;

/** The npm command line script, run with this Node. */
function npmCli() {
  const fromNpm = process.env.npm_execpath;
  if (fromNpm && /npm-cli\.js$/.test(fromNpm) && fs.existsSync(fromNpm)) {
    return fromNpm;
  }
  const bin = path.dirname(process.execPath);
  const candidates = [
    path.join(bin, "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(bin, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ];
  // Homebrew and similar installs link `npm` on PATH to npm-cli.js.
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    try {
      candidates.push(fs.realpathSync(path.join(dir, "npm")));
    } catch {}
  }
  const found = candidates.find(
    (p) => p.endsWith("npm-cli.js") && fs.existsSync(p),
  );
  if (!found) throw new Error("npm-cli.js was not found next to Node");
  return found;
}

/**
 * Runs npm with an argument array and returns stdout.
 * @param {string[]} args
 * @param {string} cwd
 */
export function npm(args, cwd) {
  return execFileSync(process.execPath, [npmCli(), ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: TIMEOUT_MS,
    windowsHide: true,
  });
}

/**
 * `npm pack --json` of one package folder into `dest`; returns the tarball.
 * @param {string} dir
 * @param {string} dest
 */
function pack(dir, dest) {
  const out = JSON.parse(
    npm(["pack", "--json", "--pack-destination", dest], dir),
  );
  return path.join(dest, out[0].filename);
}

/**
 * The files a published package's tarball holds.
 * @param {string} [name] Its folder under `packages/`.
 * @returns {string[]}
 */
export function packedFiles(name = "plexus") {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "px-stage-"));
  try {
    stagePackages(work);
    const out = JSON.parse(
      npm(["pack", "--dry-run", "--json"], path.join(work, "packages", name)),
    );
    return out[0].files.map((/** @type {{ path: string }} */ f) =>
      f.path.replaceAll("\\", "/"),
    );
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  }
}

/**
 * Packs both packages into `dest`.
 * @param {string} dest
 * @returns {{ sdk: string, main: string }} The tarball paths.
 */
export function packBoth(dest) {
  const staged = path.join(dest, "staged");
  stagePackages(staged);
  return {
    sdk: pack(path.join(staged, "packages/plugin-sdk"), dest),
    main: pack(path.join(staged, "packages/plexus"), dest),
  };
}

/**
 * Packs both packages under `work` and installs the tarballs from the
 * registry and the npm cache into `work/prefix`.
 * @param {string} work
 */
export function packAndInstall(work) {
  const prefix = path.join(work, "prefix");
  fs.mkdirSync(prefix, { recursive: true });
  const { sdk, main } = packBoth(path.join(work, "tarballs"));
  npm(
    [
      "install",
      "--prefix",
      prefix,
      "--prefer-offline",
      "--no-audit",
      "--no-fund",
      "--ignore-scripts",
      sdk,
      main,
    ],
    prefix,
  );
  return {
    prefix,
    shim: path.join(
      prefix,
      "node_modules",
      ".bin",
      process.platform === "win32" ? "plexus.cmd" : "plexus",
    ),
    main: path.join(
      prefix,
      "node_modules",
      ...NAME.split("/"),
      "bin",
      "plexus.js",
    ),
  };
}

/**
 * Runs the installed `plexus` shim, as a user typing `plexus` would.
 * @param {string} shim
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} [env]
 */
export function runShim(shim, args, env = process.env) {
  const [file, argv] =
    process.platform === "win32"
      ? [process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", shim, ...args]]
      : [shim, args];
  return spawnSync(file, argv, {
    encoding: "utf8",
    env,
    timeout: TIMEOUT_MS,
    windowsHide: true,
  });
}

/**
 * Runs the installed package's `bin/plexus.js` with this Node.
 * @param {string} main
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} env
 */
function runMain(main, args, env) {
  return spawnSync(process.execPath, [main, ...args], {
    encoding: "utf8",
    env,
    timeout: TIMEOUT_MS,
    windowsHide: true,
  });
}

/** @param {string} label @param {import("node:child_process").SpawnSyncReturns<string>} r */
function show(label, r) {
  process.stdout.write(`--- ${label}: exit ${r.status}\n${r.stdout}`);
  if (r.stderr) process.stdout.write(r.stderr);
  if (r.error) process.stdout.write(`${r.error.message}\n`);
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "px-"));
  const data = path.join(work, "data");
  const config = path.join(work, "config");
  const env = { ...process.env, PLEXUS_DATA: data, PLEXUS_CONFIG_DIR: config };
  let failed = "";
  try {
    const install = packAndInstall(work);

    const version = runShim(install.shim, ["--version"], env);
    show("plexus --version", version);
    if (
      version.status !== 0 ||
      !/^plexus \d+\.\d+\.\d+ api /.test(version.stdout)
    ) {
      failed = "plexus --version";
      return;
    }

    const init = runMain(
      install.main,
      ["init", "--yes", "--no-login-item"],
      env,
    );
    show("plexus init --yes", init);
    if (init.status !== 0) {
      failed = "plexus init --yes";
      return;
    }

    // Exit 9 means doctor ran and reported a failing check, which a fresh
    // machine without a host or runtime installed is expected to have.
    const doctor = runMain(install.main, ["doctor", "--json"], env);
    /** @type {any} */
    let reply = null;
    try {
      reply = JSON.parse(doctor.stdout);
    } catch {}
    const findings = reply?.result?.findings;
    if (Array.isArray(findings)) {
      process.stdout.write(`--- plexus doctor: exit ${doctor.status}\n`);
      for (const f of findings) {
        if (f.severity !== "info") {
          process.stdout.write(`${f.severity} ${f.check}: ${f.message}\n`);
        }
      }
    } else show("plexus doctor", doctor);
    if (
      (doctor.status !== 0 && doctor.status !== 9) ||
      reply?.ok !== true ||
      !Array.isArray(findings) ||
      findings.some((f) => f.check === "server")
    ) {
      failed = "plexus doctor";
    }
  } finally {
    try {
      const server = JSON.parse(
        fs.readFileSync(path.join(data, ".plexus", "server.json"), "utf8"),
      );
      process.kill(server.pid);
    } catch {
      // No server was started.
    }
    await new Promise((r) => setTimeout(r, 1000));
    try {
      fs.rmSync(work, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    } catch {
      // A plugin process may still hold a file; the runner is thrown away.
    }
  }
  if (failed) {
    process.stderr.write(`pack-smoke: ${failed} failed\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write("pack-smoke: ok\n");
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
