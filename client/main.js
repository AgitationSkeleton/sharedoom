// ShareDoom for desktop (Electron): the website's game from files that come
// with the app, in a window of its own, with no browser around it.
//
// - The game's files are served as app://game/... (a scheme of the app's own:
//   a page from file:// may not fetch its own WADs).
// - Updates from the repository's GitHub Releases (electron-updater; how, and
//   how it is secured: updates.js): checked on start and every 4 hours,
//   downloaded in the background; the page's notice offers "Restart to update"
//   on its main menu (never mid-game), else it installs on quitting.
// - No menu bar and so no browser shortcuts (Ctrl+W, Ctrl+R...): every key
//   goes to the game. F11 toggles full screen. Links open in the browser.
// - Local play over LAN and Bluetooth for the page's multiplayer tabs (link.js,
//   docs/LINK.md): its calls come in as link:<method>, its events go out as
//   link-event; all of it stops when the page goes away or the app quits.
//
// Switches:
//   --site=DIR             serve another folder (default: the packaged game, or
//                          the repository when run with `npm start`)
//   --test-window[=x,y]    for tests: never shown (or shown at x,y without
//                          activation), muted, no update check
//   --no-update            no update check
//   --user-data=DIR        keep settings and saves in DIR (tests)
//   --ozone-platform=...   Linux: the display server (a Wayland session otherwise starts again on
//                          XWayland, display.js; SHAREDOOM_WAYLAND=1 keeps native Wayland)

const { app, BrowserWindow, protocol, net, shell, Menu, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');
const { updateMode, macDeveloperSigned, setupUpdates } = require('./updates');
const { externalOk, permissionOk } = require('./policy');
const { x11Relaunch, waylandFeatures } = require('./display');
const { createLink, helperPath, METHODS: LINK_METHODS } = require('./link');

// The repository (links out are allowed only into it): written into the packaged package.json
// by electron-builder.js, else read from src/offline/native.js as electron-builder.js does.
const REPO = (() => {
  try {
    const own = require('./package.json').sharedoomRepo;
    if (own) return own;
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'offline', 'native.js'), 'utf8');
    return (/export const REPO = '([\w.-]+\/[\w.-]+)';/.exec(src) || [])[1] || null;
  } catch {
    return null;
  }
})();
const openOutside = (url) => { if (externalOk(url, REPO)) shell.openExternal(url); };

const arg = (name) => {
  const a = process.argv.find((x) => x === name || x.startsWith(name + '='));
  return a === undefined ? null : a.slice(name.length + 1);
};
const testArg = arg('--test-window');
const TEST = testArg !== null;
const testAt = TEST && testArg ? testArg.split(',').map(Number) : null;

if (arg('--user-data')) app.setPath('userData', path.resolve(arg('--user-data')));

// Linux: XWayland in a Wayland session (display.js says why). Ozone is chosen before this file
// runs, so a session Chromium put on native Wayland starts again with --ozone-platform=x11.
const OZONE = app.commandLine.getSwitchValue('ozone-platform');
const RELAUNCH = TEST ? null : x11Relaunch({ platform: process.platform, env: process.env, argv: process.argv, ozone: OZONE, execPath: process.execPath });
if (!RELAUNCH && process.platform === 'linux' && OZONE === 'wayland') {
  // (the feature list is read again after this file runs, so this one takes)
  app.commandLine.appendSwitch('enable-features', waylandFeatures(app.commandLine.getSwitchValue('enable-features')));
}

const GAME = path.resolve(arg('--site')
  || (app.isPackaged ? path.join(process.resourcesPath, 'game') : path.join(__dirname, '..')));

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

const TYPES = { '.wasm': 'application/wasm', '.js': 'text/javascript', '.mjs': 'text/javascript', '.webmanifest': 'application/manifest+json' };

function serveGame() {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(GAME, rel));
    if (!file.startsWith(GAME + path.sep)) return new Response('not found', { status: 404 });
    const res = await net.fetch(pathToFileURL(file).toString());
    const type = TYPES[path.extname(file).toLowerCase()];
    if (!type || !res.ok) return res;
    return new Response(res.body, { status: res.status, headers: { 'content-type': type } });
  });
}

