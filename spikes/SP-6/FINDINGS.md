# Spike SP-6 Findings: Electron tray on Windows and macOS

Status: the macOS unsigned half ran on a Mac; the Windows half ran on the owner's Windows machine (SPARKKZ, Windows 10.0.26300, x64, Node 22.23.5) on 2026-12-02. Electron `45.5.0` (latest stable, major 45), electron-builder `26.18.0`, both pinned exactly in `spikes/SP-6/package.json`. Raw results: `results/windows-SPARKKZ-2026-12-01.json` and `.md`, `results/darwin-*.json`.

To repeat the Windows run: `git pull`, `node spikes/SP-6/run-windows.mjs --with-test-signed`, click Approve on the notification and left-click the blue tray square, then commit and push `spikes/SP-6/results`. It installs per user (no admin) and removes everything at the end.

## 1. Questions and answers

| Question | Windows | macOS |
|---|---|---|
| `toastXml` buttons reach `Notification.handleActivation` | **yes.** Approve arrived as `{type: "click", arguments: "approve"}` | n/a (uses `actions`) |
| Left click reaches the tray with a context menu set | **yes** (`tray click` logged). A right click opens the menu and fires no `right-click` event | not tested, needs a human |
| Unsigned build installs and starts without a console window | **yes**: installer exit 0, GUI-subsystem exe (PE subsystem 2), started from the Start Menu shortcut, no `conhost`, `OpenConsole` or `cmd` child | n/a |
| Test-signed build installs and starts without a console window | **yes**, same checks. The self-signed signature status read `UnknownError` (the certificate was not trusted), see section 5 | n/a |
| Shortcut carries the AppUserModelID and ToastActivatorCLSID | **yes**, both read back from the installed shortcut | n/a |
| Developer ID build shows notification actions that an unsigned build does not | n/a | not tested, needs OD1 (no Developer ID exists yet). The unsigned build did not show the notification (section 2) |

### What TR-3 and TR-4a should take from the Windows run

- **Toast buttons:** read `details.arguments` in `handleActivation` (`approve`, `reject`) to tell a button from a click on the toast body (`launch="body"`). The type is `click` for both. Both `handleActivation` and the notification instance `click` event fired for the same activation.
- **Persistence:** `scenario="reminder"` keeps the toast on screen until dismissed. The spec does not ask for this; decide in TR-3 whether approvals should use it.
- **Left click versus menu:** with a context menu set, left click is a `click` event and right click shows the menu without a `right-click` event, so do not depend on `right-click`.
- **Install folder:** electron-builder named it from the scoped package name: `%LOCALAPPDATA%\Programs\@plexustray-spike`. TR-4a should set an explicit, readable folder name.
- **Start after install:** a manual run of the installer did not start the app afterwards. TR-4a should start the tray when the installer finishes, or rely on start at login.
- **Unsigned installer:** a manual double-click run showed no SmartScreen or other security dialog on this machine (Windows 10.0.26300), only a progress bar. One machine only.
- **Not covered:** Windows ARM (installer is x64 only); toast delivery when the app is not running (no COM server is registered for the CLSID); notifications from the test-signed app (the signed variant ran without the notification step).

### How the run went (honest note)

The first Windows runs failed for reasons in the runner, not the app: too little time to click, a runner that assumed the install folder, and a PowerShell module path inherited from PowerShell 7 that hid the `Cert:` drive. One early run installed with exit code 0 but left no shortcut or exe; no cause was found (a stale registration from the first run is the likely reason), and the runner now removes one before installing. The signed variant's trust step showed no Windows security dialog although the owner answered yes; the signature still read `UnknownError`, so the trust import probably did not take effect. That does not change the answers above.

## 2. What was observed on this Mac (macOS 27, arm64, unsigned)

- The app built with `electron-builder --mac dir` runs, starts and exits on its timer. `isPackaged` is true and `Notification.isSupported()` is true.
- The bundle is signed ad hoc by Electron's default (`Signature=adhoc`, `TeamIdentifier=not set`); bundle id `plexus.tray-spike`.
- `Notification.show()` with two `actions` fired `failed` with `The operation couldn't be completed. (UNErrorDomain error 1.)`. In Apple's UserNotifications, error 1 is `notificationsNotAllowed`. So the unsigned build **did not show the notification** (no permission was granted to this ad-hoc app). This is consistent with `ux/tray.md` §9 constraint 8 ("an unsigned build may not show notifications"). Raw file: `results/darwin-2026-12-01T18-18-11-645Z.json`.
- No human was present, so tray clicks and action clicks were not exercised.

### macOS: for the owner

