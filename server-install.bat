@echo off
REM Makes this computer SITHUB server: one copy everyone on the network opens in their
REM browser. Run it once, as administrator, on the server, after CIManager-Setup.bat has installed
REM the app here. It:
REM   1. sets the app to answer the network (HOST=0.0.0.0 in .env) and where its data lives;
REM   2. opens its port in Windows Firewall (domain and private networks only);
REM   3. makes it a Windows service, "SITHUB server" (service\sithub-service.exe, settings in
REM      service\sithub-service.xml): Windows starts it with the computer and starts it again if it
REM      stops unexpectedly. It runs under a Windows account of your choice (it needs access to the
REM      network folders the app reads) - or as SYSTEM (type SYSTEM: no password; network folders are
REM      then reached as the computer itself, DOMAIN\COMPUTERNAME$, so they must allow that computer).
REM      A "SITHUB server" scheduled task from before (the older way) is removed;
REM   4. writes, in a "for-the-share" folder, cimanager-server.json and the icon: put both next to
REM      CIManager-Setup.bat on the share, and running that setup then just gives people a SITHUB
REM      shortcut to the server instead of installing a copy of their own.
REM Running it again changes the settings; nothing is lost.
setlocal EnableExtensions
cd /d "%~dp0"
set "APP=%CD%"
title SITHUB - server setup

net session >nul 2>&1
if errorlevel 1 (
  echo Run this as administrator: right-click server-install.bat ^> Run as administrator.
  pause
  exit /b 1
)
REM the folder's own Node.js (runtime\node.exe), else one installed
set "NODE_OK="
if exist "%APP%\runtime\node.exe" set "NODE_OK=1"
if not defined NODE_OK where node >nul 2>&1 && set "NODE_OK=1"
if not defined NODE_OK (
  echo Node.js was not found. Put node.exe in a runtime folder here ^(runtime\node.exe^): from the Windows
  echo zip at https://nodejs.org/en/download ^(version 22.13 or newer^), or from another SITHUB server folder.
  pause
  exit /b 1
)
if not exist "%APP%\src\server.js" (
  echo Run this from SITHUB's app folder ^(the one with src\server.js^).
  pause
  exit /b 1
)
set "SVC=%APP%\service\sithub-service.exe"
if not exist "%SVC%" (
  echo The service wrapper is missing: service\sithub-service.exe. Copy in the whole server zip again.
  pause
  exit /b 1
)

set "PORT=3000"
set "DATA="
if exist ".env" for /f "usebackq eol=# tokens=1,* delims==" %%a in (".env") do (
  if /i "%%a"=="PORT" set "PORT=%%b"
  if /i "%%a"=="DATA_DIR" set "DATA=%%~fb"
)
if not defined DATA set "DATA=%ProgramData%\CIManager"

