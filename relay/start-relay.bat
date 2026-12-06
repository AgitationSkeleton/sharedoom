@echo off
rem Startup: brings back the saved pm2 processes (the relay and its tunnel).
rem Make a shortcut to this file in the server's startup shortcuts folder.
rem If pm2 has nothing saved yet, it runs the setup instead.
setlocal
pushd "%~dp0"
call pm2 resurrect
call pm2 describe chocorelay >nul 2>&1
if errorlevel 1 call "%~dp0setup-relay-pm2.bat" nopause
popd
exit /b 0
