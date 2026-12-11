// Gamepads during play (Gamepad API, standard mapping) -> per-player Doom
// input. Each local player owns one pad (splitscreen) or, in single-player,
// every connected pad drives player 1. The sticks stay analog: their values
// go to the engine as ticcmd units (engine/src/doom/sd_local.c merges them
// into that player's ticcmd, like the touch sticks).
//
//   left stick   move and strafe          right stick  turn (and look with Mouse look on)
//   The PsyDoomX / Doom 64 layout: RT fire, A/X/R3 use, LT use + run, L3 always run on/off,
//   LB/Y and RB/B weapons, D-pad weapon pairs, Back automap, Start pause. Buttons are
//   rebindable (settings.padBindings). Nintendo-style pads (detected from Gamepad.id, or
//   settings.padType) use their own set by label (settings.padBindingsN): A/R3 use, B run,
//   Y previous, X next weapon.

import { padButton, nintendoPad } from '../shell/keys.js';
import { PAD_START, PAD_SET } from '../shell/settings.js';

const MAXMOVE = 50;          // forwardmove[1]: Doom's run speed
const MAXSIDE = 40;          // sidemove[1]
const BTN_ATTACK = 1, BTN_USE = 2, BTN_JUMP = 4;
const PRESS = { nextweapon: 1, prevweapon: 2, map: 4, lookcenter: 5 };
const PRESS_WEAPON = 3;
// D-pad weapon pairs (Doom weapon numbers): the first, or the second when the first is held or
// not owned. wp_pistol 1, shotgun 2, chaingun 3, missile 4, plasma 5, bfg 6, chainsaw 7, supershotgun 8
const PAIRS = { wpnup: [8, 2], wpndown: [4, 7], wpnleft: [6, 5], wpnright: [3, 1] };

function pairWeapon([a, b], ready, owned) {
  const has = (w) => !!(owned & (1 << w));
  if (ready === a && has(b)) return b;
  if (has(a) && ready !== a) return a;
  if (has(b) && ready !== b) return b;
  return -1;
}

const CENTRED = 0.15;        // an axis counts once seen within this of its centre (liveAxes)

const pressed = (b) => !!b && (b.pressed || b.value > 0.5);

// Hat switch (POV) positions of a pad without the standard mapping (Chrome on Windows: axis 9,
// -1 up then clockwise in steps of 2/7, above 1 when centred) -> [up, down, left, right]
function hat(v) {
  if (!(v >= -1.05 && v <= 1.05)) return null;
  const k = Math.round((v + 1) * 3.5) % 8;            // 0 up, 1 up-right, 2 right ... 7 up-left
  return [k === 7 || k <= 1, k >= 3 && k <= 5, k >= 5 && k <= 7, k >= 1 && k <= 3];
}

/** Which buttons are down, standard mapping order; a hat switch stands in for a missing D-pad. */
function buttonStates(p) {
  const on = p.buttons.map(pressed);
  if (p.mapping !== 'standard' && p.axes.length > 9) {
    const h = hat(p.axes[9]);
    if (h) h.forEach((d, k) => { on[12 + k] = !!on[12 + k] || d; });
  }
  return on;
}

export class GamepadInput {
  /**
   * @param {object} hooks { engine(), playing(), settings(), onPause(local), onActivity(), onLost(local), onScoreboard(local) }
   */
  constructor(hooks) {
    this.hooks = hooks;
    this.owners = [];          // local player -> pad index, 'any', or null
    this.running = false;
    this.last = new Map();     // local -> previous button states
    this.blocked = new Set();  // 'pad:button' held when play (re)started
    this.centred = new Map();  // "index:id" -> stick axes seen at rest (liveAxes)
    this.sent = [];            // last values sent per local player
    this.autorun = [];         // splitscreen: each player's own always run (else settings.padAutorun)
    this.frame = this.frame.bind(this);
    window.addEventListener('gamepaddisconnected', (e) => {
      const local = this.owners.indexOf(e.gamepad.index);
      if (this.running && local >= 0) hooks.onLost?.(local);
    });
  }

  static pads() {
    return navigator.getGamepads ? [...navigator.getGamepads()].filter((p) => p && p.connected !== false) : [];
  }

  /** A pad's layout: 'nintendo' or 'standard' (settings.padType, or detected from its id). */
  static kind(pad, s) {
    if (s.padType && s.padType !== 'auto') return s.padType;
    return pad && nintendoPad(pad.id) ? 'nintendo' : 'standard';
  }

  /** The layout the bindings screen edits: the forced one, else the first connected pad's. */
  static shownKind(s) {
    if (s.padType && s.padType !== 'auto') return s.padType;
    const p = GamepadInput.pads()[0];
    return p ? GamepadInput.kind(p, s) : 'standard';
  }

  /** A game started: owners[local] = pad index, 'any' (all pads), or null. */
  start(owners) {
    this.owners = owners;
    this.running = true;
    this.sent = [];
    this.autorun = [];
    this.last.clear();
    this.resume();
    requestAnimationFrame(this.frame);
  }

  stop() {
    if (this.running) this.releaseAll();
    this.running = false;
  }

  /** Play goes on: buttons held right now count only after they are let go. */
  resume() {
    this.blocked.clear();
    for (const p of GamepadInput.pads()) buttonStates(p).forEach((on, i) => { if (on) this.blocked.add(p.index + ':' + i); });
  }

  releaseAll() {
    const eng = this.hooks.engine();
    this.owners.forEach((o, local) => {
      if (o === null || o === undefined) return;
      eng?.padAxes(local, 0, 0, 0, 0);
      eng?.padButtons(local, 0);
    });
    this.sent = [];
  }

