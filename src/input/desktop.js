// Keyboard and mouse during play. The shell, not the engine, listens to the
// browser: physical keys (KeyboardEvent.code) become Doom keys, the mouse is
// read through pointer lock, and nothing reaches the engine unless a game is
// being played. The shell is the only owner of pointer lock, so the engine
// can never drop it (intermissions) or fight over it.

import { doomKey, mouseCode, mouseButton } from '../shell/keys.js';

// Keys the browser may keep for itself during play.
const BROWSER_KEYS = new Set(['F5', 'F11', 'F12']);

export class DesktopInput {
  /**
   * @param {HTMLElement} host   the game area (the element that takes the lock)
   * @param {object} hooks { engine(), playing(), keymap(), shellAction(id, down, code), onEscape(), onLockChange(locked, intentional, error), noLock(),
   *                        chat(e, down) -> true if the online chat took the key }
   */
  constructor(host, hooks) {
    this.host = host;
    this.hooks = hooks;
    this.held = new Map();          // KeyboardEvent.code -> doom key
    this.locked = false;
    this.wantLock = false;

    window.addEventListener('keydown', (e) => this.key(e, true), { capture: true });
    window.addEventListener('keyup', (e) => this.key(e, false), { capture: true });
    window.addEventListener('blur', () => this.releaseAll());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.releaseAll(); });

    document.addEventListener('pointerlockchange', () => {
      const was = this.locked;
      this.locked = document.pointerLockElement === host;
      if (!this.locked) this.releaseMouse();
      if (was !== this.locked) hooks.onLockChange(this.locked, this.intentional);
      this.intentional = false;
    });
    // (Linux Chromium refuses unadjustedMovement and lock() retries without it: a refusal that
    // arrives once that lock is held changes nothing)
    document.addEventListener('pointerlockerror', () => { if (!this.locked) hooks.onLockChange(false, false, true); });
    document.addEventListener('mousemove', (e) => {
      if (this.locked && hooks.playing()) hooks.engine()?.mouseMove(e.movementX | 0, e.movementY | 0);
    });
    host.addEventListener('mousedown', (e) => {
      if (!hooks.playing()) return;
      if (!this.locked) { this.lock(); return; }            // the click that takes the lock
      e.preventDefault();
      const b = mouseButton(mouseCode(e.button));
      if (b >= 0) hooks.engine()?.mouseButton(b, true);
    });
    window.addEventListener('mouseup', (e) => {
      if (!this.locked) return;
      const b = mouseButton(mouseCode(e.button));
      if (b >= 0) hooks.engine()?.mouseButton(b, false);
    });
    host.addEventListener('wheel', (e) => {
      if (!this.locked || !hooks.playing()) return;
      e.preventDefault();
      if (e.deltaY) hooks.engine()?.mouseWheel(e.deltaY < 0);
    }, { passive: false });
    host.addEventListener('contextmenu', (e) => e.preventDefault());
    host.addEventListener('auxclick', (e) => e.preventDefault());
  }

  key(e, down) {
    if (!this.hooks.playing()) return;
    // the online chat's input line (T opens it) takes every key while it is open
    if (this.hooks.chat?.(e, down)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (e.code === 'Escape') {
      if (down) { e.preventDefault(); e.stopImmediatePropagation(); this.hooks.onEscape(); }
      return;
    }
    if (BROWSER_KEYS.has(e.code)) return;
    let k = this.hooks.keymap().get(e.code);
    e.preventDefault();             // no page scrolling, focus moves, find bar...
    e.stopImmediatePropagation();
    if (typeof k === 'string') {
      // a page action (screen size); it may hand back a Doom key to post
      if (down && e.repeat) return;
      k = this.hooks.shellAction(k.slice(6), down, e.code);
      if (k === undefined || k < 0) return;
    }
    if (k < 0) return;
    if (down) {
      if (e.repeat || this.held.has(e.code)) return;
      this.held.set(e.code, k);
      const ch = e.key && e.key.length === 1 ? e.key.charCodeAt(0) : 0;
      this.hooks.engine()?.key(true, k, ch, doomKey(e.code));
    } else if (this.held.has(e.code)) {
      this.held.delete(e.code);
      this.hooks.engine()?.key(false, k, 0, doomKey(e.code));
    }
  }

  /** Let go of every held key and button (pausing, losing focus). */
  releaseAll() {
    const eng = this.hooks.engine();
    for (const k of this.held.values()) eng?.key(false, k);
    this.held.clear();
    this.releaseMouse();
  }

  releaseMouse() { this.hooks.engine()?.mouseRelease(); }

  /** Ask for pointer lock (needs a click or key press). */
  lock() {
    if (this.hooks.noLock() || this.locked) return;
    try {
      const p = this.host.requestPointerLock({ unadjustedMovement: true });
      p?.catch?.(() => {
        // unadjustedMovement is not everywhere; try plain lock
        try { this.host.requestPointerLock()?.catch?.(() => this.hooks.onLockChange(false, false, true)); } catch { /* */ }
      });
    } catch { /* not allowed right now */ }
  }

  unlock() {
    if (document.pointerLockElement === this.host) {
      this.intentional = true;
      document.exitPointerLock();
    }
  }
}
