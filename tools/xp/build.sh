#!/bin/sh
# The Windows XP edition: tools/xp/launcher.c (built for XP with 32-bit MinGW against msvcrt) and the
# offline site (build/site, from tools/build_site.py), zipped with a README into dist/xp/.
#
#   sh tools/xp/build.sh [APP_NAME] [VERSION]
#
# Needs MSYS2's mingw32 toolchain (C:/msys64/mingw32/bin). The launcher is checked for imports
# Windows XP lacks before it is packed. Supermium itself is not included (its repository has no
# licence to pass it on under): the README says where to get it.
set -e
cd "$(dirname "$0")/../.."
APP=${1:-ShareDoom}
VER=${2:-dev}
GCC=${MINGW32_GCC:-/c/msys64/mingw32/bin/gcc.exe}
OBJDUMP=${MINGW32_OBJDUMP:-/c/msys64/mingw32/bin/objdump.exe}
OUT=dist/xp/$APP-$VER-windows-xp
rm -rf "$OUT" "dist/xp/$APP-$VER-windows-xp.zip"
mkdir -p "$OUT"
PATH=/c/msys64/mingw32/bin:$PATH "$GCC" -O2 -s -mwindows -static -D_WIN32_WINNT=0x0501 -DWINVER=0x0501 \
  -DAPP_NAME="\"$APP\"" -o "$OUT/$APP.exe" tools/xp/launcher.c -lws2_32
# (nothing Windows XP's DLLs lack)
BAD=$("$OBJDUMP" -p "$OUT/$APP.exe" | awk 'NF>=4 && $2=="<none>"{print $4}' \
  | grep -E "^(GetTickCount64|InitializeCriticalSectionEx|InitOnce|SRW|Condition|inet_pton|inet_ntop|GetFileInformationByHandleEx|CreateSymbolicLink|FlsAlloc|GetLocaleInfoEx|LCMapStringEx|CompareStringEx|GetSystemTimePreciseAsFileTime|SetThreadStackGuarantee|GetCurrentProcessorNumber|WSAPoll)" || true)
if [ -n "$BAD" ]; then echo "imports Windows XP lacks: $BAD"; exit 1; fi
echo "launcher: $(stat -c %s "$OUT/$APP.exe") bytes, Windows XP imports only"
[ -f build/site/index.html ] || { echo "no build/site: run tools/build_site.py first"; exit 1; }
cp -r build/site "$OUT/site"
cat > "$OUT/README.txt" <<EOF
$APP for Windows XP, Vista, 7 and 8

$APP's apps need Windows 10. On older Windows it runs in Supermium, a Chromium browser
that still supports them (github.com/win32ss/supermium; not part of this download).

1. Download Supermium's 32-bit "nonsetup" zip (supermium_..._32_nonsetup.zip) from
   https://github.com/win32ss/supermium/releases - on another computer if this one's
   browser cannot open the page - and unzip it here, next to $APP.exe: it makes a
   "Supermium" folder. (An installed Supermium is found too.)
2. Start $APP.exe. The game opens in its own window; your settings and downloads are
   kept in the "profile" folder here.

Online play needs an internet connection. A graphics card with working drivers helps;
without one, Options > Video > Quality "Auto" picks a lighter picture by itself.
EOF
( cd dist/xp && "C:/Program Files/7-Zip/7z.exe" a -tzip -mx=7 "$APP-$VER-windows-xp.zip" "$APP-$VER-windows-xp" > /dev/null 2>&1 \
  || powershell -NoProfile -Command "Compress-Archive -Path '$APP-$VER-windows-xp' -DestinationPath '$APP-$VER-windows-xp.zip'" )
ls -la "dist/xp/$APP-$VER-windows-xp.zip"
