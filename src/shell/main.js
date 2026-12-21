// ShareDoom shell entry point: owns the screen state and wires the menu,
// the theme, input and the engine together. The engine's own menus are never
// used: this shell is the whole front end.
//
// States:
//   title   the attract loop plays (blurred) behind the menu; it gets no input
//   game    a game runs; the menu is hidden; keys and mouse go to the engine
//   paused  the pause menu is open over the game (single-player time stops)

import { Engine, preloadEngine } from '../engine/engine.js';
import { engineConfig, engineVars, applyLive, keyRemap } from '../engine/config.js';
import { gm, musicFiles } from '../engine/music.js';
import { wadBytes, wad } from '../storage/wads.js';
import { WadStack, Wad, toCanvas } from '../wad/wad.js';
import { buildDoom1Overlay } from '../wad/overlay.js';
import { TouchControls } from '../input/touch.js';
import { DesktopInput } from '../input/desktop.js';
import { GamepadInput } from '../input/gamepad.js';
import { IWADS, iwadById, gameArgs } from './catalog.js';
import { settings, listeners, update } from './settings.js';
import { loadTheme, themeName, ditherUrl, clone } from './theme.js';
import { Menu } from './menu.js';
import { screens } from './screens.js';
import { play, sfxGain } from './sound.js';
import { Wipe, engineReady } from './wipe.js';
import { initFullscreen } from './fullscreen.js';
import { appScreens } from './appscreen.js';
import { initOffline, offline } from '../offline/offline.js';
import { Scoreboard } from './scoreboard.js';
import { initUpdates } from './updates.js';
import { initFavicon } from './favicon.js';
import { initCrt } from './crt.js';
import { initGhosts } from './ghosts.js';
import { initRecords } from './records.js';
import { buildStandins, DOOM1_GAMES, DOOM2_GAMES } from '../wad/randopool.js';
import { Saver } from './saver.js';
import { library, iwadGame, engineFile, catalog } from '../wads/library.js';
import { buildXboxWad, xboxLevelFor, XBOX_FILE } from '../wad/xbox.js';
import { isAndroidApp } from '../offline/native.js';
import { IWAD_KINDS } from '../wads/identify.js';
import { holdOrientation } from '../input/orientation.js';
import { lightVideo, LIGHT_WIDTH, gpuInfo } from '../engine/gpu.js';

const host = document.getElementById('game');
const menuEl = document.getElementById('menu');
const lockHint = document.getElementById('lockhint');

// ?test pages (automated checks) never take pointer lock: on Windows even a
// headless browser's lock clips the real cursor.
const TEST = new URLSearchParams(location.search).has('test');

const app = {
  state: 'title',
  engine: null,
  themeData: null,
  theme: () => app.themeData,
  starting: 0,
  liveVars: null,
  keymap: keyRemap(settings),
};

const uiSound = (name) => settings.uiSounds && play(app.themeData?.sounds[name], sfxGain(settings.sfxVolume));
app.menu = new Menu(menuEl, { theme: app.theme, sound: uiSound });
const S = screens(app);
app.S = S;                      // (the screens, for tests)
appScreens(app, S);
initFullscreen({ playing: () => app.state === 'game' || app.state === 'paused', onChange: () => app.menu.render() });
initOffline();
initUpdates(app);         // "new version ready" under the main menu
initFavicon(app);         // the page icon: the status-bar face from the loaded IWAD
initGhosts(app);          // Ultra Nightmare's death ghosts (src/shell/ghosts.js)
initRecords(app);         // High Scores from games played here (src/shell/records.js)

const touch = new TouchControls(host, {
  settings: () => settings,
  engine: () => app.engine,
  wads: () => app.gameWads,
  smallText: (s, opt) => app.themeData?.smallText(s, opt),
  onMenu: () => pause(),
  onScoreboard: (local) => app.scoreboard.toggle(local ?? 0),   // (splitscreen touch: that player's board)
  sound: uiSound,
  saveLayout: (layout) => update({ touchLayout: layout }),
});
app.touch = touch;
app.scoreboard = new Scoreboard(app, { settings: () => settings });   // F1 / a bound pad button during a game
app.releaseInput = () => input?.releaseAll();

// Phones and tablets: a keyboard and mouse can be plugged in (USB, Bluetooth) and play as on a
// computer, beside the touch controls. Keys always reach the game; the mouse takes pointer lock
// when it is clicked (which hides touch controls shown only because the screen is a touch one,
// until the next touch), and a game never waits for a lock there (Android's WebView may have none).
const MOBILE = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || isAndroidApp();
host.addEventListener('pointerdown', (e) => {
  app.lastPointer = e.pointerType;
  if (e.pointerType === 'mouse' && app.state === 'game' && touch.active && !touch.seats && !app.saver && settings.touchControls === 'auto') touch.setActive(false);
}, { capture: true });

