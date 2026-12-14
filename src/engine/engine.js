// Engine instances. The WASM module is compiled once; every game start makes
// a fresh instance on a fresh canvas, so the C engine never needs to be
// re-entrant and an old game can never leak into a new one.

import createShareDoom from '../../dist/engine/sharedoom.js';
import { CONFIG_DIR } from './config.js';
import { fileUrl } from '../offline/files.js';
import { gm } from './music.js';
import { installCrt } from './crt.js';

const WASM_URL = fileUrl(new URL('../../dist/engine/sharedoom.wasm', import.meta.url));
let compiled = null;

function compile() {
  if (!compiled) {
    const plain = () => fetch(WASM_URL).then((r) => r.arrayBuffer()).then((b) => WebAssembly.compile(b));
    // (a server or app WebView that sends .wasm without application/wasm
    // fails streaming compilation: compile from bytes instead)
    compiled = WebAssembly.compileStreaming ? WebAssembly.compileStreaming(fetch(WASM_URL)).catch(plain) : plain();
    compiled.catch(() => { compiled = null; });
  }
  return compiled;
}

/**
 * A WAD's name in the engine's file system: the last path part, only letters, digits, '_', '-'
 * and '.', never starting with '.', '-' or '@' (so it can be neither a path nor an engine option
 * or response file), and unique (case-insensitive) among `taken`, which it is added to. Names
 * can come from other players (a room's WADs), so they are never used as they are.
 */
export function fsName(name, taken = new Set()) {
  let base = String(name || '').split(/[\\/]/).pop().replace(/[^A-Za-z0-9_.-]/g, '').replace(/^[.@-]+/, '').slice(-60);
  if (!base) base = 'FILE.WAD';
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base, ext = dot > 0 ? base.slice(dot) : '';
  let out = base;
  for (let i = 2; taken.has(out.toUpperCase()); i++) out = `${stem}-${i}${ext}`;
  taken.add(out.toUpperCase());
  return out;
}

/** Start compiling early (on page load) so the first game starts instantly. */
export const preloadEngine = () => compile();

export class Engine {
  /**
   * @param {object} o
   * @param {HTMLElement} o.host        element the canvas goes into
   * @param {{name:string, bytes:Uint8Array}} o.iwad
   * @param {{name:string, bytes:Uint8Array}[]} [o.files]
   * @param {string[]} [o.args]          extra engine arguments
   * @param {Record<string,string>} [o.config]  files for CONFIG_DIR
   * @param {(code:number, msg:string)=>void} [o.onExit]
   * @param {(line:string)=>void} [o.onLog]
   * @param {{path:string, bytes:Uint8Array}[]} [o.extraFiles]  files to place before start
   * @param {{send:(peer:number, bytes:Uint8Array)=>void, event?:(what:string, detail:string)=>void}} [o.net]
   *        a netgame: the engine's packets (engine/src/net_web.c) and its netgame events
   */
  static async start(o) {
    const module = await compile();
    const canvas = document.createElement('canvas');
    canvas.id = 'canvas';          // Emscripten's SDL port addresses '#canvas'
    canvas.className = 'engine-canvas';
    canvas.tabIndex = -1;
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    // Keep the last frame readable, so the screen wipe can melt it away.
    const getContext = canvas.getContext.bind(canvas);
    canvas.getContext = (type, attrs) => getContext(type, { ...(attrs || {}), preserveDrawingBuffer: true });
    o.host.querySelectorAll('#canvas').forEach((c) => c.remove());
    o.host.append(canvas);

    const eng = new Engine();
    eng.canvas = canvas;
    eng.log = [];
    const log = (t) => {
      eng.log.push(t);
      if (eng.log.length > 400) eng.log.shift();
      o.onLog?.(t);
    };
    eng.mod = await createShareDoom({
      canvas,
      print: log,
      printErr: log,
      instantiateWasm(imports, done) {
        WebAssembly.instantiate(module, imports).then((inst) => done(inst, module));
        return {};
      },
      onNetSend: (peer, bytes) => o.net?.send(peer, bytes),
      onNetEvent: (what, detail) => o.net?.event?.(what, detail),
      // General MIDI music (engine/web/sd_music.c): this engine drives the shared synthesizer
      onMusic: (cmd, data, arg) => {
        if (eng.stopping) return 0;
        if (cmd === 0 && gm.ready) eng.music = true;
        return gm.handle(cmd, data, arg);
      },
      onEngineExit: (code, msg) => {
        eng.running = false;
        if (!eng.stopping) o.onExit?.(code, msg);   // stop() is not an exit
      },
      preRun: [(m) => {
        // Keyboard goes to the canvas only, never to the shell's panels.
        m.ENV.SDL_EMSCRIPTEN_KEYBOARD_ELEMENT = '#canvas';
      }],
    });
    const FS = eng.mod.FS;
    const taken = new Set();
    const iwadName = fsName(o.iwad.name, taken);
    const files = (o.files || []).map((f) => ({ name: fsName(f.name, taken), bytes: f.bytes }));
    FS.writeFile('/' + iwadName, o.iwad.bytes);
    for (const f of files) FS.writeFile('/' + f.name, f.bytes);   // (bundled or library WADs alike)
    FS.mkdirTree(CONFIG_DIR);
    for (const [name, text] of Object.entries(o.config || {})) FS.writeFile(`${CONFIG_DIR}/${name}`, text);
    for (const f of o.extraFiles || []) {             // e.g. a savegame to -loadgame
      FS.mkdirTree(f.path.replace(/\/[^/]*$/, '') || '/');
      FS.writeFile(f.path, f.bytes);
    }

    const args = ['-iwad', '/' + iwadName, '-nogui'];
    if (files.length) args.push('-file', ...files.map((f) => '/' + f.name));
    args.push(...(o.args || []));
    eng.running = true;
    try {
      eng.mod.callMain(args);
    } catch (e) {
      if (e !== 'unwind' && e?.name !== 'ExitStatus') throw e;
    }
    return eng;
  }

