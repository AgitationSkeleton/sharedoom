// For tools/verify/fullscreen.py, injected after nolock.js: pointer lock, full
// screen and the keyboard lock behave as in Chromium (elements, events), but
// all of it is pretend: nothing reaches the real machine.
(() => {
  let fs = null, pl = null;
  const fire = (name) => setTimeout(() => document.dispatchEvent(new Event(name)), 0);
  Object.defineProperty(Document.prototype, 'fullscreenElement', { configurable: true, get: () => fs });
  Object.defineProperty(Document.prototype, 'pointerLockElement', { configurable: true, get: () => pl });
  Element.prototype.requestFullscreen = function () { fs = this; fire('fullscreenchange'); return Promise.resolve(); };
  Document.prototype.exitFullscreen = function () { fs = null; fire('fullscreenchange'); return Promise.resolve(); };
  Element.prototype.requestPointerLock = function () {
    window.__lockRequests = (window.__lockRequests || 0) + 1;
    pl = this; fire('pointerlockchange'); return Promise.resolve();
  };
  Document.prototype.exitPointerLock = function () { if (pl) { pl = null; fire('pointerlockchange'); } };
  window.__kb = { locked: false, calls: 0 };
  const kb = {
    lock: () => { window.__kb.locked = true; window.__kb.calls++; return Promise.resolve(); },
    unlock: () => { window.__kb.locked = false; },
  };
  Object.defineProperty(Navigator.prototype, 'keyboard', { configurable: true, get: () => kb });
  // What the browser does on Esc: with the keyboard locked, the page gets the
  // key and keeps its locks; without it, the browser takes the pointer back
  // (and leaves full screen) and the page sees no key.
  window.__browserEsc = () => {
    if (fs && window.__kb.locked) {
      const e = new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true, cancelable: true });
      window.dispatchEvent(e);
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Escape', key: 'Escape', bubbles: true }));
      return 'page';
    }
    if (pl) { pl = null; fire('pointerlockchange'); }
    if (fs) { fs = null; fire('fullscreenchange'); }
    return 'browser';
  };
})();
