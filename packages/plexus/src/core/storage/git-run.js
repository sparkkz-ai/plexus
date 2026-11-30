// Git for backup, restore and history compaction: commands run with an
// argument array, no `GIT_*` variable of this process, no prompts, hooks or
// background gc.

import { execFile } from "node:child_process";
import os from "node:os";

/**
 * @typedef {import("../git/index.js").ExecGit} ExecGit
 * @typedef {(cwd: string, args: string[], opts?: { input?: string, env?: Record<string, string> }) => Promise<string>} GitRun
 */

/** @type {ExecGit} */
function defaultExecGit(args, { cwd, env, input, buffer }) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      args,
      {
        cwd,
        env,
        encoding: buffer ? "buffer" : "utf8",
        maxBuffer: 256 * 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        const text = String(stderr ?? "").trim();
        reject(new Error(text || err.message));
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(input ?? "");
  });
}

const CONFIG_ARGS = [
  "-c",
  "gc.auto=0",
  "-c",
  "maintenance.auto=false",
  "-c",
  `core.hooksPath=${os.devNull}`,
  "-c",
  "core.quotePath=false",
];

/**
 * @param {{ env?: Record<string, string>, execGit?: ExecGit }} [options]
 *   `env` is added to the child environment.
 * @returns {GitRun}
 */
export function createGitRun(options = {}) {
  const execGit = options.execGit ?? defaultExecGit;
  return async (cwd, args, opts = {}) => {
    /** @type {NodeJS.ProcessEnv} */
    const env = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (!/^GIT_/i.test(key)) env[key] = value;
    }
    Object.assign(env, options.env, opts.env, { GIT_TERMINAL_PROMPT: "0" });
    return String(
      await execGit([...CONFIG_ARGS, ...args], {
        cwd,
        env,
        input: opts.input,
      }),
    );
  };
}
