# Build the WASM engine into dist/engine/ (sharedoom.js + sharedoom.wasm).
#   powershell -File tools/build_engine.ps1 [-Debug] [-Clean]
# Needs emsdk: EMSDK, else ..\..\tools\emsdk (two folders up from the repository), outside the repo.
param([switch]$Debug, [switch]$Clean)
$repo  = Split-Path $PSScriptRoot -Parent
$emsdk = if ($env:EMSDK) { $env:EMSDK } else { Join-Path $repo '..\..\tools\emsdk' }
$env:EMSDK_QUIET = '1'
. (Join-Path $emsdk 'emsdk_env.ps1') *> $null   # native stderr: keep errors non-fatal here
$ErrorActionPreference = 'Continue'

$type  = if ($Debug) { 'Debug' } else { 'Release' }
$build = Join-Path $repo "build\engine-$($type.ToLower())"
if ($Clean -and (Test-Path $build)) { Remove-Item -Recurse -Force $build }

# Ninja from the VS Build Tools; never the msys2 cmake that sits first on PATH.
$cmake = 'C:\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe'
$ninja = 'C:\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja\ninja.exe'

& emcmake $cmake -S (Join-Path $repo 'engine\web') -B $build -G Ninja "-DCMAKE_MAKE_PROGRAM=$ninja" "-DCMAKE_BUILD_TYPE=$type" | Out-Null
if ($LASTEXITCODE) { throw "configure failed" }
& $cmake --build $build
if ($LASTEXITCODE) { throw "build failed" }

$out = Join-Path $repo 'dist\engine'
New-Item -ItemType Directory -Force $out | Out-Null
Copy-Item (Join-Path $build 'sharedoom.js'), (Join-Path $build 'sharedoom.wasm') $out -Force
Get-ChildItem $out | ForEach-Object { '{0,-16} {1,10:N0} bytes' -f $_.Name, $_.Length }
