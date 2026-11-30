@echo off
REM Runs SITHUB as the shared server - started by the "SITHUB server" scheduled task that
REM server-install.bat makes (at start-up, whether anyone is logged on or not).
REM - If the app stops unexpectedly it's started again after 15 seconds; Settings > Server > Restart
REM   starts it again at once (e.g. after new files were copied in); stopped on purpose (Stop server,
REM   on the server itself) it stays stopped.
REM - It never updates anything itself: a new version is copied into this folder by hand (the
REM   README, "Updating the server"), then the server is restarted.
REM - It uses this folder's own Node.js (runtime\node.exe), else the one installed.
REM What happens is written to logs\server-run.log in this folder.
setlocal EnableExtensions
REM New files can be copied over this one while it runs, and cmd reads batch files as it goes: run from a copy.
if /i "%~1"=="--run" goto :main
copy /y "%~f0" "%TEMP%\cimanager-server-run.bat" >nul
"%TEMP%\cimanager-server-run.bat" --run "%~dp0"
exit /b %errorlevel%

:main
cd /d "%~2"
if not exist "logs\" mkdir "logs"
set "LOG=%CD%\logs\server-run.log"
set "CIM_SERVER=1"
set "NODE=node"
if exist "runtime\node.exe" set "NODE=%CD%\runtime\node.exe"
call :log "Server runner started"

:loop
call :log "Starting SITHUB"
"%NODE%" src\server.js
set "CODE=%errorlevel%"
if "%CODE%"=="0" (
  call :log "Stopped on purpose - not restarting"
  exit /b 0
)
if "%CODE%"=="75" (
  call :log "Restarting, as asked"
  goto :loop
)
call :log "Stopped unexpectedly (exit code %CODE%) - starting again in 15 seconds"
timeout /t 15 /nobreak >nul
goto :loop

:log
>>"%LOG%" echo %DATE% %TIME% %~1
exit /b 0