const input = new DesktopInput(host, {
  engine: () => app.engine,
  playing: () => app.state === 'game' && !app.saver,   // (the screensaver takes no input)
  keymap: () => app.keymap,
  noLock: () => TEST || (touch.active && app.lastPointer !== 'mouse'),
  onEscape: () => pause(),
  chat: (e, down) => !!app.chatKey?.(e, down),       // online chat (src/online/session.js)
  shellAction: (id, down, code) => shellAction(id, down, code),
  onLockChange: (locked, intentional, error) => {
    if (app.state !== 'game' || touch.active) return;
    if (locked) { setNeedLock(false); return; }
    // A refused lock (e.g. asked from an Esc press) waits for a click; a lock
    // the browser took away (Esc, Alt-Tab) is a pause.
    // (one lost right after resuming is the resuming key's own doing: Esc both closes the pause
    // menu and, in the browser, ends a pointer lock just taken; that waits for a click instead
    // of pausing again)
    if (!error && !intentional && app.hadLock && performance.now() - resumedAt > 800) pause();
    else if (!MOBILE) setNeedLock(true);   // (phones: play on with the keys; a click tries again)
  },
});

// Gamepads: player 1 in single-player (any pad), one pad per player in splitscreen.
const pads = new GamepadInput({
  engine: () => app.engine,
  playing: () => app.state === 'game' && !app.saver,
  settings: () => settings,
  onPause: () => app.pause(),
  onLost: () => app.pause(),                // a splitscreen player's pad went away
  onScoreboard: (local) => app.scoreboard.toggle(local),   // (splitscreen: that player's own board)
  // L3: the pad's always run on/off, said on the HUD
  onAutorun: () => {
    update({ padAutorun: !settings.padAutorun });
    app.engine?.hudMessage?.(settings.padAutorun ? 'Always run ON' : 'Always run OFF', false);
  },
  onActivity: () => { if (document.body.classList.contains('need-lock')) setNeedLock(false); },
});
app.pads = pads;

// ---- WADs, with the Doom 1 look for Freedoom ---------------------------

const overlays = new Map();
/**
 * The IWAD bytes to run. Freedoom-family IWADs take from doom1.wad: the Doom 1
 * look (if on) and Doom's music where Freedoom has the same track (if chosen).
 * standins: file names to fill a Doom 1 IWAD's missing sprites and sounds from
 * (src/wad/randopool.js), preferred first.
 */
function iwadFor(iwad, opts = null, pwads = [], standins = null) {
  const base = baseIwad(iwad, opts, pwads);
  if (!standins?.length) return base;
  return base.then((bytes) => {
    if (!standinCache.has(bytes)) standinCache.set(bytes, new Map());
    const cache = standinCache.get(bytes), key = standins.join('|');
    if (!cache.has(key)) {
      cache.set(key, Promise.all(standins.map((f) => wad(f))).then((src) => buildStandins(new Wad(bytes), src)));
      cache.get(key).catch(() => cache.delete(key));
    }
    return cache.get(key);
  });
}
const standinCache = new WeakMap();      // base IWAD bytes -> sources -> Promise<bytes>

/**
 * Stand-ins for a Doom 1 game: [{ file, game, title }], preferred first, or null for any other
 * game. Doom II, Plutonia or TNT from the WAD library, then the bundled Freedoom 2; for the
 * shareware IWAD the library's registered Doom first (its own cyberdemon, plasma rifle...).
 * Freedoom: Phase 1 without the Doom 1 look takes Freedoom 2's art first (the same style).
 * Online: Freedoom 2 alone, which every node has, so all build the same IWAD.
 */
app.standinSources = (iwad, { online = false } = {}) => {
  const game = iwad.game || iwad.id;
  if (!DOOM1_GAMES.includes(game)) return null;
  const fd2 = { file: 'freedoom2.wad', game: 'freedoom2', title: IWAD_KINDS.freedoom2.title };
  if (online) return [fd2];
  const own = library.list({ kind: 'iwad' }).filter((e) => e.commercial);
  const pick = (g) => own.filter((e) => e.game === g).slice(0, 1).map((e) => ({ file: engineFile(e.sha1), game: g, title: IWAD_KINDS[g].title }));
  const list = [...(game === 'doom1' ? pick('doom') : []), ...DOOM2_GAMES.flatMap(pick), fd2];
  if (game === 'freedoom1' && !settings.doom1Overlay) list.unshift(list.pop());
  return list;
};

