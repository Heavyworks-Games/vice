@echo off
set ELECTRON_RUN_AS_NODE=
rem Vice runs with the home folder as its process cwd (never a project folder, so no executable is
rem ever resolved from it); the caller's folder is passed as --launch-cwd for relative folder args.
if exist "%~dp0release\win-unpacked\Vice.exe" (
  start "" /D "%USERPROFILE%" "%~dp0release\win-unpacked\Vice.exe" "--launch-cwd=%CD%\." %*
) else (
  start "" /D "%USERPROFILE%" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0." "--launch-cwd=%CD%\."
)
exit /b 0
