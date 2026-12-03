// A server started by the tray or a login item inherits launchd's minimal
// PATH (`/usr/bin:/bin`), which finds Apple's git shim (it fails until the
// Xcode licence is accepted) and none of the user's tools (Homebrew, `orca`,
// `claude`). The server takes the PATH of the user's login shell instead.

import { execFile } from "node:child_process";

const MARK = "__PX__";

/**
 * @param {string} shell
 * @returns {Promise<string>}
 */
function runLoginShell(shell) {
  return new Promise((resolve, reject) => {
    execFile(
      shell,
      ["-ilc", `printf '${MARK}%s${MARK}' "$PATH"`],
      { timeout: 5000, windowsHide: true },
      (err, stdout) => (err ? reject(err) : resolve(String(stdout))),
    );
  });
}

/**
 * The environment with the login shell's PATH first, then any entry of the
 * current PATH it lacks. Unchanged on Windows or when the shell gives no PATH.
 * @param {Record<string, string | undefined>} env
 * @param {string} platform
 * @param {(shell: string) => Promise<string>} [run]
 */
export async function withLoginPath(env, platform, run = runLoginShell) {
  if (platform === "win32" || !env.SHELL) return env;
  try {
    const out = await run(env.SHELL);
    const found = out.split(MARK)[1];
    if (!found) return env;
    const parts = found.split(":").filter(Boolean);
    for (const p of (env.PATH ?? "").split(":")) {
      if (p && !parts.includes(p)) parts.push(p);
    }
    return { ...env, PATH: parts.join(":") };
  } catch {
    return env;
  }
}