function baseIwad(iwad, opts = null, pwads = []) {
  // (a netgame passes the host's choice: every node must load the same WADs)
  // (Doom's music only comes with the Doom 1 look: without it Freedoom keeps its own)
  const assets = opts ? !!opts.assets : settings.doom1Overlay, music = assets && (opts ? !!opts.music : settings.music === 'doom');
  if (iwad.bytes) return Promise.resolve(iwad.bytes);     // a library IWAD (online lobby)
  // (commercial IWADs from the WAD library never get the overlay)
  if (iwad.commercial || iwad.theme === 'doom' || (!assets && !music)) return wadBytes(iwad.file);
  // (the game's PWADs: textures built from their patches keep Freedoom's look, e.g. LIMEWAR's skies)
  const ids = (pwads || []).map((f) => (typeof f === 'string' ? f : `${f.name}:${f.bytes?.length}`));
  const key = `${iwad.file}|${assets}|${music}|${ids.join(',')}`;
  if (!overlays.has(key)) {
    overlays.set(key, Promise.all([wad(iwad.file), wad('doom1.wad'), pwadLumpNames(pwads)])
      .then(([fd, d1, keepPatches]) => buildDoom1Overlay(fd, d1, { assets, music, keepPatches })));
    overlays.get(key).catch(() => overlays.delete(key));
  }
  return overlays.get(key);
}

/** Every lump name in a game's PWADs (bundled names, or { name, bytes } from the library). */
async function pwadLumpNames(pwads) {
  const names = new Set();
  for (const f of pwads || []) {
    const w = typeof f === 'string' ? await wad(f) : new Wad(f.bytes, f.name);
    for (const l of w.lumps) names.add(l.name);
  }
  return names;
}

/** A full-screen picture lump (e.g. CREDIT) from one IWAD, for credits pages. */
const pictures = new Map();
app.picture = (iwadId, lump) => {
  const key = iwadId + '/' + lump;
  if (!pictures.has(key)) {
    pictures.set(key, null);
    wad(iwadById(iwadId).file).then((w) => {
      const img = new WadStack([w]).patch(lump);
      pictures.set(key, img ? toCanvas(img) : null);
      app.menu.render();
    });
  }
  return pictures.get(key);
};

// ---- engine lifecycle ---------------------------------------------------

function viewSize() {
  // (light video, src/engine/gpu.js: a software renderer draws at most LIGHT_WIDTH pixels across;
  // the engine keeps its canvas at the size asked, i_video.c, and the browser scales it to the view)
  // (the running engine's own mode: Quality applies from the next game, the engine's pixel ratio
  // being set when it starts)
  const light = app.engine?.running && app.engineLight !== undefined ? app.engineLight : lightVideo(settings.videoQuality);
  const dpr = light ? Math.min(1, LIGHT_WIDTH / Math.max(1, host.clientWidth)) : Math.min(window.devicePixelRatio || 1, 2);
  return { width: Math.round(host.clientWidth * dpr), height: Math.round(host.clientHeight * dpr) };
}

// Switch engines behind Doom's melt: freeze the current picture, start the
// next engine, melt once it has drawn its first frames.
const wipe = new Wipe(host);
app.crt = initCrt(app, host);      // Options > Video > CRT filter

// The Xbox levels (src/wad/xbox.js): E1M10 "Sewers" for Doom 1 games, MAP33 "Betray" for Doom II,
// from their WADs in the library (catalog helpers xbox-sewers, xbox-betray). ensureXbox starts the
// download a game needs (tiny: ClassicDOOM.com's zip); a game waits for it only when it starts on
// that very level, or online (every node the same), and never long: without it, it plays without.
const XBOX_IDS = { sewers: 'xbox-sewers', betray: 'xbox-betray' };
const gameOf = (iwad) => iwad?.game || iwad?.id;
const xboxFetches = new Map();
function ensureXbox(iwad, { wait = 0 } = {}) {
  const which = xboxLevelFor(gameOf(iwad));
  if (!which || library.find({ catalogId: XBOX_IDS[which] })) return Promise.resolve();
  if (!xboxFetches.has(which)) {
    xboxFetches.set(which, catalog.fetch(XBOX_IDS[which]).catch((err) => { console.warn('Xbox level', err); })
      .finally(() => xboxFetches.delete(which)));
  }
  return wait ? Promise.race([xboxFetches.get(which), new Promise((r) => setTimeout(r, wait))]) : Promise.resolve();
}
// (the shareware is every page's: its Sewers comes down once the page has settled, when online)
setTimeout(() => { if (navigator.onLine !== false && settings.xboxLevels) library.ready().then(() => ensureXbox({ id: 'doom1' })).catch(() => {}); }, 8000);
async function xboxEntry(iwad, iwadBytes) {
  const which = xboxLevelFor(gameOf(iwad));
  if (!which) return null;
  const have = library.find({ catalogId: XBOX_IDS[which] });
  if (!have) return null;
  try {
    const level = await library.get(have.sha1);
    // (the shareware lacks episode 3's art and E2M1's music: Freedoom: Phase 1's fills them in)
    const fill = which === 'sewers' && gameOf(iwad) === 'doom1' ? (await wad('freedoom1.wad')).bytes : null;
    const bytes = buildXboxWad(gameOf(iwad), iwadBytes, level, { fill });
    return bytes ? { name: XBOX_FILE, bytes } : null;
  } catch (err) { console.warn('Xbox level', err); return null; }
}

