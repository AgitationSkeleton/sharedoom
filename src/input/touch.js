// In-game touch controls, matching id Software's Doom Classic for iOS
// (DOOM-IOS2: common/ios/doomengine/hud.c, iphone_loop.c, iphone_async.cpp).
//
// Same layout (a 480x320 virtual screen: positions scale per axis, sizes by
// the smaller ratio), same three schemes, same stick maths (centre on touch,
// edge clamping, dead band, ramped turning), same touch ownership rules, fire
// that works under a held finger, tap-to-use in the upper middle, auto-use,
// the weapon picker on the status bar's middle, automap drag and pinch, and
// the death / intermission taps. The drawings are our own simple shapes: the
// iOS button pictures are not part of the GPL code.
//
// Scheme 3, "Modern", is ours and not in iOS: for players used to today's
// mobile shooters. A move stick that appears where the left thumb lands (and
// follows it past its edge), swipe-to-look on the right half (the finger's
// motion turns the view directly: no stick, no ramp), a fire button that looks
// as it is dragged, and a use button (Doom has no jumping). See modern().
//
// Splitscreen touch (startSplit): every touch player gets a whole set of these
// controls in their own view's rectangle, driving only their own player (each
// a TouchControls "seat" fed by this one's pointers: a finger belongs to the
// seat where it went down). "Facing" turns player 2's controls 180 degrees with
// their view (engine sd_split.c), for two players across a phone lying flat.

const VW = 480, VH = 320;
const BOTTOM = VH - 44;                 // above the status bar
const TURBO = 0x32;                     // iOS TURBOTHRESHOLD
const DEADBAND = 0.05;                  // stickDeadBand
const TILT_DEADBAND = 0.08;             // tiltDeadBand
const TURN_DEADBAND = 0.02;             // the turn stick's own (iOS: none)
const RAMP_SCALE = 0.01 * Math.pow(1.047, 100) / (Math.pow(1.047, 100) - 1);   // ramp top as iOS's
const TILT_AVERAGES = 3;                // tiltAverages
const MODERN_DEADBAND = 0.08;           // the floating stick's, of its radius
const GS_LEVEL = 0, GS_FINALE = 2;
const PST_DEAD = 1;

const WEAPONS = [
  // [name, sprite, ammo index, minimum ammo]
  ['fist', 'PUNGA0', -1, 0], ['pistol', 'PISGA0', 0, 1], ['shotgun', 'SHTGA0', 1, 1],
  ['chaingun', 'CHGGA0', 0, 1], ['rockets', 'MISGA0', 3, 1], ['plasma', 'PLSGA0', 2, 1],
  ['BFG', 'BFGGA0', 2, 40], ['chainsaw', 'SAWGA0', -1, 0], ['dblshotgun', 'SHT2A0', 1, 2],
];

/** Control positions for a scheme, as iOS HudSetForScheme: centre x, y and size. */
export function schemeLayout(scheme, wide) {
  const S = wide ? 64 : 128, H = S / 2;
  const L = {
    weaponSelect: [240, 280, 40],
  };
  if (scheme === 1) {          // dual stick
    Object.assign(L, {
      forwardStick: [H, BOTTOM - H, S], sideStick: [H, BOTTOM - H, S],
      turnStick: [VW - H, BOTTOM - H, S], fire: [VW - 40, 40, 80],
      menu: [48 + 24, 24, 48], map: [24, 24, 48],
    });
  } else if (scheme === 3) {   // Modern (ours, not in iOS): floating move stick, swipe look
    Object.assign(L, {
      moveStick: [88, BOTTOM - 80, S],   // where the floating stick rests when no thumb is down
      fire: [VW - 72, BOTTOM - 84, 88], use: [VW - 160, BOTTOM - 36, 48],
      menu: [48 + 24, 24, 48], map: [24, 24, 48],
    });
  } else if (scheme === 2) {   // rotor
    Object.assign(L, {
      forwardStick: [H, BOTTOM - H, S], sideStick: [H, BOTTOM - H, S],
      turnRotor: [VW - H, BOTTOM - H, S], fire: [VW - 40, 40, 80],
      menu: [48 + 24, 24, 48], map: [24, 24, 48],
    });
  } else {                     // 0: single stick, turn on its x axis
    Object.assign(L, {
      forwardStick: [H, BOTTOM - H, S], turnStick: [H, BOTTOM - H, S],
      fire: [VW - 40, BOTTOM - H, 80], menu: [VW - 24, 24, 48], map: [24, 24, 48],
    });
  }
  return L;
}

const DEAD = -1;

