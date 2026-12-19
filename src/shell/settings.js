// User settings: one validated JSON object in localStorage. Every field is
// checked on load, so a damaged or old record can never break the game.
// In a private window saving may fail; settings then last for the visit.

import { bindable } from './keys.js';
import { CRT_PRESETS, CRT_LEVELS, CRT_CURVES, CRT_MASKS, CRT_GLOWS } from '../engine/crt.js';

const STORE = 'sharedoom:settings';

/** Actions a player can bind: [id, label, default 1st, 2nd, 3rd]. */
export const ACTIONS = [
  ['forward', 'Move forward', 'KeyW', 'ArrowUp'],
  ['back', 'Move backward', 'KeyS', 'ArrowDown'],
  ['strafeleft', 'Strafe left', 'KeyA'],
  ['straferight', 'Strafe right', 'KeyD'],
  ['left', 'Turn left', 'ArrowLeft'],
  ['right', 'Turn right', 'ArrowRight'],
  ['fire', 'Fire', 'ControlLeft', 'Mouse0'],
  ['use', 'Use / open', 'KeyE', 'Space', 'Mouse1'],
  ['speed', 'Run', 'ShiftLeft'],
  ['strafe', 'Strafe on', 'AltLeft'],
  ['jump', 'Jump'],
  ['prevweapon', 'Previous weapon', 'KeyQ', 'Mouse3'],
  ['nextweapon', 'Next weapon', 'KeyR', 'Mouse4'],
  ['weapon1', 'Fist', 'Digit1'],
  ['weapon2', 'Pistol', 'Digit2'],
  ['weapon3', 'Shotgun / super shotgun', 'Digit3'],
  ['weapon4', 'Chaingun', 'Digit4'],
  ['weapon5', 'Rocket launcher', 'Digit5'],
  ['weapon6', 'Plasma rifle', 'Digit6'],
  ['weapon7', 'BFG 9000', 'Digit7'],
  ['weapon8', 'Chainsaw', 'Digit8'],
  ['map', 'Automap', 'Tab'],
  ['lookup', 'Look up', 'PageUp'],
  ['lookdown', 'Look down', 'PageDown'],
  ['lookcenter', 'Center view', 'Home'],
  ['sizedown', 'Smaller view / map zoom out', 'Minus', 'NumpadSubtract'],
  ['sizeup', 'Larger view / map zoom in', 'Equal', 'NumpadAdd'],
  ['scoreboard', 'Scoreboard', 'F1'],
  ['quicksave', 'Quick save', 'F6'],
  ['quickload', 'Quick load', 'F9'],
];

export const SLOTS = 3;

/**
 * Gamepad actions (standard mapping buttons, stored as 'PadN'): the layout of the
 * user's PsyDoomX and Doom 64 ports. Sticks move and turn, RT fires, A/X/R3 use,
 * LT use + run, L3 toggles always run, LB/Y and RB/B cycle weapons, the D-pad picks
 * weapon pairs (up super shotgun/shotgun, down rocket launcher/chainsaw, left
 * BFG/plasma rifle, right chaingun/pistol), Back the automap. Start always pauses
 * and is not bindable.
 */
export const PAD_ACTIONS = [
  ['fire', 'Fire', 'Pad7'],
  ['use', 'Use / open', 'Pad0', 'Pad2', 'Pad11'],
  ['userun', 'Use + run (hold)', 'Pad6'],
  ['run', 'Run (hold)'],
  ['autorun', 'Toggle always run', 'Pad10'],
  ['prevweapon', 'Previous weapon', 'Pad4', 'Pad3'],
  ['nextweapon', 'Next weapon', 'Pad5', 'Pad1'],
  ['wpnup', 'Super shotgun / shotgun', 'Pad12'],
  ['wpndown', 'Rocket launcher / chainsaw', 'Pad13'],
  ['wpnleft', 'BFG / plasma rifle', 'Pad14'],
  ['wpnright', 'Chaingun / pistol', 'Pad15'],
  ['map', 'Automap', 'Pad8'],
  ['scoreboard', 'Scoreboard'],
  ['jump', 'Jump'],
  ['lookcenter', 'Center view'],
];
/**
 * Nintendo-style pads (Switch Pro, GameCube-style) report the standard mapping by position:
 * Pad0 is the bottom button (B there), Pad1 right (A), Pad2 left (Y), Pad3 top (X). Their own
 * set follows the labels: A and R3 use, B runs, Y previous weapon, X next weapon; the rest as above.
 */
