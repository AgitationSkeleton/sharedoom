// The shell's menu: a stack of screens drawn in the IWAD's own fonts, centred
// over the blurred game like Doom's own menus, with the skull cursor and the
// game's menu sounds. Works with keyboard, mouse, touch and gamepads.
//
// A screen: { title?, titlePic?, logo?, big?, page?, hint?, items: Item[] | () => Item[], onBack?(), spatial? }
// (spatial: the arrows move to the nearest item on screen, for grids of cards)
// or a screen of several boxes side by side (the online lobby):
//   { title, layout: 'name', scale?(S) -> S, panels: () => [{ id, title?, items: Item[], row?, inner? }] }
//   (the items of all panels are one list for the keyboard and gamepads, in panel order;
//    Left/Right move along a `row` panel; CSS places the panels by .layout-<name> [data-panel=id])
// Item types:
//   { type:'action', label, pic?, run(), disabled?, value?, valueColor? }   (value: text on the right)
//   { type:'toggle', label, get(), set(v) }
//   { type:'check',  label, get(), set(v) }        a tick box (same keys as a toggle)
//   { type:'choice', label, options:[[value,label]...], get(), set(v) }
//   { type:'slider', label, min, max, get(), set(v) }
//   { type:'dropdown', label, options:[[value,label]...], get(), set(v), short?(value, option) }
//                    (short: a shorter text for the closed row; the list shows the full labels)
//                    (Enter, a click or a tap opens the list; Left/Right step through it)
//   { type:'text',   label, get(), set(v), max?, submit?(v), wide?, placeholder?, live? }
//                    (live: set() on every key, e.g. a search box)
//                    (submit: Enter hands the text over and empties the line, e.g. chat)
//   { type:'custom', render(ctx) -> Node, run?(), cls? }   drawn by the screen; selectable if it has run
//   Any item: readonly (shown, not selectable: e.g. the host's settings for the others)
//   { type:'bind',   label, get() -> [code, code, code], set(slot, code), pad? }
//                    (pad: binds gamepad buttons; Start cancels; padKind: 'nintendo' names them by Nintendo labels)
//   { type:'heading', label, big?, left? }         page heading (not selectable)
//   { type:'para', text, color?, center? }         wrapped paragraph
//   { type:'info', lines:[...], color? }           short lines, as given (wrapped if too wide)
//   { type:'gap' } { type:'rule' }

import { clone, snapScale } from './theme.js';
import { keyName, bindable, mouseCode, nintendoPad } from './keys.js';
import { settings } from './settings.js';

const STATIC = new Set(['info', 'gap', 'rule', 'heading', 'para', 'picture']);
const ADJUSTABLE = new Set(['choice', 'dropdown', 'slider', 'toggle', 'check']);
const SPATIAL_KEYS = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
const SPATIAL_PAD = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
const selectable = (it) => it && !STATIC.has(it.type) && !it.disabled && !it.readonly && (it.type !== 'custom' || !!it.run);

// Colours (wad.js RAMPS) for the parts of a row
const C = { label: null, sel: 'white', value: 'gold', off: 'gray', body: 'white', head: 'gold', capture: 'green' };

export class Menu {
  /**
   * @param {HTMLElement} root  the #menu element
   * @param {{theme:()=>object, sound:(name:string)=>void}} hooks
   */
  constructor(root, hooks) {
    this.root = root;
    this.hooks = hooks;
    this.stack = [];
    this.sel = 0;
    this.capture = null;
    this.scale = 3;
    this.skullFrame = 0;
    this.pad = { held: {} };
    root.addEventListener('pointermove', (e) => this.hover(e));
    root.addEventListener('click', (e) => this.click(e));
    root.addEventListener('pointerdown', (e) => this.sliderDrag(e));
    setInterval(() => this.blinkSkull(), 230);     // Doom's skull: 8 tics a frame
  }

  get screen() { return this.stack[this.stack.length - 1]; }
  get items() {
    const s = this.screen;
    if (!s) return [];
    if (s.panels) return this.panels().flatMap((p) => p.items);
    return this.withBack(typeof s.items === 'function' ? s.items() : s.items);
  }
  panels() {
    const s = this.screen;
    if (!s?.panels) return [];
    const ps = s.panels();
    if (!ps.length || !this.needsBack(ps.flatMap((p) => p.items))) return ps;
    // a button row (e.g. a top bar) takes it as one more button; else the last box
    const r = ps.findIndex((p) => p.row);
    const at = r >= 0 ? r : ps.length - 1;
    const t = ps[at];
    const back = { type: 'action', label: 'Back', id: 'menu-back', back: true, run: () => this.pop() };
    return ps.map((p, i) => (i !== at ? p : { ...t, items: t.row ? [...t.items, back] : this.withBack(t.items) }));
  }

  // Every screen but the root ends its box with a Back item, unless it says noBack or already
  // has its own way out (Back, Cancel, OK, Close, Leave).
  needsBack(items) {
    const s = this.screen;
    if (this.stack.length <= 1 || !s || s.noBack) return false;
    return !items.some((it) => it && it.type === 'action' && /^(back|cancel|ok|close|leave( room)?|< ?back)$/i.test(String(it.label || '').trim()));
  }
  withBack(items) {
    if (!this.needsBack(items)) return items;
    return [...items, { type: 'gap' }, { type: 'action', label: 'Back', id: 'menu-back', back: true, run: () => this.pop() }];
  }

  reset(screen) { this.popup = null; this.stack = [screen]; this.sel = this.firstSelectable(); this.render(); }
  push(screen) {
    this.popup = null;
    if (this.screen) this.screen._sel = this.sel;
    this.stack.push(screen);
    this.hooks.sound('open');
    this.sel = this.firstSelectable();
    this.render();
  }
  pop() {
    const s = this.screen;
    if (s?.onBack && s.onBack() === false) return;
    if (this.stack.length <= 1) return;
    this.popup = null;
    this.stack.pop();
    this.hooks.sound('back');
    this.sel = this.screen._sel ?? this.firstSelectable();
    this.render();
  }