  setPaused(p) {
    if (this.running) this.mod._sharedoom_set_paused(p ? 1 : 0);
  }

  // ---- keyboard and mouse (engine side: engine/src/i_input.c) -------------

  /**
   * Post a Doom key (doomkeys.h code). natural is the physical key's own Doom
   * key (cheats and chat read it), ch the typed character or 0.
   */
  key(down, doomKey, ch = 0, natural = 0) { if (this.running) this.mod._sharedoom_key(down ? 1 : 0, doomKey, natural, ch); }
  mouseMove(dx, dy) { if (this.running) this.mod._sharedoom_mouse_move(dx, dy); }
  /** Doom button number: 0 left, 1 right, 2 middle. */
  mouseButton(button, down) { if (this.running) this.mod._sharedoom_mouse_button(button, down ? 1 : 0); }
  mouseWheel(up) { if (this.running) this.mod._sharedoom_mouse_wheel(up ? 1 : 0); }
  mouseRelease() { if (this.running) this.mod._sharedoom_mouse_release(); }

  // ---- live settings (engine side: engine/src/doom/sd_shell.c) ------------

  /** Set an engine config variable by its .cfg name. */
  setVar(name, value) {
    if (!this.running) return false;
    return !!this.mod.ccall('sharedoom_set_var', 'number', ['string', 'string'], [name, String(value)]);
  }
  /** Save the game to a slot (Crispy's file number) on the next tic; false if saving is not possible. */
  save(slot, description = '') {
    return this.running && !!this.mod.ccall('sharedoom_save', 'number', ['number', 'string'], [slot, String(description)]);
  }
  /** Load a save into this game on the next tic: its bytes go to savePath(slot) first. */
  load(slot, bytes) {
    if (!this.running) return false;
    const path = this.savePath(slot);
    const dir = path.slice(0, Math.max(0, path.lastIndexOf('/')));
    if (dir) this.mod.FS.mkdirTree(dir);
    this.mod.FS.writeFile(path, bytes);
    return !!this.mod._sharedoom_load(slot);
  }
  savePath(slot) { return this.running ? this.mod.UTF8ToString(this.mod._sharedoom_save_path(slot)) : null; }
  readFile(path) { try { return this.mod.FS.readFile(path); } catch { return null; } }

  /** Read an integer engine config variable (tests, diagnostics). */
  getVar(name) {
    return this.running ? this.mod.ccall('sharedoom_get_var', 'number', ['string'], [name]) : null;
  }
  /** Apply side effects after setVar: 1 video, 2 sound volumes, 4 view size, 8 lighting, 16 music synth. */
  apply(flags) { if (this.running && flags) this.mod._sharedoom_apply(flags); }
  /** The game view changed size (device pixels). */
  resize(w, h) { if (this.running) this.mod._sharedoom_resize(Math.round(w), Math.round(h)); }
  /** The CRT filter (crt.js crtConfig), or null for off. */
  setCrt(cfg) {
    if (!this.running || !this.mod._sharedoom_set_crt) return;
    if (cfg) installCrt(this.mod);
    this.mod.sdCrtCfg = cfg;
    this.mod._sharedoom_set_crt(cfg ? 1 : 0);
  }
  /** False once the engine found no WebGL to filter with (SDL's software renderer). */
  get crtGL() { return !this.mod?.sdCrtNoGL; }

