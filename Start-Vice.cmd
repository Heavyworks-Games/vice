@echo off
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
if exist "%~dp0release\win-unpacked\Vice.exe" (
  start "" "%~dp0release\win-unpacked\Vice.exe" %*
) else (
  start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0." %*
)