echo.
echo SITHUB - server setup
echo   App:  %APP%
echo.
echo [1/5] Port and data folder
set /p "NEWPORT=      Port [%PORT%]: "
if defined NEWPORT set "PORT=%NEWPORT%"
REM SITHUB's OWN data (its database, logs and backups) - not the source files it reads (those are set in the
REM app, Settings > Sources): it must be on this computer's own disk, never a \\server\share path
if "%DATA:~0,2%"=="\\" set "DATA=%ProgramData%\CIManager"
echo       SITHUB's own data folder holds its database, logs and backups - on this computer's own disk.
echo       Not the folder of source files it reads: those are set in the app, Settings - Sources.
:ask_data
set "NEWDATA="
set /p "NEWDATA=      SITHUB's data folder [%DATA%]: "
if defined NEWDATA set "DATA=%NEWDATA%"
if not "%DATA:~0,2%"=="\\" goto :data_ok
echo       That's a network share - SITHUB's data must be on this computer's own disk, e.g. %ProgramData%\CIManager.
set "DATA=%ProgramData%\CIManager"
goto :ask_data
:data_ok
if not exist "%DATA%\" mkdir "%DATA%"
call :set_env HOST "0.0.0.0"
call :set_env PORT "%PORT%"
call :set_env DATA_DIR "%DATA%"
echo       Set in .env: HOST=0.0.0.0, PORT=%PORT%, DATA_DIR=%DATA%
REM Backups on the server: every 2 hours, compressed, kept 30 days (only when .env doesn't say already)
findstr /b /i /c:"BACKUP_KEEP_DAYS=" ".env" >nul 2>&1
if errorlevel 1 (
  call :set_env BACKUP_INTERVAL_HOURS "2"
  call :set_env BACKUP_KEEP_DAYS "30"
  echo       Backups: every 2 hours, compressed, kept 30 days ^(BACKUP_ settings in .env^)
)

REM The data of a copy that ran here for one person can be the shared copy's starting point.
if exist "%DATA%\taskmgr.db" goto :data_done
if not exist "%LOCALAPPDATA%\CIManager\taskmgr.db" goto :data_done
echo.
echo       There's a SITHUB database for %USERNAME% on this computer:
echo       %LOCALAPPDATA%\CIManager
choice /c YN /m "      Start the shared copy from it (copied, the original is kept)"
if errorlevel 2 goto :data_done
call :stop_local
robocopy "%LOCALAPPDATA%\CIManager" "%DATA%" /E /XF *.lock /NFL /NDL /NJH /NJS >nul
echo       Copied into %DATA%.
:data_done

echo.
echo [2/5] Windows Firewall: port %PORT% for the company network
netsh advfirewall firewall delete rule name="SITHUB" >nul 2>&1
netsh advfirewall firewall add rule name="SITHUB" dir=in action=allow protocol=TCP localport=%PORT% profile=domain,private >nul
if errorlevel 1 (echo       WARNING: couldn't add the firewall rule.) else (echo       Allowed: TCP %PORT% on domain and private networks.)

echo.
echo [3/5] Starting it with Windows: the SITHUB service
echo       SITHUB runs as a Windows service, "SITHUB server": Windows starts it with the computer, whether
echo       anyone is logged on or not, and starts it again if it stops unexpectedly.
echo       The account needs read access to the app folder and the network folders the app reads (KPI
echo       workbook and sources, planning exports, card database, timing reports) and write access to the
echo       A3 folder. Type SYSTEM to run it as the computer itself: no password, full access to this
echo       computer's folders, and network folders reached as %USERDOMAIN%\%COMPUTERNAME%$ (they must allow it).
echo       A service can't see mapped drive letters (Z:): the folders in Settings - Sources must be \\server\share paths.
set "ACCT=%USERDOMAIN%\%USERNAME%"
set /p "NEWACCT=      Windows account to run it as, or SYSTEM [%ACCT%]: "
if defined NEWACCT set "ACCT=%NEWACCT%"
if /i "%ACCT%"=="SYSTEM" set "ACCT=SYSTEM"
if /i "%ACCT%"=="NT AUTHORITY\SYSTEM" set "ACCT=SYSTEM"
REM the service runs the folder's own Node.js: a copy of the one installed, if the folder hasn't one yet
if exist "%APP%\runtime\node.exe" goto :node_ready
set "NODEEXE="
for /f "delims=" %%n in ('where node 2^>nul') do if not defined NODEEXE set "NODEEXE=%%n"
if not exist "%APP%\runtime\" mkdir "%APP%\runtime"
copy /y "%NODEEXE%" "%APP%\runtime\node.exe" >nul
echo       Copied Node.js into runtime\node.exe, for the service.
:node_ready
REM the older way of starting it, a scheduled task: removed (what it started is stopped in step 5)
schtasks /Query /TN "SITHUB server" >nul 2>&1
if errorlevel 1 goto :no_task
schtasks /End /TN "SITHUB server" >nul 2>&1
schtasks /Delete /TN "SITHUB server" /F >nul 2>&1
echo       The "SITHUB server" scheduled task, the older way of starting it: removed.
:no_task
REM a service made before: stopped and removed, then made again with these settings
sc query SITHUB >nul 2>&1
if errorlevel 1 goto :svc_new
echo       Replacing the SITHUB service made before.
"%SVC%" stop >nul 2>&1
"%SVC%" uninstall >nul 2>&1
timeout /t 3 /nobreak >nul
:svc_new
if not exist "%APP%\logs\" mkdir "%APP%\logs"
REM (jumps, not a ( ) block: an app folder with brackets in its path, e.g. Program Files (x86), would end one)
if "%ACCT%"=="SYSTEM" goto :svc_system
echo       Windows now asks for the account (type %ACCT%; a local account as .\name) and its password,
echo       then whether it may log on as a service: answer y.
"%SVC%" install /p
goto :svc_made
:svc_system
echo       Running it as SYSTEM - no password needed.
"%SVC%" install
:svc_made
if errorlevel 1 (
  echo       WARNING: couldn't make the service - see the message above. If it says the service is marked for
  echo       deletion: close the Services window ^(and Task Manager^), then run server-install.bat again.
  set "FAILED=1"
)

echo.
echo [4/5] For the share
set "URL=http://%COMPUTERNAME%:%PORT%"
set /p "NEWURL=      Address people will open [%URL%]: "
if defined NEWURL set "URL=%NEWURL%"
if not exist "%APP%\for-the-share\" mkdir "%APP%\for-the-share"
> "%APP%\for-the-share\cimanager-server.json" echo {"url": "%URL%"}
copy /y "%APP%\assets\cimanager.ico" "%APP%\for-the-share\cimanager.ico" >nul
echo       Wrote %APP%\for-the-share: cimanager-server.json and cimanager.ico.
echo       Copy both next to CIManager-Setup.bat on the share.

echo.
echo [5/5] Starting it now
call :stop_local
sc start SITHUB >nul 2>&1
if errorlevel 1 (echo       Couldn't start the service - restart the computer, or start "SITHUB server" in Services ^(services.msc^).) else (echo       Started. Give it a few seconds, then open %URL%)

echo.
if defined FAILED (echo Finished with problems - read the messages above.) else (echo Done. Everyone can now open %URL%)
echo Logs: %DATA%\logs (the app) and %APP%\logs\sithub-service.wrapper.log (starts, stops and restarts).
pause
exit /b 0

:stop_local
REM A copy running here for one person (it holds the database): stopped first.
netstat -ano | findstr /r /c:":%PORT% .*LISTENING" >nul || exit /b 0
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":%PORT% .*LISTENING"') do taskkill /PID %%p /F >nul 2>&1
timeout /t 2 /nobreak >nul
exit /b 0

:set_env
REM Sets KEY=value in .env (replacing a line for it that's there): call :set_env KEY "value"
type nul > "%TEMP%\cimanager-env.tmp"
if exist ".env" findstr /v /b /i /c:"%~1=" ".env" > "%TEMP%\cimanager-env.tmp"
>>"%TEMP%\cimanager-env.tmp" echo %~1=%~2
copy /y "%TEMP%\cimanager-env.tmp" ".env" >nul
exit /b 0