export const PAD_NINTENDO = {
  use: ['Pad1', 'Pad11', ''],
  run: ['Pad0', '', ''],
  prevweapon: ['Pad4', 'Pad2', ''],
  nextweapon: ['Pad5', 'Pad3', ''],
};
/** Gamepad layouts: each pad uses the binding set of its own kind (settings field PAD_SET[kind]). */
export const PAD_KINDS = ['standard', 'nintendo'];
export const PAD_SET = { standard: 'padBindings', nintendo: 'padBindingsN' };
// Bump when the default pad layout changes: saved pad bindings start again from it.
export const PAD_LAYOUT = 2;
export const PAD_START = 9;
const padCode = (c) => typeof c === 'string' && (c === '' || (/^Pad(\d|1[0-6])$/.test(c) && c !== 'Pad' + PAD_START));

/** Local multiplayer (splitscreen) setup, kept between visits. */
export const LOCAL_DEVICES = ['kbd', 'pad0', 'pad1', 'pad2', 'pad3', 'touch'];
/** A touch screen with no mouse or trackpad (a phone or tablet). */
export const TOUCH_ONLY = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
export const LOCAL_MODES = ['coop', 'dm', 'altdeath', 'tdm', 'ctf'];

// Doom's own options from Crispy Doom (Options > Game): [config variable,
// label, [[value, label]...], default]. Written to the engine as they are.
const OFF_ON = [[0, 'Off'], [1, 'On']];
export const GAME_OPTIONS = [
  ['Display'],
  ['crispy_coloredhud', 'Colored HUD', [[0, 'Off'], [1, 'Status bar'], [2, 'HUD texts'], [3, 'Both']], 0],
  ['crispy_translucency', 'Translucency', [[0, 'Off'], [1, 'Missiles'], [2, 'Items'], [3, 'Both']], 0],
  ['crispy_smoothlight', 'Smooth pixel lighting', OFF_ON, 0],
  ['crispy_brightmaps', 'Brightmaps', [[0, 'None'], [1, 'Walls'], [2, 'Items'], [3, 'Both']], 0],
  ['crispy_coloredblood', 'Blood', [[0, 'Red'], [1, 'Colored'], [2, 'Colored+'], [3, 'Green (GBA)']], 0],
  ['crispy_flipcorpses', 'Mirrored corpses', OFF_ON, 0],
  ['crispy_bobfactor', 'Weapon bob', [[0, 'Full'], [1, '75%'], [2, 'Off']], 0],
  ['crispy_centerweapon', 'Weapon when firing', [[0, 'Bob'], [1, 'Centred'], [2, 'Bob, centred']], 0],
  ['crispy_pitch', 'Weapon recoil pitch', OFF_ON, 0],
  ['crispy_neghealth', 'Negative health', OFF_ON, 0],
  ['Sound'],
  ['crispy_soundfull', 'Full-length sounds', OFF_ON, 0],
  ['crispy_soundfix', 'Sound fixes', OFF_ON, 1],
  ['crispy_soundmono', 'Mono effects', OFF_ON, 0],
  ['Automap'],
  ['crispy_extautomap', 'Extended map colors', OFF_ON, 1],
  ['crispy_smoothmap', 'Smooth map lines', OFF_ON, 0],
  ['crispy_automapstats', 'Level stats', [[0, 'Off'], [1, 'On map'], [2, 'Always']], 0],
  ['crispy_leveltime', 'Level time', [[0, 'Off'], [1, 'On map'], [2, 'Always']], 0],
  ['crispy_playercoords', 'Player coordinates', [[0, 'Off'], [1, 'On map']], 0],
  ['crispy_secretmessage', 'Secret found message', [[0, 'Off'], [1, 'On'], [2, 'Count']], 0],
  ['Gameplay'],
  ['crispy_freeaim', 'Vertical aiming', [[0, 'Autoaim'], [1, 'Direct'], [2, 'Both']], 0],
  ['crispy_overunder', 'Actors are Infinitely Tall', [[0, 'On'], [1, 'Off']], 0],   // (shown inverted: On = vanilla, the engine's 0)
  ['Vanilla fixes'],
  ['sharedoom_fix_ouchface', 'Ouch face fix', OFF_ON, 1],
  ['sharedoom_fix_medikit', 'Medikit you really need', OFF_ON, 1],
];

