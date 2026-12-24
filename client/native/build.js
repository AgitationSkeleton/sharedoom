// Builds the Bluetooth helper for local play (docs/LINK.md) for the OS at hand, into
// native/build/, where link.js finds it when run from the repository and electron-builder.js
// takes it into the app (resources/bthelper/).
//
//   node native/build.js        (from client/; .github/workflows/app.yml runs it before
//                                electron-builder)
//
// Windows: MSVC (found with vswhere; its vcvars64.bat sets it up), else a MinGW gcc on PATH.
// Linux: gcc with libdbus-1 (apt-get install libdbus-1-dev pkg-config).
// macOS: clang with IOBluetooth, for both Intel and Apple silicon (the app is universal).
//
// A failure exits 1 (with a GitHub Actions warning when run there): the app still builds
// without the helper, and then says Bluetooth is not available.

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const HERE = __dirname;
const OUT = path.join(HERE, 'build');

function run(cmd, args, opts = {}) {
  console.log('>', cmd, args.join(' '));
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: HERE, ...opts });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} exited with ${r.status}`);
}

function has(cmd, args = ['--version']) {
  try {
    execFileSync(cmd, args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function vcvars() {
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const vswhere = path.join(pf86, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (!fs.existsSync(vswhere)) return null;
  try {
    const dirs = execFileSync(vswhere, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'], { encoding: 'utf8' })
      .split(/\r?\n/).filter(Boolean);
    for (const d of dirs) {
      const bat = path.join(d, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
      if (fs.existsSync(bat)) return bat;
    }
  } catch {}
  return null;
}

function buildWindows() {
  const exe = path.join(OUT, 'bt-win.exe');
  const bat = vcvars();
  if (bat) {
    // (cmd /s /c "..." keeps the quoting of a path with spaces)
    // (run in build/, so that its outputs need no quoted paths)
    const line = `"${bat}" >nul && cl /nologo /O2 /W3 /MT /D_CRT_SECURE_NO_WARNINGS ..\\bt-win.c /Fe:bt-win.exe /link ws2_32.lib bthprops.lib`;
    run('cmd.exe', ['/d', '/s', '/c', `"${line}"`], { windowsVerbatimArguments: true, cwd: OUT });
  } else if (has('gcc', ['-dumpmachine']) && /mingw/.test(execFileSync('gcc', ['-dumpmachine'], { encoding: 'utf8' }))) {
    run('gcc', ['-O2', '-Wall', '-static', '-o', exe, 'bt-win.c', '-lws2_32', '-lbthprops']);
  } else {
    throw new Error('no C compiler: install Visual Studio (C++ tools) or MinGW-w64 gcc');
  }
  return exe;
}

function buildLinux() {
  const exe = path.join(OUT, 'bt-linux');
  const flags = execFileSync('pkg-config', ['--cflags', '--libs', 'dbus-1'], { encoding: 'utf8' }).trim().split(/\s+/);
  run('gcc', ['-O2', '-Wall', '-o', exe, 'bt-linux.c', ...flags]);
  return exe;
}

function buildMac() {
  const exe = path.join(OUT, 'bt-mac');
  run('clang', ['-O2', '-Wall', '-fobjc-arc', '-arch', 'x86_64', '-arch', 'arm64', '-mmacosx-version-min=10.15',
    '-o', exe, 'bt-mac.m', '-framework', 'IOBluetooth', '-framework', 'Foundation']);
  return exe;
}

try {
  fs.mkdirSync(OUT, { recursive: true });
  const exe = process.platform === 'win32' ? buildWindows() : process.platform === 'darwin' ? buildMac() : buildLinux();
  for (const f of fs.readdirSync(OUT)) if (/\.(obj|o)$/.test(f)) fs.unlinkSync(path.join(OUT, f));
  console.log('built', path.relative(process.cwd(), exe));
} catch (e) {
  console.error(`The Bluetooth helper did not build: ${e.message}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::warning::The Bluetooth helper did not build (${process.platform}): the app will say Bluetooth is not available. ${e.message}`);
  process.exit(1);
}