export class TouchControls {
  /**
   * @param {HTMLElement} host   the game area
   * @param {object} hooks { settings(), engine(), wads(), smallText(s, opt), onMenu(), sound(name) }
   */
  constructor(host, hooks, seat = null) {
    this.host = host;
    this.hooks = hooks;
    this.seat = seat;                // splitscreen: { parent, local, rect(), flip } (see startSplit)
    this.seats = null;               // splitscreen: the seats this layer feeds
    if (seat) {
      // a seat draws on its parent's layer and gets its touches from it
      this.parent = seat.parent;
      this.canvas = this.parent.canvas;
      this.ctx = this.parent.ctx;
    } else {
      this.canvas = document.createElement('canvas');
      this.canvas.className = 'touch-layer';
      host.append(this.canvas);
      this.ctx = this.canvas.getContext('2d');
    }
    this.touches = new Map();        // pointerId -> touch
    this.huds = {};
    this.active = false;             // touch controls in use for this game
    this.running = false;
    this.weaponSelect = false;
    this.tilt = 0;
    this.tiltHistory = [];
    this.automap = { prev: null, pinch: null };
    this.sprites = seat ? this.parent.sprites : new Map();
    this.editing = null;
    this.sink = seat ? seatEngine(() => hooks.engine(), seat.local) : null;
    if (seat) return;

    const opt = { passive: false };
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this.down(e), opt);
    c.addEventListener('pointermove', (e) => this.move(e), opt);
    c.addEventListener('pointerup', (e) => this.up(e), opt);
    c.addEventListener('pointercancel', (e) => this.up(e), opt);
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('devicemotion', (e) => this.motion(e));
    // The layer ignores pointers until touch controls are on, so the first touch
    // is seen here, on the game area.
    host.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch' || this.active || !this.running) return;
      this.sawTouch = true;
      if (this.wanted()) this.setActive(true);
    }, { capture: true });
    this.frame = this.frame.bind(this);
  }

  // ---- lifecycle -----------------------------------------------------------

  /** A game started. Touch controls run if the device or the setting asks. */
  start(seats = null) {
    this.seats = null;
    this.running = true;
    this.weaponSelect = false;
    this.touches.clear();
    this.sprites.clear();
    this.layout(true);
    if (seats) {
      // (only the touch players' sets come on: another player's would auto-use for them)
      this.seats = seats.map((s) => new TouchControls(null, this.hooks, { ...s, parent: this }));
      this.setActive(true);
    } else {
      this.setActive(this.wanted());
    }
    this.loop();
  }

  stop() {
    this.running = false;
    this.setActive(false);
    this.seats = null;
    this.hooks.engine()?.touchSelect?.(0);
    this.clear();
  }

  /**
   * Splitscreen: a whole set of touch controls for each of these local players, each in its own
   * rectangle of this layer. seats: [{ local, rect: () => { x, y, width, height } (CSS pixels in
   * the layer), flip: turned 180 degrees }].
   */
  startSplit(seats) { this.start(seats); }

  /** The engine, or for a seat the engine's calls for its own player (seatEngine). */
  engine() { return this.sink || this.hooks.engine(); }

  wanted() {
    const mode = this.hooks.settings().touchControls;
    if (mode === 'on') return true;
    if (mode === 'off') return false;
    return this.sawTouch || matchMedia('(pointer: coarse)').matches;
  }

  setActive(on) {
    this.active = on;
    if (!this.seat) document.body.classList.toggle('touch-active', on && this.running);
    if (this.seats) {
      for (const seat of this.seats) seat.setActive(on);
      if (!on) this.clear();
      return;
    }
    const eng = this.engine();
    if (eng) {
      eng.touchActive(on);
      eng.touchPress(5, this.hooks.settings().autoUse ? 1 : 0);
      if (!on) eng.touchAxes(0, 0, 0, 0);
    }
    if (!on) this.clear();
  }

  clear() {
    // (a seat draws under its parent's transform: its own rectangle is 0, 0, w, h)
    if (this.seat) this.ctx.clearRect(0, 0, this.w, this.h);
    else this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  // ---- geometry ------------------------------------------------------------

  layout(force) {
    const r = this.seat ? this.seat.rect() : this.canvas.getBoundingClientRect();
    const dpr = this.seat ? this.parent.dpr : Math.min(window.devicePixelRatio || 1, 2);
    const moved = this.seat && (r.x !== this.ox || r.y !== this.oy);
    if (!force && !moved && r.width === this.w && r.height === this.h && this.dpr === dpr && this.layoutKey === this.key()) return;
    this.w = r.width; this.h = r.height; this.dpr = dpr; this.layoutKey = this.key();
    if (this.seat) {
      this.ox = r.x; this.oy = r.y;
    } else {
      this.canvas.width = Math.round(r.width * dpr);
      this.canvas.height = Math.round(r.height * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    const s = this.hooks.settings();
    // iOS uses the small sticks when the display is at least 1024 wide (iPad).
    const base = schemeLayout(s.touchScheme, r.width >= 1024);
    // the optional scoreboard button, beside the map button (off by default)
    if (s.touchScoreboard) base.scores = s.touchScheme === 0 ? [72, 24, 48] : [120, 24, 48];
    const custom = s.touchLayout && s.touchLayout.scheme === s.touchScheme ? s.touchLayout.spots : {};
    this.huds = {};
    for (const [name, [cx, cy, size]] of Object.entries(base)) {
      const [x, y] = custom[name] || [cx, cy];
      this.huds[name] = this.spot(name, x, y, size);
    }
  }

  key() {
    const s = this.hooks.settings();
    return `${s.touchScheme}|${s.touchScoreboard ? 1 : 0}|${JSON.stringify(s.touchLayout)}`;
  }

  /** iOS SetHudSpot: x, y scale per axis; the size by the smaller ratio. */
  spot(name, vx, vy, size) {
    const xr = this.w / VW, yr = this.h / VH, m = Math.min(xr, yr);
    const dw = size * m;
    const old = this.huds[name];
    return {
      name, vx, vy, size,
      x: vx * xr - dw / 2, y: vy * yr - dw / 2, w: dw, h: dw,
      touch: old?.touch || null, downX: 0, downY: 0, scale: 1, drawState: old?.drawState || 0,
      touchState: null, atLimit: false,
      originX: old?.originX ?? 0, originY: old?.originY ?? 0,
    };
  }

  vx(x) { return (x * this.w) / VW; }
  vy(y) { return (y * this.h) / VH; }
  vm() { return Math.min(this.w / VW, this.h / VH); }

  // ---- pointer tracking (iOS gameTouches) ----------------------------------

  point(e) {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  down(e) {
    if (e.pointerType === 'mouse') return;        // the mouse plays the normal way
    e.preventDefault();
    if (!this.sawTouch) { this.sawTouch = true; if (this.running && !this.active && this.wanted()) this.setActive(true); }
    try { this.canvas.setPointerCapture?.(e.pointerId); } catch { /* (a pointer already gone) */ }
    const [x, y] = this.point(e);
    if (this.seats && !this.editing) {
      // splitscreen: the finger is the seat's where it went down, until it lifts
      const seat = this.seatAt(x, y);
      if (seat) seat.touchDown(e.pointerId, ...seat.toSeat(x, y));
      return;
    }
    this.touchDown(e.pointerId, x, y);
    if (this.editing) this.editDown(x, y);
  }

  touchDown(id, x, y) {
    this.touches.set(id, { id, x, y, down: true, stateCount: 0, owner: null, startX: x, startY: y });
  }

  move(e) {
    if (this.seats && !this.editing) {
      for (const seat of this.seats) {
        const t = seat.touches.get(e.pointerId);
        if (t) { e.preventDefault(); [t.x, t.y] = seat.toSeat(...this.point(e)); }
      }
      return;
    }
    const t = this.touches.get(e.pointerId);
    if (!t) return;
    e.preventDefault();
    [t.x, t.y] = this.point(e);
    if (this.editing) this.editMove(t);
  }

  up(e) {
    if (this.seats && !this.editing) {
      for (const seat of this.seats) {
        const t = seat.touches.get(e.pointerId);
        if (t) { e.preventDefault(); t.down = false; }
      }
      return;
    }
    const t = this.touches.get(e.pointerId);
    if (!t) return;
    e.preventDefault();
    t.down = false;
    if (this.editing) this.editUp();
  }

  /** The seat whose rectangle holds a layer point (one outside every view: the nearest). */
  seatAt(x, y) {
    let best = null, bestD = Infinity;
    for (const seat of this.seats) {
      seat.layout(false);
      const dx = Math.max(seat.ox - x, 0, x - (seat.ox + seat.w)), dy = Math.max(seat.oy - y, 0, y - (seat.oy + seat.h));
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = seat; }
    }
    return best;
  }

  /** A layer point in this seat's own coordinates (turned with a Facing seat). */
  toSeat(x, y) {
    const lx = x - this.ox, ly = y - this.oy;
    return this.seat.flip ? [this.w - lx, this.h - ly] : [lx, ly];
  }

  /** Free (unclaimed) touch in a rectangle (TouchInBounds). */
  touchIn(x, y, w, h) {
    for (const t of this.touches.values()) {
      if (t.owner || !t.down) continue;
      if (t.x >= x && t.x < x + w && t.y >= y && t.y < y + h) return t;
    }
    return null;
  }

  /** Any touch, even one owned by another control (AnyTouchInBounds). */
  anyTouchIn(x, y, w, h) {
    for (const t of this.touches.values()) {
      if (t.down && t.x >= x && t.x < x + w && t.y >= y && t.y < y + h) return t;
    }
    return null;
  }

  /** A free touch that went down this frame inside a virtual rect (TouchPressed). */
  touchPressed(vx, vy, vw, vh) {
    const x = this.vx(vx), y = this.vy(vy), w = this.vx(vw), h = this.vy(vh);
    for (const t of this.touches.values()) {
      if (!t.down || t.owner || t.stateCount !== 1) continue;
      if (t.x >= x && t.x < x + w && t.y >= y && t.y < y + h) return true;
    }
    return false;
  }

  /**
   * iOS UpdateHudTouch: claim a touch in the doubled box, follow it until release. Only a touch
   * that went down in the box (the nearest its centre), and never one that went down on Fire
   * (outside the stick's own box): Fire never claims its touches, so the turn stick, whose doubled
   * box reaches the Fire button, took the fire finger whenever it was free (a thumb lifted for a
   * moment, or thumb and fire finger landing in the same frame): it jumped to the fire button and
   * stopped turning, the real thumb ignored, until fire was let go.
   */
  updateHud(hud) {
    if (!hud) return null;
    if (hud.touch && !hud.touch.down) hud.touch = null;
    if (!hud.touch) {
      const bx = hud.x - hud.w / 2, by = hud.y - hud.h / 2, cx = hud.x + hud.w / 2, cy = hud.y + hud.h / 2;
      const f = this.huds.fire;
      let t = null, best = Infinity;
      for (const c of this.touches.values()) {
        if (c.owner || !c.down || !inside(c.startX, c.startY, bx, by, hud.w * 2, hud.h * 2)) continue;
        if (f && f !== hud && inside(c.startX, c.startY, f.x - f.w / 2, f.y - f.h / 2, f.w * 2, f.h * 2)
          && !inside(c.startX, c.startY, hud.x, hud.y, hud.w, hud.h)) continue;
        const d = Math.hypot(c.startX - cx, c.startY - cy);
        if (d < best) { best = d; t = c; }
      }
      if (t) {
        hud.touch = t;
        t.owner = hud;
        // Clamp the centre so a touch at the screen edge still has full range.
        const hw = hud.w / 2, hh = hud.h / 2;
        hud.downX = Math.min(Math.max(t.x, hw), this.w - hw);
        hud.downY = Math.min(Math.max(t.y, hh), this.h - hh);
      }
    }
    return hud.touch;
  }

  /** iOS HandleButton: true when a free touch is released inside the button. */
  button(hud) {
    if (!hud) return false;
    for (const t of this.touches.values()) {
      if (t.owner && t.owner !== hud) continue;
      const inside = t.x >= hud.x && t.x < hud.x + hud.w && t.y >= hud.y && t.y < hud.y + hud.h;
      if (t.down && inside) { t.owner = hud; hud.pressed = true; }
      if (!t.down && t.owner === hud) { hud.pressed = false; if (inside) return true; }
    }
    if (![...this.touches.values()].some((t) => t.owner === hud && t.down)) hud.pressed = false;
    return false;
  }

  // ---- stick maths (iphone_async.cpp) ---------------------------------------

  axisHit(hud) {
    if (!hud) return 0;
    hud.atLimit = false;
    const t = hud.touch;
    if (!t) return 0;
    const s = this.hooks.settings();
    const cx = s.centerSticks ? hud.downX : hud.x + hud.w / 2;
    const cy = s.centerSticks ? hud.downY : hud.y + hud.h / 2;
    const w = hud.w * 0.5 * hud.scale, h = hud.h * 0.5 * hud.scale;
    const xAxis = hud !== this.huds.forwardStick;
    let f = xAxis ? (t.x - cx) / w : (t.y - cy) / h;
    // The turn stick: a small dead band of its own (none let a thumb a hair off centre turn the
    // view for good, above all on the single stick, where it rides along with moving forward).
    const turnHud = hud === this.huds.turnStick;
    const single = turnHud && this.huds.forwardStick && hud.touch === this.huds.forwardStick.touch;
    const dead = turnHud ? (single ? DEADBAND : TURN_DEADBAND) : DEADBAND;
    if (f > dead) f -= dead;
    else if (f < -dead) f += dead;
    else return 0;
    f /= 0.95 - dead;
    if (f > 1) { f = 1; hud.atLimit = true; } else if (f < -1) { f = -1; hud.atLimit = true; }
    if (hud === this.huds.turnStick && s.rampTurn) {
      // iOS's curve, 0.01 * 1.047^(100f), starts at 0.01 rather than 0 (15 angle units a tic
      // for the least touch, a slow endless turn); this one runs from 0 to the same top
      const r = (Math.pow(1.047, Math.abs(f) * 100) - 1) * RAMP_SCALE;
      f = f > 0 ? r : -r;
    }
    return f;
  }

  rotor(hud) {
    if (!hud) return 0;
    const t = hud.touch;
    if (!t) { hud.touchState = null; return 0; }
    const a = Math.atan2(t.y - (hud.y + hud.h / 2), t.x - (hud.x + hud.w / 2));
    if (hud.touchState === null) { hud.touchState = a; return 0; }
    let d = a - hud.touchState;
    if (d >= Math.PI) d -= 2 * Math.PI; else if (d <= -Math.PI) d += 2 * Math.PI;
    hud.touchState = a;
    hud.drawState += d;
    return d / (2 * Math.PI);
  }

  // Tilt: the gravity component along the device's long axis, averaged.
  motion(e) {
    const g = e.accelerationIncludingGravity;
    if (!g || g.y === null) return;
    const angle = screen.orientation?.angle ?? window.orientation ?? 0;
    // In landscape, tilting the right side down gives positive tilt ("right").
    let v = angle === 90 ? -g.y : angle === 270 || angle === -90 ? g.y : g.x;
    v /= 9.81;
    this.tiltHistory.push(v);
    if (this.tiltHistory.length > TILT_AVERAGES) this.tiltHistory.shift();
    this.tilt = this.tiltHistory.reduce((a, b) => a + b, 0) / this.tiltHistory.length;
  }

  static deadBand(f, d) {
    if (f < 0) return -TouchControls.deadBand(-f, d);
    if (f > 1) return 1;
    if (f < d) return 0;
    return (f - d) / (1 - d);
  }

  // ---- per-frame update ----------------------------------------------------

  /** Keep one frame loop going (never two: each would count every touch twice). */
  loop() {
    if (this.looping) return;
    this.looping = true;
    requestAnimationFrame(this.frame);
  }

  frame() {
    if (!this.running) { this.looping = false; return; }
    requestAnimationFrame(this.frame);
    const op = this.editing ? '1' : String((this.hooks.settings().touchOpacity ?? 10) / 10);
    if (this.canvas.style.opacity !== op) this.canvas.style.opacity = op;
    if (this.seats && !this.editing) { this.splitFrame(); return; }
    for (const t of this.touches.values()) t.stateCount++;
    try {
      if (this.editing) this.drawEditor();
      else if (this.active) this.update();
    } finally {
      for (const [id, t] of this.touches) if (!t.down) this.touches.delete(id);
    }
  }

  update() { this.updateControls(); }

  /** Splitscreen: every seat's controls, each drawn in its own (maybe turned) rectangle. */
  splitFrame() {
    this.layout(false);
    const g = this.ctx;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.clear();
    for (const seat of this.seats) {
      for (const t of seat.touches.values()) t.stateCount++;
      seat.layout(false);
      g.save();
      g.translate(seat.ox, seat.oy);
      if (seat.seat.flip) { g.translate(seat.w, seat.h); g.rotate(Math.PI); }
      g.beginPath(); g.rect(0, 0, seat.w, seat.h); g.clip();
      try {
        if (this.active) seat.updateControls();
      } finally {
        g.restore();
        for (const [id, t] of seat.touches) if (!t.down) seat.touches.delete(id);
      }
    }
  }

  updateControls() {
    const eng = this.engine();
    if (!eng?.running || document.body.dataset.state !== 'game') {
      // paused or between games: let go of everything (net games keep running)
      if (eng?.running && this.sending) { eng.touchAxes(0, 0, 0, 0); this.sending = false; }
      this.clear();
      return;
    }
    this.sending = true;
    this.layout(false);
    const st = eng.status();
    const gamestate = st[0], automap = st[1], menuactive = st[2], demo = st[3];
    const dead = st[5] === PST_DEAD;
    const s = this.hooks.settings();
    const H = this.huds;
    const g = this.ctx;
    this.clear();

    if (gamestate !== GS_LEVEL) {
      // intermission and text screens: every new tap continues
      if ([...this.touches.values()].some((t) => t.down && t.stateCount === 1)) eng.touchPress(3, 0);
      eng.touchAxes(0, 0, 0, 0);
      if (gamestate === GS_FINALE) { this.drawButton(H.menu, 'menu'); if (this.button(H.menu)) this.hooks.onMenu(); }
      return;
    }
    if (menuactive || demo) { eng.touchAxes(0, 0, 0, 0); return; }

    if (automap) {
      eng.touchAxes(0, 0, 0, 0);
      this.drawButton(H.map, 'map');
      if (this.button(H.map)) { eng.automap(false); return; }
      if (!this.seat) this.automapControls(eng);    // (a splitscreen view's map follows its player)
      return;
    }

    if (dead) {
      eng.touchAxes(0, 0, 0, 0);
      this.weaponSelect = false;          // (a picker left open when you died: shut)
      this.drawButton(H.menu, 'menu');
      if (this.button(H.menu)) { this.hooks.onMenu(); return; }
      // iOS: 96x96 respawn button (net games at y 90, single player at 80). One object from frame
      // to frame: button() knows a press by the hud that owns its touch, so a new object each
      // frame never saw its press end and the tap did nothing.
      const net = st[21];
      const m = this.vm();
      const btn = (this.respawnBtn ??= { name: 'respawn' });
      Object.assign(btn, { x: this.vx(240) - 48 * m, y: this.vy(net ? 90 : 80), w: 96 * m, h: 96 * m });
      this.drawButton(btn, 'respawn');
      if (this.button(btn)) eng.touchPress(1, 0);
      return;
    }

    if (this.weaponSelect) {
      eng.touchAxes(0, 0, 0, 0);
      for (const hud of Object.values(H)) if (hud.touch || hud === H.weaponSelect) this.updateHud(hud);
      const t = H.weaponSelect.touch;
      if (t && t.down && t.stateCount === 1) {
        // re-tapping the spot closes the picker and cycles to the next weapon
        this.weaponSelect = false;
        t.stateCount++;
        eng.touchPress(4, 0);
      } else {
        this.drawWeaponSelect(eng, st);
        return;
      }
    }

    if (H.moveStick) { this.modern(eng, s); return; }

    // gameplay controls
    this.updateHud(H.forwardStick);
    this.updateHud(H.sideStick);
    this.updateHud(H.turnStick);
    this.updateHud(H.turnRotor);
    this.updateHud(H.weaponSelect);
    const ws = H.weaponSelect.touch;
    if (ws && ws.down && ws.stateCount === 1) this.weaponSelect = true;

    // one touch drives both elements of a combined stick
    for (const other of [H.sideStick, H.turnStick]) {
      if (other && H.forwardStick && other.vx === H.forwardStick.vx && other.vy === H.forwardStick.vy) {
        other.touch = H.forwardStick.touch;
        other.downX = H.forwardStick.downX;
        other.downY = H.forwardStick.downY;
      }
    }

    // fire never claims a touch
    const f = H.fire;
    const fire = !!this.anyTouchIn(f.x - f.w / 2, f.y - f.h / 2, f.w * 2, f.h * 2);
    f.active = fire;

    if (H.forwardStick) H.forwardStick.scale = s.touchMoveSize / 128;
    if (H.sideStick) H.sideStick.scale = s.touchMoveSize / 128;
    if (H.turnStick) H.turnStick.scale = s.touchTurnSize / 128;
    let forward = -TURBO * this.axisHit(H.forwardStick);
    let side = TURBO * this.axisHit(H.sideStick);
    let turn = -1500 * this.axisHit(H.turnStick);
    const rot = this.rotor(H.turnRotor);
    if (rot) eng.touchAddTurn(Math.round(-50000 * rot));     // rotorTurn
    // (tilt: not in splitscreen, where two players share the one phone)
    const tiltMove = s.tiltMove && !this.seat ? 100 + s.tiltMove * 20 : 0;
    const tiltTurn = s.tiltTurn && !this.seat ? 1500 + s.tiltTurn * 200 : 0;
    side += tiltMove * TouchControls.deadBand(this.tilt, TILT_DEADBAND);
    turn -= tiltTurn * TouchControls.deadBand(this.tilt, TILT_DEADBAND);
    forward = Math.max(-TURBO, Math.min(TURBO, Math.round(forward)));
    side = Math.max(-TURBO, Math.min(TURBO, Math.round(side)));
    eng.touchAxes(forward, side, Math.round(turn), fire ? 1 : 0);

    // tap in the upper centre to use
    if (this.touchPressed(140, 0, 240, 200)) eng.touchPress(1, 0);

    if (s.drawControls) {
      this.drawStick(H.forwardStick, H.turnStick && H.turnStick.vx === H.forwardStick.vx ? 'single' : 'move');
      if (H.turnStick && H.turnStick.vx !== H.forwardStick.vx) this.drawStick(H.turnStick, 'turn');
      if (H.turnRotor) this.drawRotor(H.turnRotor);
    }
    this.drawButton(f, 'fire', fire);
    this.drawButton(H.menu, 'menu');
    this.drawButton(H.map, 'map');
    this.drawButton(H.scores, 'scores');
    if (this.button(H.menu)) this.hooks.onMenu();
    if (this.button(H.map)) eng.automap(true);
    if (this.button(H.scores)) this.hooks.onScoreboard?.(this.seat?.local ?? 0);
  }

  // ---- the Modern layout (scheme 3: ours, not in iOS) ------------------------

  /**
   * A button held by a touch that went down on it, until that touch lifts. The touch stays the
   * button's even if it slides off (so fire keeps firing while the finger looks around).
   * Returns the touch, or null; hud.fresh is true in the frame it went down.
   */
  holdButton(hud) {
    if (!hud) return null;
    hud.fresh = false;
    if (hud.touch && !hud.touch.down) hud.touch = null;
    if (!hud.touch) {
      // (a touch that went down on it this frame: not just the first free one there, which could
      // be an older one that was never claimed, and the new press was lost behind it)
      for (const t of this.touches.values()) {
        if (t.owner || !t.down || t.stateCount !== 1 || !inside(t.x, t.y, hud.x, hud.y, hud.w, hud.h)) continue;
        hud.touch = t; t.owner = hud; hud.fresh = true;
        t.lx = t.x; t.ly = t.y;
        break;
      }
    }
    hud.pressed = !!hud.touch;
    return hud.touch;
  }

  /** A free touch that went down in one half of the screen (left: the move stick; right: look). */
  touchFrom(left) {
    for (const t of this.touches.values()) {
      if (t.owner || !t.down) continue;
      if ((t.startX < this.w / 2) === left) return t;
    }
    return null;
  }

  /** Swipe look: how far a touch moved since last frame, as turn and look, sensitivity-scaled. */
  swipe(t, s) {
    const dx = t.x - (t.lx ?? t.x), dy = t.y - (t.ly ?? t.y);
    t.lx = t.x; t.ly = t.y;
    const k = (s.touchLook ?? 5) / 5;
    // a swipe across the whole width turns a full circle at speed 5; one down the whole height
    // looks through most of the pitch range (lookdir -880..720)
    this.turnCarry = (this.turnCarry || 0) - (dx * 65536 * k) / this.w;
    this.lookCarry = (this.lookCarry || 0) + ((s.invertY ? dy : -dy) * 1200 * k) / this.h;
  }

  modern(eng, s) {
    const H = this.huds;
    this.updateHud(H.weaponSelect);
    const ws = H.weaponSelect.touch;
    if (ws && ws.down && ws.stateCount === 1) this.weaponSelect = true;

    // buttons first: a touch that lands on one is that button's
    const fireT = this.holdButton(H.fire);
    this.holdButton(H.use);
    if (H.use.fresh) eng.touchPress(1, 0);
    // (menu and map sit in the left half: they claim their touches before the move stick can)
    const menu = this.button(H.menu), map = this.button(H.map), scores = this.button(H.scores);

    // the floating move stick: centred where the left thumb lands, dragged along past its edge
    const mv = H.moveStick;
    if (mv.touch && !mv.touch.down) mv.touch = null;
    if (!mv.touch) {
      const t = this.touchFrom(true);
      if (t) {
        mv.touch = t; t.owner = mv;
        const r = this.moveRadius(s);
        mv.originX = Math.min(Math.max(t.x, r), this.w - r);
        mv.originY = Math.min(Math.max(t.y, r), this.h - r);
      }
    }
    let forward = 0, side = 0;
    mv.atLimit = false;
    if (mv.touch) {
      const r = this.moveRadius(s);
      let dx = mv.touch.x - mv.originX, dy = mv.touch.y - mv.originY;
      const len = Math.hypot(dx, dy);
      if (len > r) {
        // follow the thumb: the centre slides so the thumb stays on the rim
        mv.originX += (dx * (len - r)) / len; mv.originY += (dy * (len - r)) / len;
        dx = (dx * r) / len; dy = (dy * r) / len;
        mv.atLimit = true;
      }
      const f = len / r;
      if (f > MODERN_DEADBAND) {
        const mag = Math.min(1, (f - MODERN_DEADBAND) / (1 - MODERN_DEADBAND));
        // the square of the stick: full deflection on a diagonal runs and strafes at full speed
        // (Doom's own straferunning), as a keyboard does
        const ux = dx / Math.hypot(dx, dy), uy = dy / Math.hypot(dx, dy);
        const sq = mag / Math.max(Math.abs(ux), Math.abs(uy));
        forward = -TURBO * Math.max(-1, Math.min(1, uy * sq));
        side = TURBO * Math.max(-1, Math.min(1, ux * sq));
      }
    }

    // swipe look: one free touch on the right half, and the fire button's own touch
    const lk = (this.lookHud ??= { name: 'look', touch: null });
    if (lk.touch && !lk.touch.down) lk.touch = null;
    if (!lk.touch) {
      const t = this.touchFrom(false);
      if (t) { lk.touch = t; t.owner = lk; t.lx = t.x; t.ly = t.y; }
    }
    if (lk.touch) this.swipe(lk.touch, s);
    if (fireT) this.swipe(fireT, s);
    const turn = Math.trunc(this.turnCarry || 0), look = Math.trunc(this.lookCarry || 0);
    this.turnCarry -= turn; this.lookCarry -= look;
    if (turn) eng.touchAddTurn(turn);
    if (look) {
      if (s.mouseLook) eng.touchAddLook(look);
      else this.lookCarry = 0;
    }

    // tilt, as in the other layouts
    const tiltMove = s.tiltMove && !this.seat ? 100 + s.tiltMove * 20 : 0;
    const tiltTurn = s.tiltTurn && !this.seat ? 1500 + s.tiltTurn * 200 : 0;
    side += tiltMove * TouchControls.deadBand(this.tilt, TILT_DEADBAND);
    const tturn = -tiltTurn * TouchControls.deadBand(this.tilt, TILT_DEADBAND);
    forward = Math.max(-TURBO, Math.min(TURBO, Math.round(forward)));
    side = Math.max(-TURBO, Math.min(TURBO, Math.round(side)));
    eng.touchAxes(forward, side, Math.round(tturn), fireT ? 1 : 0);

    if (s.drawControls) this.drawFloatStick(mv, s);
    this.drawButton(H.fire, 'fire', !!fireT);
    this.drawButton(H.use, 'use');
    this.drawButton(H.menu, 'menu');
    this.drawButton(H.map, 'map');
    this.drawButton(H.scores, 'scores');
    if (menu) this.hooks.onMenu();
    if (map) eng.automap(true);
    if (scores) this.hooks.onScoreboard?.(this.seat?.local ?? 0);
  }

  /** The floating stick's radius in page pixels (Move stick size). */
  moveRadius(s) { return ((s.touchMoveSize ?? 128) / 2) * this.vm(); }

  /** The floating stick: a faint ring where it rests, or a ring and knob under the thumb. */
  drawFloatStick(hud, s) {
    if (!hud) return;
    const g = this.ctx;
    const r = this.moveRadius(s);
    const held = !!hud.touch?.down && !this.editing;
    const cx = held ? hud.originX : hud.x + hud.w / 2, cy = held ? hud.originY : hud.y + hud.h / 2;
    const col = this.tint(hud);
    g.save();
    if (!held) g.globalAlpha = 0.6;
    g.strokeStyle = col; g.fillStyle = col; g.lineWidth = Math.max(2, r * 0.06);
    g.beginPath(); g.arc(cx, cy, r * 0.96, 0, Math.PI * 2); g.stroke();
    // four small ticks on the rim
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * r * 0.74, cy + Math.sin(a) * r * 0.74);
      g.lineTo(cx + Math.cos(a) * r * 0.86, cy + Math.sin(a) * r * 0.86);
      g.stroke();
    }
    let kx = cx, ky = cy;
    if (held) {
      const dx = hud.touch.x - cx, dy = hud.touch.y - cy, len = Math.hypot(dx, dy);
      const k = len > r ? r / len : 1;
      kx = cx + dx * k; ky = cy + dy * k;
    }
    g.globalAlpha *= held ? 0.8 : 0.5;
    g.beginPath(); g.arc(kx, ky, r * 0.36, 0, Math.PI * 2); g.fill();
    g.restore();
  }

  automapControls(eng) {
    const free = [...this.touches.values()].filter((t) => t.down && (!t.owner || t.owner === DEAD));
    free.forEach((t) => { t.owner = DEAD; });
    const am = this.automap;
    if (free.length !== 1) am.prev = null;
    if (free.length !== 2) am.pinch = null;
    if (free.length === 1) {
      const t = free[0];
      if (am.prev) eng.automapTouch((t.x - am.prev[0]) / this.w, (t.y - am.prev[1]) / this.h, 1);
      am.prev = [t.x, t.y];
    } else if (free.length === 2) {
      const d = Math.hypot(free[1].x - free[0].x, free[1].y - free[0].y);
      if (am.pinch) eng.automapTouch(0, 0, d / am.pinch);
      am.pinch = d;
    }
  }

  // ---- weapon picker (DrawWeaponSelect) -----------------------------------

  sprite(name) {
    if (!this.sprites.has(name)) this.sprites.set(name, this.hooks.wads()?.patch(name) || null);
    return this.sprites.get(name);
  }

  drawWeaponSelect(eng, st) {
    const g = this.ctx;
    const scale = 0.75 * this.vm();         // iOS weaponSelectDrawScale on a phone
    for (let i = 0; i < 9; i++) {
      const [name, spr, ammoIdx, minAmmo] = WEAPONS[i];
      const owned = !!st[7 + i];
      const ammo = ammoIdx < 0 ? -1 : st[16 + ammoIdx];
      const empty = owned && ammoIdx >= 0 && ammo < minAmmo;
      const bx = i % 3, by = (i / 3) | 0;
      const x = this.vx(bx * 160 + 20), y = this.vy(by * 88), w = this.vx(120), h = this.vy(80);
      const pressed = owned && this.anyTouchIn(x, y, w, h);
      g.fillStyle = !owned ? 'rgba(50,50,50,.78)' : pressed ? 'rgba(128,128,128,.78)' : empty ? 'rgba(255,0,0,.55)' : 'rgba(255,255,255,.35)';
      roundRect(g, x, y, w, h, 8 * this.vm());
      g.fill();
      const label = this.hooks.smallText(name.toUpperCase());
      if (label) {
        const lh = 8 * this.vm() * 1.2, lw = (label.width / label.height) * lh;
        g.imageSmoothingEnabled = false;
        g.globalAlpha = owned && !empty ? 1 : 0.5;
        g.drawImage(label, x + (w - lw) / 2, y + 6 * this.vm(), lw, lh);
        g.globalAlpha = 1;
      }
      const img = this.sprite(spr);
      if (img) {
        const c = img.canvas || (img.canvas = canvasOf(img));
        const sw = img.width * scale, sh = img.height * scale;
        // iOS: full colour if owned, black if not
        g.filter = owned ? 'none' : 'brightness(0)';
        g.globalAlpha = owned ? 1 : 0.7;
        g.imageSmoothingEnabled = false;
        g.drawImage(c, x + (w - sw) / 2, y + h - sh - 2, sw, sh);
        g.globalAlpha = 1;
        g.filter = 'none';
      }
      // released on an owned weapon: select it
      for (const t of this.touches.values()) {
        if (!t.down && owned && t.x >= x && t.x < x + w && t.y >= y && t.y < y + h && t.owner !== this.huds.weaponSelect) {
          this.weaponSelect = false;
          eng.touchPress(2, i);
        }
      }
    }
  }

  // ---- drawing -------------------------------------------------------------

  tint(hud, active) {
    if (hud.atLimit) return 'rgba(128,255,128,.75)';     // green at full deflection
    if (hud.touch || active) return 'rgba(255,128,128,.75)';  // red while held
    return 'rgba(255,255,255,.45)';
  }

  drawStick(hud, kind) {
    if (!hud) return;
    const s = this.hooks.settings();
    const g = this.ctx;
    const w = hud.w * hud.scale;
    let cx = hud.x + hud.w / 2, cy = hud.y + hud.h / 2;
    if (s.centerSticks && hud.touch) { cx = hud.touch.x; cy = hud.touch.y; }   // iOS draws it under the finger
    const r = w / 2;
    const col = this.tint(hud);
    g.strokeStyle = col; g.fillStyle = col; g.lineWidth = Math.max(2, r * 0.06);
    g.beginPath(); g.arc(cx, cy, r * 0.96, 0, Math.PI * 2); g.stroke();
    const arrow = (ang) => {
      const ax = cx + Math.cos(ang) * r * 0.72, ay = cy + Math.sin(ang) * r * 0.72, a = r * 0.16;
      g.beginPath();
      g.moveTo(ax + Math.cos(ang) * a, ay + Math.sin(ang) * a);
      g.lineTo(ax + Math.cos(ang + 2.3) * a, ay + Math.sin(ang + 2.3) * a);
      g.lineTo(ax + Math.cos(ang - 2.3) * a, ay + Math.sin(ang - 2.3) * a);
      g.closePath(); g.fill();
    };
    if (kind !== 'turn') { arrow(-Math.PI / 2); arrow(Math.PI / 2); }
    if (kind !== 'move' || this.huds.sideStick) { arrow(0); arrow(Math.PI); }
    if (kind === 'turn' || kind === 'single') {
      // curved hints for turning
      g.beginPath(); g.arc(cx, cy, r * 0.45, Math.PI * 0.8, Math.PI * 1.2); g.stroke();
      g.beginPath(); g.arc(cx, cy, r * 0.45, -Math.PI * 0.2, Math.PI * 0.2); g.stroke();
    }
  }

  drawRotor(hud) {
    const g = this.ctx;
    const cx = hud.x + hud.w / 2, cy = hud.y + hud.h / 2, r = hud.w / 2;
    const col = this.tint(hud);
    g.strokeStyle = col; g.fillStyle = col; g.lineWidth = Math.max(2, r * 0.06);
    g.beginPath(); g.arc(cx, cy, r * 0.96, 0, Math.PI * 2); g.stroke();
    for (let i = 0; i < 8; i++) {
      const a = hud.drawState + (i * Math.PI) / 4;
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * r * 0.62, cy + Math.sin(a) * r * 0.62);
      g.lineTo(cx + Math.cos(a) * r * 0.86, cy + Math.sin(a) * r * 0.86);
      g.stroke();
    }
    g.beginPath(); g.arc(cx + Math.cos(hud.drawState) * r * 0.74, cy + Math.sin(hud.drawState) * r * 0.74, r * 0.1, 0, Math.PI * 2); g.fill();
  }

  drawButton(hud, icon, active) {
    if (!hud) return;
    const g = this.ctx;
    const { x, y, w, h } = hud;
    const cx = x + w / 2, cy = y + h / 2, r = Math.min(w, h) / 2;
    const col = active || hud.pressed ? 'rgba(255,128,128,.8)' : 'rgba(255,255,255,.45)';
    g.strokeStyle = col; g.fillStyle = col; g.lineWidth = Math.max(2, r * 0.08);
    if (icon === 'fire') {
      g.beginPath(); g.arc(cx, cy, r * 0.9, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.arc(cx, cy, r * 0.42, 0, Math.PI * 2); g.stroke();
      g.beginPath();
      g.moveTo(cx - r * 0.7, cy); g.lineTo(cx - r * 0.2, cy); g.moveTo(cx + r * 0.2, cy); g.lineTo(cx + r * 0.7, cy);
      g.moveTo(cx, cy - r * 0.7); g.lineTo(cx, cy - r * 0.2); g.moveTo(cx, cy + r * 0.2); g.lineTo(cx, cy + r * 0.7);
      g.stroke();
      return;
    }
    roundRect(g, x + w * 0.08, y + h * 0.08, w * 0.84, h * 0.84, r * 0.25);
    g.fillStyle = 'rgba(0,0,0,.35)'; g.fill(); g.stroke();
    g.fillStyle = col;
    if (icon === 'menu') {
      for (let i = -1; i <= 1; i++) g.fillRect(cx - r * 0.42, cy + i * r * 0.3 - r * 0.06, r * 0.84, r * 0.12);
    } else if (icon === 'scores') {
      // a table: three rows, a number column
      for (let i = 0; i < 3; i++) {
        const ry = cy + (i - 1) * r * 0.36;
        g.beginPath(); g.moveTo(cx - r * 0.5, ry); g.lineTo(cx + r * 0.15, ry); g.stroke();
        g.beginPath(); g.arc(cx + r * 0.42, ry, r * 0.07, 0, Math.PI * 2); g.fill();
      }
    } else if (icon === 'map') {
      g.beginPath();
      g.moveTo(cx - r * 0.45, cy - r * 0.35); g.lineTo(cx - r * 0.15, cy - r * 0.45); g.lineTo(cx + r * 0.15, cy - r * 0.35);
      g.lineTo(cx + r * 0.45, cy - r * 0.45); g.lineTo(cx + r * 0.45, cy + r * 0.35); g.lineTo(cx + r * 0.15, cy + r * 0.45);
      g.lineTo(cx - r * 0.15, cy + r * 0.35); g.lineTo(cx - r * 0.45, cy + r * 0.45); g.closePath(); g.stroke();
    } else if (icon === 'use') {
      // an open door: the frame, and the door swung out on its hinge
      g.strokeRect(cx - r * 0.3, cy - r * 0.45, r * 0.6, r * 0.9);
      g.beginPath();
      g.moveTo(cx - r * 0.3, cy - r * 0.45); g.lineTo(cx + r * 0.08, cy - r * 0.32);
      g.lineTo(cx + r * 0.08, cy + r * 0.58); g.lineTo(cx - r * 0.3, cy + r * 0.45); g.closePath(); g.fill();
    } else if (icon === 'respawn') {
      g.beginPath(); g.arc(cx, cy, r * 0.5, Math.PI * 0.25, Math.PI * 1.85); g.stroke();
      const a = Math.PI * 0.25, ax = cx + Math.cos(a) * r * 0.5, ay = cy + Math.sin(a) * r * 0.5;
      g.beginPath(); g.moveTo(ax + r * 0.18, ay); g.lineTo(ax - r * 0.05, ay - r * 0.2); g.lineTo(ax - r * 0.08, ay + r * 0.12); g.closePath(); g.fill();
    }
  }

  // ---- layout editor (iOS HudEditFrame) -------------------------------------

  /** Open the drag-to-place editor over everything; calls done() when closed. */
  edit(done) {
    this.editing = { done, drag: null, wasRunning: this.running, wasActive: this.active };
    this.running = true;
    this.layout(true);
    document.body.classList.add('touch-editing');
    this.loop();
  }

  editButtons() {
    const m = this.vm();
    return {
      done: { x: this.vx(240) - 70 * m, y: this.vy(160) - 22 * m, w: 64 * m, h: 44 * m },
      reset: { x: this.vx(240) + 6 * m, y: this.vy(160) - 22 * m, w: 64 * m, h: 44 * m },
    };
  }

  editDown(x, y) {
    const b = this.editButtons();
    const hit = (r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
    if (hit(b.done)) return this.closeEditor(true);
    if (hit(b.reset)) { this.hooks.saveLayout(null); this.layout(true); this.hooks.sound('back'); return; }
    for (const hud of Object.values(this.huds)) {
      if (hud.name === 'weaponSelect') continue;
      if (x >= hud.x && x < hud.x + hud.w && y >= hud.y && y < hud.y + hud.h) {
        this.editing.drag = { hud, dx: hud.x - x, dy: hud.y - y };
        this.hooks.sound('select');
        return;
      }
    }
  }

  editMove(t) {
    const d = this.editing?.drag;
    if (!d) return;
    const hud = d.hud;
    hud.x = Math.min(Math.max(0, t.x + d.dx), this.w - hud.w);
    hud.y = Math.min(Math.max(0, t.y + d.dy), this.h - hud.h);
    // magnet: the paired stick follows when dropped on the same spot
    const partner = this.hooks.settings().touchScheme === 0 ? this.huds.turnStick : this.huds.sideStick;
    if (hud === this.huds.forwardStick && partner) { partner.x = hud.x; partner.y = hud.y; }
  }

  editUp() {
    if (!this.editing?.drag) return;
    this.editing.drag = null;
    this.hooks.sound('adjust');
    const spots = {};
    for (const hud of Object.values(this.huds)) {
      spots[hud.name] = [((hud.x + hud.w / 2) * VW) / this.w, ((hud.y + hud.h / 2) * VH) / this.h];
    }
    this.hooks.saveLayout({ scheme: this.hooks.settings().touchScheme, spots });
    this.layoutKey = this.key();
  }

  closeEditor() {
    const ed = this.editing, done = ed?.done;
    this.editing = null;
    document.body.classList.remove('touch-editing');
    this.clear();
    // Back as they were: a game's controls (opened from its pause menu) keep running in their new
    // places; from the title menus they stop. (They used to stop whenever the game was paused,
    // and stayed hidden after resuming until the next game.)
    if (ed?.wasRunning && document.body.dataset.state !== 'title') {
      this.running = true;
      this.touches.clear();
      this.layout(true);
      this.setActive(ed.wasActive);
      this.loop();
    } else {
      this.running = false;
    }
    this.hooks.sound('back');
    done?.();
  }

  drawEditor() {
    const g = this.ctx;
    this.layout(false);
    this.clear();
    g.fillStyle = 'rgb(32,32,32)';
    g.fillRect(0, 0, this.w, this.h);
    const title = this.hooks.smallText('DRAG THE CONTROLS');
    if (title) {
      const lh = 8 * this.vm() * 1.5, lw = (title.width / title.height) * lh;
      g.imageSmoothingEnabled = false;
      g.drawImage(title, (this.w - lw) / 2, this.vy(14), lw, lh);
    }
    g.fillStyle = 'rgba(255,255,255,.08)';
    g.fillRect(0, this.vy(BOTTOM), this.w, this.h - this.vy(BOTTOM));   // status bar area
    const H = this.huds;
    const single = H.turnStick && H.forwardStick && H.turnStick.x === H.forwardStick.x && H.turnStick.y === H.forwardStick.y;
    this.drawStick(H.forwardStick, single ? 'single' : 'move');
    if (H.turnStick && !single) this.drawStick(H.turnStick, 'turn');
    if (H.turnRotor) this.drawRotor(H.turnRotor);
    this.drawFloatStick(H.moveStick, this.hooks.settings());
    this.drawButton(H.fire, 'fire');
    this.drawButton(H.use, 'use');
    this.drawButton(H.menu, 'menu');
    this.drawButton(H.map, 'map');
    this.drawButton(H.scores, 'scores');
    const b = this.editButtons();
    for (const [k, r] of Object.entries(b)) {
      roundRect(g, r.x, r.y, r.w, r.h, 6); g.fillStyle = 'rgba(0,0,0,.5)'; g.fill();
      g.strokeStyle = 'rgba(255,255,255,.6)'; g.lineWidth = 2; g.stroke();
      const lab = this.hooks.smallText(k === 'done' ? 'DONE' : 'RESET');
      if (lab) {
        const lh = r.h * 0.36, lw = (lab.width / lab.height) * lh;
        g.drawImage(lab, r.x + (r.w - lw) / 2, r.y + (r.h - lh) / 2, lw, lh);
      }
    }
  }
}

/**
 * A splitscreen seat's view of the engine: the touch calls go to its local player's own touch
 * set (sd_touch.c sharedoom_touch_select), the status is its player's, and the map button opens
 * its own view's automap.
 */
function seatEngine(engine, local) {
  const sel = () => { const e = engine(); if (e?.running) e.touchSelect(local); return e; };
  return {
    get running() { return !!engine()?.running; },
    touchActive: (on) => sel()?.touchActive(on),
    touchAxes: (f, s, t, fire) => sel()?.touchAxes(f, s, t, fire),
    touchAddTurn: (t) => sel()?.touchAddTurn(t),
    touchAddLook: (l) => sel()?.touchAddLook(l),
    touchPress: (what, arg) => sel()?.touchPress(what, arg),
    status: () => engine().seatStatus(local),
    automap(on) { const e = engine(); if (e?.running && !!e.seatStatus(local)[1] !== on) e.padPress(local, 4); },
    automapTouch() {},
  };
}

function inside(px, py, x, y, w, h) { return px >= x && px < x + w && py >= y && py < y + h; }

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  if (g.roundRect) g.roundRect(x, y, w, h, r);
  else g.rect(x, y, w, h);
}

function canvasOf(img) {
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const ctx = c.getContext('2d');
  const id = ctx.createImageData(img.width, img.height);
  new Uint32Array(id.data.buffer).set(img.rgba);
  ctx.putImageData(id, 0, 0);
  return c;
}
