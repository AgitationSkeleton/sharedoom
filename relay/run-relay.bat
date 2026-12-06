@echo off
rem ShareDoom Chocolate Doom relay (see README.md). Needs Node 18+ on PATH.
rem Behind Cloudflare Tunnel: listen on loopback and trust CF-Connecting-IP.
set "ARGS=--host 127.0.0.1 --port 8790 --trust-proxy"
pushd "%~dp0"
node chocolate-relay.mjs %ARGS%
set "result=%ERRORLEVEL%"
popd
exit /b %result%