  // ---- touch controls (engine side: engine/src/doom/sd_touch.c) ----------

  /** Game state for the touch overlay: Int32Array (see sharedoom_status). */
  status() {
    const p = this.mod._sharedoom_status() >> 2;
    return this.mod.HEAP32.subarray(p, p + 32);
  }
  /** Game rules and bot state: Int32Array (see sharedoom_game_status in sd_game.c). */
  gameStatus() {
    const p = this.mod._sharedoom_game_status() >> 2;
    return this.mod.HEAP32.subarray(p, p + 64);
  }
  /** Screensaver state: Int32Array (see sharedoom_saver_status in sd_saver.c), null if not running. */
  saverStatus() {
    if (!this.running || !this.mod._sharedoom_saver_status) return null;
    const p = this.mod._sharedoom_saver_status() >> 2;
    return this.mod.HEAP32.subarray(p, p + 16);
  }
  /** Tests only: 1 kills the watched player, 2 exits the level (screensaver games only). */
  saverTest(what) { if (this.running) this.mod._sharedoom_saver_test?.(what); }
  /** Randomizer state: Int32Array(16) (see sharedoom_rando_status in doom/sd_rando.c). */
  randoStatus() {
    if (!this.running || !this.mod._sharedoom_rando_status) return null;
    const p = this.mod._sharedoom_rando_status() >> 2;
    return Array.from(this.mod.HEAP32.subarray(p, p + 16));
  }
  /** The Randomizer's pool: mobjtype_t numbers. */
  randoPool() {
    const n = this.randoStatus()?.[2] || 0;
    return Array.from({ length: n }, (_, i) => this.mod._sharedoom_rando_pool(i));
  }
  /** Every placed thing: [{ placed, type, x, y, flags, trait }] (tests). */
  randoDump() {
    if (!this.running) return [];
    const m = this.mod, p = m._sharedoom_rando_dump() >> 2, n = m.HEAP32[p], out = [];
    for (let i = 0; i < n; i++) {
      const [placed, type, x, y, flags, trait] = m.HEAP32.subarray(p + 1 + i * 6, p + 7 + i * 6);
      out.push({ placed, type, x, y, flags, trait });
    }
    return out;
  }
  /** Ultra Nightmare state: Int32Array(16) (see sharedoom_un_status in doom/sd_un.c). */
  unStatus() {
    if (!this.running || !this.mod._sharedoom_un_status) return null;
    const p = this.mod._sharedoom_un_status() >> 2;
    return Array.from(this.mod.HEAP32.subarray(p, p + 16));
  }
  ghostsClear() { if (this.running) this.mod._sharedoom_ghosts_clear(); }
  ghostAdd(x, y, label) {
    return this.running ? this.mod.ccall('sharedoom_ghost_add', 'number', ['number', 'number', 'string'], [x | 0, y | 0, String(label || '')]) : 0;
  }
  /** High Scores: the finished level's numbers and whether a cheat was used (sharedoom_record_status in doom/sd_record.c). */
  recordStatus() {
    if (!this.running || !this.mod._sharedoom_record_status) return null;
    const p = this.mod._sharedoom_record_status() >> 2;
    return Array.from(this.mod.HEAP32.subarray(p, p + 16));
  }
  touchActive(on) { if (this.running) this.mod._sharedoom_touch_active(on ? 1 : 0); }
  touchAxes(forward, side, turn, fire) { if (this.running) this.mod._sharedoom_touch_axes(forward, side, turn, fire); }
  touchAddTurn(turn) { if (this.running) this.mod._sharedoom_touch_add_turn(turn); }
  /** One-shot lookdir (the Modern layout's swipe look; needs mouse look). */
  touchAddLook(look) { if (this.running) this.mod._sharedoom_touch_add_look?.(look); }
  /** 1 use, 2 weapon (arg), 3 attack, 4 next weapon, 5 auto-use (arg), 6 jump held (arg) */
  touchPress(what, arg = 0) { if (this.running) this.mod._sharedoom_touch_press(what, arg); }
  automap(on) { if (this.running) this.mod._sharedoom_automap(on ? 1 : 0); }
  /** Splitscreen touch: which local player's touch set the touch calls above change (sd_touch.c). */
  touchSelect(local) { if (this.running) this.mod._sharedoom_touch_select?.(local); }
  /** status() for one local player: its own player and automap (sharedoom_seat_status). */
  seatStatus(local) {
    if (!this.mod._sharedoom_seat_status) return this.status();
    const p = this.mod._sharedoom_seat_status(local) >> 2;
    return this.mod.HEAP32.subarray(p, p + 32);
  }
  automapTouch(dx, dy, zoom) { if (this.running) this.mod._sharedoom_automap_touch(dx, dy, zoom); }

