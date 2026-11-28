@echo off
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
if exist "%~dp0release\win-unpacked\Vice.exe" (
  start "" /D "%CD%" "%~dp0release\win-unpacked\Vice.exe" %*
) else (
  start "" /D "%CD%" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
)
exit /b 0
