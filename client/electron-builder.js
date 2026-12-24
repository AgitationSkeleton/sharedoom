// electron-builder's configuration for ShareDoom for desktop.
//
//   npx electron-builder --dir --publish never     (quick, for tests)
//   npm run dist                                   (installers for this OS)
//   electron-builder --publish always              (.github/workflows/app.yml, on v* tags)
//
// Publishing to GitHub Releases uploads, beside the installers, the metadata
// electron-updater reads: latest.yml (Windows NSIS), latest-mac.yml (the macOS
// zip) and latest-linux.yml (AppImage), each with the files' SHA-512, plus the
// .blockmap files for partial downloads. client/updates.js says how they are used.
//
// The repository is named once, in src/offline/native.js (REPO); it is read
// from there and also written into the packaged package.json (sharedoomRepo).
//
// Signing turns itself on when certificates are given (repository secrets in
// the workflow; client/README.md):
//   Windows  WIN_CSC_LINK + WIN_CSC_KEY_PASSWORD (or CSC_LINK). electron-builder
//            then writes the certificate's subject name (CN) as publisherName
//            into the app's app-update.yml (or SHAREDOOM_WIN_PUBLISHER, to
//            name it, e.g. for a certificate in a cloud HSM), so installed
//            apps refuse any update not signed by that publisher; and a build
//            that fails to sign stops instead of shipping (forceCodeSigning).
//            Without a certificate there is no publisherName (it would make
//            the app refuse every unsigned update).
//   macOS    CSC_LINK + CSC_KEY_PASSWORD (a Developer ID Application
//            certificate); notarizing also needs APPLE_ID,
//            APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID. Only a signed macOS
//            app updates itself; unsigned ones say a version is out.
//
// The Bluetooth helper for local play (link.js, docs/LINK.md) is built for the
// OS at hand by `node native/build.js` into native/build (the workflow does it
// before this) and goes into the app's resources as bthelper/. Without it the
// app still builds and runs, with Bluetooth not available. On Linux it needs
// libdbus at run time (every desktop has it; the deb names it).

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function repo() {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'offline', 'native.js'), 'utf8');
  const m = src.match(/export const REPO = '([\w.-]+)\/([\w.-]+)';/);
  if (!m) throw new Error('src/offline/native.js: no REPO');
  return { owner: m[1], repo: m[2] };
}

function config(env, platform) {
  const { owner, repo: name } = repo();
  // Freedoom's face, drawn from freedoom2.wad into build/site by tools/build_site.py
  // (never committed); without a built site, the neutral icon.png.
  const face = path.join(ROOT, 'build', 'site', 'icons', 'icon-512.png');
  const icon = fs.existsSync(face) ? face : 'icon.png';
  const winCert = !!(env.WIN_CSC_LINK || env.CSC_LINK);
  const winPublisher = winCert && (env.SHAREDOOM_WIN_PUBLISHER || '').trim();
  const macCert = !!env.CSC_LINK;

  return {
    appId: 'xyz.viosarcade.sharedoom',
    productName: 'ShareDoom',
    artifactName: 'ShareDoom-${version}-${os}-${arch}.${ext}',
    directories: { output: 'dist' },
    files: ['main.js', 'preload.js', 'updates.js', 'policy.js', 'display.js', 'link.js', 'icon.png', 'package.json'],
    extraMetadata: { sharedoomRepo: `${owner}/${name}`, homepage: `https://github.com/${owner}/${name}` },
    extraResources: [
      { from: '../build/site', to: 'game', filter: ['**/*', '!sw.js'] },
      ...(fs.existsSync(path.join(__dirname, 'native', 'build')) ? [{ from: 'native/build', to: 'bthelper', filter: ['bt-*', '!*.obj', '!*.o', '!*.pdb'] }] : []),
    ],
    icon,
    publish: [{ provider: 'github', owner, repo: name, releaseType: 'draft' }],
    forceCodeSigning: (platform === 'win32' && winCert) || (platform === 'darwin' && macCert),
    win: {
      target: [{ target: 'nsis', arch: ['x64'] }, { target: 'zip', arch: ['x64'] }],
      ...(winPublisher ? { signtoolOptions: { publisherName: [winPublisher] } } : {}),
    },
    nsis: { oneClick: true, perMachine: false, deleteAppDataOnUninstall: false },
    mac: {
      target: [{ target: 'dmg', arch: ['universal'] }, { target: 'zip', arch: ['universal'] }],
      category: 'public.app-category.games',
      extendInfo: { NSBluetoothAlwaysUsageDescription: 'Bluetooth is used to host and join local games.' },
      ...(env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID ? { notarize: true } : {}),
    },
    linux: {
      target: [{ target: 'AppImage', arch: ['x64'] }, { target: 'deb', arch: ['x64'] }],
      category: 'Game',
      maintainer: 'Vio',
    },
    // electron-builder's own list for Electron, and libdbus for the Bluetooth helper
    deb: { depends: ['libgtk-3-0', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6', 'xdg-utils', 'libatspi2.0-0', 'libuuid1', 'libsecret-1-0', 'libdbus-1-3'] },
  };
}

// (only the configuration itself is exported: electron-builder rejects unknown keys;
// client/test/updates.test.js re-requires this file with other environments)
module.exports = config(process.env, process.platform);
