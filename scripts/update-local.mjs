// Brings a local install up to date: `npm run update-local`.
//   1. fetch origin and move the app worktree (detached) to origin/main;
//      `npm ci` when package-lock.json changed
//   2. rebuild the tray (macOS) when packages/tray or the core it bundles
//      changed since the installed build
//   3. install the new Plexus.app over the installed one and restart the tray
//      (launchd agent plexus.tray)
//   4. restart the server with `plexus restart` from the app worktree
//   5. print one summary line
// The installed build's commit is the stamp file `tray-installed.json` in the
// Plexus cache folder (macOS ~/Library/Caches/plexus). It is kept outside the
// .app because a file added to a signed bundle breaks its signature.
// Usage: node scripts/update-local.mjs [--dry-run] [--app-dir <path>]
//        [--no-tray] [--no-restart]
// Never reads or writes the Plexus config or data folders.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const TRAY_LABEL = "plexus.tray";
export const DEFAULT_TRAY_APP = "/Applications/Plexus.app";
const TRAY_EXECUTABLE = "/Contents/MacOS/Plexus";

/**
 * What the tray build bundles (packages/tray/build/stage.mjs) or is built by:
 * the tray, the core without tests, and the lockfile that pins their
 * dependencies.
 */
export const TRAY_PATHSPEC = [
  "packages/tray",
  "packages/plexus",
  "package-lock.json",
  ":(exclude)packages/tray/test",
  ":(exclude)packages/plexus/test",
];

/** @param {string} s */
const unxml = (s) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

/**
 * The .app bundle the launchd agent runs: the first `ProgramArguments`
 * string with `/Contents/MacOS/Plexus` stripped.
 * @param {string | null} plist plist text
 * @returns {string | null} null when the plist does not name a Plexus app
 */
export function parsePlistApp(plist) {
  if (!plist) return null;
  const m =
    /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(
      plist,
    );
  if (!m) return null;
  const exe = unxml(m[1]);
  return exe.endsWith(TRAY_EXECUTABLE)
    ? exe.slice(0, -TRAY_EXECUTABLE.length)
    : null;
}

/** @param {string[]} changed file names from `git diff --name-only` */
export const lockfileChanged = (changed) =>
  changed.includes("package-lock.json");

/**
 * Whether the tray must be rebuilt and reinstalled.
 * @param {{ stamp: { commit: string, app: string } | null, app: string, appExists: boolean, target: string, changedSinceStamp: string[] | null }} o
 *   `changedSinceStamp`: files in TRAY_PATHSPEC that differ between the
 *   stamped commit and `target`; null when git could not compare them.
 * @returns {string | null} the reason, or null when the install is current
 */
export function trayRebuildReason(o) {
  if (!o.appExists) return `no app at ${o.app}`;
  if (!o.stamp) return "no record of the installed build";
  if (o.stamp.app !== o.app) return "the record is for another app path";
  if (o.stamp.commit === o.target) return null;
  if (o.changedSinceStamp === null) return "installed build commit unknown";
  return o.changedSinceStamp.length > 0 ? "tray or bundled core changed" : null;
}

/** @param {string} sha */
const short = (sha) => sha.slice(0, 7);

/**
 * @typedef {object} Deps
 * @property {(args: string[]) => Promise<{ code: number, stdout: string }>} git git in the app worktree
 * @property {(file: string, args: string[], cwd?: string) => Promise<string>} exec runs a program and returns its stdout; rejects on failure
 * @property {(file: string) => string | null} readFile text, or null when absent
 * @property {(file: string, text: string) => void} writeFile creates parent folders
 * @property {(file: string) => boolean} exists
 * @property {(dir: string) => void} removeDir
 * @property {() => string} makeTempDir
 * @property {NodeJS.Platform} platform
 * @property {string} arch
 * @property {string} home
 * @property {number} uid
 * @property {string} nodePath
 * @property {string | undefined} npmCli path of npm-cli.js, when known
 * @property {(line: string) => void} log
 */

/**
 * @param {{ appDir: string, dryRun: boolean, noTray: boolean, noRestart: boolean }} opts
 * @param {Deps} d
 * @returns {Promise<string>} the summary line
 */
