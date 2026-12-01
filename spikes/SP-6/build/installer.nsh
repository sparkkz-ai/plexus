; Adds System.AppUserModel.ToastActivatorCLSID to the Start Menu shortcut that
; electron-builder just created (it already set the AppUserModelID).
!define TOAST_ACTIVATOR_CLSID "{7D4F1C2E-8A53-4B6E-9C1D-5E2A6F0B3D17}"

!macro customInstall
  InitPluginsDir
  File "/oname=$PLUGINSDIR\shortcut-props.ps1" "${BUILD_RESOURCES_DIR}\shortcut-props.ps1"
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\shortcut-props.ps1" -Mode set -Link "$newStartMenuLink" -Clsid "${TOAST_ACTIVATOR_CLSID}"'
  Pop $0
  DetailPrint "shortcut-props exit code: $0"
!macroend