export const THEMES = ['auto', 'doom', 'freedoom', 'freedm'];
export const TITLE_IWADS = ['doom1', 'freedoom1', 'freedoom2', 'freedm'];
export const ASPECTS = ['fill', '16:9', '16:10', '21:9', '4:3'];
/** Options > Sound > Music synth (src/engine/music.js). */
export const MUSIC_SYNTHS = [['opl3', 'OPL3'], ['opl2', 'OPL2'], ['dmxopl', 'OPL3 (DMXOPL)'], ['gm', 'General MIDI']];

export const DEFAULTS = Object.freeze({
  version: 3,
  name: 'Player',
  theme: 'auto',
  titleIwad: 'doom1',
  aspect: 'fill',            // fill = match the window; 4:3 = original
  hires: true,
  uncapped: true,
  videoQuality: 'auto',      // auto = light on a software renderer (src/engine/gpu.js), high, low
  crtPreset: 'off',          // CRT filter (src/engine/crt.js): off, scan, crt, glow; then its details
  crtScan: 'med', crtCurve: 'light', crtMask: 'aperture', crtGlow: 'low',
  doom1Overlay: true,       // Doom 1 look (sprites, sounds, UI, text) over Freedoom
  music: 'doom',             // doom = Doom's music where Freedoom has the same track
  sfxVolume: 8,              // 0..15 like Doom
  musicVolume: 8,
  musicSynth: 'opl3',        // OPL3 emulation (Doom's FM synth), OPL2, OPL3 with DMXOPL3, General MIDI
  uiSounds: true,
  xboxLevels: true,          // E1M10 Sewers and MAP33 Betray (src/wad/xbox.js): in games, and in the rooms this player hosts
  warnCustomWads: true,      // online: the box before joining a room with non-curated WADs
  mouseSensitivity: 5,       // 0..20 (engine mouse_sensitivity)
  mouseLook: false,          // vertical mouse look (Crispy freelook)
  invertY: false,
  autorun: false,           // Shift runs; with always-run on, Shift walks
  crosshair: false,
  damageFlash: 10,           // the red screen when hurt: 0 none .. 10 full (Zandronum's Bloodied screen brightness)
  screenSize: 10,            // Doom's screenblocks: 3..9 smaller view, 10 status bar, 11 full screen
  game: {},                  // GAME_OPTIONS values by variable
  // Touch controls, as in Doom Classic for iOS (defaults are its cvars)
  touchControls: 'auto',     // auto = on touch screens
  touchScheme: 1,            // 0 single thumbpad, 1 dual thumbpad, 2 direction wheel, 3 modern (ours)
  touchMoveSize: 128,        // stickMove 64..128
  touchTurnSize: 128,        // stickTurn 64..128
  touchOpacity: 10,          // the controls' opacity in tenths (1..10)
  touchScoreboard: false,    // a scoreboard button beside the map button
  tiltMove: 0,               // 0 off, 1..10 -> iOS 120..300
  tiltTurn: 0,               // 0 off, 1..10 -> iOS 1700..3500
  touchLook: 5,              // the Modern layout's swipe look speed, 1..10
  centerSticks: true,
  rampTurn: true,
  autoUse: true,
  drawControls: true,
  touchLayout: null,         // { scheme, spots: { name: [x, y] } } from the layout editor
  bindings: Object.fromEntries(ACTIONS.map(([id, , a, b, c]) => [id, [a || '', b || '', c || '']])),
  // Gamepads
  padBindings: Object.fromEntries(PAD_ACTIONS.map(([id, , a, b, c]) => [id, [a || '', b || '', c || '']])),
  padBindingsN: Object.fromEntries(PAD_ACTIONS.map(([id, , a, b, c]) => [id, PAD_NINTENDO[id] || [a || '', b || '', c || '']])),
  padType: 'auto',           // which set a pad uses: auto (from its id), standard or nintendo
  padTurn: 5,                // 1..10 turn speed
  padLook: 5,                // 1..10 look speed (right stick up/down with Mouse look on)
  padDeadzone: 4,            // 0..10 -> 0..30% of the stick
  padInvertY: false,
  padAutorun: true,          // the pad runs at full speed; L3 toggles, LT always runs
  padLayout: PAD_LAYOUT,
  // Splitscreen setup
  local: {
    // (a phone or tablet with no mouse: two touch players, each with controls in their own view)
    players: 2, devices: TOUCH_ONLY ? ['touch', 'touch', 'pad0', 'pad1'] : ['kbd', 'pad0', 'pad1', 'pad2'], names: ['Player 1', 'Player 2', 'Player 3', 'Player 4'],
    game: 'doom1:0', map: 1, mode: 'coop', skill: 2, monsters: true, fraglimit: 0, timelimit: 0, side: false,
    bots: 0, botskill: 1, teams: [0, 1, 0, 1], capturelimit: 5, mutators: 0,
    facing: true,            // 2 players with touch: player 2's view and controls turned to face player 1
    orient: 'auto',          // 2 players with touch: 'auto' (upright: one view above the other), 'portrait', 'landscape'
  },
  lastGame: { iwad: 'doom1', episode: 0, skill: 2 },
  botSkill: 1,               // skirmish bots: 0 Easy, 1 Normal, 2 Hard, 3 Nightmare
});