export async function updateLocal(opts, d) {
  const { appDir, dryRun } = opts;
  const say = (/** @type {string} */ line) =>
    d.log(dryRun ? `would: ${line}` : line);
  /** @param {string[]} args */
  const gitOut = async (args) => {
    const r = await d.git(args);
    if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed`);
    return r.stdout.trim();
  };
  /** @param {string} cmd @param {string[]} args @param {string} [cwd] */
  const run = async (cmd, args, cwd) => {
    say(`run ${[cmd, ...args].join(" ")}${cwd ? ` (in ${cwd})` : ""}`);
    return dryRun ? "" : d.exec(cmd, args, cwd);
  };

  // Preconditions.
  if ((await gitOut(["status", "--porcelain"])) !== "") {
    throw new Error(`${appDir} has local changes; refusing to update`);
  }
  if ((await d.git(["symbolic-ref", "-q", "HEAD"])).code === 0) {
    throw new Error(
      `${appDir} is on a branch; it must be detached at a commit on origin/main`,
    );
  }
  if (dryRun) {
    d.log("dry run: not fetching; comparing with the last fetched origin/main");
  } else {
    await d.exec("git", ["-C", appDir, "fetch", "origin"]);
  }
  const current = await gitOut(["rev-parse", "HEAD"]);
  const target = await gitOut(["rev-parse", "origin/main"]);
  if (
    (await d.git(["merge-base", "--is-ancestor", current, target])).code !== 0
  ) {
    throw new Error(
      `${appDir} is at ${short(current)}, which is not reachable from origin/main; refusing to update`,
    );
  }

  // 1. The app worktree.
  const moved = current !== target;
  if (moved) {
    const changed = (await gitOut(["diff", "--name-only", current, target]))
      .split("\n")
      .filter(Boolean);
    say(`git checkout --detach ${short(target)}`);
    if (!dryRun) await gitOut(["checkout", "--detach", target]);
    if (lockfileChanged(changed)) {
      const npm = d.npmCli ? [d.nodePath, [d.npmCli, "ci"]] : ["npm", ["ci"]];
      await run(
        /** @type {string} */ (npm[0]),
        /** @type {string[]} */ (npm[1]),
        appDir,
      );
    }
  }

  // 2 and 3. The tray.
  /** @type {string} */
  let tray;
  if (d.platform !== "darwin") {
    tray = "tray step skipped (not macOS)";
  } else if (opts.noTray) {
    tray = "tray step skipped (--no-tray)";
  } else {
    const plistFile = path.join(
      d.home,
      "Library",
      "LaunchAgents",
      `${TRAY_LABEL}.plist`,
    );
    const app = parsePlistApp(d.readFile(plistFile)) ?? DEFAULT_TRAY_APP;
    const cache = path.join(d.home, "Library", "Caches", "plexus");
    const stampFile = path.join(cache, "tray-installed.json");
    /** @type {{ commit: string, app: string } | null} */
    let stamp = null;
    try {
      const j = JSON.parse(d.readFile(stampFile) ?? "null");
      if (j && typeof j.commit === "string" && typeof j.app === "string") {
        stamp = { commit: j.commit, app: j.app };
      }
    } catch {
      // An unreadable record means "unknown": rebuild.
    }
    /** @type {string[] | null} */
    let changedSinceStamp = null;
    if (stamp && stamp.commit !== target) {
      const r = await d.git([
        "diff",
        "--name-only",
        stamp.commit,
        target,
        "--",
        ...TRAY_PATHSPEC,
      ]);
      if (r.code === 0)
        changedSinceStamp = r.stdout.split("\n").filter(Boolean);
    }
    const reason = trayRebuildReason({
      stamp,
      app,
      appExists: d.exists(app),
      target,
      changedSinceStamp,
    });
    if (reason === null) {
      tray = "tray unchanged";
    } else {
      say(`rebuild the tray (${reason}) and install it at ${app}`);
      const npm = d.npmCli ? [d.nodePath, [d.npmCli]] : ["npm", []];
      await run(
        /** @type {string} */ (npm[0]),
        [
          .../** @type {string[]} */ (npm[1]),
          "run",
          "build",
          "-w",
          "packages/tray",
        ],
        appDir,
      );
      const dist = path.join(appDir, "packages", "tray", "dist");
      const version = JSON.parse(
        d.readFile(path.join(appDir, "packages", "tray", "package.json")) ??
          "{}",
      ).version;
      const zipName = `Plexus-${version}-${d.arch}.zip`;
      if (dryRun) {
        say(`ditto -x -k ${path.join(dist, zipName)}, then replace ${app}`);
      } else {
        const zip = path.join(dist, zipName);
        if (!d.exists(zip)) throw new Error(`the build did not make ${zip}`);
        const tmp = d.makeTempDir();
        try {
          await d.exec("ditto", ["-x", "-k", zip, tmp]);
          const built = path.join(tmp, "Plexus.app");
          if (!d.exists(built))
            throw new Error(`${zipName} holds no Plexus.app`);
          d.removeDir(app);
          await d.exec("ditto", [built, app]);
        } finally {
          d.removeDir(tmp);
        }
        d.writeFile(stampFile, `${JSON.stringify({ commit: target, app })}\n`);
      }
      await run("launchctl", ["kickstart", "-k", `gui/${d.uid}/${TRAY_LABEL}`]);
      tray = dryRun
        ? "tray would be rebuilt and restarted"
        : "tray rebuilt and restarted";
    }
  }

  // 4. The server.
  let server = "";
  if (opts.noRestart) {
    server = "server not restarted (--no-restart)";
  } else if (moved) {
    const out = await run(d.nodePath, [
      path.join(appDir, "packages", "plexus", "bin", "plexus.js"),
      "restart",
    ]);
    // Restarting is the user's to approve: without their credential the
    // command prints a dashboard link and restarts nothing.
    const link = /https?:\/\/\S+#\/cmd\/server\.restart/.exec(out)?.[0];
    if (dryRun) server = "server would be restarted";
    else if (link)
      server = `server still runs the old code, restart it: ${link}`;
    else server = "server restarted";
  }

  // 5. The summary.
  const parts = [];
  if (moved) parts.push(`app ${short(current)} -> ${short(target)}`);
  if (tray !== "tray unchanged") parts.push(tray);
  if (server) parts.push(server);
  const line = parts.length ? parts.join("; ") : "already up to date";
  return dryRun ? `dry run: ${line}` : line;
}

/** @param {string[]} argv */
export function parseArgs(argv) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const o = {
    appDir: path.resolve(here, ".."),
    dryRun: false,
    noTray: false,
    noRestart: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") o.dryRun = true;
    else if (a === "--no-tray") o.noTray = true;
    else if (a === "--no-restart") o.noRestart = true;
    else if (a === "--app-dir") {
      const v = argv[++i];
      if (!v) throw new Error("--app-dir needs a path");
      o.appDir = path.resolve(v);
    } else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

/** @param {string} appDir @returns {Deps} */
function realDeps(appDir) {
  return {
    git: async (args) => {
      try {
        const r = await execFileAsync("git", ["-C", appDir, ...args], {
          maxBuffer: 64 * 1024 * 1024,
        });
        return { code: 0, stdout: r.stdout };
      } catch (err) {
        const e = /** @type {{ code?: unknown, stdout?: string }} */ (err);
        return {
          code: typeof e.code === "number" ? e.code : 1,
          stdout: e.stdout ?? "",
        };
      }
    },
    exec: async (file, args, cwd) => {
      const r = await execFileAsync(file, args, {
        cwd,
        maxBuffer: 64 * 1024 * 1024,
      });
      return r.stdout;
    },
    readFile: (file) => {
      try {
        return fs.readFileSync(file, "utf8");
      } catch {
        return null;
      }
    },
    writeFile: (file, text) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    },
    exists: (file) => fs.existsSync(file),
    removeDir: (dir) =>
      fs.rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      }),
    makeTempDir: () => fs.mkdtempSync(path.join(os.tmpdir(), "px-update-")),
    platform: process.platform,
    arch: process.arch,
    home: os.homedir(),
    uid: process.getuid?.() ?? 0,
    nodePath: process.execPath,
    npmCli: process.env.npm_execpath,
    log: (line) => console.log(line),
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    console.log(await updateLocal(opts, realDeps(opts.appDir)));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
