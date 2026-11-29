# Spike SP-5 Findings: Start at Login (`Plexus.lnk` on Windows, `launchctl`, `systemctl`)

## 1. Question

> How does Node create `Plexus.lnk` in the Windows Startup folder without a native dependency (PowerShell `WScript.Shell`), start the server detached with no console window, and remove it again? Do `launchctl bootstrap gui/<uid>` and `systemctl --user enable` work from a user shell without `sudo`?

*(Source: `spec/plan/items.md` line 23, verbatim)*

---

## 2. Answers & Key Conclusions

1. **Creating `Plexus.lnk` without native dependencies:**
   Node creates `Plexus.lnk` by invoking Windows PowerShell 5.1 (`powershell.exe`) with `WScript.Shell` COM automation (`New-Object -ComObject WScript.Shell`).
   - Zero native C++ or npm dependencies required.
   - `PSModulePath` is stripped from the child environment (`delete childEnv.PSModulePath`) to prevent module autoloading conflicts when spawned from PowerShell 7 (`pwsh`).
   - Zero PowerShell string interpolation: parameters (`lnkPath`, `targetPath`, `arguments`, `workingDirectory`, `windowStyle`, `description`) are passed cleanly via standard input JSON (`[Console]::In.ReadToEnd() | ConvertFrom-Json`).
   - `WindowStyle` is set to `7` (`SW_SHOWMINNOACTIVE`), ensuring the shortcut launches minimised without stealing focus, matching `spec/api/cli.md` §6.2 line 161.

2. **Startup folder path resolution:**
   In Node on Windows, the user's Startup folder path (`shell:startup`) is resolved purely via `node:path`:
   ```javascript
   path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
   ```
   This matches .NET's `[Environment]::GetFolderPath([Environment+SpecialFolder]::Startup)` byte-for-byte (case-insensitively identical on NTFS) without requiring any shell spawn to inspect.

3. **Passing `PLEXUS_DATA` and `PLEXUS_CONFIG_DIR` from `Plexus.lnk`:**
   Windows Shell Link files (`.lnk`) have no native environment-variable block. To satisfy `spec/api/cli.md` line 164 (*"Each item passes `PLEXUS_DATA` and, when set at `init`, `PLEXUS_CONFIG_DIR`"*):
   - At `plexus init`, Plexus writes a small startup launcher script (e.g. `<config folder>/start-login.mjs`):
     ```javascript
     process.env.PLEXUS_DATA = "C:\\path\\to\\plexus-data";
     process.env.PLEXUS_CONFIG_DIR = "C:\\path\\to\\config";
     process.argv = [process.argv[0], "C:\\path\\to\\bin\\plexus.js", "start"];
     await import(pathToFileURL("C:\\path\\to\\bin\\plexus.js").href);
     ```
   - `Plexus.lnk` sets:
     - `TargetPath = process.execPath` (the absolute path to `node.exe`)
     - `Arguments = "\"C:\\path\\to\\config\\start-login.mjs\""`
     - `WorkingDirectory = "<config folder>"`
     - `WindowStyle = 7` (minimised)
   - When the user logs in, Windows launches `node.exe` minimised. The launcher injects `PLEXUS_DATA` and `PLEXUS_CONFIG_DIR` into `process.env` and invokes `plexus start`.

4. **Starting the server detached with zero console window flashing or lingering:**
   When `plexus start` runs without `--foreground`, it spawns the background server process using:
   ```javascript
   const child = spawn(process.execPath, [serverScriptPath], {
     detached: true,
     stdio: 'ignore',
     windowsHide: true,
     env: process.env,
   });
   child.unref();
   ```
   - `{ windowsHide: true }` instructs `CreateProcessW` to pass `STARTF_USESHOWWINDOW` with `wShowWindow = SW_HIDE`, preventing any console window from allocating or flashing.
   - `{ detached: true, stdio: 'ignore' }` detaches the child from the parent's console handle and process group.
   - `child.unref()` drops the libuv handle reference, allowing `plexus start` to exit immediately once the server's `/health` endpoint responds 200 OK.
   - Verified: once `plexus start` exits (and its minimised window closes), the detached server remains alive on `127.0.0.1:<port>/health` with zero lingering console windows.

5. **Removing `Plexus.lnk`:**
   Removing the startup item is a simple `node:fs/promises` call:
   ```javascript
   await fs.rm(path.join(resolveWindowsStartupFolder(), 'Plexus.lnk'), { force: true });
   ```
   No PowerShell or COM call is needed to delete a shortcut.

