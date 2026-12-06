; Vice NSIS hooks (electron-builder). The `vice` command shims (bin\vice.cmd, bin\vice.ps1) ship as
; extraFiles; resources\setup-hooks.ps1 adds bin to the user's PATH and moves old installs over.
; The installer is 32-bit: Sysnative reaches the 64-bit PowerShell (needed for the Appx cmdlets).

!macro vicePowerShell _VAR
  StrCpy ${_VAR} "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  IfFileExists "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" 0 +2
    StrCpy ${_VAR} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
!macroend

!macro customInstall
  !insertmacro vicePowerShell $R9
  DetailPrint "Registering the vice command..."
  nsExec::ExecToLog `"$R9" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\setup-hooks.ps1" -Action Install -InstallDir "$INSTDIR"`
  Pop $R8
!macroend

!macro customUnInstall
  ; An update (--updated) reinstalls right after: keep PATH and the Explorer menu as they are.
  ${ifNot} ${isUpdated}
    !insertmacro vicePowerShell $R9
    nsExec::ExecToLog `"$R9" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$b = '$INSTDIR\bin'; $$p = [Environment]::GetEnvironmentVariable('Path','User'); $$parts = @($$p -split ';' | Where-Object { $$_ -and $$_.Trim().TrimEnd('\') -ne $$b }); [Environment]::SetEnvironmentVariable('Path', ($$parts -join ';'), 'User')"`
    Pop $R8
    ; Explorer right-click "Vice" menu (classic verbs registered by the app at runtime)
    DeleteRegKey HKCU "Software\Classes\Directory\shell\Vice"
    DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\Vice"
    DeleteRegKey HKCU "Software\Classes\Drive\shell\Vice"
    ; Windows 11 menu package a source install may have registered (its DLL was in $INSTDIR\shell)
    nsExec::ExecToLog `"$R9" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "Get-AppxPackage -Name 'ViceTerminal.ExplorerMenu' -ErrorAction SilentlyContinue | Remove-AppxPackage -ErrorAction SilentlyContinue"`
    Pop $R8
  ${endIf}
!macroend