async function run({ iwad, files = [], fileEntries = [], args = [], extraFiles = [], wadOpts = null, net = null, melt = true, standins = null, xbox = true }) {
  const ticket = ++app.starting;
  holdOrientation(null);               // (touch splitscreen's Orientation, startLocal: the app's own way again)
  // (back to the menus: no melt of the last game frame, the tiled backdrop shows instead)
  const frozen = melt && wipe.capture(app.engine?.canvas);
  if (!melt) wipe.hide();
  app.engine?.stop();
  app.engine = null;
  // (files: bundled names, or { name, bytes } from the wads library)
  const [iwadBytes, ...fileBytes] = await Promise.all([iwadFor(iwad, wadOpts, [...files, ...fileEntries], standins), ...files.map((f) => (typeof f === 'string' ? wadBytes(f) : f.bytes))]);
  if (iwad.extra) extraFiles = [...extraFiles, ...(await iwad.extra())];   // e.g. chex.deh next to a library chex.wad
  if (xbox) {                                        // (never on a Chocolate Doom server: its WADs only)
    const x = await xboxEntry(iwad, iwadBytes);
    if (x) fileEntries = [...fileEntries, x];
  }
  extraFiles = [...extraFiles, ...(await musicFiles())];      // the DMXOPL3 bank (Options > Sound > Music synth)
  if (ticket !== app.starting) return null;          // a newer start won
  const light = lightVideo(settings.videoQuality);
  app.engineLight = light;
  const size = viewSize();
  if (light) args = [...args, '-sdlowdpi'];
  const eng = await Engine.start({
    host,
    iwad: { name: iwad.file || iwad.id + '.wad', bytes: iwadBytes },
    files: [...files.map((f, i) => ({ name: typeof f === 'string' ? f : f.name, bytes: fileBytes[i] })), ...fileEntries],   // (fileEntries: {name, bytes}, e.g. a netgame's library WADs)
    args,
    config: engineConfig(settings, size),
    extraFiles,
    net,
    onExit: (code, msg) => engineExited(eng, code, msg),
  });
  if (ticket !== app.starting) { eng.stop(); return null; }
  app.engine = eng;
  app.liveVars = engineVars(settings, size);
  app.crt.started(eng);
  // a new engine's canvas is black until it draws: keep it see-through (the tiled backdrop shows)
  // and fade it in with its first frames
  eng.canvas?.classList.add('starting');
  engineReady(eng).then(() => {
    eng.canvas?.classList.remove('starting');
    if (frozen && ticket === app.starting) wipe.melt();
  });
  return eng;
}

app.restartTitle = async () => {
  stopSaver();
  touch.stop();
  pads.stop();
  setState('title');
  await run({ iwad: iwadById(settings.titleIwad), melt: false });
};

app.startGame = async (iwad, ep, skill, opts = {}) => {
  setState('game');
  // the Auto theme follows the game being played
  const played = iwad.game || iwad.id;
  if (settings.lastGame?.iwad !== played) update({ lastGame: { ...settings.lastGame, iwad: played } });
  if (settings.theme === 'auto') app.applyTheme();
  const files = ep.files || [];
  const args = gameArgs(iwad, ep, skill, { botSkill: settings.botSkill, ...opts });   // fresh every start
  // the Randomizer on a Doom 1 game with Doom II's monsters and items: their art and sounds
  // go into the IWAD (src/wad/randopool.js)
  const standins = args.includes('-sdrando') && opts.rando?.standins ? app.standinSources(iwad)?.map((s) => s.file) || null : null;
  if (standins) args.push('-sdstandins');
  app.current = { iwad, files, args, ep, standins,
    rando: args.includes('-sdrando') ? { ...opts.rando } : null, un: args.includes('-sdun'), wotd: !!ep.wotd };
  // (E1M10 / MAP33 itself: wait a little for its level; else it comes down for next time)
  // (Game > Enable Xbox Levels off: none, and the secret exits go where they always did)
  const xbox = !!settings.xboxLevels;
  if (xbox) await ensureXbox(iwad, { wait: (ep.map === 10 && (ep.episode || 1) === 1) || ep.map === 33 ? 8000 : 0 });
  app.mouse = true;
  const eng = await run({ iwad, files, args, standins, xbox });
  if (!eng) return;
  app.ghosts.start(eng, app.current);      // Ultra Nightmare: deaths to the master server, ghosts back
  app.records.start(eng, app.current);     // High Scores
  app.gameWads = new WadStack([new Wad(await iwadFor(iwad, null, files, standins)), ...(await Promise.all(files.map(wad)))]);
  touch.start();
  pads.start(['any']);
  app.hadLock = false;
  if (!touch.active) askLock();
};