const clampInt = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, Math.round(+v))) : d);
const oneOf = (v, list, d) => (list.includes(v) ? v : d);
const bool = (v, d) => (typeof v === 'boolean' ? v : d);

export function cleanName(v) {
  // STCFN covers printable ASCII 33..95 (uppercase); keep names in that range.
  const s = String(v ?? '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 16);
  return s || DEFAULTS.name;
}

export function validate(raw) {
  const r = raw && typeof raw === 'object' ? { ...raw } : {};
  const d = DEFAULTS;
  // v1 -> v2: new default controls (Space and E use, no jump, Shift runs)
  if (raw && (r.version || 1) < 2) {
    r.bindings = undefined;
    r.autorun = undefined;
  }
  // v2 -> v3: a third binding slot (mouse 2 uses), screen size keys,
  // screen size replaces the status bar switch
  if (raw && (r.version || 1) < 3) {
    if (r.bindings) for (const [id, , a, b, c] of ACTIONS) {
      const old = r.bindings[id] || [];
      r.bindings[id] = [old[0] ?? a ?? '', old[1] ?? b ?? '', c || ''];
    }
    if (r.statusBar === false) r.screenSize = 11;
  }
  // the Scoreboard action came later: F1 and the pad's Back, unless the player already uses them
  // (the old default automap on Back gives Back up)
  if (r.bindings && !r.bindings.scoreboard) {
    const used = Object.values(r.bindings).some((b) => Array.isArray(b) && b.includes('F1'));
    r.bindings = { ...r.bindings, scoreboard: used ? ['', '', ''] : ['F1', '', ''] };
  }
  // Quick save and load came later: F6 and F9 (Doom's own), unless the player already uses them
  for (const [id, code] of [['quicksave', 'F6'], ['quickload', 'F9']]) {
    if (r.bindings && !r.bindings[id]) {
      const used = Object.values(r.bindings).some((b) => Array.isArray(b) && b.includes(code));
      r.bindings = { ...r.bindings, [id]: used ? ['', '', ''] : [code, '', ''] };
    }
  }
  // the PsyDoomX / Doom 64 pad layout (PAD_LAYOUT 2) replaces older saved pad bindings
  if (r.padLayout !== PAD_LAYOUT) {
    r.padBindings = undefined;
    r.padBindingsN = undefined;
    r.padLayout = PAD_LAYOUT;
  }
  const bindings = {};
  for (const [id] of ACTIONS) {
    const b = Array.isArray(r.bindings?.[id]) ? r.bindings[id] : d.bindings[id];
    bindings[id] = [0, 1, 2].map((i) => (typeof b[i] === 'string' && (b[i] === '' || bindable(b[i])) ? b[i] : d.bindings[id][i]));
  }
  // (the Nintendo set came later: older records get its defaults, their standard set stays)
  const padSet = (key) => {
    const out = {};
    for (const [id] of PAD_ACTIONS) {
      const b = Array.isArray(r[key]?.[id]) ? r[key][id] : d[key][id];
      out[id] = [0, 1, 2].map((i) => (padCode(b[i]) ? b[i] : d[key][id][i]));
    }
    return out;
  };
  const padBindings = padSet('padBindings'), padBindingsN = padSet('padBindingsN');
  const lo = r.local && typeof r.local === 'object' ? r.local : {};
  const dl = d.local;
  const local = {
    players: clampInt(lo.players, 2, 4, dl.players),
    devices: [0, 1, 2, 3].map((i) => {
      const v = Array.isArray(lo.devices) ? lo.devices[i] : undefined;
      return LOCAL_DEVICES.includes(v) ? v : dl.devices[i];
    }),
    names: [0, 1, 2, 3].map((i) => cleanName(Array.isArray(lo.names) && lo.names[i] ? lo.names[i] : dl.names[i])),
    game: typeof lo.game === 'string' ? lo.game : dl.game,
    map: clampInt(lo.map, 1, 99, dl.map),
    mode: oneOf(lo.mode, LOCAL_MODES, dl.mode),
    skill: clampInt(lo.skill, 0, 4, dl.skill),
    monsters: bool(lo.monsters, dl.monsters),
    fraglimit: clampInt(lo.fraglimit, 0, 100, 0),
    timelimit: clampInt(lo.timelimit, 0, 60, 0),
    side: bool(lo.side, dl.side),
    bots: clampInt(lo.bots, 0, 2, 0),
    botskill: clampInt(lo.botskill, 0, 3, 1),
    teams: [0, 1, 2, 3].map((i) => clampInt(Array.isArray(lo.teams) ? lo.teams[i] : undefined, 0, 3, dl.teams[i])),
    capturelimit: clampInt(lo.capturelimit, 0, 100, dl.capturelimit),
    mutators: clampInt(lo.mutators, 0, 31, 0),
    facing: bool(lo.facing, dl.facing),
    orient: oneOf(lo.orient, ['auto', 'portrait', 'landscape'], dl.orient),
  };
  const lg = r.lastGame || {};
  const game = {};
  for (const [name, , options, def] of GAME_OPTIONS) {
    if (!options) continue;
    const v = r.game?.[name];
    game[name] = options.some(([o]) => o === v) ? v : def;
  }
  return {
    version: 3,
    name: cleanName(r.name),
    theme: oneOf(r.theme, THEMES, d.theme),
    titleIwad: oneOf(r.titleIwad, TITLE_IWADS, d.titleIwad),
    aspect: oneOf(r.aspect, ASPECTS, d.aspect),
    hires: bool(r.hires, d.hires),
    uncapped: bool(r.uncapped, d.uncapped),
    videoQuality: oneOf(r.videoQuality, ['auto', 'high', 'low'], d.videoQuality),
    crtPreset: oneOf(r.crtPreset, [...CRT_PRESETS.map(([id]) => id), 'custom'], d.crtPreset),
    crtScan: oneOf(r.crtScan, CRT_LEVELS.map(([id]) => id), d.crtScan),
    crtCurve: oneOf(r.crtCurve, CRT_CURVES.map(([id]) => id), d.crtCurve),
    crtMask: oneOf(r.crtMask, CRT_MASKS.map(([id]) => id), d.crtMask),
    crtGlow: oneOf(r.crtGlow, CRT_GLOWS.map(([id]) => id), d.crtGlow),
    doom1Overlay: bool(r.doom1Overlay, d.doom1Overlay),
    music: oneOf(r.music, ['doom', 'freedoom'], d.music),
    sfxVolume: clampInt(r.sfxVolume, 0, 15, d.sfxVolume),
    musicVolume: clampInt(r.musicVolume, 0, 15, d.musicVolume),
    musicSynth: oneOf(r.musicSynth, MUSIC_SYNTHS.map(([id]) => id), d.musicSynth),   // (older records: OPL3)
    uiSounds: bool(r.uiSounds, d.uiSounds),
    xboxLevels: bool(r.xboxLevels, d.xboxLevels),
    warnCustomWads: bool(r.warnCustomWads, d.warnCustomWads),
    mouseSensitivity: clampInt(r.mouseSensitivity, 0, 20, d.mouseSensitivity),
    mouseLook: bool(r.mouseLook, d.mouseLook),
    invertY: bool(r.invertY, d.invertY),
    autorun: bool(r.autorun, d.autorun),
    crosshair: bool(r.crosshair, d.crosshair),
    // (1.0.6 made it a slider: an older on/off setting becomes full or none)
    damageFlash: r.damageFlash === true ? 10 : r.damageFlash === false ? 0 : clampInt(r.damageFlash, 0, 10, d.damageFlash),
    screenSize: clampInt(r.screenSize, 3, 11, d.screenSize),
    game,
    touchControls: oneOf(r.touchControls, ['auto', 'on', 'off'], d.touchControls),
    touchScheme: clampInt(r.touchScheme, 0, 3, d.touchScheme),
    touchMoveSize: clampInt(r.touchMoveSize, 64, 128, d.touchMoveSize),
    touchTurnSize: clampInt(r.touchTurnSize, 64, 128, d.touchTurnSize),
    touchOpacity: clampInt(r.touchOpacity, 1, 10, d.touchOpacity),
    touchScoreboard: r.touchScoreboard === true,
    // (iOS let only one of these be on; here they are independent, so changing one never resets the other)
    tiltMove: clampInt(r.tiltMove, 0, 10, 0),
    tiltTurn: clampInt(r.tiltTurn, 0, 10, 0),
    touchLook: clampInt(r.touchLook, 1, 10, d.touchLook),
    centerSticks: bool(r.centerSticks, d.centerSticks),
    rampTurn: bool(r.rampTurn, d.rampTurn),
    autoUse: bool(r.autoUse, d.autoUse),
    drawControls: bool(r.drawControls, d.drawControls),
    touchLayout: cleanLayout(r.touchLayout),
    bindings,
    padBindings,
    padBindingsN,
    padType: oneOf(r.padType, ['auto', ...PAD_KINDS], d.padType),
    padAutorun: bool(r.padAutorun, d.padAutorun),
    padLayout: PAD_LAYOUT,
    padTurn: clampInt(r.padTurn, 1, 10, d.padTurn),
    padLook: clampInt(r.padLook, 1, 10, d.padLook),
    padDeadzone: clampInt(r.padDeadzone, 0, 10, d.padDeadzone),
    padInvertY: bool(r.padInvertY, d.padInvertY),
    local,
    lastGame: {
      iwad: typeof lg.iwad === 'string' ? lg.iwad : d.lastGame.iwad,
      episode: clampInt(lg.episode, 0, 9, 0),
      skill: clampInt(lg.skill, 0, 4, 2),
    },
    botSkill: clampInt(r.botSkill, 0, 3, d.botSkill),
  };
}

const LAYOUT_SPOTS = ['forwardStick', 'sideStick', 'turnStick', 'turnRotor', 'fire', 'menu', 'map', 'scores', 'weaponSelect',
  'moveStick', 'use'];
function cleanLayout(l) {
  if (!l || typeof l !== 'object' || ![0, 1, 2, 3].includes(l.scheme) || typeof l.spots !== 'object') return null;
  const spots = {};
  for (const k of LAYOUT_SPOTS) {
    const p = l.spots[k];
    if (Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)) {
      spots[k] = [Math.min(480, Math.max(0, p[0])), Math.min(320, Math.max(0, p[1]))];
    }
  }
  return { scheme: l.scheme, spots };
}