let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 640,
    minHeight: 400,
    show: false,
    ...(testAt ? { x: testAt[0], y: testAt[1] } : {}),
    backgroundColor: '#000000',
    title: 'ShareDoom',
    icon: windowIcon(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: !TEST,          // a hidden test window keeps running
    },
  });
  Menu.setApplicationMenu(null);
  const wc = win.webContents;
  if (TEST) {
    wc.setAudioMuted(true);
    if (testAt) win.once('ready-to-show', () => win.showInactive());
  } else {
    win.once('ready-to-show', () => win.show());
  }
  wc.loadURL('app://game/index.html');

  // Links out (releases page, notes) open in the browser, never in the game's window, and only
  // into the repository on GitHub or the ShareDoom site (client/policy.js).
  wc.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    if (url.startsWith('app://game/')) return;
    e.preventDefault();
    openOutside(url);
  });
  wc.on('will-attach-webview', (e) => e.preventDefault());
  // web permissions: only what the game uses (client/policy.js)
  wc.session.setPermissionRequestHandler((_wc, permission, callback) => callback(permissionOk(permission)));
  wc.session.setPermissionCheckHandler((_wc, permission) => permissionOk(permission));

  // Every key is the game's: no menu, so no menu shortcuts (Ctrl+W, Ctrl+R,
  // Ctrl+Shift+I...). The page still gets the keys (Ctrl+W = fire + forward).
  wc.setIgnoreMenuShortcuts(true);
  wc.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11' && !input.isAutoRepeat) {
      win.setFullScreen(!win.isFullScreen());
      event.preventDefault();
    }
  });
  const fsChanged = () => { if (!wc.isDestroyed()) wc.send('fullscreen', win.isFullScreen()); };
  win.on('enter-full-screen', fsChanged);
  win.on('leave-full-screen', fsChanged);
  // HTML full screen (requestFullscreen) is the window's too
  wc.on('enter-html-full-screen', fsChanged);
  wc.on('leave-html-full-screen', fsChanged);

  // local play belongs to this page: when it loads again or goes, its connections go too
  wc.on('did-navigate', () => link.shutdown());
  wc.on('render-process-gone', () => link.shutdown());
  win.on('closed', () => { link.shutdown(); win = null; });
}

// Doomguy's face from the built site's icons (tools/gen_icons.py), else the
// neutral icon that comes with the app.
function windowIcon() {
  const face = path.join(GAME, 'icons', 'icon-512.png');
  return fs.existsSync(face) ? face : path.join(__dirname, 'icon.png');
}

let updater = null;
const toPage = (channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); };

function checkForUpdates() {
  if (!app.isPackaged || TEST || arg('--no-update') !== null) return;
  try {
    const { autoUpdater } = require('electron-updater');
    const repo = require('./package.json').sharedoomRepo;     // written in by electron-builder.js
    updater = setupUpdates({
      autoUpdater,
      mode: updateMode({
        platform: process.platform, env: process.env, exePath: process.execPath,
        exists: fs.existsSync, macSigned: () => macDeveloperSigned(execFileSync, process.execPath),
      }),
      send: toPage,
      releasesPage: (v) => (repo ? `https://github.com/${repo}/releases/tag/v${v}` : null),
    });
  } catch {
    // no updates, then
  }
}

// Local play (link.js): the Bluetooth helper comes with the app (electron-builder.js), or from
// native/build when run from the repository (node native/build.js).
const link = createLink({
  emit: (ev) => toPage('link-event', ev),
  helperPath: helperPath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, dir: __dirname }),
  log: (s) => { if (!app.isPackaged) console.log('bthelper:', s); },
});
for (const m of LINK_METHODS) {
  ipcMain.handle(`link:${m}`, (event, a) => (event.sender === win?.webContents ? link[m](a || {}) : { ok: false, error: 'not the game' }));
}
app.on('will-quit', () => link.shutdown());

ipcMain.on('app-version', (event) => { event.returnValue = app.getVersion(); });
// the page asks only from its main menu (src/shell/updates.js), never mid-game
ipcMain.on('restart-to-update', (event) => {
  if (event.sender === win?.webContents) updater?.restart();
});
ipcMain.on('is-fullscreen', (event) => { event.returnValue = !!win && win.isFullScreen(); });
ipcMain.on('set-fullscreen', (_event, on) => { if (win) win.setFullScreen(!!on); });

// One window: a second start brings the first back.
if (RELAUNCH) {
  // (before taking the single-instance lock; Electron's relauncher waits for this process to end)
  process.env.SHAREDOOM_X11_RELAUNCHED = '1';
  app.whenReady().then(() => { app.relaunch(RELAUNCH); app.exit(0); });
} else if (!app.requestSingleInstanceLock() && !TEST) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(() => {
    serveGame();
    createWindow();
    checkForUpdates();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
  app.on('window-all-closed', () => app.quit());
}
