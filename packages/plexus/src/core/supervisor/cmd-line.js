/**
 * One command line for `cmd.exe /d /s /c`: each part with whitespace or a
 * double quote is quoted (inner quotes doubled), and the whole line gets one
 * more pair of quotes, which `/s` strips. Spawn it as the single argument
 * after `/c` with `windowsVerbatimArguments: true`, or a path such as
 * `C:\Program Files\nodejs\claude.cmd` is split at the space.
 * @param {string} file @param {string[]} args
 */
export function cmdLine(file, args) {
  const q = (/** @type {string} */ a) =>
    a === "" || /[\s"]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a;
  return `"${[file, ...args].map(q).join(" ")}"`;
}
