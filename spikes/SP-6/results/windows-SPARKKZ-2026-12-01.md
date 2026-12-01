# SP-6 Windows results: SPARKKZ, 2026-12-01

Windows 10.0.26300, Node v22.23.5, Electron 45.5.0

| Question | Answer |
|---|---|
| toastButtonsReachHandleActivation | not tested |
| leftClickReachesTrayWithContextMenu | not tested |
| unsignedBuildInstallsAndStartsWithoutConsole | no |
| testSignedBuildInstallsAndStartsWithoutConsole | not tested |
| shortcutCarriesAppUserModelIdAndToastActivatorClsid | no |

## Evidence

```json
{
  "unsigned": {
    "label": "unsigned",
    "installExitCode": 0,
    "shortcutExists": false,
    "installedExeExists": false,
    "started": false,
    "processCheck": {
      "appPids": [],
      "consoleChildren": [],
      "how": "Win32_Process: conhost, OpenConsole or cmd child of the app process"
    },
    "noConsoleWindow": false,
    "appEvents": [],
    "ownerFlags": {
      "ownerClickedApprove": false,
      "ownerLeftClicked": false
    },
    "startedAndStayedAliveUntilKill": false,
    "cleanedUp": true
  }
}
```
