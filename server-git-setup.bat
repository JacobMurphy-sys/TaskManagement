@echo off
REM Makes this SITHUB folder (an offline server installed from a bundle) a Git copy of its Gitea repository,
REM with the bundle's own Git (runtime\git) - once. Its files stay as they are; from then on the nightly update,
REM Settings > Server > Restart (and update) and update-server.bat fetch the branch from Gitea and switch to it
REM (git fetch + reset), keeping node_modules, runtime, .env, data and logs.
REM It reads UPDATE_FROM (the repository's address), UPDATE_TOKEN and UPDATE_BRANCH (default main) from .env.
setlocal EnableExtensions
cd /d "%~dp0"
title SITHUB - link this server to Gitea (Git)
if not exist "runtime\node.exe" goto :no_node
if not exist "runtime\git\cmd\git.exe" goto :no_git
set "PATH=%CD%\runtime\git\cmd;%PATH%"
"runtime\node.exe" --use-system-ca -e "" >nul 2>&1 && set "NODE_OPTIONS=%NODE_OPTIONS% --use-system-ca"
"runtime\node.exe" scripts\bundle.js git-setup
if errorlevel 1 goto :not_linked
echo.
echo Done. Check it any time with:  runtime\node.exe scripts\bundle.js status
goto :end
:not_linked
echo.
echo Not linked - see the message above.
goto :end
:no_node
echo No runtime\node.exe here - run this in the SITHUB server's folder (a bundle install).
goto :end
:no_git
echo No portable Git here (runtime\git): install a bundle built with it first (scripts\bundle.js build).
:end
pause
