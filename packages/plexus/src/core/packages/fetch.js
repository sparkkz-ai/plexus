// Fetching a package source into a staging folder under `.plexus/packages/`
// (plugin README 2.6). npm and git sources go through `npm install
// --ignore-scripts --omit=dev`, so no lifecycle script runs (SD11); a local
// path is copied. Package files are untrusted: links that leave the package
// are refused and nothing is written outside the staging folder.

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PluginCommandError } from "../supervisor/commands.js";
import { retryBusy } from "../util/index.js";
import { isInside } from "./validate.js";

const RUN_TIMEOUT_MS = 10 * 60_000;

/**
 * @typedef {(command: string, args: string[], options: {cwd: string, env: Record<string, string | undefined>}) => Promise<{code: number, stdout: string, stderr: string}>} RunProcess
 */

/**
 * The command that installs a package's own npm dependencies into its
 * folder: an argument array, never a shell string. On Windows `npm` is a
 * `.cmd` shim, so npm's own script runs under the server's Node instead.
 * @param {{platform: NodeJS.Platform, execPath: string}} o
 * @returns {{command: string, args: string[]}}
 */
export function npmInstallCommand({ platform, execPath }) {
  const args = ["install", "--ignore-scripts", "--omit=dev", "--no-audit"];
  if (platform !== "win32") return { command: "npm", args };
  const bin = path.win32.dirname(execPath);
  const cli = path.win32.join(bin, "node_modules", "npm", "bin", "npm-cli.js");
  return { command: execPath, args: [cli, ...args] };
}

/** @type {RunProcess} */
export function runProcess(command, args, options) {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        cwd: options.cwd,
        env: options.env,
        shell: false,
        windowsHide: true,
        timeout: RUN_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        resolve({
          code,
          stdout: String(stdout),
          stderr: String(stderr || (err ? err.message : "")),
        });
      },
    );
  });
}

/** @param {string} p */
export function removeTree(p) {
  return retryBusy(() =>
    fs.rm(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  );
}

/**
 * Where a source is: a folder, a git address with an optional `#<branch or
 * tag>`, or null for anything else.
 * @param {string} source
 * @returns {{folder: string} | {git: string, ref: string | null} | null}
 */
export function parseSource(source) {
  if (source.startsWith("file:")) return { folder: fileURLToPath(source) };
  if (
    path.isAbsolute(source) ||
    /^[A-Za-z]:[\\/]/.test(source) ||
    /^\.\.?(?:[\\/]|$)/.test(source)
  ) {
    return { folder: path.resolve(source) };
  }
  const m =
    /^(?:git\+)?((?:https?|ssh|git):\/\/[^\s#]+|[\w.-]+@[\w.-]+:[^\s#]+)(?:#(\w[\w./-]*))?$/.exec(
      source,
    );
  return m && !m[1].startsWith("-") ? { git: m[1], ref: m[2] ?? null } : null;
}

/** @param {string} message */
const invalid = (message) =>
  new PluginCommandError("invalid", message, {
    errors: [{ path: "", message: `M3 ${message}` }],
  });

/**
 * Copies `from` to `to`, following links only while they stay inside
 * `rootReal`. A link that leaves it, or a link loop, is refused.
 * @param {string} rootReal @param {string} from @param {string} to
 * @param {{skip?: Set<string>, ancestors?: Set<string>}} [o]
 */
export async function copyTree(rootReal, from, to, o = {}) {
  let real;
  try {
    real = await fs.realpath(from);
  } catch {
    throw invalid(`${path.basename(from)} is a broken link`);
  }
  if (!isInside(rootReal, real)) {
    throw invalid(`${path.basename(from)} resolves outside the package`);
  }
  const stat = await fs.stat(real);
  if (stat.isFile()) {
    await fs.copyFile(real, to);
    return;
  }
  if (!stat.isDirectory()) return;
  const ancestors = o.ancestors ?? new Set();
  if (ancestors.has(real)) {
    throw invalid(`${path.basename(from)} is a link loop`);
  }
  await fs.mkdir(to, { recursive: true });
  const inner = new Set(ancestors).add(real);
  for (const name of (await fs.readdir(real)).sort()) {
    if (o.skip?.has(name)) continue;
    await copyTree(rootReal, path.join(real, name), path.join(to, name), {
      ancestors: inner,
    });
  }
}

/**
 * Fetches `source` into `workDir/package`, with the npm dependencies its
 * package.json names when it does not bring them itself. No script of the
 * package runs.
 * @param {{
 *   source: string,
 *   workDir: string,
 *   run: RunProcess,
 *   platform: NodeJS.Platform,
 *   execPath: string,
 *   env: Record<string, string | undefined>,
 * }} o
 * @returns {Promise<{dir: string, recorded: string}>}
 */
export async function fetchPackage(o) {
  const from = parseSource(o.source);
  if (from === null) {
    throw new PluginCommandError(
      "invalid",
      `The source ${JSON.stringify(o.source)} is not a folder or a git address.`,
      { errors: [{ path: "/source", message: "not a package source" }] },
    );
  }
  const root = "folder" in from ? from.folder : await clone(o, from);
  const missing = (/** @type {string} */ what) =>
    new PluginCommandError("not_found", `The source ${o.source} ${what}.`);
  let real;
  try {
    real = await fs.realpath(root);
  } catch {
    throw missing("does not exist");
  }
  if (!(await fs.stat(real)).isDirectory()) throw missing("is not a folder");
  const dir = path.join(o.workDir, "package");
  await copyTree(real, real, dir, { skip: new Set([".git"]) });
  await installDependencies(o, dir);
  return { dir, recorded: "folder" in from ? from.folder : o.source };
}

/**
 * @param {Parameters<typeof fetchPackage>[0]} o
 * @param {{git: string, ref: string | null}} from
 * @returns {Promise<string>} The folder it was cloned into.
 */
async function clone(o, { git, ref }) {
  const to = path.join(o.workDir, "clone");
  const branch = ref === null ? [] : ["--branch", ref];
  const args = ["clone", "--depth", "1", ...branch, "--", git, to];
  await fs.mkdir(o.workDir, { recursive: true });
  // Without a terminal, a question for a password would wait for ever.
  const env = { ...o.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
  const res = await o.run("git", args, { cwd: o.workDir, env });
  if (res.code !== 0) {
    throw failed(
      res,
      /not found|does not exist|does not appear to be a git repository/i,
      o.source,
    );
  }
  return to;
}

/**
 * @param {Parameters<typeof fetchPackage>[0]} o
 * @param {string} dir
 */
async function installDependencies(o, dir) {
  let pkg;
  try {
    pkg = JSON.parse(await fs.readFile(path.join(dir, "package.json"), "utf8"));
  } catch {
    return;
  }
  if (Object.keys(pkg?.dependencies ?? {}).length === 0) return;
  const own = await fs.stat(path.join(dir, "node_modules")).catch(() => null);
  if (own) return;
  const { command, args } = npmInstallCommand(o);
  const res = await o.run(command, args, { cwd: dir, env: o.env });
  if (res.code !== 0) {
    throw failed(res, /\bE404\b/, `the npm dependencies of ${o.source}`);
  }
}

/**
 * @param {{stderr: string}} res @param {RegExp} missing @param {string} what
 */
function failed(res, missing, what) {
  const gone = missing.test(res.stderr);
  return new PluginCommandError(
    gone ? "not_found" : "unavailable",
    gone ? `Not found: ${what}.` : `The download of ${what} failed.`,
    { reason: res.stderr.trim().split(/\r?\n/).slice(-3).join("\n") },
  );
}
