// How the desktop app updates itself, from the repository's GitHub Releases
// (electron-updater, GitHub provider, HTTPS only).
//
// Security: electron-updater reads latest.yml / latest-mac.yml /
// latest-linux.yml from the release and checks every download's SHA-512
// against it before installing; the release itself is fetched over HTTPS from
// github.com. On Windows, once the builds are code-signed
// (electron-builder.js sets publisherName when a certificate is given),
// the installer's Authenticode signature must also match that publisher or the
// update is refused. Until then, integrity rests on HTTPS + the SHA-512 in the
// release's metadata (i.e. on the GitHub account that publishes releases).
// No downgrades, no pre-releases.
//
// Modes (updateMode):
//   auto    download in the background, then the page's notice offers
//           "Restart to update" (the page only asks on its main menu, never
//           mid-game); otherwise it installs on quitting.
//   notify  this copy cannot replace itself: an unsigned macOS app (Squirrel.Mac
//           needs a Developer ID signature), a .deb, or the Windows zip (no
//           installer): the page says a version is out and opens its release page.
//
// Kept free of `require('electron')` so tools can test it in plain Node
// (client/test/updates.test.js).

const path = require('path');

const CHECK_EVERY = 4 * 60 * 60 * 1000;       // and once at start

/**
 * auto | notify for this copy.
 * @param {{platform:string, env:object, exePath:string, exists:(p:string)=>boolean, macSigned:()=>boolean}} o
 */
function updateMode({ platform, env, exePath, exists, macSigned }) {
  if (platform === 'win32') {
    // the NSIS installer leaves its uninstaller beside the program; the zip has none
    const dir = path.dirname(exePath);
    return exists(path.join(dir, 'Uninstall ShareDoom.exe')) ? 'auto' : 'notify';
  }
  if (platform === 'darwin') return macSigned() ? 'auto' : 'notify';
  if (platform === 'linux') return env.APPIMAGE ? 'auto' : 'notify';     // AppImage replaces itself; .deb does not
  return 'notify';
}

/** Is this macOS app signed with an Apple Developer ID (not ad-hoc)? */
function macDeveloperSigned(execFileSync, exePath) {
  try {
    const bundle = path.resolve(exePath, '..', '..', '..');          // X.app/Contents/MacOS/X -> X.app
    const out = execFileSync('codesign', ['-dv', '--verbose=2', bundle], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return /Authority=Developer ID Application:/.test(out);
  } catch (e) {
    // codesign prints its details on stderr
    return /Authority=Developer ID Application:/.test(String(e && e.stderr || ''));
  }
}

/**
 * Wire electron-updater. send(channel, payload) talks to the page.
 * -> { check(), restart(), mode }
 */
function setupUpdates({ autoUpdater, mode, send, releasesPage, setInterval: every = setInterval, log = () => {} }) {
  let downloaded = null;
  autoUpdater.autoDownload = mode === 'auto';
  autoUpdater.autoInstallOnAppQuit = mode === 'auto';
  autoUpdater.allowDowngrade = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.on('update-available', (info) => {
    log('update available', info && info.version);
    if (mode !== 'auto') send('update-available', { version: String(info.version), url: releasesPage(info.version) });
  });
  autoUpdater.on('update-downloaded', (info) => {
    downloaded = String(info.version);
    send('update-ready', downloaded);
  });
  // offline, no repository or release yet (404), rate-limited: try again later
  autoUpdater.on('error', (e) => log('update check failed', e && e.message));
  const check = () => {
    try {
      const p = autoUpdater.checkForUpdates();
      if (p && p.catch) p.catch((e) => log('update check failed', e && e.message));
    } catch (e) {
      log('update check failed', e && e.message);
    }
  };
  check();
  every(check, CHECK_EVERY);
  return {
    mode,
    check,
    get downloaded() { return downloaded; },
    /** Quit and install the downloaded update (the page asks only from its main menu). */
    restart() {
      if (!downloaded) return false;
      autoUpdater.quitAndInstall(true, true);      // silent installer, start again afterwards
      return true;
    },
  };
}

module.exports = { updateMode, macDeveloperSigned, setupUpdates, CHECK_EVERY };
