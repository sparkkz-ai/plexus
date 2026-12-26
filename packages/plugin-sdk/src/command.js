import fs from "node:fs";
import path from "node:path";
import { cmdLine } from "./cmd-line.js";

/** Tried in order for a name with no extension; Node itself tries only `.exe` and `.com`. */
const EXTENSIONS = [".exe", ".com", ".cmd", ".bat"];
/** The last line of an npm shim whose package ships an executable. */
const SHIM_TARGET = /^\s*"%(?:~dp0|dp0%)\\?([^"%]+\.exe)"\s+%\*\s*$/im;

/** @param {string} file */
const isFile = (file) =>
  fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true;

/**
 * The file a command name stands for on Windows, or null when there is none.
 * @param {string} name @param {Record<string, string | undefined>} env
 */
function find(name, env) {
  const names = EXTENSIONS.includes(path.win32.extname(name).toLowerCase())
    ? [name]
    : EXTENSIONS.map((ext) => name + ext);
  if (/[\\/]/.test(name)) return names.find(isFile) ?? null;
  const key = Object.keys(env).find((k) => k.toLowerCase() === "path");
  for (const entry of (key ? (env[key] ?? "") : "").split(";")) {
    const dir = entry.replaceAll('"', "").trim();
    if (dir === "") continue;
    const found = names.map((n) => path.join(dir, n)).find(isFile);
    if (found) return found;
  }
  return null;
}

/**
 * What to give `spawn` for `argv`, never a shell string. On Windows a bare
 * name is looked up on PATH with `.cmd` and `.bat` too, because npm installs
 * commands such as `claude` as a `.cmd` shim that `spawn` cannot find. A shim
 * for an executable is replaced by the executable: `cmd.exe` would cut an
 * argument at a newline and act on `&` and `%`. Any other `.cmd` or `.bat`
 * runs through `cmd.exe`.
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} [env] The child's environment.
 * @param {NodeJS.Platform} [platform]
 * @returns {{ command: string, args: string[], windowsVerbatimArguments: boolean }}
 */
export function resolveCommand(
  argv,
  env = process.env,
  platform = process.platform,
) {
  const [name, ...args] = argv;
  const direct = { command: name, args, windowsVerbatimArguments: false };
  if (platform !== "win32") return direct;
  const file = find(name, env) ?? name;
  if (!/\.(cmd|bat)$/i.test(file)) return { ...direct, command: file };
  if (isFile(file)) {
    const target = SHIM_TARGET.exec(fs.readFileSync(file, "utf8"))?.[1];
    const exe = target && path.join(path.dirname(file), target);
    if (exe && isFile(exe)) return { ...direct, command: exe };
  }
  return {
    command: env.ComSpec || process.env.ComSpec || "cmd.exe",
    args: ["/d", "/s", "/c", cmdLine(file, args)],
    windowsVerbatimArguments: true,
  };
}
