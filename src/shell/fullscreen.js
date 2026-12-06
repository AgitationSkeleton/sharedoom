// Full screen, and keeping the browser's own shortcuts (Ctrl+W, Ctrl+T, Esc...)
// away from the game where the platform allows it.
//
// - Browser full screen (Fullscreen API) takes the Keyboard Lock
//   (navigator.keyboard.lock(), Chromium): Esc and Ctrl+W/T/N then reach the
//   game. Esc still pauses (DesktopInput posts it to the shell, and pause()
//   lets go of the pointer); holding Esc leaves full screen, as Chrome says.
// - F11 toggles this full screen instead of the browser's own, which has no
//   keyboard lock.
// - In a normal tab Chromium never lets a page keep Ctrl+W, so while a game
//   runs, leaving the page asks first (beforeunload).
// - The desktop app (client/) uses its window's full screen (F11 there too)
//   and has no browser shortcuts at all; the Android app is always immersive.

import { desktopApp, isAndroidApp, native } from '../offline/native.js';

const doc = document;
const root = doc.documentElement;
const listeners = new Set();
const changed = () => { for (const f of listeners) f(); };

const apiRequest = root.requestFullscreen || root.webkitRequestFullscreen;
const apiElement = () => doc.fullscreenElement || doc.webkitFullscreenElement || null;

export const fullscreen = {
  listeners,
  /** Whether a full screen switch makes sense here (not iPhones, not the Android app). */
  get supported() { return !!desktopApp() || (!!apiRequest && !isAndroidApp()); },
  get on() {
    const app = desktopApp();
    return app ? !!app.isFullScreen() : !!apiElement();
  },
  /** Keyboard lock is held (for tests and the Video screen). */
  keyboardLocked: false,
  async set(on) {
    const app = desktopApp();
    if (app) { app.setFullScreen(!!on); setTimeout(changed, 300); return; }
    try {
      if (on && !apiElement()) await apiRequest.call(root, { navigationUI: 'hide' });
      else if (!on && apiElement()) await (doc.exitFullscreen || doc.webkitExitFullscreen).call(doc);
    } catch (e) {
      console.warn('full screen refused:', e?.message || e);
    }
    await lockKeys();
    changed();
  },
  toggle() { return this.set(!this.on); },
};

// All keys while the page is full screen; nothing otherwise.
async function lockKeys() {
  const kb = navigator.keyboard;
  if (!kb?.lock) return;
  if (apiElement()) {
    try { await kb.lock(); fullscreen.keyboardLocked = true; } catch { fullscreen.keyboardLocked = false; }
  } else if (fullscreen.keyboardLocked) {
    try { kb.unlock(); } catch { /* */ }
    fullscreen.keyboardLocked = false;
  }
}

/**
 * @param {{ playing: () => boolean, onChange?: () => void }} hooks
 *   playing: a game runs (or is paused); onChange: full screen went on or off
 */
export function initFullscreen(hooks) {
  if (hooks.onChange) listeners.add(hooks.onChange);
  desktopApp()?.onFullScreenChange?.(changed);
  for (const ev of ['fullscreenchange', 'webkitfullscreenchange']) {
    doc.addEventListener(ev, () => { lockKeys().then(changed); });
  }
  // F11: our full screen (with the keyboard lock), not the browser's.
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'F11' || e.repeat || !fullscreen.supported || desktopApp()) return;
    e.preventDefault();
    fullscreen.toggle();
  }, { capture: true });
  // Leaving the page during a game asks first (a tab cannot keep Ctrl+W).
  // Not in the apps: there, a refused unload would just block the window.
  if (!native()) {
    window.addEventListener('beforeunload', (e) => {
      if (!hooks.playing()) return;
      e.preventDefault();
      e.returnValue = '';
    });
  }
}
