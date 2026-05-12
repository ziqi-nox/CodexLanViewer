@echo off
setlocal
cd /d "%~dp0"

set "CODEX_VIEWER_OPEN=1"
set "CODEX_VIEWER_OPEN_PAGE=connect"

if exist "%~dp0node.exe" set "NODE_EXE=%~dp0node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\OpenAI\Codex\bin\node.exe" set "NODE_EXE=%LOCALAPPDATA%\OpenAI\Codex\bin\node.exe"
if not defined NODE_EXE (
  for /f "delims=" %%N in ('where node 2^>nul') do (
    if not defined NODE_EXE set "NODE_EXE=%%N"
  )
)

if not defined NODE_EXE (
  echo Node.js was not found.
  echo Install Codex Desktop or Node.js, then run this file again.
  pause
  exit /b 1
)

echo Starting Codex LAN Viewer...
echo.
"%NODE_EXE%" "%~dp0server.js"
echo.
echo Codex LAN Viewer stopped.
pause
