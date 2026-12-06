#!/bin/sh
# Build the WASM engine into dist/engine/ (sharedoom.js + sharedoom.wasm) on
# Linux or macOS: the CI twin of tools/build_engine.ps1.
#   sh tools/build_engine.sh [Debug|Release]
# Needs Emscripten active (emsdk_env.sh sourced: emcmake on PATH), CMake and Ninja.
set -e
repo="$(cd "$(dirname "$0")/.." && pwd)"
type="${1:-Release}"
build="$repo/build/engine-$(echo "$type" | tr 'A-Z' 'a-z')"
emcmake cmake -S "$repo/engine/web" -B "$build" -G Ninja -DCMAKE_BUILD_TYPE="$type"
cmake --build "$build"
mkdir -p "$repo/dist/engine"
cp "$build/sharedoom.js" "$build/sharedoom.wasm" "$repo/dist/engine/"
ls -l "$repo/dist/engine"
