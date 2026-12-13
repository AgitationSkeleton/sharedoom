// Shell settings -> the engine's config files. The shell is the only owner of
// settings: both files are rewritten before every engine start, and whatever
// the engine saves on exit is thrown away with its instance.

import { ACTIONS, GAME_OPTIONS } from '../shell/settings.js';
import { doomKey, mouseButton } from '../shell/keys.js';
import { musicVars } from './music.js';

export const CONFIG_DIR = '/libsdl/crispy-doom';

// Variables that live in default.cfg (vanilla Doom's set); the rest go to
// crispy-doom.cfg. A variable in the wrong file would be ignored.
const VANILLA = new Set([
  'mouse_sensitivity', 'sfx_volume', 'music_volume', 'show_messages', 'key_right', 'key_left',
  'key_up', 'key_down', 'key_strafeleft', 'key_straferight', 'key_fire', 'key_use', 'key_strafe',
  'key_speed', 'use_mouse', 'mouseb_fire', 'mouseb_strafe', 'mouseb_forward', 'use_joystick',
  'joyb_fire', 'joyb_strafe', 'joyb_use', 'joyb_speed', 'screenblocks', 'detaillevel',
  'snd_channels', 'snd_musicdevice', 'snd_sfxdevice', 'snd_sbport', 'snd_sbirq', 'snd_sbdma',
  'snd_mport', 'usegamma',
]);

// action id -> [keyboard var, second keyboard var, mouse var]
const ACTION_VARS = {
  forward: ['key_up', 'key_alt_up', 'mouseb_forward'],
  back: ['key_down', 'key_alt_down', 'mouseb_backward'],
  strafeleft: ['key_strafeleft', 'key_alt_strafeleft', 'mouseb_strafeleft'],
  straferight: ['key_straferight', 'key_alt_straferight', 'mouseb_straferight'],
  left: ['key_left', null, 'mouseb_turnleft'],
  right: ['key_right', null, 'mouseb_turnright'],
  fire: ['key_fire', null, 'mouseb_fire'],
  use: ['key_use', null, 'mouseb_use'],
  speed: ['key_speed', null, 'mouseb_speed'],
  strafe: ['key_strafe', null, 'mouseb_strafe'],
  jump: ['key_jump', null, 'mouseb_jump'],
  prevweapon: ['key_prevweapon', null, 'mouseb_prevweapon'],
  nextweapon: ['key_nextweapon', null, 'mouseb_nextweapon'],
  weapon1: ['key_weapon1'], weapon2: ['key_weapon2'], weapon3: ['key_weapon3'], weapon4: ['key_weapon4'],
  weapon5: ['key_weapon5'], weapon6: ['key_weapon6'], weapon7: ['key_weapon7'], weapon8: ['key_weapon8'],
  map: ['key_map_toggle'],
  lookup: ['key_lookup'],
  lookdown: ['key_lookdown'],
  lookcenter: ['key_lookcenter'],
};

// Keyboard: the engine's config files store keys as DOS scancodes (0-127),
// turned into Doom keys through its scantokey table, so a physical key cannot
// simply be written there. Instead every action gets one fixed engine key
// that table can represent, and the shell translates whatever keys the player
// bound into it (keyRemap). Doom's menus are gone, so F1-F5 are free to use.
const KEY_UP = 0xad, KEY_DOWN = 0xaf, KEY_LEFT = 0xac, KEY_RIGHT = 0xae, F = 0x80;
const CANON = {      // action -> [Doom key, scancode]
  forward: [KEY_UP, 72], back: [KEY_DOWN, 80], left: [KEY_LEFT, 75], right: [KEY_RIGHT, 77],
  strafeleft: [F + 0x3b, 59], straferight: [F + 0x3c, 60],
  fire: [F + 0x1d, 29], use: [32, 57], speed: [F + 0x36, 54], strafe: [F + 0x38, 56],
  jump: [F + 0x3d, 61], prevweapon: [F + 0x3e, 62], nextweapon: [F + 0x3f, 63],
  weapon1: [49, 2], weapon2: [50, 3], weapon3: [51, 4], weapon4: [52, 5],
  weapon5: [53, 6], weapon6: [54, 7], weapon7: [55, 8], weapon8: [56, 9],
  map: [9, 15], lookup: [F + 0x49, 73], lookdown: [F + 0x51, 81], lookcenter: [F + 0x47, 71],
};
const CANON_KEYS = new Set(Object.values(CANON).map(([k]) => k));

const WIDESCREEN = { '4:3': 0, fill: 1, '16:10': 2, '16:9': 3, '21:9': 4 };