// Screensaver (main menu, saver.js): a random level per engine start, watched from a bot. No input
// reaches the game (Esc, Start or a tap pauses); no saves; never online or in Chocolate mode.
app.saver = null;
function stopSaver() { app.saver?.stop(); app.saver = null; }
app.startSaver = () => {
  stopSaver();
  app.saver = new Saver(app, runSaverLevel, {
    botSkill: () => settings.botSkill,
    library: () => library.list({ kind: 'iwad' }).map((e) => iwadGame(e, IWADS.find((w) => w.id === e.game)?.episodes)),
  });
  return app.saver.next();
};
async function runSaverLevel(roll, args) {
  const saver = app.saver;
  if (app.state !== 'paused') setState('game');
  const { iwad, ep } = roll;
  const files = ep.files || [];
  app.current = { iwad, files, args, ep, saver: true };      // (no rando, no UN: never ghosts)
  app.mouse = false;
  app.ghosts.stop();
  touch.stop();
  pads.stop();
  const eng = await run({ iwad, files, args });
  if (!eng || app.saver !== saver) return null;
  if (app.state === 'paused') eng.setPaused(true);
  app.gameWads = new WadStack([new Wad(await iwadFor(iwad, null, files)), ...(await Promise.all(files.map(wad)))]);
  return eng;
}

// Splitscreen (screens-local.js localStart): 2-4 players on this screen.
// Keyboard and mouse, touch or a gamepad per player. Every touch player has a whole set of
// touch controls in their own view (TouchControls.startSplit), with their own touch set in the
// engine (sd_touch.c), so the keyboard player need not be one of them.
function configureLocal(eng, local) {
  eng.localKeyboard(local.devices.indexOf('kbd'));
  eng.splitSide(local.side);
  eng.splitFacing(!!local.facing);
  local.names.forEach((n, i) => eng.localName(i, n));
}

/**
 * A splitscreen player's view in the touch layer, in CSS pixels: the engine's frame (SDL's
 * letterbox, sharedoom_frame_rect) divided as sd_split.c ViewRect divides it.
 */
function viewRect(i, local) {
  const W = host.clientWidth, H = host.clientHeight;
  let fx = 0, fy = 0, fw = W, fh = H;
  const eng = app.engine, m = eng?.running ? eng.mod : null;
  const fp = m?._sharedoom_frame_rect ? m._sharedoom_frame_rect() >> 2 : 0;
  if (fp) {
    const f = m.HEAP32.subarray(fp, fp + 6);
    if (f[2] && f[4] && f[5]) { const kx = W / f[4], ky = H / f[5]; fx = f[0] * kx; fy = f[1] * ky; fw = f[2] * kx; fh = f[3] * ky; }
  }
  const n = local.devices.length;
  let x = 0, y = 0, w = 1, h = 1;
  if (n === 2 && local.side) { x = i ? 0.5 : 0; w = 0.5; }
  else if (n === 2) {
    // one above the other (Facing: player 2 on top). Each touch player's controls run from the
    // views' middle to their own end of the screen: on a phone held upright the frame is a band
    // across the middle, and the controls take the space above and below it
    const top = local.facing ? i === 1 : i === 0, mid = fy + fh / 2;
    return top ? { x: fx, y: 0, width: fw, height: mid } : { x: fx, y: mid, width: fw, height: H - mid };
  }
  else if (n === 3) { h = 0.5; if (i) { y = 0.5; w = 0.5; x = i === 2 ? 0.5 : 0; } }
  else if (n === 4) { x = i & 1 ? 0.5 : 0; y = i & 2 ? 0.5 : 0; w = h = 0.5; }
  return { x: fx + x * fw, y: fy + y * fh, width: w * fw, height: h * fh };
}

/** Touch controls for a splitscreen game's touch players (none: off). */
function startLocalTouch(local) {
  const seats = local.devices.flatMap((d, i) => (d === 'touch' ? [i] : []));
  if (!seats.length) { touch.stop(); return; }
  touch.startSplit(seats.map((i) => ({ local: i, rect: () => viewRect(i, local), flip: !!local.facing && i === 1 })));
}

app.startLocal = async (local) => {
  setState('game');
  const { iwad, files } = local;
  // mutators that bring Doom II's things into a Doom 1 game: its stand-ins (randopool.js)
  const standins = local.standins ? app.standinSources(iwad)?.map((s) => s.file) || null : null;
  const args = standins ? [...local.args, '-sdstandins'] : local.args;
  app.current = { iwad, files, args, local, standins };
  app.mouse = local.devices.includes('kbd');
  const eng = await run({ iwad, files, args, standins, xbox: !!settings.xboxLevels });
  if (!eng) return;
  configureLocal(eng, local);
  app.gameWads = new WadStack([new Wad(await iwadFor(iwad, null, files, standins)), ...(await Promise.all(files.map(wad)))]);
  startLocalTouch(local);
  // touch splitscreen's Orientation (screens-local.js): the device held that way where it can be
  if (local.orient) holdOrientation(local.orient);
  pads.start(local.devices.map((d) => (d.startsWith('pad') ? Number(d.slice(3)) : null)));
  app.hadLock = false;
  if (app.mouse) askLock();
};