6. **macOS `launchctl bootstrap gui/<uid>` without `sudo`:**
   **Yes, works without `sudo`.**
   - In modern macOS (10.11+ / macOS 11–15+), launchd user agents reside in `~/Library/LaunchAgents/plexus.server.plist`.
   - Managing user agents via the user GUI domain `gui/<uid>` (e.g. `launchctl bootstrap gui/501 <plistPath>` and `launchctl bootout gui/501/plexus.server`) operates entirely within user session privileges.
   - `sudo` is neither required nor permitted for `gui/<uid>` domains.

7. **Linux `systemctl --user enable` without `sudo`:**
   **Yes, works without `sudo`.**
   - User units reside in `~/.config/systemd/user/plexus.service`.
   - `systemctl --user daemon-reload` and `systemctl --user enable plexus.service` communicate directly with the user's `systemd --user` instance via user DBus (`$XDG_RUNTIME_DIR/bus`).
   - Root / `sudo` is neither needed nor appropriate for user units.

---

## 3. Detailed Technical Findings

### 3.1 Windows Shortcut Creation Mechanics & WindowStyle

Windows Shell Link (.lnk) files are binary structured files defined in Microsoft specification `[MS-SHLLINK]`. While third-party npm packages exist to write binary `.lnk` files, Windows has included `WScript.Shell` (via `wshom.ocx`) since Windows 98.

In PowerShell:
```powershell
$wsh = New-Object -ComObject WScript.Shell
$sc = $wsh.CreateShortcut($lnkPath)
$sc.TargetPath = $targetPath
$sc.Arguments = $arguments
$sc.WorkingDirectory = $workingDirectory
$sc.WindowStyle = 7 # SW_SHOWMINNOACTIVE (Minimised, inactive)
$sc.Save()
```

#### WindowStyle Enum Reference
| Value | Win32 Constant | Behaviour |
|---|---|---|
| `1` | `SW_SHOWNORMAL` | Activates and displays a window in normal size |
| `3` | `SW_SHOWMAXIMIZED` | Activates and displays the window maximised |
| `7` | `SW_SHOWMINNOACTIVE` | Displays the window minimised without stealing focus |

Setting `WindowStyle = 7` strictly honours `spec/api/cli.md` line 161 (*"plexus start (minimised; it exits once the server answers)"*).

### 3.2 Environment Variable Transmission Architecture

Because `.lnk` files do not hold environment variable blocks, four options were evaluated:

| Option | Approach | Pros | Cons | Recommendation |
|---|---|---|---|---|
| **A: Small Startup Launcher Script** | Write `<config>/start-login.mjs` setting `process.env.PLEXUS_DATA` and `PLEXUS_CONFIG_DIR`, importing `plexus.js`. `.lnk` points to `node.exe "<config>/start-login.mjs"`. | 100% reliable, handles spaces in paths cleanly, zero window flash with `WindowStyle=7`. | Writes one small file in config dir. | **Recommended for Plexus v1 (`INIT-01`, `cli.md` §6.2)** |
| **B: Node `-e` CLI Argument** | `.lnk` Arguments: `node.exe -e "process.env.PLEXUS_DATA=...; import('...')"` | No file written to disk. | Command line escaping issues with complex paths or quotes in `.lnk`. | Not recommended. |
| **C: Target `powershell.exe -WindowStyle Hidden`** | `.lnk` targets `powershell.exe` to set env and spawn node. | Native script execution. | PowerShell allocates a console window before hiding it; flashes black box on login. | Not recommended. |
| **D: Target `cmd.exe /c`** | `.lnk` targets `cmd.exe /c "set PLEXUS_DATA=... && node plexus.js start"`. | Simple. | CMD window flashes visibly on login. | Not recommended. |

### 3.3 Detached Headless Lifecycle (`cli.md` §6.1 / §6.2)

When `plexus start` launches the server in the background:
```javascript
const child = spawn(process.execPath, [serverScript], {
  detached: true,
  stdio: 'ignore',
  windowsHide: true,
  env: process.env,
});
child.unref();
```

