// The agent file token, `.plexus/agent.token` (data README section 3):
// `pxa_` token and a newline, owner-only (0600; an owner-only ACL on Windows).

import { execFile as nodeExecFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { retryBusy } from "../util/index.js";
import { windowsOwnerOnly } from "./owner-only.js";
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
  await retryBusy(() => fs.rm(temp, { force: true }));
  const handle = await fs.open(temp, "wx", 0o600);
  try {
    if (deps.platform === "win32") await windowsOwnerOnly(deps.execFile, temp);
    await handle.writeFile(`${token}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await retryBusy(() => fs.rename(temp, file));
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
