// The operating system's default-program opener, run with an argument array
// and never through a shell (`file.open`, `plexus open`).

/**
 * The program and arguments that open `target`, a file path or a URL.
 * On Windows `rundll32 url.dll,FileProtocolHandler` opens either without a
 * shell; `start` is a `cmd.exe` built-in.
 * @param {string} platform
 * @param {string} target
 * @returns {[string, string[]]}
 */
export function openerFor(platform, target) {
  if (platform === "darwin") return ["open", [target]];
  if (platform === "win32") {
    return ["rundll32.exe", ["url.dll,FileProtocolHandler", target]];
  }
  return ["xdg-open", [target]];
}
