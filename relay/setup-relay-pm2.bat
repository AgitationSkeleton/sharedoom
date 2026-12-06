@echo off
rem (Re)starts the ShareDoom Chocolate relay, and its Cloudflare Tunnel if set up, as pm2
rem processes, then saves pm2's list so start-relay.bat can bring them back after a reboot.
rem Safe to run again any time (after updating chocolate-relay.mjs, for example).
setlocal
pushd "%~dp0"

where node >nul 2>&1 || (echo Node.js 18+ is not installed or not on PATH. & pause & exit /b 1)
where pm2 >nul 2>&1
if errorlevel 1 (
  echo Installing pm2...
  call npm install -g pm2 || (echo Could not install pm2. & pause & exit /b 1)
)

rem the relay: loopback only (the tunnel reaches it), trusting Cloudflare's client IP header
call pm2 delete chocorelay >nul 2>&1
rem (pm2 runs node.exe itself with the relay script, as run-relay.bat does: no pm2 script loader involved)
set "NODE="
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE set "NODE=%%i"
call pm2 start "%NODE%" --name chocorelay --interpreter none --cwd "%~dp0." -- "%~dp0chocolate-relay.mjs" --host 127.0.0.1 --port 8790 --trust-proxy
if errorlevel 1 (echo Could not start the relay. & pause & exit /b 1)

rem the tunnel (only once setup-tunnel.bat has created it)
set "CF="
for /f "delims=" %%i in ('where cloudflared 2^>nul') do if not defined CF set "CF=%%i"
if not defined CF if exist "%ProgramFiles(x86)%\cloudflared\cloudflared.exe" set "CF=%ProgramFiles(x86)%\cloudflared\cloudflared.exe"
if not defined CF if exist "%ProgramFiles%\cloudflared\cloudflared.exe" set "CF=%ProgramFiles%\cloudflared\cloudflared.exe"
call pm2 delete chocotunnel >nul 2>&1
set "TUNNELOK="
if defined CF if exist "%USERPROFILE%\.cloudflared\cert.pem" set "TUNNELOK=1"
if defined TUNNELOK (
  call pm2 start "%CF%" --name chocotunnel --interpreter none -- tunnel run --url http://127.0.0.1:8790 chocorelay
) else (
  echo Tunnel not set up yet: run setup-tunnel.bat, then this again.
)

call pm2 save
call pm2 ls
popd
echo.
echo Saved. Put a shortcut to start-relay.bat in the startup folder to restore these after a reboot.
if /i not "%~1"=="nopause" pause
