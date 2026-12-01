# SP-6 Windows results: SPARKKZ, 2026-12-01

Windows 10.0.26300, Node v22.23.5, Electron 45.5.0

| Question | Answer |
|---|---|
| toastButtonsReachHandleActivation | partly |
| leftClickReachesTrayWithContextMenu | yes |
| unsignedBuildInstallsAndStartsWithoutConsole | no |
| testSignedBuildInstallsAndStartsWithoutConsole | not tested |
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
    "exeFoundElsewhere": [
      "C:\\Users\\stuar\\AppData\\Local\\Programs\\@plexustray-spike\\Plexus Tray Spike.exe"
    ],
    "shortcutExists": true,
    "installedExeExists": false,
    "shortcut": {
      "link": "C:\\Users\\stuar\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Plexus Tray Spike.lnk",
      "target": "C:\\Users\\stuar\\AppData\\Local\\Programs\\@plexustray-spike\\Plexus Tray Spike.exe",
      "appUserModelId": "plexus.tray-spike",
      "toastActivatorClsid": "{7D4F1C2E-8A53-4B6E-9C1D-5E2A6F0B3D17}"
    },
    "shortcutHasAppUserModelId": true,
    "shortcutHasToastActivatorClsid": true,
    "started": true,
    "processCheck": {
      "appPids": [
        29348,
        31696,
        4056
      ],
      "consoleChildren": [],
      "how": "Win32_Process: conhost, OpenConsole or cmd child of the app process"
    },
    "noConsoleWindow": false,
    "appEvents": [
      {
        "t": "2026-12-01T21:38:01.459Z",
        "event": "start",
        "detail": {
          "electron": "45.5.0",
          "platform": "win32",
          "arch": "x64",
          "appUserModelId": "plexus.tray-spike",
          "execPath": "C:\\Users\\stuar\\AppData\\Local\\Programs\\@plexustray-spike\\Plexus Tray Spike.exe",
          "isPackaged": true,
          "notificationSupported": true,
          "resultsFile": "C:\\Users\\stuar\\AppData\\Local\\Temp\\plexus-sp6\\win32-2026-12-01T21-38-01-419Z.json"
        }
      },
      {
        "t": "2026-12-01T21:38:06.478Z",
        "event": "notification shown",
        "detail": null
      },
      {
        "t": "2026-12-01T21:38:08.644Z",
        "event": "handleActivation",
        "detail": {
          "type": "click",
          "arguments": "approve"
        }
      },
      {
        "t": "2026-12-01T21:38:08.644Z",
        "event": "body clicked",
        "detail": {
          "via": "handleActivation"
        }
      },
      {
        "t": "2026-12-01T21:38:08.647Z",
        "event": "body clicked",
        "detail": {
          "via": "instance click"
        }
      },
      {
        "t": "2026-12-01T21:38:26.537Z",
        "event": "tray click",
        "detail": {
          "bounds": {
            "x": 3498,
            "y": 1975,
            "width": 40,
            "height": 40
          }
        }
      },
      {
        "t": "2026-12-01T21:38:31.492Z",
        "event": "notification shown",
        "detail": null
      },
      {
        "t": "2026-12-01T21:38:34.215Z",
        "event": "handleActivation",
        "detail": {
          "type": "click",
          "arguments": "approve"
        }
      },
      {
        "t": "2026-12-01T21:38:34.216Z",
        "event": "body clicked",
        "detail": {
          "via": "handleActivation"
        }
      },
      {
        "t": "2026-12-01T21:38:34.218Z",
        "event": "body clicked",
        "detail": {
          "via": "instance click"
        }
      },
      {
        "t": "2026-12-01T21:38:41.423Z",
        "event": "notification shown",
        "detail": null
      },
      {
        "t": "2026-12-01T21:38:44.025Z",
        "event": "handleActivation",
        "detail": {
          "type": "click",
          "arguments": "approve"
        }
      },
      {
        "t": "2026-12-01T21:38:44.026Z",
        "event": "body clicked",
        "detail": {
          "via": "handleActivation"
        }
      },
      {
        "t": "2026-12-01T21:38:44.029Z",
        "event": "body clicked",
        "detail": {
          "via": "instance click"
        }
      },
      {
        "t": "2026-12-01T21:38:56.491Z",
        "event": "notification shown",
        "detail": null
      },
      {
        "t": "2026-12-01T21:39:00.128Z",
        "event": "handleActivation",
        "detail": {
          "type": "click",
          "arguments": "approve"
        }
      },
      {
        "t": "2026-12-01T21:39:00.128Z",
        "event": "body clicked",
        "detail": {
          "via": "handleActivation"
        }
      },
      {
        "t": "2026-12-01T21:39:00.130Z",
        "event": "body clicked",
        "detail": {
          "via": "instance click"
        }
      },
      {
        "t": "2026-12-01T21:39:07.741Z",
        "event": "tray click",
        "detail": {
          "bounds": {
            "x": 3498,
            "y": 1975,
            "width": 40,
            "height": 40
          }
        }
      },
      {
        "t": "2026-12-01T21:39:10.997Z",
        "event": "notification shown",
        "detail": null
      },
      {
        "t": "2026-12-01T21:39:12.081Z",
        "event": "handleActivation",
        "detail": {
          "type": "click",
          "arguments": "approve"
        }
      },
      {
        "t": "2026-12-01T21:39:12.082Z",
        "event": "body clicked",
        "detail": {
          "via": "handleActivation"
        }
      },
      {
        "t": "2026-12-01T21:39:12.084Z",
        "event": "body clicked",
        "detail": {
          "via": "instance click"
        }
      },
      {
        "t": "2026-12-01T21:39:15.082Z",
        "event": "notification shown",
        "detail": null
      },
      {
        "t": "2026-12-01T21:39:15.949Z",
        "event": "handleActivation",
        "detail": {
          "type": "click",
          "arguments": "approve"
        }
      },
      {
        "t": "2026-12-01T21:39:15.950Z",
        "event": "body clicked",
        "detail": {
          "via": "handleActivation"
        }
      },
      {
        "t": "2026-12-01T21:39:15.952Z",
        "event": "body clicked",
        "detail": {
          "via": "instance click"
        }
      },
      {
        "t": "2026-12-01T21:39:21.486Z",
        "event": "notification shown",
        "detail": null
      },
      {
        "t": "2026-12-01T21:39:46.493Z",
        "event": "notification shown",
        "detail": null
      },
      {
        "t": "2026-12-01T21:40:11.490Z",
        "event": "notification shown",
        "detail": null
      },
      {
        "t": "2026-12-01T21:40:25.160Z",
        "event": "handleActivation",
        "detail": {
          "type": "click",
          "arguments": "approve"
        }
      },
      {
        "t": "2026-12-01T21:40:25.161Z",
        "event": "body clicked",
        "detail": {
          "via": "handleActivation"
        }
      },
      {
        "t": "2026-12-01T21:40:25.163Z",
        "event": "body clicked",
        "detail": {
          "via": "instance click"
        }
      },
      {
        "t": "2026-12-01T21:40:26.287Z",
        "event": "handleActivation",
        "detail": {
          "type": "click",
          "arguments": "approve"
        }
      },
      {
        "t": "2026-12-01T21:40:26.287Z",
        "event": "body clicked",
        "detail": {
          "via": "handleActivation"
        }
      },
      {
        "t": "2026-12-01T21:40:26.289Z",
        "event": "body clicked",
        "detail": {
          "via": "instance click"
        }
      },
      {
        "t": "2026-12-01T21:40:27.453Z",
        "event": "handleActivation",
        "detail": {
          "type": "click",
          "arguments": "approve"
        }
      },
      {
        "t": "2026-12-01T21:40:27.453Z",
        "event": "body clicked",
        "detail": {
          "via": "handleActivation"
        }
      },
      {
        "t": "2026-12-01T21:40:27.455Z",
        "event": "body clicked",
        "detail": {
          "via": "instance click"
        }
      },
      {
        "t": "2026-12-01T21:40:36.482Z",
        "event": "notification shown",
        "detail": null
      },
      {
        "t": "2026-12-01T21:40:44.781Z",
        "event": "handleActivation",
        "detail": {
          "type": "click",
          "arguments": "approve"
        }
      },
      {
        "t": "2026-12-01T21:40:44.782Z",
        "event": "body clicked",
        "detail": {
          "via": "handleActivation"
        }
      },
      {
        "t": "2026-12-01T21:40:44.784Z",
        "event": "body clicked",
        "detail": {
          "via": "instance click"
        }
      },
      {
        "t": "2026-12-01T21:41:01.480Z",
        "event": "notification shown",
        "detail": null
      },
      {
        "t": "2026-12-01T21:41:17.795Z",
        "event": "handleActivation",
        "detail": {
          "type": "click",
          "arguments": "approve"
        }
      },
      {
        "t": "2026-12-01T21:41:17.796Z",
        "event": "body clicked",
        "detail": {
          "via": "handleActivation"
        }
      },
      {
        "t": "2026-12-01T21:41:17.798Z",
        "event": "body clicked",
        "detail": {
          "via": "instance click"
        }
      },
      {
        "t": "2026-12-01T21:41:20.135Z",
        "event": "tray click",
        "detail": {
          "bounds": {
            "x": 3498,
            "y": 1975,
            "width": 40,
            "height": 40
          }
        }
      },
      {
        "t": "2026-12-01T21:41:20.831Z",
        "event": "tray click",
        "detail": {
          "bounds": {
            "x": 3498,
            "y": 1975,
            "width": 40,
            "height": 40
          }
        }
      },
      {
        "t": "2026-12-01T21:41:21.625Z",
        "event": "tray click",
        "detail": {
          "bounds": {
            "x": 3498,
            "y": 1975,
            "width": 40,
            "height": 40
          }
        }
      },
      {
        "t": "2026-12-01T21:41:26.483Z",
        "event": "notification shown",
        "detail": null
      },
      {
        "t": "2026-12-01T21:42:50.940Z",
        "event": "handleActivation",
        "detail": {
          "type": "click",
          "arguments": "approve"
        }
      },
      {
        "t": "2026-12-01T21:42:50.940Z",
        "event": "body clicked",
        "detail": {
          "via": "handleActivation"
        }
      },
      {
        "t": "2026-12-01T21:42:50.943Z",
        "event": "body clicked",
        "detail": {
          "via": "instance click"
        }
      },
      {
        "t": "2026-12-01T21:42:57.532Z",
        "event": "tray click",
        "detail": {
          "bounds": {
            "x": 3498,
            "y": 1975,
            "width": 40,
            "height": 40
          }
        }
      },
      {
        "t": "2026-12-01T21:42:59.556Z",
        "event": "notification shown",
        "detail": null
      },
      {
        "t": "2026-12-01T21:43:00.503Z",
        "event": "handleActivation",
        "detail": {
          "type": "click",
          "arguments": "approve"
        }
      },
      {
        "t": "2026-12-01T21:43:00.503Z",
        "event": "body clicked",
        "detail": {
          "via": "handleActivation"
        }
      },
      {
        "t": "2026-12-01T21:43:00.506Z",
        "event": "body clicked",
        "detail": {
          "via": "instance click"
        }
      },
      {
        "t": "2026-12-01T21:43:01.477Z",
        "event": "exit",
        "detail": {
          "reason": "timeout"
        }
      }
    ],
    "ownerFlags": {},
    "startedAndStayedAliveUntilKill": true,
    "cleanedUp": true
  }
}
```
