!macro customInstall
  ; Create CLI bin folder & vice.cmd shim so typing "vice" in any terminal launches Vice
  CreateDirectory "$INSTDIR\bin"
  FileOpen $0 "$INSTDIR\bin\vice.cmd" w
  FileWrite $0 "@echo off$\r$\n"
  FileWrite $0 "set ELECTRON_RUN_AS_NODE=$\r$\n"
  ; Home folder as process cwd (no executable lookup from project folders); caller folder via --launch-cwd
  FileWrite $0 "start $\"$\" /D $\"%USERPROFILE%$\" $\"$INSTDIR\Vice.exe$\" $\"--launch-cwd=%CD%\.$\" %*$\r$\n"
  FileWrite $0 "exit /b 0$\r$\n"
  FileClose $0

  ; Append $INSTDIR\bin to current user PATH (safe PowerShell deduplicated update)
  nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$$b = ''$INSTDIR\bin''; $$p = [Environment]::GetEnvironmentVariable(''Path'',''User''); $$parts = @($$p -split '';'' | Where-Object { $$_ -and $$_.Trim() -ne $$b }); $$parts += $$b; [Environment]::SetEnvironmentVariable(''Path'', ($$parts -join '';''), ''User'')"'
!macroend

!macro customUnInstall
  ; Remove $INSTDIR\bin from current user PATH
  nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$$b = ''$INSTDIR\bin''; $$p = [Environment]::GetEnvironmentVariable(''Path'',''User''); $$parts = @($$p -split '';'' | Where-Object { $$_ -and $$_.Trim() -ne $$b }); [Environment]::SetEnvironmentVariable(''Path'', ($$parts -join '';''), ''User'')"'
  ; Explorer right-click "Vice" menu (registered by the app at runtime)
  DeleteRegKey HKCU "Software\Classes\Directory\shell\Vice"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\Vice"
  DeleteRegKey HKCU "Software\Classes\Drive\shell\Vice"
  Delete "$INSTDIR\bin\vice.cmd"
  RMDir "$INSTDIR\bin"
!macroend
