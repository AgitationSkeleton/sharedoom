// "A new version is ready": one small Doom-styled notice under the main menu,
// never during a game (nor over a paused one), for every way ShareDoom runs:
//
//   web / PWA   a new service worker is waiting (src/offline/offline.js):
//               RELOAD lets it take over and reloads the page.
//   desktop     electron-updater has downloaded the update (client/main.js):
//               RESTART TO UPDATE quits and installs it. Where the app cannot
//               update itself (an unsigned macOS app, a .deb, the Windows zip)
//               it only says a version is out and opens its release page.
//   Android     the latest GitHub release has a newer .apk (src/offline/native.js):
//               DOWNLOAD opens it in the system browser; Android installs it
//               only over an app signed with the same key. Never silently.
//
// The repository is named once, in src/offline/native.js (REPO).

import { offline } from '../offline/offline.js';
import { desktopApp, isAndroidApp, android, checkAndroid, openOutside, RELEASES } from '../offline/native.js';
import { clone } from './theme.js';

const RECHECK = 6 * 60 * 60 * 1000;      // Android: ask GitHub again every 6 hours

export const updates = {
  /** What there is: null, or { kind: 'web'|'desktop'|'desktop-notify'|'android', version, text, run } */
  current: null,
  listeners: new Set(),
};

let app = null;
let el = null;
let desktopReady = null, desktopOut = null;

function compute() {
  const dt = desktopApp();
  if (dt) {
    if (desktopReady) {
      return { kind: 'desktop', version: desktopReady, text: `VERSION ${desktopReady} IS READY - RESTART TO UPDATE`, run: () => dt.restartToUpdate?.() };
    }
    if (desktopOut) {
      return { kind: 'desktop-notify', version: desktopOut.version, text: `VERSION ${desktopOut.version} IS OUT - CLICK TO DOWNLOAD`, run: () => openOutside(desktopOut.url || RELEASES) };
    }
    return null;
  }
  if (isAndroidApp()) {
    const u = android.update;
    return u ? { kind: 'android', version: u.version, text: `VERSION ${u.version} IS OUT - CLICK TO DOWNLOAD`, run: () => openOutside(u.url) } : null;
  }
  if (offline.updateReady) return { kind: 'web', version: null, text: 'A NEW VERSION IS READY - RELOAD', run: () => offline.applyUpdate() };
  return null;
}

/** On the main menu only: not in a game, not over a paused one. */
const onMenu = () => app && app.state === 'title';

function render() {
  updates.current = compute();
  for (const f of updates.listeners) f(updates.current);
  const t = app?.themeData;
  if (!updates.current || !t) { el?.remove(); el = null; return; }
  if (!el) {
    el = document.createElement('button');
    el.id = 'update-notice';
    el.className = 'dbox';
    el.addEventListener('click', () => { if (onMenu()) updates.current?.run(); });
    document.body.append(el);
  }
  el.dataset.kind = updates.current.kind;
  el.title = updates.current.text.toLowerCase();
  el.replaceChildren(clone(t.smallText(updates.current.text, { color: 'gold' }), Math.max(1, app.menu.scale - 1)));
}

export function initUpdates(shell) {
  app = shell;
  offline.listeners.add(render);
  const dt = desktopApp();
  dt?.onUpdateReady?.((v) => { desktopReady = v; render(); });
  dt?.onUpdateAvailable?.((info) => { desktopOut = info; render(); });
  if (isAndroidApp()) {
    checkAndroid(render);
    setInterval(() => checkAndroid(render), RECHECK);
  }
  // re-drawn in the theme's font and the menu's scale; shown only on the main menu (CSS)
  new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  let t = 0;
  window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(render, 150); });
  render();
}