// A netgame (src/shell/screens-online.js): a fresh engine like any game; the
// room's page decides what follows its end. net: { send, event, exited(code, msg) }.
app.startNetGame = async ({ iwad, files = [], fileEntries = [], args, wadOpts, net, padOwners = ['any'], xbox = true }) => {
  setState('game');
  app.current = null;                  // (no asset swaps: every node must keep the same WADs)
  app.netgame = net;
  // (stand-ins online: Freedoom 2 alone, the same on every node)
  const standins = wadOpts?.standins ? app.standinSources(iwad, { online: true })?.map((s) => s.file) || null : null;
  // (every node: the same E1M10 / MAP33, as far as can be; none if the room's host turned them off)
  if (xbox) await ensureXbox(iwad, { wait: 10000 });
  const eng = await run({ iwad, files, fileEntries, args, wadOpts, net, standins, xbox });
  if (!eng) return null;
  app.records.start(eng, { iwad, files, args, local: padOwners.length > 1 }, { net: true });   // High Scores (deathmatch)
  app.gameWads = new WadStack([new Wad(await iwadFor(iwad, wadOpts, [...files, ...fileEntries], standins)), ...(await Promise.all(files.map((f) => (typeof f === 'string' ? wad(f) : new Wad(f.bytes, f.name))))), ...fileEntries.map((f) => new Wad(f.bytes))]);
  pads.start(padOwners);               // (online splitscreen: a pad per local player)
  touch.start();
  app.hadLock = false;
  if (!touch.active) askLock();
  return eng;
};

// A Chocolate Doom server's game (screens-choco.js): the engine connects first and waits in the
// server's lobby while the shell's own lobby screen shows (state 'lobby': menus up, no input to
// the engine); chocoStarted() turns it into a game when the server's GAMESTART arrives. Plain
// WADs only (no Doom 1 look, no music swap): the server compares the WADs' SHA-1.
app.startChocoEngine = async ({ iwad, files = [], args, net }) => {
  setState('lobby');
  app.current = null;
  app.netgame = net;
  touch.stop();
  pads.stop();
  return run({ iwad, files, args, wadOpts: { assets: false, music: false }, net, melt: false, xbox: false });
};

app.chocoStarted = async ({ iwad, files = [] }) => {
  if (!app.netgame || !app.engine) return;
  setState('game');
  app.mouse = true;
  pads.start(['any']);
  touch.start();
  app.hadLock = false;
  if (!touch.active) askLock();
  const opts = { assets: false, music: false };
  app.gameWads = new WadStack([new Wad(await iwadFor(iwad, opts, files)), ...(await Promise.all(files.map(wad)))]);
};

/** Leave a netgame: tell the others at once, then back to the title loop. */
app.endNetGame = () => {
  if (!app.netgame) return;
  app.netgame = null;
  app.engine?.netQuit();
  app.restartTitle();
};

function engineExited(eng, code, msg) {
  if (eng !== app.engine) return;
  app.engine = null;
  stopSaver();
  eng.stop();
  if (app.netgame) {
    const net = app.netgame;
    app.netgame = null;
    app.restartTitle();
    net.exited?.(code, msg);
    return;
  }
  app.menu.reset(S.main());
  if (code !== 0) {
    console.error('engine error:', msg);
    app.menu.push(S.message('Error', [msg || 'The engine stopped.']));
  }
  app.restartTitle();
}

// ---- pause, resume ---------------------------------------------------------

// While a game run here is paused its frame stands still: show a blurred copy of it in a 2D canvas
// rather than a CSS blur on the WebGL canvas (GPUs leave specks in a filtered, upscaled WebGL canvas).
const snap = document.createElement('canvas');
snap.className = 'pause-snap';
document.getElementById('game').append(snap);
function takeSnap() {
  const src = document.querySelector('#game .engine-canvas');
  if (!src || !src.width || !src.clientWidth) return false;
  const w = Math.max(1, Math.round(src.clientWidth / 2)), h = Math.max(1, Math.round(src.clientHeight / 2));
  snap.width = w; snap.height = h;
  const g = snap.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
  g.filter = 'blur(1.5px) brightness(.5) saturate(.85)';
  try { g.drawImage(src, 0, 0, w, h); } catch { return false; }
  return true;
}
function showSnap(on) {
  document.body.classList.toggle('snap', !!on && takeSnap());
}
let snapTimer = 0;
window.addEventListener('resize', () => {
  if (!document.body.classList.contains('snap')) return;
  clearTimeout(snapTimer);
  snapTimer = setTimeout(() => showSnap(app.state === 'paused'), 700);   // (the engine draws the new size first)
});


function pause() {
  if (app.state !== 'game') return;
  input.releaseAll();
  input.unlock();
  setNeedLock(false);
  setState('paused');
  if (!app.netgame) app.engine?.setPaused(true);   // a netgame's time never stops
  showSnap(!app.netgame);
  app.menu.reset(S.pause());
  app.menu.holdPads();          // the Start press that paused must not pick Resume
}

app.pause = () => pause();

