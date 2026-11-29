// Start at login (api cli.md section 6.2): a launchd agent on macOS, a
// Startup-folder shortcut on Windows and a systemd user unit on Linux. Each
// runs `plexus` with `PLEXUS_DATA` and, when the config folder is not the
// default, `PLEXUS_CONFIG_DIR`. `install` and `remove` are no-ops when the
// item is already in place or already gone.

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { configDir } from "../../folders.js";

const PLEXUS_BIN = fileURLToPath(
  new URL("../../../../../bin/plexus.js", import.meta.url),
);
const LABEL = "plexus.server";
const UNIT = "plexus.service";
/** WScript.Shell `WindowStyle` 7: minimised without taking focus (SP-5). */
const MINIMISED = 7;

/**
 * @typedef {{ data: string, config: string }} Folders
 *
 * @typedef {object} LoginItem
 * @property {(folders: Folders) => Promise<boolean>} exists
 * @property {(folders: Folders) => Promise<void>} install
 * @property {(folders: Folders) => Promise<void>} remove
 *
 * Runs a program with an argument array and optional stdin text.
 * @typedef {(file: string, args: string[], input?: string) => Promise<unknown>} Run
 *
 * @typedef {object} LoginOptions
 * @property {string} platform
 * @property {string} homedir
 * @property {Record<string, string | undefined>} env
 * @property {Run} [run] Default: `execFile`, no shell.
 * @property {string} [nodePath] Default: `process.execPath`.
 * @property {string} [plexusBin] Default: this package's `bin/plexus.js`.
 * @property {number} [uid] Default: `process.getuid()`.
 */

/** @type {Run} */
function defaultRun(file, args, input) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    // SP-5: PowerShell 7's module path breaks Windows PowerShell 5.1.
    delete env.PSModulePath;
    const child = execFile(
      file,
      args,
      { env, windowsHide: true, timeout: 30_000 },
      (err, stdout) => (err ? reject(err) : resolve(stdout)),
    );
    child.stdin?.end(input ?? "");
  });
}

/** @param {string} file */
async function exists(file) {
  return fs.stat(file).then(
    () => true,
    () => false,
  );
}

/** @param {string} s */
const xml = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A systemd double-quoted word. @param {string} s */
const quoted = (s) => `"${s.replace(/[\\"]/g, "\\$&").replace(/%/g, "%%")}"`;

/**
 * @param {LoginOptions} o
 * @returns {LoginItem}
 */
export function createLoginItem(o) {
  const run = o.run ?? defaultRun;
  const node = o.nodePath ?? process.execPath;
  const bin = o.plexusBin ?? PLEXUS_BIN;
  const { platform, homedir } = o;
  const defaultConfig = configDir({
    env: { ...o.env, PLEXUS_CONFIG_DIR: undefined },
    platform,
    homedir,
  });

  /** @param {Folders} f @returns {[string, string][]} */
  const envFor = (f) => [
    ["PLEXUS_DATA", f.data],
    ...(path.resolve(f.config) === path.resolve(defaultConfig)
      ? []
      : [/** @type {[string, string]} */ (["PLEXUS_CONFIG_DIR", f.config])]),
  ];

  if (platform === "darwin") {
    const plist = path.join(
      homedir,
      "Library",
      "LaunchAgents",
      `${LABEL}.plist`,
    );
    const domain = `gui/${o.uid ?? process.getuid?.() ?? 0}`;
    return {
      exists: async () => exists(plist),
      async install(f) {
        if (await exists(plist)) return;
        const args = [node, bin, "start", "--foreground"]
          .map((a) => `\n    <string>${xml(a)}</string>`)
          .join("");
        const vars = envFor(f)
          .map(
            ([k, v]) => `\n    <key>${k}</key>\n    <string>${xml(v)}</string>`,
          )
          .join("");
        await fs.mkdir(path.dirname(plist), { recursive: true });
        await fs.writeFile(
          plist,
          `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>${args}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <false/>
  <key>EnvironmentVariables</key>
  <dict>${vars}
  </dict>
</dict>
</plist>
`,
        );
        await run("launchctl", ["bootstrap", domain, plist]);
      },
      async remove() {
        if (!(await exists(plist))) return;
        // Not loaded (for example after a failed bootstrap) is fine.
        await run("launchctl", ["bootout", `${domain}/${LABEL}`]).catch(
          () => {},
        );
        await fs.rm(plist, { force: true });
      },
    };
  }

  if (platform === "win32") {
    const startup = path.join(
      o.env.APPDATA ?? path.join(homedir, "AppData", "Roaming"),
      "Microsoft",
      "Windows",
      "Start Menu",
      "Programs",
      "Startup",
    );
    const lnk = path.join(startup, "Plexus.lnk");
    /** @param {Folders} f */
    const launcherOf = (f) => path.join(f.data, ".plexus", "start-login.mjs");
    return {
      exists: async () => exists(lnk),
      async install(f) {
        if (await exists(lnk)) return;
        // A shortcut has no environment block, so it runs this launcher.
        const launcher = launcherOf(f);
        const lines = envFor(f).map(
          ([k, v]) => `process.env.${k} = ${JSON.stringify(v)};`,
        );
        await fs.mkdir(path.dirname(launcher), { recursive: true });
        await fs.writeFile(
          launcher,
          `${[
            ...lines,
            `process.argv = [process.argv[0], ${JSON.stringify(bin)}, "start"];`,
            `await import(${JSON.stringify(pathToFileURL(bin).href)});`,
          ].join("\n")}\n`,
        );
        await fs.mkdir(startup, { recursive: true });
        const script = [
          "$p = [Console]::In.ReadToEnd() | ConvertFrom-Json",
          "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($p.lnkPath)",
          "$s.TargetPath = $p.targetPath",
          "$s.Arguments = $p.arguments",
          "$s.WorkingDirectory = $p.workingDirectory",
          "$s.WindowStyle = [int]$p.windowStyle",
          "$s.Save()",
        ].join("\n");
        await run(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", script],
          JSON.stringify({
            lnkPath: lnk,
            targetPath: node,
            arguments: `"${launcher}"`,
            workingDirectory: f.data,
            windowStyle: MINIMISED,
          }),
        );
      },
      async remove(f) {
        await fs.rm(lnk, { force: true });
        await fs.rm(launcherOf(f), { force: true });
      },
    };
  }

  const unit = path.join(homedir, ".config", "systemd", "user", UNIT);
  return {
    exists: async () => exists(unit),
    async install(f) {
      if (await exists(unit)) return;
      const vars = envFor(f)
        .map(([k, v]) => `Environment=${quoted(`${k}=${v}`)}\n`)
        .join("");
      await fs.mkdir(path.dirname(unit), { recursive: true });
      await fs.writeFile(
        unit,
        `[Unit]
Description=Plexus server

[Service]
Type=exec
${vars}ExecStart=${quoted(node)} ${quoted(bin)} start --foreground
Restart=no

[Install]
WantedBy=default.target
`,
      );
      await run("systemctl", ["--user", "daemon-reload"]);
      await run("systemctl", ["--user", "enable", UNIT]);
    },
    async remove() {
      if (!(await exists(unit))) return;
      await run("systemctl", ["--user", "disable", UNIT]).catch(() => {});
      await fs.rm(unit, { force: true });
      await run("systemctl", ["--user", "daemon-reload"]);
    },
  };
}
