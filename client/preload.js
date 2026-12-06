// What the desktop app tells the game's page (window.sharedoomApp): that it is
// the app and its version (Options > App), its window's full screen, when an
// update is downloaded (restartToUpdate() installs it now, else it installs on
// quitting), and when a version is out that this copy cannot install itself.
const { contextBridge, ipcRenderer } = require('electron');

let ready = null;
let out = null;
const updateListeners = [];
const outListeners = [];
const fsListeners = [];
ipcRenderer.on('update-ready', (_event, version) => {
  ready = version;
  for (const f of updateListeners) f(version);
});
ipcRenderer.on('update-available', (_event, info) => {
  out = { version: String(info.version), url: info.url || null };
  for (const f of outListeners) f(out);
});
ipcRenderer.on('fullscreen', (_event, on) => { for (const f of fsListeners) f(on); });

contextBridge.exposeInMainWorld('sharedoomApp', {
  version: ipcRenderer.sendSync('app-version'),
  isFullScreen: () => ipcRenderer.sendSync('is-fullscreen'),
  setFullScreen: (on) => ipcRenderer.send('set-fullscreen', !!on),
  onFullScreenChange(f) { fsListeners.push(f); },
  onUpdateReady(f) {
    if (ready) f(ready);
    else updateListeners.push(f);
  },
  onUpdateAvailable(f) {
    if (out) f(out);
    outListeners.push(f);
  },
  restartToUpdate: () => ipcRenderer.send('restart-to-update'),
});