let resumedAt = -1e9;
app.resume = () => {
  if (app.state !== 'paused') return;
  resumedAt = performance.now();
  setState('game');
  app.engine?.setPaused(false);
  pads.resume();                // the button that resumed is not a game press
  if (!touch.active && app.mouse !== false) askLock();
};

app.quitToTitle = ({ finished = false } = {}) => {
  if (app.netgame) { app.netgame.quit?.(); return; }
  stopSaver();
  // one of the Master Levels played by itself and finished: back to their menu
  const ml = finished && (app.current?.files || []).some((f) => /^ml-lv-/.test(f)) ? app.current.iwad : null;
  app.current = null;
  app.menu.reset(S.main());
  if (ml) { app.menu.push(S.newGame()); app.menu.push(S.masterLevels(ml)); }
  app.restartTitle();
};

// The title screen IWAD changed: only the title restarts (a game is left alone).
app.titleChanged = () => { if (app.state === 'title') app.restartTitle(); };

// The Doom 1 look or the music source changed. The title just restarts; a game
// is saved, the engine restarted with the new WADs and the save loaded, so
// play continues where it was (the levels and their textures are the same).
// (Crispy's file number 90, page 10: outside Save Game's 8 pages of 8 slots, file numbers
// page * 10 + 0..7, so a swap never overwrites a player's save)
const SWAP_SLOT = 90;
app.swapAssets = async () => {
  if (app.saver && app.state !== 'title') { app.saver.replay(); return; }    // (the screensaver's level starts again)
  if (app.state === 'title' || !app.current || !app.engine) { if (app.state === 'title') app.restartTitle(); return; }
  const eng = app.engine;
  const path = eng.savePath(SWAP_SLOT);
  try { eng.mod.FS.unlink(path); } catch { /* none yet */ }
  let bytes = null;
  if (eng.save(SWAP_SLOT)) {
    for (let i = 0; i < 40 && !bytes; i++) { await new Promise((r) => setTimeout(r, 50)); bytes = eng.readFile(path); }
  }
  const wasPaused = app.state === 'paused';
  const { iwad, files, args, local, standins = null } = app.current;
  app.records.swapping();                  // (High Scores: the same game goes on in the new engine)
  const next = await run(bytes
    // (its own folder, as app.startSaved: the old engine's may have been that one)
    ? { iwad, files, args: ['-savedir', LOAD_DIR, '-loadgame', String(SWAP_SLOT), ...(standins ? ['-sdstandins'] : [])], extraFiles: [{ path: `${LOAD_DIR}/doomsav${SWAP_SLOT}.dsg`, bytes }], standins }
    : { iwad, files, args, standins });   // no save (e.g. a skirmish, splitscreen): the same game from its start
  if (!next) return;
  if (bytes) app.records.moved(next);
  else app.records.start(next, app.current);
  if (local) configureLocal(next, local);
  if (touch.active) touch.setActive(true);     // (the new engine's touch sets: on again)
  app.gameWads = new WadStack([new Wad(await iwadFor(iwad, null, files, standins)), ...(await Promise.all(files.map(wad)))]);
  next.setPaused(wasPaused);
};

// A saved game in a fresh engine (screens-saves.js): the game's WADs with -loadgame. The save
// goes into its own folder (-savedir), so its path does not depend on the IWAD. args: the saved
// map's plain start, for an asset swap that cannot save (e.g. the player is dead).
const LOAD_DIR = '/sdsaves';
app.startSaved = async (iwad, files, { slot, bytes, args, ep = null }) => {
  setState('game');
  const played = iwad.game || iwad.id;
  if (settings.lastGame?.iwad !== played) update({ lastGame: { ...settings.lastGame, iwad: played } });
  if (settings.theme === 'auto') app.applyTheme();
  app.current = { iwad, files, args, ep };
  app.mouse = true;
  const eng = await run({ iwad, files, args: ['-savedir', LOAD_DIR, '-loadgame', String(slot)],
    extraFiles: [{ path: `${LOAD_DIR}/doomsav${slot}.dsg`, bytes }] });
  if (!eng) return null;
  app.records.start(eng, app.current, { loaded: true });   // High Scores: from the level after this one
  app.gameWads = new WadStack([new Wad(await iwadFor(iwad, null, files)), ...(await Promise.all(files.map(wad)))]);
  touch.start();
  pads.start(['any']);
  app.hadLock = false;
  if (!touch.active) askLock();
  return eng;
};

// Take the mouse. Chrome refuses a new lock for a moment after Esc released
// it; then the game waits behind "click to play" until the next click.
function askLock() {
  if (TEST) return;
  input.lock();
  setTimeout(() => { if (app.state === 'game' && !input.locked && !MOBILE) setNeedLock(true); }, 300);
}

function setNeedLock(on) {
  on = on && app.state === 'game' && !touch.active && app.mouse !== false;
  document.body.classList.toggle('need-lock', on);
  // single-player waits while the mouse is not captured (a netgame never waits)
  if (!app.netgame) app.engine?.setPaused(on || app.state === 'paused');
  if (on && app.themeData) {
    lockHint.replaceChildren(clone(app.themeData.smallText('CLICK TO PLAY', { color: 'white' }), app.menu.scale));
  }
}
document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement) app.hadLock = true; });

