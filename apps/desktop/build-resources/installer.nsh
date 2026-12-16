; GING's additions to electron-builder's NSIS installer (electron-builder.yml's
; nsis.include): the `ging` command (#710).
;
; The command is resources\bin\ging.cmd in the install folder; installing adds
; that folder to the user's PATH (HKCU\Environment), uninstalling removes it.
; resources\userPath.ps1 does the editing (see why there), before the
; uninstaller deletes the files. An update runs the old version's uninstaller
; and then installs: the folder goes and comes back.
;
; Terminals opened afterwards see the change: WM_SETTINGCHANGE tells Explorer,
; which starts them, to read the environment again.

!macro gingUserPath action
  nsExec::Exec '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\userPath.ps1" -Action ${action} -Folder "$INSTDIR\resources\bin"'
  Pop $0
  DetailPrint "ging command, user PATH ${action}: exit $0"
  SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
!macroend

!macro customInstall
  !insertmacro gingUserPath Add
!macroend

!macro customUnInstall
  !insertmacro gingUserPath Remove
!macroend
