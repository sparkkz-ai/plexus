// The agent file token, `.plexus/agent.token` (data README section 3):
// `pxa_` token and a newline, owner-only (0600; an owner-only ACL on Windows).

import { execFile as nodeExecFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { mintToken, PREFIX } from "./tokens.js";

/**
 * @typedef {(file: string, args: string[]) => Promise<{ stdout: string }>} ExecFile
 *
 * @typedef {object} FileDeps
 * @property {NodeJS.Platform} platform
 * @property {ExecFile} execFile
 * @property {(size: number) => Buffer} randomBytes
 */

/** @type {ExecFile} */
export function defaultExecFile(file, args) {
  return new Promise((resolve, reject) => {
    nodeExecFile(
      file,
      args,
      { windowsHide: true, timeout: 30000 },
      (err, stdout) => {
        if (err) reject(err);
        else resolve({ stdout: String(stdout) });
      },
    );
  });
}

/** @param {string} dataDir */
export function agentTokenPath(dataDir) {
  return path.join(dataDir, ".plexus", "agent.token");
}

/**
 * The file token, or null when the file is missing or empty.
 * @param {string} dataDir
 */
export async function readAgentToken(dataDir) {
  try {
    return (await fs.readFile(agentTokenPath(dataDir), "utf8")).trim() || null;
  } catch (err) {
    if (/** @type {any} */ (err)?.code === "ENOENT") return null;
    throw err;
  }
}

/**
 * Owner-only on Windows by the user's numeric SID, as SP-4 records (the CLI's
 * session token cache does the same).
 * @param {ExecFile} execFile
 * @param {string} target
 */
async function windowsOwnerOnly(execFile, target) {
  const { stdout } = await execFile("whoami.exe", [
    "/user",
    "/fo",
    "csv",
    "/nh",
  ]);
  const sid = stdout.trim().split(",").at(-1)?.replaceAll('"', "");
  if (!sid?.startsWith("S-")) throw new Error("cannot read the user SID");
  await execFile("icacls.exe", [
    target,
    "/inheritance:r",
    "/grant:r",
    `*${sid}:(F)`,
  ]);
}

/** @param {() => Promise<void>} fn */
async function withRetry(fn) {
  for (let i = 0, wait = 50; ; i++, wait *= 2) {
    try {
      return await fn();
    } catch (err) {
      const code = /** @type {{ code?: string }} */ (err).code;
      if (i >= 4 || !["EPERM", "EBUSY", "EACCES"].includes(code ?? "")) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

/**
 * Writes a new file token, owner-only before it holds the token, and
 * replaces the file atomically.
 * @param {string} dataDir
 * @param {FileDeps} deps
 * @returns {Promise<string>} The new token.
 */
export async function writeAgentToken(dataDir, deps) {
  const file = agentTokenPath(dataDir);
  const temp = `${file}.tmp`;
  const token = mintToken(PREFIX.agent, deps.randomBytes);
  await withRetry(() => fs.rm(temp, { force: true }));
  const handle = await fs.open(temp, "wx", 0o600);
  try {
    if (deps.platform === "win32") await windowsOwnerOnly(deps.execFile, temp);
    await handle.writeFile(`${token}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await withRetry(() => fs.rename(temp, file));
  return token;
}

/**
 * Start-up (state.md R3): creates the file token when it is missing.
 * @param {string} dataDir
 * @param {FileDeps} deps
 */
export async function ensureAgentToken(dataDir, deps) {
  if ((await readAgentToken(dataDir)) !== null) return;
  await writeAgentToken(dataDir, deps);
}