  // ---- local players: splitscreen, gamepads (engine/src/doom/sd_local.c) ---

  /** Which local player (0-3) has the keyboard and mouse; -1 none. */
  localKeyboard(local) { if (this.running) this.mod._sharedoom_local_keyboard(local); }
  localName(local, name) { if (this.running) this.mod.ccall('sharedoom_local_name', null, ['number', 'string'], [local, name]); }
  /** A player slot's name for the obituaries (engine/src/doom/sd_obit.c); every node sends the same. */
  playerName(slot, name) { if (this.running) this.mod.ccall('sharedoom_player_name', null, ['number', 'string'], [slot, name]); }
  /** Two players: side by side instead of top and bottom. */
  splitSide(on) { if (this.running) this.mod._sharedoom_split_side(on ? 1 : 0); }
  /** Two players "Facing": player 2's view turned 180 degrees (on top in top and bottom). */
  splitFacing(on) { if (this.running) this.mod._sharedoom_split_facing?.(on ? 1 : 0); }
  /** A local player's gamepad, per tic: ticcmd move units, angleturn, lookdir. */
  padAxes(local, forward, side, turn, look) { if (this.running) this.mod._sharedoom_pad_axes(local, forward, side, turn, look); }
  /** Held buttons: 1 attack, 2 use, 4 jump. */
  padButtons(local, held) { if (this.running) this.mod._sharedoom_pad_buttons(local, held); }
  /** 1 next weapon, 2 previous weapon, 3 weapon (arg), 4 automap, 5 center view */
  padPress(local, what, arg = 0) { if (this.running) this.mod._sharedoom_pad_press(local, what, arg); }
  /** One local player's state: Int32Array (see sharedoom_player_status). */
  playerStatus(local) {
    const p = this.mod._sharedoom_player_status(local) >> 2;
    return this.mod.HEAP32.subarray(p, p + 16);
  }

  // ---- netgames (engine side: engine/src/net_web.c, doom/sd_net.c) -------

  /** A packet from a room peer (0 = the host) for the engine's net code. */
  netRecv(peer, bytes) {
    if (!this.running || !bytes.length) return;
    const m = this.mod;
    if (bytes.length > (this.netMax ??= m._sharedoom_net_buffer_size())) return;
    m.HEAPU8.set(bytes, m._sharedoom_net_buffer());
    m._sharedoom_net_recv(peer, bytes.length);
  }
  /** Netgame state: Int32Array (see sharedoom_net_status in sd_net.c). */
  netStatus() {
    if (!this.running) return null;
    const p = this.mod._sharedoom_net_status() >> 2;
    return this.mod.HEAP32.subarray(p, p + 32);
  }
  /**
   * Every player's stats for the scoreboard (sharedoom_scoreboard in doom/sd_game.c, read only),
   * or null if the engine is not running.
   */
  scoreboard() {
    if (!this.running || !this.mod._sharedoom_scoreboard) return null;
    const m = this.mod;
    const p = m._sharedoom_scoreboard() >> 2;
    const a = m.HEAP32.subarray(p, p + 128);
    return {
      // team games: 1 team deathmatch, 3 CTF; team scores; the red and blue flags
      teams: a[21] & 1, ctf: !!(a[21] & 2), capturelimit: a[22], mutators: a[23],
      teamScores: Array.from(a.subarray(88, 92)), flags: [a[92], a[93]], carriers: [a[94], a[95]],
      gamestate: a[1], deathmatch: a[2], netgame: a[3], leveltime: a[4], fraglimit: a[5], timelimit: a[6],
      episode: a[7], map: a[8], totalkills: a[9], totalitems: a[10], totalsecret: a[11], consoleplayer: a[12],
      locals: [a[14], a[15], a[16], a[17]].slice(0, Math.max(1, a[13])), commercial: !!a[18], demo: !!a[19],
      title: a[20] ? m.UTF8ToString(a[20]).trim() : '',
      players: [0, 1, 2, 3].map((i) => {
        const s = a.subarray(24 + 16 * i, 40 + 16 * i);
        return { ingame: !!s[0], bot: !!s[1], frags: s[2], deaths: s[3], kills: s[4], items: s[5], secrets: s[6],
          health: s[7], state: s[8], fragsOn: Array.from(s.subarray(9, 13)), alive: !!s[13],
          team: s[14], carrying: s[15], captures: a[96 + i] };
      }),
    };
  }

