# SP-6 Windows results: SPARKKZ, 2026-12-01

Windows 10.0.26300, Node v22.23.5, Electron 45.5.0

| Question | Answer |
|---|---|
| toastButtonsReachHandleActivation | yes |
| leftClickReachesTrayWithContextMenu | yes |
| unsignedBuildInstallsAndStartsWithoutConsole | yes |
| testSignedBuildInstallsAndStartsWithoutConsole | yes |
| shortcutCarriesAppUserModelIdAndToastActivatorClsid | yes |

## Evidence

```json
{
  "unsigned": {
    "label": "unsigned",
    "registeredBeforeInstall": [],
    "installExitCode": 0,
    "installerFile": "C:\\Users\\stuar\\orca\\workspaces\\plexus\\Plexus\\spikes\\SP-6\\dist\\unsigned\\sp6-setup.exe",
    "installerStdout": "",
    "installerStderr": "",
    "registeredAfterInstall": [],
    "shortcutExists": true,
    "installedExeExists": true,
    "shortcut": {
      "link": "C:\\Users\\stuar\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Plexus Tray Spike.lnk",
      "target": "C:\\Users\\stuar\\AppData\\Local\\Programs\\@plexustray-spike\\Plexus Tray Spike.exe",
      "appUserModelId": "plexus.tray-spike",
      "toastActivatorClsid": "{7D4F1C2E-8A53-4B6E-9C1D-5E2A6F0B3D17}"
    },
    "shortcutHasAppUserModelId": true,
    "shortcutHasToastActivatorClsid": true,
    "peSubsystem": 2,
    "peSubsystemMeaning": "Windows GUI: no console window",
    "signatureStatus": "NotSigned",
    "started": true,
    "processCheck": {
      "appPids": [
        36120,
        14156,
        41480
      ],
      "consoleChildren": [],
      "how": "Win32_Process: conhost, OpenConsole or cmd child of the app process"
    },
    "noConsoleWindow": true,
    "appEvents": [
      {
        "t": "2026-12-01T21:52:33.171Z",
        "event": "start",
        "detail": {
          "electron": "45.5.0",
          "platform": "win32",
          "arch": "x64",
          "appUserModelId": "plexus.tray-spike",
          "execPath": "C:\\Users\\stuar\\AppData\\Local\\Programs\\@plexustray-spike\\Plexus Tray Spike.exe",
          "isPackaged": true,
          "notificationSupported": true,
          "resultsFile": "C:\\Users\\stuar\\AppData\\Local\\Temp\\plexus-sp6\\win32-2026-12-01T21-52-33-131Z.json"
        }
      },
      {
        "t": "2026-12-01T21:52:38.197Z",
        "event": "notification shown",
        "detail": null
      },
      {
        "t": "2026-12-01T21:52:42.162Z",
        "event": "handleActivation",
        "detail": {
          "type": "click",
          "arguments": "approve"
        }
      },
      {
        "t": "2026-12-01T21:52:42.162Z",
        "event": "body clicked",
        "detail": {
          "via": "handleActivation"
        }
      },
      {
        "t": "2026-12-01T21:52:42.165Z",
        "event": "body clicked",
        "detail": {
          "via": "instance click"
        }
      },
      {
        "t": "2026-12-01T21:52:47.076Z",
        "event": "tray click",
        "detail": {
          "bounds": {
            "x": 3498,
            "y": 1975,
            "width": 40,
            "height": 40
          }
        }
      }
    ],
    "ownerFlags": {},
    "startedAndStayedAliveUntilKill": true,
    "cleanedUp": true
  },
  "testSigned": {
    "label": "test-signed",
    "registeredBeforeInstall": [],
    "installExitCode": 0,
    "installerFile": "C:\\Users\\stuar\\orca\\workspaces\\plexus\\Plexus\\spikes\\SP-6\\dist\\signed\\sp6-setup.exe",
    "installerStdout": "",
    "installerStderr": "",
    "registeredAfterInstall": [],
    "shortcutExists": true,
    "installedExeExists": true,
    "shortcut": {
      "link": "C:\\Users\\stuar\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Plexus Tray Spike.lnk",
      "target": "C:\\Users\\stuar\\AppData\\Local\\Programs\\@plexustray-spike\\Plexus Tray Spike.exe",
      "appUserModelId": "plexus.tray-spike",
      "toastActivatorClsid": "{7D4F1C2E-8A53-4B6E-9C1D-5E2A6F0B3D17}"
    },
    "shortcutHasAppUserModelId": true,
    "shortcutHasToastActivatorClsid": true,
    "peSubsystem": 2,
    "peSubsystemMeaning": "Windows GUI: no console window",
    "signatureStatus": "UnknownError",
    "started": true,
    "processCheck": {
      "appPids": [
        35948,
        1936,
        33940
      ],
      "consoleChildren": [],
      "how": "Win32_Process: conhost, OpenConsole or cmd child of the app process"
    },
    "noConsoleWindow": true,
    "appEvents": [
      {
        "t": "2026-12-01T21:53:53.178Z",
        "event": "start",
        "detail": {
          "electron": "45.5.0",
          "platform": "win32",
          "arch": "x64",
          "appUserModelId": "plexus.tray-spike",
          "execPath": "C:\\Users\\stuar\\AppData\\Local\\Programs\\@plexustray-spike\\Plexus Tray Spike.exe",
          "isPackaged": true,
          "notificationSupported": true,
          "resultsFile": "C:\\Users\\stuar\\AppData\\Local\\Temp\\plexus-sp6\\win32-2026-12-01T21-53-53-136Z.json"
        }
      }
    ],
    "startedAndStayedAliveUntilKill": true,
    "cleanedUp": true,
    "trustedByOwner": "yes",
    "signStatus": {
      "appExe": "UnknownError",
      "installer": "UnknownError"
    }
  }
}
```