/** Every engine config variable the shell controls, from settings. */
export function engineVars(s, { width = 800, height = 600 } = {}) {
  const v = {
    // video: the page owns the window; the canvas is sized to the view
    fullscreen: 0, window_width: width, window_height: height,
    aspect_ratio_correct: 1, integer_scaling: 0, show_endoom: 0, grabmouse: 1,
    crispy_widescreen: WIDESCREEN[s.aspect] ?? 1,
    crispy_hires: s.hires ? 1 : 0,
    crispy_uncapped: s.uncapped ? 1 : 0,
    crispy_vsync: 1, crispy_fpslimit: 0, crispy_smoothscaling: 0,
    crispy_crosshair: s.crosshair ? 1 : 0,
    sharedoom_damage_flash: s.damageFlash,           // 0..10 (tenths of the red; a local view setting, never on the wire)
    screenblocks: s.screenSize, detaillevel: 0, usegamma: 0,
    // sound: digital effects; music from the chosen synth (OPL3 emulation by default)
    sfx_volume: s.sfxVolume, music_volume: s.musicVolume,
    snd_sfxdevice: 3, snd_channels: 16,
    // a 2048-sample mixing buffer (~46 ms; Chocolate's 28 ms limit gives 1024): the browser runs
    // the audio callback on the page's own thread, and a slow frame emptied the smaller one
    // (crackling in busy maps)
    snd_maxslicetime_ms: 50,
    ...musicVars(s.musicSynth),
    // mouse
    use_mouse: 1, mouse_sensitivity: s.mouseSensitivity,
    novert: s.mouseLook ? 0 : 1, crispy_mouselook: s.mouseLook ? 1 : 0,
    mouse_y_invert: s.invertY ? 1 : 0,
    // autorun: Doom's "speed button above the joystick range" trick
    joyb_speed: s.autorun ? 29 : 2,
    use_joystick: 0,
    crispy_jump: 1,
    player_name: JSON.stringify(s.name),
    vanilla_savegame_limit: 0, vanilla_demo_limit: 0,
  };
  // Options > Game: Crispy's own options and the vanilla fixes
  for (const [name, , options] of GAME_OPTIONS) if (options) v[name] = s.game[name];

  // Keys: each action's fixed engine key (as a scancode); second keys unused.
  // Mouse: the first mouse button bound to the action (plain numbers).
  for (const [id, vars] of Object.entries(ACTION_VARS)) {
    if (vars[0]) v[vars[0]] = CANON[id][1];
    if (vars[1]) v[vars[1]] = 0;
    if (vars[2]) {
      const mouse = (s.bindings[id] || []).map(mouseButton).find((b) => b >= 0);
      v[vars[2]] = mouse ?? -1;
    }
  }
  return v;
}

/** Build { 'default.cfg': text, 'crispy-doom.cfg': text } from settings. */
export function engineConfig(s, size) {
  const v = engineVars(s, size);
  const files = { 'default.cfg': [], 'crispy-doom.cfg': [] };
  for (const [name, value] of Object.entries(v)) {
    files[VANILLA.has(name) ? 'default.cfg' : 'crispy-doom.cfg'].push(`${name.padEnd(28)} ${value}`);
  }
  return Object.fromEntries(Object.entries(files).map(([f, lines]) => [f, lines.join('\n') + '\n']));
}

// Which follow-up a changed variable needs in a running engine (sd_shell.c).
const APPLY_VIDEO = new Set(['crispy_widescreen', 'crispy_hires', 'aspect_ratio_correct', 'crispy_pitch', 'crispy_smoothmap']);
const APPLY_LIGHT = new Set(['crispy_smoothlight']);
const APPLY_SOUND = new Set(['sfx_volume', 'music_volume']);
const APPLY_VIEW = new Set(['screenblocks']);
const APPLY_MUSIC = new Set(['snd_musicdevice', 'snd_dmxoption', 'sharedoom_genmidi']);
const NOT_LIVE = new Set(['window_width', 'window_height', 'fullscreen']);

/**
 * Push changed settings into a running engine. `last` is the variable set
 * that engine was started or last updated with; returns the new set.
 */
export function applyLive(engine, s, last, size) {
  const v = engineVars(s, size);
  let flags = 0;
  for (const [name, value] of Object.entries(v)) {
    if (NOT_LIVE.has(name) || last?.[name] === value) continue;
    // (strings are quoted for the .cfg files; a live variable takes the bare text)
    engine.setVar(name, typeof value === 'string' && value.startsWith('"') ? JSON.parse(value) : value);
    if (APPLY_VIDEO.has(name)) flags |= 1;
    if (APPLY_SOUND.has(name)) flags |= 2;
    if (APPLY_VIEW.has(name)) flags |= 4;
    if (APPLY_LIGHT.has(name)) flags |= 8;
    if (APPLY_MUSIC.has(name)) flags |= 16;
  }
  engine.apply(flags);
  return v;
}

/**
 * Physical key -> the Doom key to post. Keys bound to an action post that
 * action's engine key (so two keys can share an action, and any key can be
 * bound). Unbound keys post their own Doom key (cheats, automap zoom, chat)
 * unless it equals some action's engine key, which would trigger it by
 * accident; those post nothing (-1). Shell actions come back as 'shell:id'.
 */
export function keyRemap(s) {
  const map = new Map();
  for (const [id] of ACTIONS) {
    for (const c of s.bindings[id] || []) {
      if (!c || doomKey(c) < 0) continue;
      // shell actions (screen size) are handled by the page, not the engine
      map.set(c, CANON[id] ? CANON[id][0] : 'shell:' + id);
    }
  }
  return {
    get(code) {
      if (map.has(code)) return map.get(code);
      if (code === 'F1') return -1;     // never Doom's help screen (F1 is the scoreboard's)
      const k = doomKey(code);
      return CANON_KEYS.has(k) ? -1 : k;
    },
  };
}