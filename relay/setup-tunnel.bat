@echo off
rem One-time Cloudflare Tunnel setup for the ShareDoom Chocolate relay.
rem Installs cloudflared if needed, signs in (a browser opens: pick the viosarcade.xyz zone),
rem creates the tunnel "chocorelay" and points chocorelay.viosarcade.xyz at it.
rem Safe to run again: steps already done are skipped.
setlocal
set "TUNNEL=chocorelay"
set "HOSTNAME=chocorelay.viosarcade.xyz"

call :findcf
if not defined CF (
  echo cloudflared not found: installing with winget...
  winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
  call :findcf
)
if not defined CF (
  echo Could not find cloudflared after installing. Open a new window and run this again.
  pause & exit /b 1
)
echo Using "%CF%"

if not exist "%USERPROFILE%\.cloudflared\cert.pem" (
  echo Signing in to Cloudflare: a browser window opens, choose viosarcade.xyz.
  "%CF%" tunnel login || (echo Sign-in failed. & pause & exit /b 1)
)

"%CF%" tunnel list | findstr /c:" %TUNNEL% " >nul
if errorlevel 1 (
  "%CF%" tunnel create %TUNNEL% || (echo Could not create the tunnel. & pause & exit /b 1)
)

rem (fails harmlessly if the DNS record already exists)
"%CF%" tunnel route dns %TUNNEL% %HOSTNAME%

echo.
echo Tunnel ready. Now run setup-relay-pm2.bat to start the relay and the tunnel under pm2.
echo Then check https://%HOSTNAME%/servers in a browser.
pause
exit /b 0

:findcf
set "CF="
for /f "delims=" %%i in ('where cloudflared 2^>nul') do if not defined CF set "CF=%%i"
if not defined CF if exist "%ProgramFiles(x86)%\cloudflared\cloudflared.exe" set "CF=%ProgramFiles(x86)%\cloudflared\cloudflared.exe"
if not defined CF if exist "%ProgramFiles%\cloudflared\cloudflared.exe" set "CF=%ProgramFiles%\cloudflared\cloudflared.exe"
exit /b 0
