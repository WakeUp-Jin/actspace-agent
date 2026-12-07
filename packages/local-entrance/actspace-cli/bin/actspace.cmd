@echo off
setlocal
if defined ACTSPACE_NODE (
  set "ELECTRON_RUN_AS_NODE=1"
  "%ACTSPACE_NODE%" "%~dp0actspace.mjs" %*
) else (
  node "%~dp0actspace.mjs" %*
)
exit /b %errorlevel%