  frame() {
    if (!this.running) return;
    requestAnimationFrame(this.frame);
    if (!this.hooks.playing()) { if (this.sent.length) this.releaseAll(); return; }
    const pads = GamepadInput.pads();
    this.owners.forEach((owner, local) => {
      if (owner === null || owner === undefined) return;
      const mine = owner === 'any' ? pads : pads.filter((p) => p.index === owner);
      this.update(local, mine);
    });
  }

  /**
   * A pad's stick axes 0-3, each 0 until it has been seen at rest near the centre. Phones list
   * built-in devices as pads (Android: sensors, keys) whose axes can sit at one end for good, and
   * an axis that never centres is no stick: it moved the player on its own (strafing right).
   */
  liveAxes(p) {
    const key = p.index + ':' + p.id;
    let seen = this.centred.get(key);
    if (!seen) this.centred.set(key, (seen = new Set()));
    const out = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) {
      const v = p.axes[i] || 0;
      if (!seen.has(i) && Math.abs(v) < CENTRED) seen.add(i);
      if (seen.has(i)) out[i] = v;
    }
    return out;
  }

  /** Read a player's pad(s) and send what changed. */
  update(local, pads) {
    const s = this.hooks.settings();
    const eng = this.hooks.engine();
    if (!eng) return;
    const dz = s.padDeadzone * 0.03;

    // buttons: an action is down if any of its bound buttons is down on any of the pads,
    // each pad read with the binding set of its own layout (standard or Nintendo)
    const downs = [];
    let start = false;
    for (const p of pads) {
      const down = new Set();
      buttonStates(p).forEach((on, i) => {
        const key = p.index + ':' + i;
        if (!on) { this.blocked.delete(key); return; }
        if (this.blocked.has(key)) return;
        if (i === PAD_START) start = true;
        down.add(i);
      });
      downs.push([s[PAD_SET[GamepadInput.kind(p, s)]] || s.padBindings, down]);
    }
    const action = (id) => downs.some(([set, down]) => (set[id] || []).some((c) => down.has(padButton(c))));
    const anyDown = downs.some(([, down]) => down.size);

    // sticks: the strongest of the player's pads
    let lx = 0, ly = 0, rx = 0, ry = 0;
    for (const p of pads) {
      const a = this.liveAxes(p);
      if (Math.hypot(a[0] || 0, a[1] || 0) > Math.hypot(lx, ly)) { lx = a[0] || 0; ly = a[1] || 0; }
      if (Math.abs(a[2] || 0) > Math.abs(rx)) rx = a[2] || 0;
      if (Math.abs(a[3] || 0) > Math.abs(ry)) ry = a[3] || 0;
    }
    [lx, ly] = radial(lx, ly, dz);
    rx = axis(rx, dz);
    ry = axis(ry, dz);

    // full speed with always run (the pad's own, L3) or while LT (use + run) or Run is held
    const always = this.autorun[local] ?? s.padAutorun;
    const walk = always || action('run') || action('userun') ? 1 : 0.5;
    const forward = Math.round(-ly * MAXMOVE * walk);
    const side = Math.round(lx * MAXSIDE * walk);
    // turning: a curve for fine aim near the centre; angleturn per tic
    const turn = -Math.round(Math.sign(rx) * rx * rx * (300 + s.padTurn * 130));
    const look = s.mouseLook ? Math.round(Math.sign(ry) * ry * ry * (16 + s.padLook * 12)) * (s.padInvertY ? 1 : -1) : 0;
    const held = (action('fire') ? BTN_ATTACK : 0) | (action('use') || action('userun') ? BTN_USE : 0) | (action('jump') ? BTN_JUMP : 0);

    const prev = this.sent[local] || [];
    const now = [forward, side, turn, look, held];
    if (now.some((v, i) => v !== prev[i])) {
      if (now.some((v, i) => i < 4 && v !== prev[i])) eng.padAxes(local, forward, side, turn, look);
      if (held !== prev[4]) eng.padButtons(local, held);
      this.sent[local] = now;
    }
    if (anyDown || forward || side || turn) this.hooks.onActivity?.(local);

    // presses: on the edge only
    const was = this.last.get(local) || {};
    const edges = {};
    for (const id of Object.keys(PRESS)) {
      edges[id] = action(id);
      if (edges[id] && !was[id]) eng.padPress(local, PRESS[id]);
    }
    for (const id of Object.keys(PAIRS)) {
      edges[id] = action(id);
      if (edges[id] && !was[id]) {
        const st = eng.playerStatus?.(local);
        const w = st ? pairWeapon(PAIRS[id], st[3], st[15]) : PAIRS[id][0];
        if (w >= 0) eng.padPress(local, PRESS_WEAPON, w);
      }
    }
    edges.autorun = action('autorun');
    if (edges.autorun && !was.autorun) {
      // splitscreen: only this player's own; single player: the saved setting
      if (this.owners.length > 1) {
        this.autorun[local] = !(this.autorun[local] ?? s.padAutorun);
        eng.hudMessage?.(`P${local + 1}: Always run ${this.autorun[local] ? 'ON' : 'OFF'}`, false);
      } else this.hooks.onAutorun?.(local);
    }
    edges.scoreboard = action('scoreboard');
    if (edges.scoreboard && !was.scoreboard) this.hooks.onScoreboard?.(local);
    edges.start = start;
    this.last.set(local, edges);
    if (start && !was.start) this.hooks.onPause?.(local);
  }
}

function axis(v, dz) {
  const m = Math.abs(v);
  return m <= dz ? 0 : Math.sign(v) * Math.min(1, (m - dz) / (1 - dz));
}

function radial(x, y, dz) {
  const m = Math.hypot(x, y);
  if (m <= dz) return [0, 0];
  const k = Math.min(1, (m - dz) / (1 - dz)) / m;
  return [x * k, y * k];
}