  firstSelectable() {
    const s = this.screen;
    const items = this.items;
    if (s?.selectIndex !== undefined && selectable(items[s.selectIndex])) return s.selectIndex;
    return Math.max(0, items.findIndex(selectable));
  }

  select(i, sound = true) {
    if (i === this.sel) return;
    const old = this.sel;
    this.sel = i;
    if (sound) this.hooks.sound('move');
    // Repaint only the two rows: rebuilding the whole menu under the pointer
    // would swallow clicks (the pressed row would no longer exist).
    this.repaintRow(old);
    this.repaintRow(i);
    this.root.querySelector(`.item[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  repaintRow(i) {
    const el = this.root.querySelector(`.items > [data-i="${i}"]`);
    const c = this._ctx;
    if (!el || !c) return;
    // a line being typed in keeps its element (and the keyboard focus)
    if (el.contains(document.activeElement) && document.activeElement !== el) { el.classList.toggle('sel', i === this.sel); return; }
    const fresh = this.renderItem(this.items[i], i, c.t, c.S, c.big, c.inner[i] ?? c.inner.all);
    el.replaceWith(fresh);
    this.fitValues(fresh, c.t, c.S);
  }

  /**
   * A screen with spatial: true (a grid of cards): the arrows go to the nearest item on
   * screen in that direction; Left/Right still change a choice, slider or toggle.
   * Returns true if it handled the key.
   */
  spatial(it, [dx, dy]) {
    if (!this.screen?.spatial) return false;
    if (dx && it && ADJUSTABLE.has(it.type)) return false;
    const cur = this.root.querySelector(`.items > [data-i="${this.sel}"]`);
    if (!cur) return false;
    const r = cur.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    let best = -1, bd = Infinity;
    for (const el of this.root.querySelectorAll('.items > [data-i]')) {
      const i = Number(el.dataset.i);
      if (i === this.sel || !selectable(this.items[i])) continue;
      const q = el.getBoundingClientRect();
      if (!q.width && !q.height) continue;
      // the other box must lie beyond this one in that direction (edges, not centres)
      if (dx > 0 && q.left < r.right - 2) continue;
      if (dx < 0 && q.right > r.left + 2) continue;
      if (dy > 0 && q.top < r.bottom - 2) continue;
      if (dy < 0 && q.bottom > r.top + 2) continue;
      const x = q.left + q.width / 2, y = q.top + q.height / 2;
      const d = dx ? Math.abs(x - cx) + 4 * Math.max(0, Math.abs(y - cy) - q.height / 2)
        : Math.abs(y - cy) + 2 * Math.max(0, Math.abs(x - cx) - q.width / 2);
      if (d < bd) { bd = d; best = i; }
    }
    if (best >= 0) { this.select(best); return true; }
    if (dx) return true;                    // nothing that way: stay
    return false;                           // up/down past the end: wrap as usual
  }

  /** A text page (credits, licences): nothing to choose but the Back the menu adds, so Up/Down scroll. */
  textPage(items = this.items) {
    return !!this.screen?.page && !items.some((it) => selectable(it) && !it.back);
  }

  move(dir) {
    const items = this.items;
    if (this.textPage(items)) {                                    // text page: scroll
      this.root.querySelector('.items')?.scrollBy({ top: dir * 40 * this.scale, behavior: 'smooth' });
      return;
    }
    let i = this.sel;
    for (let n = 0; n < items.length; n++) {
      i = (i + dir + items.length) % items.length;
      if (selectable(items[i])) return this.select(i);
    }
  }

  /** Pick the pixel scale from the window: Doom's menus are 320x200 art. */
  fit() {
    const s = Math.max(2, Math.min(5, Math.round(Math.min(innerWidth / 420, innerHeight / 260))));
    if (s !== this.scale || this.screen?.panels) { this.scale = s; this.render(); }
  }

  // ---- input -------------------------------------------------------------

  key(e) {
    if (this.capture) { this.captureKey(e); return true; }
    if (this.popup) return this.popupKey(e.code);
    if (e.target instanceof HTMLInputElement) return false;
    const it = this.items[this.sel];
    // a selected text row takes typing straight away (no Enter or click first)
    if (it?.type === 'text' && !it.readonly && !it.disabled && e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const input = this.root.querySelector(`.item[data-i="${this.sel}"] input`);
      if (input && input.value.length < input.maxLength) {
        input.focus();
        input.value += e.key;
        input.dispatchEvent(new Event('input'));
        return true;
      }
    }
    if ((e.code === 'ArrowLeft' || e.code === 'ArrowRight') && this._rows?.has(this.sel)) {
      this.move(e.code === 'ArrowLeft' ? -1 : 1);
      return true;
    }
    const dir = SPATIAL_KEYS[e.code];
    if (dir && this.spatial(it, dir)) return true;
    switch (e.code) {
      case 'ArrowUp': this.move(-1); return true;
      case 'ArrowDown': this.move(1); return true;
      case 'PageUp': this.root.querySelector('.items')?.scrollBy({ top: -200 }); return true;
      case 'PageDown': this.root.querySelector('.items')?.scrollBy({ top: 200 }); return true;
      case 'ArrowLeft': this.adjust(it, -1); return true;
      case 'ArrowRight': this.adjust(it, 1); return true;
      case 'Enter': case 'NumpadEnter': case 'Space': this.activate(it); return true;
      case 'Escape': case 'Backspace':
        if (it?.type === 'bind' && e.code === 'Backspace') { this.clearBind(it); return true; }
        this.pop(); return true;
      case 'Delete': if (it?.type === 'bind') this.clearBind(it); return true;
      default: return false;
    }
  }

  hover(e) {
    if (e.pointerType !== 'mouse') return;
    const el = e.target.closest('.item');
    if (el && selectable(this.items[Number(el.dataset.i)])) this.select(Number(el.dataset.i), false);
  }

  click(e) {
    if (this.popup) {
      const o = e.target.closest('.dpopup .opt');
      if (o) this.choosePopup(Number(o.dataset.o));
      else if (!e.target.closest('.dpopup .pop')) this.closePopup();      // (outside the list: its clear cover, or anything else)
      return;
    }
    if (e.target.closest('.back-btn')) { this.pop(); return; }
    const el = e.target.closest('.item');
    if (!el) return;
    const i = Number(el.dataset.i);
    const it = this.items[i];
    if (!selectable(it)) return;
    this.sel = i;
    if (it.type === 'slider') {
      const bar = el.querySelector('.thermo');
      if (bar && bar.contains(e.target)) {
        if (this._dragged) { this._dragged = false; return; }    // (the drag already set it)
        this.sliderTo(it, bar, e.clientX);
        return;
      }
    }
    if (it.type === 'bind') {
      const slot = e.target.closest('[data-slot]');
      return this.startCapture(it, slot ? Number(slot.dataset.slot) : 0);
    }
    if (it.type === 'text') return;
    this.activate(it);
  }

  /** Set a slider from a pointer x over its bar ([cap][one cell per value][cap], all one width). */
  sliderTo(it, bar, x) {
    // (in Doom pixels: the cells start 8 in, 8 apart)
    const c = bar.querySelector('canvas') || bar;
    const r = c.getBoundingClientRect();
    const px = ((x - r.left) / r.width) * (c.width || r.width);
    const v = Math.min(it.max, Math.max(it.min, it.min + Math.floor((px - 8) / 8)));
    if (v === it.get()) return false;
    it.set(v);
    this.hooks.sound('adjust');
    this.render();
    return true;
  }

  /** Dragging along a slider's bar (mouse, pen or touch) moves it as the pointer goes. */
  sliderDrag(e) {
    const bar = e.target.closest?.('.item .thermo');
    if (!bar || this.popup || this.capture) return;
    const i = Number(bar.closest('.item').dataset.i);
    const it = this.items[i];
    if (it?.type !== 'slider' || !selectable(it)) return;
    e.preventDefault();
    if (this.sel !== i) this.select(i, false);
    this._dragged = false;
    const at = (x) => {
      const now = this.root.querySelector(`.item[data-i="${i}"] .thermo`);
      if (now && this.sliderTo(this.items[i], now, x)) this._dragged = true;
    };
    at(e.clientX);
    this._dragged = true;
    const move = (ev) => at(ev.clientX);
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
  }

  // ---- drop-down lists ------------------------------------------------------

  openPopup(i) {
    const it = this.items[i];
    if (!it.options || it.options.length < 2) return;     // one choice (e.g. a one-episode game): nothing to open
    this.popup = { i, idx: Math.max(0, it.options.findIndex(([v]) => v === it.get())) };
    this.hooks.sound('open');
    this.render();
  }

  closePopup(sound = true) {
    if (!this.popup) return;
    this.popup = null;
    if (sound) this.hooks.sound('back');
    this.render();
  }

  choosePopup(idx) {
    const it = this.items[this.popup.i];
    const o = it?.options[idx];
    this.popup = null;
    if (o && o[0] !== it.get()) { it.set(o[0]); this.hooks.sound('adjust'); } else this.hooks.sound('select');
    this.render();
  }

  popupMove(dir, wrap = true) {
    const p = this.popup;
    const n = this.items[p.i]?.options.length || 1;
    const idx = wrap ? (p.idx + dir + n) % n : Math.max(0, Math.min(n - 1, p.idx + dir));
    if (idx === p.idx) return;
    p.idx = idx;
    this.hooks.sound('move');
    this.paintPopup();
  }

  popupKey(code) {
    switch (code) {
      case 'ArrowUp': this.popupMove(-1); break;
      case 'ArrowDown': this.popupMove(1); break;
      case 'PageUp': this.popupMove(-8, false); break;
      case 'PageDown': this.popupMove(8, false); break;
      case 'Home': this.popupMove(-1e4, false); break;
      case 'End': this.popupMove(1e4, false); break;
      case 'Enter': case 'NumpadEnter': case 'Space': this.choosePopup(this.popup.idx); break;
      case 'Escape': case 'Backspace': this.closePopup(); break;
      default: return true;               // (swallowed while the list is open)
    }
    return true;
  }

  activate(it) {
    if (!selectable(it)) return;
    switch (it.type) {
      case 'action': this.hooks.sound('select'); it.run(); break;
      case 'toggle': case 'check': it.set(!it.get()); this.hooks.sound('adjust'); this.render(); break;
      case 'choice': case 'slider': this.adjust(it, 1); break;
      case 'dropdown': this.openPopup(this.sel); break;
      case 'custom': this.hooks.sound('select'); it.run(); break;
      case 'text': this.root.querySelector(`.item[data-i="${this.sel}"] input`)?.focus(); break;
      case 'bind': this.startCapture(it, 0); break;
    }
  }

  adjust(it, dir) {
    if (!selectable(it)) return;
    if (it.type === 'toggle' || it.type === 'check') it.set(!it.get());
    else if (it.type === 'slider') {
      const v = Math.min(it.max, Math.max(it.min, it.get() + dir));
      if (v === it.get()) return;
      it.set(v);
    } else if (it.type === 'choice' || it.type === 'dropdown') {
      const i = it.options.findIndex(([v]) => v === it.get());
      it.set(it.options[(i + dir + it.options.length) % it.options.length][0]);
    } else return;
    this.hooks.sound('adjust');
    this.render();
  }

  // ---- key rebinding -----------------------------------------------------

  startCapture(item, slot) {
    this.hooks.sound('select');
    this.capture = { item, slot };
    this.render();
    if (item.pad) { this.endCapture = null; return; }   // pollPads catches the button
    const mouse = (e) => { if (this.capture) { e.preventDefault(); e.stopPropagation(); this.finishCapture(mouseCode(e.button)); } };
    const wheel = (e) => { if (this.capture) { e.preventDefault(); this.finishCapture(e.deltaY < 0 ? 'Mouse3' : 'Mouse4'); } };
    // deferred, so the click that started the capture is not the binding
    setTimeout(() => {
      window.addEventListener('mousedown', mouse, { capture: true, once: true });
      window.addEventListener('wheel', wheel, { capture: true, once: true, passive: false });
    }, 0);
    this.endCapture = () => {
      window.removeEventListener('mousedown', mouse, { capture: true });
      window.removeEventListener('wheel', wheel, { capture: true });
    };
  }

  captureKey(e) {
    e.preventDefault();
    if (e.code === 'Escape') return this.finishCapture(null);
    if (e.code === 'Backspace' || e.code === 'Delete') return this.finishCapture('');
    if (bindable(e.code) && !this.capture.item.pad) this.finishCapture(e.code);
  }

  finishCapture(code) {
    const { item, slot } = this.capture;
    this.capture = null;
    this.endCapture?.();
    if (code !== null && code !== undefined) { item.set(slot, code); this.hooks.sound('adjust'); } else this.hooks.sound('back');
    this.render();
  }

  clearBind(it) { for (let s = 0; s < 3; s++) it.set(s, ''); this.hooks.sound('back'); this.render(); }

  // ---- gamepads ----------------------------------------------------------

  /** Buttons held now (e.g. Start that opened the pause menu) act only after release. */
  holdPads() {
    for (const k of ['up', 'down', 'left', 'right', 'ok', 'back']) this.pad.held[k] = Infinity;
  }

  pollPads(now) {
    const pads = navigator.getGamepads ? [...navigator.getGamepads()].filter(Boolean) : [];
    // a gamepad binding takes the next newly pressed button
    const prev = this.pad.prev || {};
    this.pad.prev = {};
    for (const p of pads) {
      const down = p.buttons.map((b) => b.pressed || b.value > 0.5);
      this.pad.prev[p.index] = down;
      if (!this.capture?.item.pad || !prev[p.index]) continue;
      const i = down.findIndex((d, j) => d && !prev[p.index][j]);
      if (i >= 0) { this.finishCapture(i === 9 ? null : 'Pad' + i); this.pad.held.ok = Infinity; return; }
    }
    const want = { up: false, down: false, left: false, right: false, ok: false, back: false };
    for (const p of pads) {
      const b = (i) => p.buttons[i]?.pressed;
      // A confirms and B goes back, by the labels: on a Nintendo-layout pad A is the right
      // button (1) and B the bottom one (0); elsewhere A is the bottom one (the Layout setting wins)
      const nin = settings.padType && settings.padType !== 'auto' ? settings.padType === 'nintendo' : nintendoPad(p.id);
      const [okBtn, backBtn] = nin ? [1, 0] : [0, 1];
      want.up ||= b(12) || p.axes[1] < -0.6;
      want.down ||= b(13) || p.axes[1] > 0.6;
      want.left ||= b(14) || p.axes[0] < -0.6;
      want.right ||= b(15) || p.axes[0] > 0.6;
      want.ok ||= b(okBtn) || b(9);
      want.back ||= b(backBtn) || b(8);
    }
    const held = this.pad.held;
    for (const [k, on] of Object.entries(want)) {
      if (!on) { held[k] = 0; continue; }
      if (held[k] === Infinity) continue;           // still held from before
      const first = !held[k];
      const repeat = ['up', 'down', 'left', 'right'].includes(k) && held[k] && now >= held[k];
      if (!first && !repeat) continue;
      held[k] = now + (first ? 380 : 110);
      if (this.capture) continue;
      if (this.popup) {
        if (k === 'up' || k === 'down') this.popupMove(k === 'up' ? -1 : 1);
        else if (k === 'ok') this.choosePopup(this.popup.idx);
        else if (k === 'back') this.closePopup();
        continue;
      }
      const it = this.items[this.sel];
      if ((k === 'left' || k === 'right') && this._rows?.has(this.sel)) { this.move(k === 'left' ? -1 : 1); continue; }
      if (SPATIAL_PAD[k] && this.spatial(it, SPATIAL_PAD[k])) continue;
      if (k === 'up') this.move(-1);
      else if (k === 'down') this.move(1);
      else if (k === 'left') this.adjust(it, -1);
      else if (k === 'right') this.adjust(it, 1);
      else if (k === 'ok') this.activate(it);
      else if (k === 'back') this.pop();
    }
  }

  // ---- drawing -----------------------------------------------------------

  blinkSkull() {
    this.skullFrame ^= 1;
    const t = this.hooks.theme();
    const el = this.root.querySelector('.item.sel .cur canvas');
    if (el && t?.skull.length > 1) {
      const g = el.getContext('2d');
      g.clearRect(0, 0, el.width, el.height);
      g.drawImage(t.skull[this.skullFrame], 0, 0);
    }
  }

  render() {
    const s = this.screen;
    const t = this.hooks.theme();
    if (!s || !t) return;
    // text pages (credits, licences, a WAD's details) read better a size smaller than the menus
    const S = s.scale ? s.scale(this.scale) : s.page ? Math.max(1, Math.round(this.scale * 0.6)) : this.scale;
    const listEl = this.root.querySelector('.items');
    const keepScroll = listEl && this._renderedScreen === s ? listEl.scrollTop : 0;
    // keep the scroll of every panel, and a line being typed in, across the redraw
    const panelScroll = {};
    if (this._renderedScreen === s) for (const el of this.root.querySelectorAll('[data-panel] .items')) panelScroll[el.parentElement.dataset.panel] = el.scrollTop;
    const act = document.activeElement;
    const typing = act instanceof HTMLInputElement && this.root.contains(act) && this._renderedScreen === s
      ? { i: act.closest('[data-i]')?.dataset.i, value: act.value, at: act.selectionStart } : null;
    this.root.style.setProperty('--s', S);
    // the backdrop's 2x2 dither in whole device pixels: a fractional tile (e.g. at 125% display
    // scaling) resamples unevenly and shimmers whenever the game under it is drawn again
    const dpr = window.devicePixelRatio || 1;
    document.documentElement.style.setProperty('--dither-size', `${(2 * Math.max(1, Math.round(3 * dpr))) / dpr}px`);   // (about 6 CSS px, whatever the menu's scale)
    this.root.classList.toggle('wide', !!s.panels);
    document.documentElement.style.setProperty('--frame', t.frame);

    const head = document.createElement('header');
    head.className = 'mtitle';
    if (s.logo) {
      const logo = clone(t.bigText('ShareDoom'), S + 1);
      logo.className = 'logo';
      head.append(logo);
    } else if (s.titlePic && t.pic(s.titlePic)) {
      head.append(clone(t.pic(s.titlePic), S));
    } else if (s.title) {
      head.append(clone(t.bigText(s.title), S));
    }

    let box, list;
    this._rows = null;
    if (s.panels) {
      // several boxes: one list of items across them, for keys and pads
      box = document.createElement('div');
      box.className = 'panels layout-' + ((typeof s.layout === 'function' ? s.layout() : s.layout) || 'grid');
      const inner = { all: this.innerWidth(s) };
      this._ctx = { t, S, big: false, inner };
      this._rows = new Set();
      let i = 0;
      for (const p of this.panels()) {
        const sec = document.createElement('section');
        sec.className = 'dbox panel' + (p.row ? ' row' : '') + (p.cls ? ' ' + p.cls : '');
        sec.dataset.panel = p.id;
        if (p.title) {
          const h = document.createElement('div');
          h.className = 'ptitle';
          h.append(clone(t.smallText(p.title.toUpperCase(), { color: 'gold' }), S));
          if (p.tag) { const g = clone(t.smallText(p.tag.toUpperCase(), { color: 'gray' }), S); g.classList.add('ptag'); h.append(g); }
          sec.append(h);
        }
        const l = document.createElement('div');
        l.className = 'items';
        l.setAttribute('role', 'menu');
        for (const it of p.items) {
          if (p.inner) inner[i] = p.inner;
          if (p.row) this._rows.add(i);
          l.append(this.renderItem(it, i, t, S, false, p.inner || inner.all));
          i++;
        }
        sec.append(l);
        box.append(sec);
      }
    } else {
      box = document.createElement('section');
      box.className = 'dbox ' + (s.big ? 'big' : s.page ? 'page' : 'list');
      list = document.createElement('div');
      list.className = 'items';
      list.setAttribute('role', 'menu');
      const inner = this.innerWidth(s);
      this._ctx = { t, S, big: !!s.big, inner: { all: inner } };
      this.items.forEach((it, i) => list.append(this.renderItem(it, i, t, S, !!s.big, inner)));
      box.append(list);
    }

    // No key hints under the box (Back is an item in it); only while waiting for a key to bind.
    const foot = document.createElement('footer');
    foot.className = 'hint';
    if (this.capture) foot.append(clone(t.smallText('PRESS A KEY OR BUTTON - ESC CANCELS - DEL CLEARS', { color: 'gray' }), Math.max(1, S - 1)));

    this.root.replaceChildren(head, box, foot);
    this._renderedScreen = s;
    if (list) {
      if (keepScroll) list.scrollTop = keepScroll;
      // (a text page opens at its top; its Back is reached by scrolling or Esc)
      if (!this.textPage()) list.querySelector(`.item[data-i="${this.sel}"]`)?.scrollIntoView({ block: 'nearest' });
    } else {
      for (const el of box.querySelectorAll('[data-panel] .items')) {
        const k = el.parentElement.dataset.panel;
        if (panelScroll[k] !== undefined) el.scrollTop = panelScroll[k];
      }
      box.querySelector(`.item[data-i="${this.sel}"]`)?.scrollIntoView({ block: 'nearest' });
    }
    if (typing && typing.i !== undefined) {
      const input = this.root.querySelector(`[data-i="${typing.i}"] input`);
      if (input) {
        input.value = typing.value;
        input.focus();
        try { input.setSelectionRange(typing.at, typing.at); } catch (e) { /* not a text field */ }
        input.dispatchEvent(new Event('focus'));       // (repaints the shown text)
      }
    }
    this.fitValues(box, t, S);
    if (this.popup) this.renderPopup(t, S);
  }

  /**
   * A closed choice whose value is wider than the room it has is cut at the end with "..."
   * (never clipped mid-word on the left).
   */
  fitValues(scope, t, S) {
    // a label too long for its row (e.g. "Rocket launcher / chainsaw" beside three bindings)
    // goes onto two lines, split at the word nearest its middle
    for (const c of scope.querySelectorAll('.item.bind .lab canvas.ltext')) {
      const lab = c.parentElement;
      if (!lab.clientWidth || c.getBoundingClientRect().width <= lab.clientWidth + 1) continue;
      const words = c.dataset.text.split(' ');
      if (words.length < 2) continue;
      let best = 1, diff = Infinity;
      for (let k = 1; k < words.length; k++) {
        const d = Math.abs(t.smallText(words.slice(0, k).join(' ')).width - t.smallText(words.slice(k).join(' ')).width);
        if (d < diff) { diff = d; best = k; }
      }
      const color = c.dataset.color || null;
      const a = clone(t.smallText(words.slice(0, best).join(' '), { color }), S), b = clone(t.smallText(words.slice(best).join(' '), { color }), S);
      lab.classList.add('two');
      lab.replaceChildren(a, b);
    }
    for (const c of scope.querySelectorAll('.item .val canvas.vtext')) {
      const val = c.parentElement;
      if (!val.clientWidth) continue;
      // (right-aligned content overflows to the left, which scrollWidth does not count: measure)
      const kids = [...val.children].filter((x) => x.tagName !== 'INPUT');
      const gap = parseFloat(getComputedStyle(val).columnGap) || 0;
      const used = kids.reduce((w, x) => w + x.getBoundingClientRect().width, 0) + gap * (kids.length - 1);
      if (used <= val.clientWidth + 1) continue;
      const other = used - c.getBoundingClientRect().width;
      const room = (val.clientWidth - other) / snapScale(S);
      // cut at the last whole word that fits (letters only if not even one word does)
      const text = c.dataset.text;
      const fits = (str) => t.smallText(str + '...').width <= room;
      const words = text.split(' ');
      let shown = '';
      for (let k = words.length - 1; k > 0 && !shown; k--) if (fits(words.slice(0, k).join(' '))) shown = words.slice(0, k).join(' ');
      if (!shown) {
        let n = text.length;
        while (n > 1 && !fits(text.slice(0, n))) n--;
        shown = text.slice(0, n);
      }
      const cut = clone(t.smallText(shown.trimEnd() + '...', { color: c.dataset.color || C.value }), S);
      cut.className = c.className;
      cut.dataset.text = text;
      cut.dataset.cut = '1';
      c.replaceWith(cut);
    }
  }

  /**
   * The open drop-down list: a small popover anchored just under the row that opened it (above
   * if there is no room below), as wide as its longest option, scrolling if it is long. Nothing
   * else is dimmed; a click outside it or Esc closes it.
   */
  renderPopup(t, S) {
    const it = this.items[this.popup.i];
    if (!it?.options) { this.popup = null; return; }
    const wrap = document.createElement('div');
    wrap.className = 'dpopup';
    const box = document.createElement('div');
    box.className = 'dbox pop';
    const list = document.createElement('div');
    list.className = 'opts';
    list.setAttribute('role', 'listbox');
    it.options.forEach((opt, o) => {
      const row = document.createElement('div');
      row.className = 'opt';
      row.dataset.o = o;
      row.setAttribute('role', 'option');
      list.append(row);
    });
    box.append(list);
    wrap.append(box);
    wrap.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse') return;
      const o = e.target.closest('.opt');
      if (o && Number(o.dataset.o) !== this.popup?.idx) { this.popup.idx = Number(o.dataset.o); this.paintPopup(false); }
    });
    this.root.append(wrap);
    this._popupCtx = { t, S, it };
    this.paintPopup(false);
    this.placePopup();
    this.paintPopup(true);
  }

  /** Put the popover under (or over) its row, inside the window. */
  placePopup() {
    const box = this.root.querySelector('.dpopup .pop');
    const row = this.root.querySelector(`.item[data-i="${this.popup?.i}"]`);
    if (!box || !row) return;
    const r = row.getBoundingClientRect();
    const val = row.querySelector('.val')?.getBoundingClientRect();
    const m = 4;
    box.style.maxHeight = '';
    box.style.maxWidth = innerWidth - 2 * m + 'px';
    box.style.minWidth = Math.min(innerWidth - 2 * m, Math.max(val ? val.width : 0, 60)) + 'px';
    let b = box.getBoundingClientRect();
    const below = innerHeight - m - r.bottom, above = r.top - m;
    const down = b.height <= below || below >= above;
    const room = Math.max(40, down ? below : above);
    if (b.height > room) { box.style.maxHeight = room + 'px'; b = box.getBoundingClientRect(); }
    // the list's right edge under the value's right edge (values sit on the right), kept on screen
    const right = val ? val.right : r.right;
    const left = Math.max(m, Math.min(innerWidth - m - b.width, right - b.width));
    box.style.left = left + 'px';
    box.style.top = (down ? r.bottom : r.top - b.height) + 'px';
    box.classList.toggle('up', !down);
  }

  paintPopup(scroll = true) {
    const c = this._popupCtx;
    if (!c || !this.popup) return;
    const { t, S, it } = c;
    const cur = it.get();
    const list = this.root.querySelector('.dpopup .opts');
    for (const row of this.root.querySelectorAll('.dpopup .opt')) {
      const o = Number(row.dataset.o);
      const [v, label] = it.options[o];
      const on = o === this.popup.idx;
      row.classList.toggle('sel', on);
      row.classList.toggle('cur', v === cur);
      row.replaceChildren(clone(t.smallText(String(label).toUpperCase(), { color: on ? 'white' : v === cur ? 'gold' : null }), S));
      // keep the highlighted row in view (inside the list only: the page never scrolls)
      if (on && scroll && list) {
        if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
        else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
      }
    }
  }

  /** Width inside a page box, in Doom pixels, for wrapping paragraphs. */
  innerWidth(s) {
    // (the scale and box width the screen is drawn at: pages are smaller and wider, see style.css)
    const S = s.scale ? s.scale(this.scale) : s.page ? Math.max(1, Math.round(this.scale * 0.6)) : this.scale;
    const box = Math.min(innerWidth * 0.94, S * (s.page ? 480 : 290));
    return Math.floor((box - S * 2 * (5 + 7)) / S) - 4;
  }

  wrap(t, text, width) {
    const lines = [];
    for (const para of String(text).split('\n')) {
      let line = '';
      for (let word of para.split(/\s+/).filter(Boolean)) {
        const test = line ? line + ' ' + word : word;
        if (!line || t.smallText(test.toUpperCase()).width <= width) { line = test; } else { lines.push(line); line = word; }
        // a word wider than the line (a URL, an idgames path) breaks anywhere
        while (t.smallText(line.toUpperCase()).width > width && line.length > 1) {
          let n = line.length - 1;
          while (n > 1 && t.smallText(line.slice(0, n).toUpperCase()).width > width) n--;
          lines.push(line.slice(0, n));
          line = line.slice(n);
        }
        void word;
      }
      lines.push(line);
    }
    return lines;
  }

  renderItem(it, i, t, S, big, inner) {
    const el = document.createElement('div');
    el.dataset.i = i;
    const small = (str, color, scale = S) => clone(t.smallText(String(str).toUpperCase(), { color }), scale);
    switch (it.type) {
      case 'gap': el.className = 'gap'; return el;
      case 'rule': el.className = 'rule'; return el;
      case 'heading':
        el.className = 'heading' + (it.left ? ' left' : '');
        el.append(it.big ? clone(t.bigText(it.label), S) : small(it.label, it.color || C.head));
        return el;
      case 'picture': {
        // a full-screen Doom picture (e.g. CREDIT), fitted to the box width
        el.className = 'heading';
        const c = it.canvas?.();
        if (c) {
          const pic = clone(c);
          const w = Math.min(inner, c.width) * S;
          pic.style.width = w + 'px';
          pic.style.height = (w * c.height * 1.2) / c.width + 'px';   // Doom's 4:3 pixels
          el.append(pic);
        }
        return el;
      }
      case 'para': case 'info': {
        el.className = 'para' + (it.center ? ' center' : '');
        // (info lines stay as given, but one wider than the box wraps: on a phone a message's
        // line ran out of its box)
        const lines = it.type === 'para' ? this.wrap(t, it.text, inner) : it.lines.flatMap((l) => (l && t.smallText(String(l).toUpperCase()).width > inner ? this.wrap(t, l, inner) : [l]));
        for (const line of lines) {
          const row = document.createElement('div');
          if (line) row.append(small(line, it.color || C.body)); else row.style.height = S * 4 + 'px';
          el.append(row);
        }
        return el;
      }
    }

    const sel = i === this.sel;
    if (it.type === 'custom') {
      el.className = 'item custom' + (it.cls ? ' ' + it.cls : '') + (it.run ? '' : ' static') + (it.disabled ? ' disabled' : '') + (sel && selectable(it) ? ' sel' : '');
      if (it.run) el.setAttribute('role', 'menuitem');
      const node = it.render({ t, S, sel: sel && selectable(it), inner, small });
      if (node) el.append(node);
      return el;
    }
    el.className = 'item' + (big || it.big ? ' big' : '') + (it.disabled ? ' disabled' : '') + (it.readonly ? ' readonly' : '')
      + (it.wide ? ' wide' : '') + (sel && !it.readonly ? ' sel' : '') + (it.type === 'dropdown' ? ' dropdown' : '')
      + (it.type === 'slider' ? ' slider' : '') + (it.type === 'bind' ? ' bind' : '') + (it.cls ? ' ' + it.cls : '');
    el.setAttribute('role', 'menuitem');
    const cur = document.createElement('span');
    cur.className = 'cur';
    if (sel && !it.readonly && t.skull.length) {
      const h = big || it.big ? S * 18 : S * 10;
      const sk = clone(t.skull[this.skullFrame % t.skull.length]);
      sk.style.height = h + 'px';
      sk.style.width = (sk.width * h) / sk.height + 'px';
      cur.append(sk);
    }
    const lab = document.createElement('span');
    lab.className = 'lab';
    if (it.pic && t.pic(it.pic)) {
      // (picPrefix: words in the big font before the picture, e.g. "Ultra " + Nightmare's own)
      // (in the menus' red, as the skill pictures are; Freedoom's menu font is silver otherwise)
      if (it.picPrefix) lab.append(clone(t.bigText(it.picPrefix, { color: 'red' }), S));
      lab.append(clone(t.pic(it.pic), S));
    }
    else if (big || it.big) lab.append(clone(t.bigText(it.label), S));
    else {
      const lc = small(it.label, it.disabled ? C.off : sel ? C.sel : C.label);
      lc.classList.add('ltext');
      lc.dataset.text = String(it.label).toUpperCase();
      lc.dataset.color = (it.disabled ? C.off : sel ? C.sel : C.label) || '';
      lab.append(lc);
    }
    el.append(cur, lab);

    const val = document.createElement('span');
    val.className = 'val';
    switch (it.type) {
      case 'toggle': val.append(small(it.get() ? 'ON' : 'OFF', it.get() ? C.value : C.off)); break;
      case 'check': val.append(this.tickBox(!!it.get(), S)); break;
      case 'choice': case 'dropdown': {
        const o = it.options.find(([v]) => v === it.get());
        const text = String(it.short ? it.short(it.get(), o) : o ? o[1] : '?').toUpperCase();
        const vc = small(text, C.value);
        vc.classList.add('vtext');
        vc.dataset.text = text;
        val.append(vc);
        if (it.type === 'dropdown' && !it.readonly && !it.disabled && it.options.length > 1) val.append(this.arrow(S));
        break;
      }
      case 'slider': {
        // the bar and its number; click or drag along the bar, Left/Right step
        val.append(this.thermo(it, t, S));
        const n = small(String(it.get()), C.value);
        n.classList.add('snum');
        val.append(n);
        break;
      }
      case 'text': {
        const input = document.createElement('input');
        input.type = 'text';
        input.maxLength = it.max || 16;
        input.value = it.get();
        input.spellcheck = false;
        input.autocomplete = 'off';
        input.setAttribute('aria-label', it.label);
        if (it.placeholder) input.placeholder = it.placeholder;
        const shown = document.createElement('span');
        shown.className = 'shown';
        const paint = () => {
          const typing = document.activeElement === input;
          if (!input.value && !typing && it.placeholder) shown.replaceChildren(small(it.placeholder, C.off));
          else shown.replaceChildren(small(input.value + (typing ? '_' : ''), C.value));
        };
        input.addEventListener('input', () => { paint(); if (it.live) it.set(input.value); });
        input.addEventListener('focus', paint);
        input.addEventListener('blur', () => { it.set(input.value); paint(); });
        input.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if ((e.code === 'Enter' || e.code === 'NumpadEnter') && it.submit) {
            const v = input.value.trim();
            input.value = '';
            it.set('');
            paint();
            if (v) it.submit(v);
            return;
          }
          if (e.code === 'Enter' || e.code === 'NumpadEnter') { input.blur(); this.hooks.sound('select'); }
          if (e.code === 'Escape') { input.value = it.get(); input.blur(); }
        });
        paint();
        val.append(shown, input);
        break;
      }
      case 'bind': {
        const codes = it.get();
        [0, 1, 2].forEach((slot) => {
          const b = document.createElement('span');
          b.className = 'slot';
          b.dataset.slot = slot;
          const capturing = this.capture?.item === it && this.capture.slot === slot;
          b.append(small(capturing ? '???' : keyName(codes[slot], it.padKind), capturing ? C.capture : codes[slot] ? C.value : C.off));
          val.append(b);
        });
        break;
      }
    }
    if (it.value != null && !val.childNodes.length) {
      // (a vtext like a drop-down's: fitValues cuts it at the end if it is too wide, never on the left)
      const text = String(typeof it.value === 'function' ? it.value() : it.value);
      const vc = small(text, it.valueColor || C.value);
      vc.classList.add('vtext');
      vc.dataset.text = text.toUpperCase();
      if (it.valueColor) vc.dataset.color = it.valueColor;
      val.append(vc);
    }
    if (val.childNodes.length) el.append(val);
    return el;
  }

  /** A sunken tick box with a gold tick (drawn here, 9x9 Doom pixels). */
  tickBox(on, S) {
    const c = document.createElement('canvas');
    c.width = 9; c.height = 9;
    const g = c.getContext('2d');
    const px = (x, y, w, h, col) => { g.fillStyle = col; g.fillRect(x, y, w, h); };
    px(0, 0, 9, 9, '#000');
    px(0, 0, 9, 1, '#2a2a2a'); px(0, 0, 1, 9, '#2a2a2a');
    px(0, 8, 9, 1, '#8c8c8c'); px(8, 0, 1, 9, '#8c8c8c');
    px(1, 1, 7, 7, '#141414');
    if (on) {
      for (const [x, y] of [[2, 4], [3, 5], [4, 6], [5, 5], [6, 4], [6, 3], [7, 2]]) px(x, y, 1, 1, '#f0c040');
      for (const [x, y] of [[2, 5], [3, 6], [4, 7]]) px(x, y, 1, 1, '#b8740c');
    }
    c.className = 'tick' + (on ? ' on' : '');
    c.style.width = 9 * S + 'px';
    c.style.height = 9 * S + 'px';
    return c;
  }

  /** The small gold triangle after a drop-down's value. */
  arrow(S) {
    const c = document.createElement('canvas');
    c.width = 7; c.height = 4;
    const g = c.getContext('2d');
    const rows = ['#f0c040', '#d8a020', '#b8740c', '#8a5008'];
    rows.forEach((col, y) => { g.fillStyle = col; g.fillRect(y, y, 7 - 2 * y, 1); });
    c.className = 'arrow';
    c.style.width = 7 * S + 'px';
    c.style.height = 4 * S + 'px';
    return c;
  }

  /**
   * Doom's thermometer (M_THERML/M/R/O) for sliders, drawn by the patches' own offsets as
   * M_DrawThermo does (left cap at x, a cell every 8, the knob 8 + value*8): without them the
   * cap leaves a dark gap.
   */
  thermo(it, t, S) {
    const L = t.pic('M_THERML'), M = t.pic('M_THERMM'), R = t.pic('M_THERMR'), O = t.pic('M_THERMO');
    const slots = it.max - it.min + 1;
    const wrap = document.createElement('span');
    wrap.className = 'thermo';
    if (!L || !M || !R || !O) { wrap.append(clone(t.smallText(String(it.get()), { color: C.value }), S)); return wrap; }
    const off = (lump) => { const p = t.stack?.patch(lump); return p ? [p.left, p.top] : [0, 0]; };
    const [lx, ly] = off('M_THERML'), [mx, my] = off('M_THERMM'), [rx, ry] = off('M_THERMR'), [ox, oy] = off('M_THERMO');
    const c = document.createElement('canvas');
    c.width = 8 + slots * 8 - rx + R.width;
    c.height = Math.max(L.height - ly, M.height - my, O.height - oy);
    const g = c.getContext('2d');
    g.drawImage(L, -lx, -ly);
    for (let i = 0; i < slots; i++) g.drawImage(M, 8 + i * 8 - mx, -my);
    g.drawImage(R, 8 + slots * 8 - rx, -ry);
    g.drawImage(O, 8 + (it.get() - it.min) * 8 - ox, -oy);
    // about a row tall; short ranges a little bigger so they are easy to hit
    const scale = snapScale(slots <= 6 ? S : Math.max(1, Math.round(S * 0.75)) * (slots > 16 ? 0.7 : 1));
    c.style.width = c.width * scale + 'px';
    c.style.height = c.height * scale + 'px';
    wrap.dataset.cells = slots;
    wrap.append(c);
    return wrap;
  }

}
