@echo off
rem `vice`, `vice .`, `vice <folder>`: starts Vice (or hands the folder to the running one).
rem Vice runs with the home folder as its process cwd, so nothing is ever resolved from a project
rem folder; the caller's folder is passed as --launch-cwd for `vice .` and relative folder args.
set ELECTRON_RUN_AS_NODE=
start "" /D "%USERPROFILE%" "%~dp0..\Vice.exe" "--launch-cwd=%CD%\." %*
exit /b 0