export const settings = load();
export const listeners = new Set();

function load() {
  try { return validate(JSON.parse(localStorage.getItem(STORE) || 'null')); } catch { return validate(null); }
}

/** Apply a partial change, validate, save and notify listeners. */
export function update(patch) {
  Object.assign(settings, validate({ ...settings, ...patch }));
  try { localStorage.setItem(STORE, JSON.stringify(settings)); } catch { /* private window */ }
  for (const fn of listeners) fn(settings);
}

export function resetBindings() {
  update({ bindings: structuredClone(DEFAULTS.bindings) });
}

/** Reset one layout's pad binding set (standard or nintendo). */
export function resetPadBindings(kind = 'standard') {
  const key = PAD_SET[kind] || PAD_SET.standard;
  update({ [key]: structuredClone(DEFAULTS[key]) });
}

// ---- import / export ----------------------------------------------------------

/** The settings as a file's text. */
export function exportText() {
  return JSON.stringify({ sharedoom: 'settings', settings }, null, 2);
}

/** Parse exported text: the validated settings, or null if it isn't a settings file. */
export function parseExport(text) {
  let o;
  try { o = JSON.parse(text); } catch { return null; }
  if (!o || typeof o !== 'object' || o.sharedoom !== 'settings' || !o.settings || typeof o.settings !== 'object') return null;
  return validate(o.settings);
}
