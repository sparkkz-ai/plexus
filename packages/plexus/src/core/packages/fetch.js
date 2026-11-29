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
import { isInside } from "./validate.js";

const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const NPM_TIMEOUT_MS = 10 * 60_000;

/**
 * @typedef {(command: string, args: string[], options: {cwd: string, env: Record<string, string | undefined>}) => Promise<{code: number, stdout: string, stderr: string}>} RunProcess
 */

/**
 * The npm invocation for a source: an argument array, never a shell string.
 * On Windows `npm` is a `.cmd` shim, so npm's own script runs under the
 * server's Node binary instead.
 * @param {{platform: NodeJS.Platform, execPath: string, prefix: string, source: string}} o
 * @returns {{command: string, args: string[]}}
 */
export function npmInstallCommand({ platform, execPath, prefix, source }) {
  const args = [
    "install",
    "--ignore-scripts",
    "--omit=dev",
    "--prefix",
    prefix,
    source,
  ];
  if (platform === "win32") {
    const cli = path.win32.join(
      path.win32.dirname(execPath),
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js",
    );
    return { command: execPath, args: [cli, ...args] };
  }
  return { command: "npm", args };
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
        timeout: NPM_TIMEOUT_MS,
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

/**
 * Retries a file operation on the transient Windows codes.
 * @template T @param {() => Promise<T>} fn @returns {Promise<T>}
 */
export async function withRetry(fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const code = /** @type {any} */ (err)?.code;
      if (attempt >= 6 || !RETRY_CODES.has(code)) throw err;
      await new Promise((r) => setTimeout(r, 25 * 2 ** attempt));
    }
  }
}

/** @param {string} p */
export function removeTree(p) {
  return withRetry(() =>
    fs.rm(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  );
}

/**
 * The local folder a source names, or null for an npm or git source.
 * @param {string} source
 */
export function localPath(source) {
  if (source.startsWith("file:")) return fileURLToPath(source);
  if (
    path.isAbsolute(source) ||
    /^[A-Za-z]:[\\/]/.test(source) ||
    /^\.\.?(?:[\\/]|$)/.test(source)
  ) {
    return path.resolve(source);
  }
  return null;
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
 * Fetches `source` into `workDir/package`. For npm sources the package's
 * production dependencies go to `package/node_modules/`.
 * @param {{
 *   source: string,
 *   workDir: string,
 *   run: RunProcess,
 *   platform: NodeJS.Platform,
 *   execPath: string,
 *   env: Record<string, string | undefined>,
 * }} o
 * @returns {Promise<{dir: string, recorded: string, npmName: string | null}>}
 */
export async function fetchPackage(o) {
  const dir = path.join(o.workDir, "package");
  const local = localPath(o.source);
  if (local !== null) {
    let rootReal;
    try {
      rootReal = await fs.realpath(local);
    } catch {
      throw new PluginCommandError(
        "not_found",
        `The source ${o.source} does not exist.`,
      );
    }
    if (!(await fs.stat(rootReal)).isDirectory()) {
      throw new PluginCommandError(
        "not_found",
        `The source ${o.source} is not a folder.`,
      );
    }
    await copyTree(rootReal, rootReal, dir, { skip: new Set([".git"]) });
    return { dir, recorded: local, npmName: null };
  }

  if (
    o.source === "" ||
    o.source.startsWith("-") ||
    /[\s\p{Cc}]/u.test(o.source)
  ) {
    throw new PluginCommandError(
      "invalid",
      `The source ${JSON.stringify(o.source)} is not an npm name, path or git url.`,
      { errors: [{ path: "/source", message: "not a package source" }] },
    );
  }
  const prefix = path.join(o.workDir, "fetch");
  await fs.mkdir(prefix, { recursive: true });
  const { command, args } = npmInstallCommand({
    platform: o.platform,
    execPath: o.execPath,
    prefix,
    source: o.source,
  });
  const res = await o.run(command, args, { cwd: prefix, env: o.env });
  if (res.code !== 0) {
    const notFound = /\bE404\b|\b404 Not Found\b/.test(res.stderr);
    throw new PluginCommandError(
      notFound ? "not_found" : "unavailable",
      notFound
        ? `The source ${o.source} does not exist.`
        : `The download of ${o.source} failed.`,
      { reason: res.stderr.trim().split(/\r?\n/).slice(-3).join("\n") },
    );
  }
  let deps;
  try {
    const pkg = JSON.parse(
      await fs.readFile(path.join(prefix, "package.json"), "utf8"),
    );
    deps = Object.keys(pkg.dependencies ?? {});
  } catch {
    deps = [];
  }
  const [name] = deps;
  if (deps.length !== 1 || !NPM_NAME.test(name)) {
    throw invalid(`npm installed an unexpected package ${String(name)}`);
  }
  const modules = path.join(prefix, "node_modules");
  const modulesReal = await fs.realpath(modules);
  await copyTree(modulesReal, path.join(modules, ...name.split("/")), dir);
  const [scope, base] = name.includes("/") ? name.split("/") : [null, name];
  for (const entry of (await fs.readdir(modulesReal)).sort()) {
    if (entry === ".bin" || entry.startsWith(".package-lock")) continue;
    if (entry === base && scope === null) continue;
    const skip = entry === scope ? new Set([base]) : undefined;
    await copyTree(
      modulesReal,
      path.join(modulesReal, entry),
      path.join(dir, "node_modules", entry),
      { skip },
    );
  }
  return { dir, recorded: o.source, npmName: name };
}
