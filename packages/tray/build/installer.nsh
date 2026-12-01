; Adds System.AppUserModel.ToastActivatorCLSID to the Start Menu shortcut that
; electron-builder just created. It has already set the AppUserModelID from appId.
; Keep the GUID equal to TOAST_ACTIVATOR_CLSID in constants.cjs.
!define TOAST_ACTIVATOR_CLSID "{B6A8F1D3-4C27-4E59-9A0B-3D5E7C1F2A64}"

!macro customInstall
  InitPluginsDir
  File "/oname=$PLUGINSDIR\shortcut-props.ps1" "${BUILD_RESOURCES_DIR}\shortcut-props.ps1"
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\shortcut-props.ps1" -Mode set -Link "$newStartMenuLink" -Clsid "${TOAST_ACTIVATOR_CLSID}"'
  Pop $0
  DetailPrint "shortcut-props exit code: $0"
!macroend