  /** Team games: Int32Array (see sharedoom_team_status in doom/sd_team.c). */
  teamStatus() {
    if (!this.running || !this.mod._sharedoom_team_status) return null;
    const p = this.mod._sharedoom_team_status() >> 2;
    return this.mod.HEAP32.subarray(p, p + 64);
  }

  /** Online game state: Int32Array (see sharedoom_online_status in doom/sd_online.c). */
  onlineStatus() {
    if (!this.running) return null;
    const p = this.mod._sharedoom_online_status() >> 2;
    return this.mod.HEAP32.subarray(p, p + 16);
  }
  /** The host: who the room wants in a slot (kind 0 empty, 1 human, 2 bot; room peer, local index). */
  onlineWant(slot, kind, peer = 0, local = 0) { if (this.running) this.mod._sharedoom_online_want(slot, kind, peer, local); }
  /** The host: a member left the room. */
  onlineForget(peer) { if (this.running) this.mod._sharedoom_online_forget(peer); }
  /** A member made the host (the host left): the engine takes over the game's clock; false if it cannot. */
  onlinePromote() { return this.running ? !!this.mod._sharedoom_online_promote() : false; }
  /** A member: the room has a new host. */
  onlineNewHost() { if (this.running) this.mod._sharedoom_online_newhost(); }
  /** A message on every local player's HUD; sound: the chat sound. */
  hudMessage(text, sound = false) {
    if (this.running) this.mod.ccall('sharedoom_hud_message', null, ['string', 'number'], [String(text), sound ? 1 : 0]);
  }
  /** The chat input line (the shell owns the keyboard). */
  chatLine(on, text = '') {
    if (this.running) this.mod.ccall('sharedoom_chat_line', null, ['number', 'string'], [on ? 1 : 0, String(text)]);
  }
  /**
   * A Chocolate Doom server's lobby (-sdchoco; sharedoom_choco_wait in doom/d_net.c): the
   * server's WAITING_DATA, or null if the engine is not running.
   */
  chocoWait() {
    if (!this.running || !this.mod._sharedoom_choco_wait) return null;
    const m = this.mod;
    const p = m._sharedoom_choco_wait() >> 2;
    const a = m.HEAP32.subarray(p, p + 24);
    const players = [];
    for (let i = 0; i < a[3] && i < 8; i++) {
      players.push({ name: m.UTF8ToString(m._sharedoom_choco_player(i, 0)), addr: m.UTF8ToString(m._sharedoom_choco_player(i, 1)) });
    }
    return {
      phase: a[1], got: !!a[2], numPlayers: a[3], drones: a[4], ready: a[5], max: a[6], controller: !!a[7],
      me: a[8], waiting: !!a[9], wadOk: !!a[10], dehOk: !!a[11], serverFreedoom: !!a[12], freedoom: !!a[13],
      connected: !!a[14], players,
      sha1: a[2] ? { mine: m.UTF8ToString(m._sharedoom_choco_sha1(0)), theirs: m.UTF8ToString(m._sharedoom_choco_sha1(1)) } : null,
    };
  }
  /** The controller starts the Chocolate server's game. */
  chocoLaunch() { if (this.running) this.mod._sharedoom_choco_launch(); }
  /** Hold (true) or allow our start in a Chocolate lobby (a joiner until its WADs match). */
  chocoHold(on) { if (this.running) this.mod._sharedoom_choco_hold(on ? 1 : 0); }

  /** Leave the netgame at once (the others hear it), before stop(). */
  netQuit() {
    if (!this.running) return;
    try { this.mod._sharedoom_net_quit(); } catch (e) { if (e !== 'unwind') console.warn(e); }
  }

  /** Stop the game and free its canvas. Safe to call more than once. */
  stop() {
    this.stopping = true;
    if (this.music) { this.music = false; gm.stop(); }      // (the synthesizer outlives the engine: its notes do not)
    if (this.running) {
      this.running = false;
      try { this.mod._sharedoom_stop(); } catch (e) { if (e !== 'unwind') console.warn(e); }
    }
    this.canvas?.remove();
    this.canvas = null;
  }

  focus() { this.canvas?.focus({ preventScroll: true }); }
}