1. `node spikes/SP-6/run-macos.mjs` (about 2 minutes the first time, it downloads Electron).
2. If macOS asks to allow notifications for "Electron"/"Plexus Tray Spike", allow. Otherwise open System Settings > Notifications and look for the app. If it is not listed, the `failed` event above is the answer for the unsigned build.
3. If the banner appears, click Approve (hover the banner, or use Options), then left-click and right-click the menu bar icon.
4. Commit `spikes/SP-6/results/darwin-*.json`.
5. Developer ID comparison (`not tested, needs OD1`): once a Developer ID certificate exists, run `CSC_NAME="Developer ID Application: <name>" node spikes/SP-6/run-macos.mjs` after removing `identity: null` from the `mac` block of `electron-builder.config.cjs`. Compare the `notification shown` and `action` events with the unsigned file. Notarisation is not needed to test this; a locally signed build is enough for notification permission.

## 3. electron-builder: how the shortcut gets both properties

Found by reading `app-builder-lib` 26.18.0 (`templates/nsis/include/installer.nsh`) and building with it:

- **AppUserModelID**: electron-builder's NSIS template already writes it. After `CreateShortCut` it calls `WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"`, and `APP_ID` is the config's `appId`. So `appId` must equal the AUMID the app passes to `app.setAppUserModelId`. The spike sets both from one function (`app-id.cjs`).
- **ToastActivatorCLSID**: electron-builder has **no option** for it, and the `WinShell` NSIS plugin has only `SetLnkAUMI` and `UninstShortcut`. The smallest working step is a custom include, `build/installer.nsh`, picked up automatically because it is named `installer.nsh` in the build resources folder (setting `nsis.include: 'build/installer.nsh'` was **not** picked up; the path is resolved against the build resources folder). Its `customInstall` macro runs after the shortcut is created, extracts `build/shortcut-props.ps1` to the plugins dir and runs it with `nsExec` (Windows PowerShell 5.1, no admin). The script loads the `.lnk` through COM `IPropertyStore` and writes `System.AppUserModel.ToastActivatorCLSID` (property key `{9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}`, pid 26, `VT_CLSID`). The same script reads both properties back (`-Mode get`), which is how the runner verifies them.
- Per-user install (`oneClick: true`, `perMachine: false`) installs to `%LOCALAPPDATA%\Programs\<productName>` and the shortcut to the user's Start Menu, so no admin prompt. `signAndEditExecutable: false` avoids electron-builder downloading its `winCodeSign` tools, which fails on Windows without symlink rights.
- Verified on this Mac: the Windows NSIS installer builds with the include (a deliberate `!error` in the file broke the build, proving it is used). **Not verified**: the PowerShell/COM code and the property write, because they only run on Windows. If `run-windows.mjs` reports `shortcutHasToastActivatorClsid: false`, fix `shortcut-props.ps1` first.
- Reuse in TR-4a: copy `build/installer.nsh` and `build/shortcut-props.ps1`, set `appId` to the derived AUMID, choose one stable CLSID GUID.
- The spec says only that the AUMID "is derived from the package name". The spike uses: drop the leading `@` of a scoped name, turn `/` into `.` (`@plexus/tray` gives `plexus.tray`). **TR-4a should confirm this rule**; it is an assumption.
- A CLSID on the shortcut is half of toast activation after the app has exited; a COM server registered for that CLSID is the other half. The spike does not register one, so it tests only activation while the app is running (the case that matters for a running tray).

## 4. How "no console window" is checked (Windows runner)

Two checks, both recorded: (1) the PE `Subsystem` field of the installed exe (2 = Windows GUI, 3 = console; already confirmed as 2 for the built `Plexus Tray Spike.exe`); (2) after launching through the Start Menu shortcut (`explorer.exe <lnk>`), the process list (`Win32_Process`) has no `conhost.exe`, `OpenConsole.exe` or `cmd.exe` whose parent is the app. The app also needs to log `start` within 20 s.

## 5. Test-signed build

The runner creates a self-signed code-signing certificate in `Cert:\CurrentUser\My`, builds the app folder, signs the exe with `Set-AuthenticodeSignature`, builds the installer from that folder (`--prepackaged`), signs the installer, installs it silently, repeats the shortcut, console and start checks, then removes the certificate from all three stores. The uninstaller stub inside the installer is not signed. Trusting the certificate (CurrentUser Root and TrustedPublisher) shows a Windows dialog but needs no admin; declining records `skipped`.

## 6. Not tested

macOS tray clicks and action clicks; the Developer ID comparison; Windows ARM (the installer is x64 only); notifications from the test-signed Windows build; toast delivery while the app is not running.

## 7. Files

`main.js` app; `app-id.cjs`, `lib.mjs` shared helpers; `run-windows.mjs`, `run-macos.mjs` runners; `electron-builder.config.cjs`; `build/installer.nsh`, `build/shortcut-props.ps1`; `sp6.test.mjs`; `results/`. Electron and electron-builder are dev dependencies of the spike only, because the spike must run the real shell to answer the question; the root `package.json` is untouched.