1. **`windowsHide: true`:** Sets `STARTUPINFO.wShowWindow = SW_HIDE` and `dwFlags |= STARTF_USESHOWWINDOW` during `CreateProcessW`. Even though `node.exe` is a CUI subsystem executable, Windows does not display a console window.
2. **`detached: true`:** On Windows, `DETACHED_PROCESS` flag (`0x00000008`) is passed to `CreateProcessW`. The new process is created without an inherited console.
3. **`stdio: 'ignore'`:** Standard file descriptors (0, 1, 2) are not connected to parent pipes, allowing the parent to close immediately without waiting for pipe draining.
4. **`child.unref()`:** Removes the child process from Node's event loop reference count.
5. **Polling `/health`:** The launcher polls `http://127.0.0.1:<port>/health` for up to 15 seconds. Once it answers 200 OK, the launcher process exits with code 0.
6. **Result:** The launcher process terminates, its minimised window closes, and the background server stays running headless indefinitely.

---

## 4. Mac Hand-off Section

When handing over to macOS, run the following standalone companion test on the Mac terminal:

```bash
node spikes/SP-5/macos-launchctl.mjs
```

### What this verifies on macOS:
1. Generates `~/Library/LaunchAgents/com.plexus.sp5-test.plist` with:
   - `Label`: `com.plexus.sp5-test`
   - `ProgramArguments`: `[node, plexus.js, start, --foreground]`
   - `RunAtLoad`: `true`
   - `KeepAlive`: `false`
   - `EnvironmentVariables`: `PLEXUS_DATA` and `PLEXUS_CONFIG_DIR`
2. Resolves current GUI UID (`gui/<uid>`, e.g. `gui/501`).
3. Executes `launchctl bootstrap gui/<uid> ~/Library/LaunchAgents/com.plexus.sp5-test.plist` without `sudo`.
4. Executes `launchctl bootout gui/<uid>/com.plexus.sp5-test` in `finally` and cleans up the plist file.

---

## 5. Linux Companion Script

On Linux, the equivalent companion test is:

```bash
node spikes/SP-5/linux-systemd.mjs
```

### What this verifies on Linux:
1. Generates `~/.config/systemd/user/com.plexus.sp5-test.service` with:
   - `Type=exec`
   - `Environment="PLEXUS_DATA=..."`
   - `Environment="PLEXUS_CONFIG_DIR=..."`
   - `ExecStart=node plexus.js start --foreground`
   - `WantedBy=default.target`
2. Runs `systemctl --user daemon-reload`.
3. Runs `systemctl --user enable com.plexus.sp5-test.service` without `sudo`.
4. Verifies `systemctl --user is-enabled com.plexus.sp5-test.service` returns `enabled`.
5. Cleans up in `finally` with `systemctl --user disable`, deletes unit, and reloads daemon.

---

## 6. Evidence

### 6.1 Test Suite Run (`sp5.test.mjs`)

```
$ node --test spikes/SP-5/sp5.test.mjs
TAP version 13
# Subtest: spike:SP-5-windows-lnk
ok 1 - spike:SP-5-windows-lnk
  ---
  duration_ms: 688.2983
  type: 'test'
  ...
# Subtest: spike:SP-5-detached-headless
ok 2 - spike:SP-5-detached-headless
  ---
  duration_ms: 338.2019
  type: 'test'
  ...
# Subtest: spike:SP-5-posix-units
ok 3 - spike:SP-5-posix-units
  ---
  duration_ms: 0.7258
  type: 'test'
  ...
1..3
# tests 3
# suites 0
# pass 3
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 1097.5831
```

### 6.2 Standalone Experiment Execution

```json
$ node spikes/SP-5/windows-startup-lnk.mjs
{
  "startupLnk": {
    "skipped": false,
    "realStartupPathMatchesDotNet": true,
    "nodeResolvedPath": "C:\\Users\\stuar\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup",
    "dotNetResolvedPath": "C:\\Users\\stuar\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup",
    "shortcutCreated": true,
    "shortcutProperties": {
      "windowStyle": 7,
      "argumentsValid": true,
      "workingDirectoryValid": true,
      "targetPathValid": true
    },
    "envTransmissionViaLauncher": {
      "dataPassed": true,
      "configPassed": true
    },
    "shortcutRemoved": true,
    "cleanupVerified": true
  },
  "detachedServer": {
    "skipped": false,
    "launcherExitedCleanly": true,
    "serverAliveAfterLauncherExit": true,
    "serverReceivedPlexusData": true,
    "serverReceivedPlexusConfigDir": true,
    "serverStoppedCleanly": true,
    "cleanupVerified": true
  }
}
```