// Page actions bound like game keys. The screen size keys zoom the automap
// while it is open (Doom's own '-' and '=' there), else resize the view.
function shellAction(id, down, code) {
  if (id === 'scoreboard') {
    // (splitscreen: the board of the player with the keyboard, else player 1's)
    if (down) app.scoreboard.toggle(Math.max(0, app.current?.local?.devices.indexOf('kbd') ?? 0));
    return undefined;
  }
  if (id === 'quicksave' || id === 'quickload') {
    if (down && app.state === 'game') (id === 'quicksave' ? app.saves?.quickSave() : app.saves?.quickLoad());
    return undefined;
  }
  if (id !== 'sizeup' && id !== 'sizedown') return undefined;
  const automap = app.engine?.running && app.engine.status()[1];
  if (automap) return id === 'sizeup' ? 61 : 45;
  if (down) update({ screenSize: Math.max(3, Math.min(11, settings.screenSize + (id === 'sizeup' ? 1 : -1))) });
  return undefined;
}

app.editTouchLayout = () => touch.edit(() => app.menu.render());
app.touchSettingsChanged = () => { if (touch.active) app.engine?.touchPress(5, settings.autoUse ? 1 : 0); };

// ---- theme ---------------------------------------------------------------

app.applyTheme = async () => {
  const t = await loadTheme(themeName(settings));
  if (t === app.themeData) return;
  app.themeData = t;
  document.documentElement.dataset.theme = t.name;
  document.documentElement.style.setProperty('--tile', t.background ? `url(${t.background})` : 'none');
  app.menu.render();
};

// ---- state, input --------------------------------------------------------

function setState(s) {
  app.state = s;
  if (s === 'title') app.scoreboard?.close();
  document.body.dataset.state = s;
  document.body.classList.toggle('menu-open', s !== 'game');
  if (s !== 'paused') document.body.classList.remove('snap');
  if (s !== 'game') { setNeedLock(false); requestAnimationFrame(padLoop); }
}

window.addEventListener('keydown', (e) => {
  if (touch.editing) {
    if (e.code === 'Escape' || e.code === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); touch.closeEditor(); }
    return;
  }
  if (app.state === 'game' && app.saver) {
    // the screensaver: Esc pauses; other keys do nothing (browser keys still work)
    if (e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); pause(); }
    return;
  }
  if (app.state === 'game') {
    // waiting for the mouse: any key (but Esc) takes the lock back
    if (document.body.classList.contains('need-lock') && e.code !== 'Escape') input.lock();
    return;                                   // DesktopInput handles play keys
  }
  if (app.menu.key(e)) { e.preventDefault(); e.stopImmediatePropagation(); }
}, { capture: true });

function padLoop(now) {
  if (app.state === 'game') return;
  app.menu.pollPads(now);
  requestAnimationFrame(padLoop);
}

// The view follows the window: the engine re-sizes its render ("fill" keeps
// filling) and the menu picks a new pixel scale.
let resizeTimer = 0;
new ResizeObserver(() => {
  app.menu.fit();
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const { width, height } = viewSize();
    app.engine?.resize(width, height);
  }, 120);
}).observe(host);

// Settings apply at once, also inside a running game.
listeners.add(() => {
  app.keymap = keyRemap(settings);
  if (app.engine?.running) app.liveVars = applyLive(app.engine, settings, app.liveVars, viewSize());
});

// General MIDI: once its SoundFont is ready (or failed), the running engine switches synth
// live; the Sound screen shows the download's progress.
app.music = gm;
gm.listeners.add(() => {
  if (app.engine?.running) app.liveVars = applyLive(app.engine, settings, app.liveVars, viewSize());
  app.menu.render();
});

// A game that falls back to Doom's demo loop (e.g. after the last level) is over.
// (and the engine's obituaries get the players' names)
setInterval(() => {
  if (app.state === 'game' && app.engine?.running && app.engine.status()[0] === 3) app.quitToTitle({ finished: true });
  app.scoreboard.sendNames();
}, 500);

// ---- boot ----------------------------------------------------------------

async function boot() {
  document.documentElement.style.setProperty('--dither', ditherUrl());
  preloadEngine();
  if (settings.musicSynth === 'gm') gm.load();     // (from the browser's cache, or downloaded again)
  setState('title');
  app.menu.fit();
  await app.applyTheme();
  app.menu.reset(S.main());
  document.body.classList.add('ready');
  await app.restartTitle();
  window.__shell = app;   // for tests
  // the title is up: now the service worker may fetch the other WADs
  setTimeout(() => offline.keepWads(), 3000);
  app.onlineUI?.fromLink();             // ?join=CODE: straight into that room
}

boot().catch((e) => {
  console.error(e);
  menuEl.textContent = 'ShareDoom could not start: ' + e.message;
});
