// Screen definitions for the shell menu. Each function returns a screen
// object for Menu (see menu.js); `app` supplies actions and state.

import { IWADS, PWADS, SKILLS, UN, UN_SKILL, iwadById, LIMEWAR_INFO, newSeed, parseSeed, seedText } from './catalog.js';
import { settings, update, ACTIONS, GAME_OPTIONS, MUSIC_SYNTHS, resetBindings, cleanName, exportText, parseExport } from './settings.js';
import { gm, SOUNDFONT } from '../engine/music.js';
import { FREEDOOM_CONTRIBUTORS } from './credits-data.js';
import { fullscreen } from './fullscreen.js';
import { onlineScreens } from './screens-online.js';
import { localScreens } from './screens-local.js';
import { botSkillItem } from './screens-rules.js';
import { VERSION } from '../version.js';
import { libraryGames, wadCredits } from './screens-wads.js';
import { isSkirmish } from './rules.js';
import { library, iwadGame, chooseFile } from '../wads/library.js';
import { saveScreens } from './screens-saves.js';
import { crtItems } from './crt.js';
import { scoresScreen } from './screens-scores.js';
import { ORDERS, LEVELS, mlEpisode, mlAvailable } from '../wads/masterlevels.js';
import { gpuInfo } from '../engine/gpu.js';
import { mlMaps } from '../wads/mldata.js';

export function screens(app) {
  const S = {};
  const lib = libraryGames(app, S);     // your own IWADs and PWADs (src/wads/library.js)
  const saves = saveScreens(app, S);    // Save Game / Load Game (screens-saves.js)
  app.saves = saves;                    // (quick save and load keys: main.js shellAction)

  S.main = () => ({
    logo: true,
    big: true,
    items: [
      { type: 'action', label: 'Singleplayer', run: () => app.menu.push(S.newGame()) },
      { type: 'action', label: 'Multiplayer', run: () => app.menu.push(S.multiplayer()) },
      { type: 'action', label: 'Screensaver', run: () => app.startSaver() },
      { type: 'action', label: 'High Scores', run: () => app.menu.push(scoresScreen(app)) },
      { type: 'action', label: 'Options', run: () => app.menu.push(S.options()) },
      { type: 'action', label: 'Credits', run: () => app.menu.push(S.credits()) },
    ],
  });

  S.newGame = () => ({
    title: 'Singleplayer',
    items: () => [
      ...IWADS.map((w) => ({
        type: 'action',
        label: w.title,
        // (episodes that bring their own PWAD, e.g. FreeDM's LIMEWAR, have their own entry below)
        run: () => {
          const eps = w.episodes.filter((e) => !e.files?.length);
          return eps.length > 1 ? app.menu.push(S.episodes({ ...w, episodes: eps })) : S.play(w, eps[0] || w.episodes[0]);
        },
      })),
      ...lib.iwads(),
      { type: 'gap' },
      // (the root is for the games themselves, and LIMEWAR, ShareDoom's own deathmatch episode;
      // add-ons have a folder of their own)
      ...PWADS.map((p) => ({
        type: 'action',
        label: p.author ? `${p.title}  by ${p.author}` : p.title,
        // single-player plays it on its own IWAD (LIMEWAR: FreeDM); "Play on" only when the
        // player has added a commercial IWAD it also runs on (e.g. Doom II)
        run: () => {
          const own = iwadById(p.play || p.bases[0]);
          const extra = commercialBases(p);
          return extra.length ? app.menu.push(S.base(p, own, extra)) : S.play(own, p.episodes[0]);
        },
      })),
      { type: 'gap' },
      { type: 'action', label: 'Add-ons', run: () => app.menu.push(S.addons()) },
      lib.wotd(),
      { type: 'action', label: 'Randomizer', run: () => app.menu.push(S.rando()) },
      saves.loadItem(),
    ],
  });

  // Add-ons: the WADs from the workshop (curated, subscribed, your own), then the workshop itself
  S.addons = () => ({
    title: 'Add-ons',
    items: () => [
      ...lib.pwads(),
      { type: 'gap' },
      lib.tab(),
    ],
  });

  // The commercial IWADs from the player's library a bundled add-on also runs on (MAPxx: Doom II family).
  const commercialBases = (pwad) => {
    try {
      const games = pwad.commercialBases || ['doom2', 'plutonia', 'tnt'];
      return library.list({ kind: 'iwad' }).filter((e) => e.commercial && games.includes(e.game)).map((e) => iwadGame(e));
    } catch (e) { return []; }
  };

  // An add-on game (PWAD): its own IWAD or one of the player's commercial IWADs, then the skill.
  S.base = (pwad, own, extra) => ({
    title: pwad.title,
    items: [
      { type: 'heading', label: 'Play on' },
      ...[own, ...extra].map((g) => ({ type: 'action', label: g.title, run: () => S.play(g, pwad.episodes[0]) })),
    ],
  });

  // ---- the Randomizer: an IWAD (no deathmatch sets), its episode, the skill, then a game
  // where every placed thing may become another (engine/src/doom/sd_rando.c). A Doom 1 game
  // asks first whether Doom II's monsters and items join the pool (their art and sounds from
  // the library's Doom II, Plutonia or TNT, else Freedoom 2: app.standinSources).
  let randoSeedText = '';
  S.rando = () => ({
    title: 'Randomizer',
    items: () => [
      ...IWADS.filter((w) => !w.deathmatch).map((w) => ({ type: 'action', label: w.title, run: () => randoIwad(w) })),
      ...lib.iwads((g) => randoIwad(g), (e) => e.game !== 'freedm'),
      { type: 'gap' },
      { type: 'action', label: 'Add-ons', run: () => app.menu.push(S.randoAddons()) },
      { type: 'gap' },
      { type: 'text', label: 'Seed', max: 12, placeholder: 'Random', get: () => randoSeedText, set: (v) => { randoSeedText = String(v).trim(); } },
    ],
  });
  // The Randomizer on an add-on (curated, subscribed or your own: a campaign, never a deathmatch WAD)
  const randoPlay = (iwad, ep) => app.menu.push(S.skill(iwad, ep, { rando: true }));
  S.randoAddons = () => ({
    title: 'Randomizer',
    items: () => {
      const list = lib.pwads(randoPlay);
      return list.length ? list : [P('No add-ons yet: the WADs workshop is under Singleplayer > Add-ons.', { center: true })];
    },
  });
  // An IWAD's campaigns, its add-on episodes too (No Rest for the Living, SIGIL...) and, for Doom II
  // with all of them, the Master Levels' orders; never a deathmatch
  const randoIwad = (w) => {
    let eps = w.episodes.filter((e) => !e.deathmatch && !e.ml);
    if ((w.game || w.id) === 'doom2' && mlAvailable()) eps = [...eps, ...ORDERS.map((o) => mlEpisode(o.id))];
    return eps.length > 1 ? app.menu.push(S.episodes({ ...w, episodes: eps }, randoPlay)) : randoPlay(w, eps[0] || w.episodes[0]);
  };
  const randoStart = (iwad, ep, skill) => {
    const seed = parseSeed(randoSeedText) ?? newSeed();
    const src = app.standinSources?.(iwad);
    if (!src) { app.startGame(iwad, ep, skill, { rando: { seed } }); return; }
    const from = src.find((s) => s.game !== 'doom') || src[0];
    app.menu.push({
      title: 'Randomizer',
      items: [
        P('Include Doom II monsters and items?', { center: true }),
        P(`Art and sounds from ${from.title}`, { center: true }),
        GAP,
        { type: 'action', label: 'Yes', run: () => app.startGame(iwad, ep, skill, { rando: { seed, standins: true } }) },
        { type: 'action', label: 'No', run: () => app.startGame(iwad, ep, skill, { rando: { seed, standins: false } }) },
      ],
    });
  };

  S.episodes = (iwad, play = S.play) => ({
    titlePic: iwad.id === 'doom1' ? 'M_EPISOD' : null,
    title: 'Which Episode?',
    items: [
      ...iwad.episodes.map((ep, i) => ({
        type: 'action',
        label: ep.author ? `${ep.title}  by ${ep.author}` : ep.title,
        run: () => {
          update({ lastGame: { iwad: iwad.id, episode: i, skill: settings.lastGame.skill } });
          play(iwad, ep);
        },
      })),
    ],
  });

  // A game from the Singleplayer menu: a skirmish (FreeDM, LIMEWAR, the Deathmatch episodes)
  // starts at once on I'm too young to die (the bots have their own skill); the rest asks.
  S.play = (iwad, ep) => (ep.ml === 'menu' ? app.menu.push(S.masterLevels(iwad))
    : isSkirmish(iwad, ep) ? startDeathmatch(iwad, ep) : app.menu.push(S.skill(iwad, ep)));

  // A game's own Deathmatch asks which episode to start from when there is more than one: an ExMy
  // game's episodes (the rotation starts there and goes on through the rest), Doom II's Hell on
  // Earth, No Rest for the Living and the Master Levels (each its own maps; secret maps left out).
  const startDeathmatch = (iwad, ep) => {
    const starts = dmStarts(iwad, ep);
    if (starts.length < 2) return app.startGame(iwad, ep, 0);
    return app.menu.push({
      titlePic: iwad.id === 'doom1' ? 'M_EPISOD' : null,
      title: 'Which Episode?',
      items: starts.map((s) => ({ type: 'action', label: s.title, run: () => app.startGame(iwad, s.ep, 0) })),
    });
  };
  const dmStarts = (iwad, ep) => {
    if (!ep.deathmatch || ep.files?.length || !ep.mapset?.length) return [];
    if (iwad.format === 'ExMy') {
      const eps = [...new Set(ep.mapset.map((n) => Math.floor(n / 10)))];
      return eps.map((e) => {
        const at = ep.mapset.findIndex((n) => Math.floor(n / 10) === e);
        const title = iwad.episodes.find((x) => x.episode === e && !x.deathmatch && !x.files?.length)?.title || `Episode ${e}`;
        return { title, ep: { ...ep, id: `${ep.id}.e${e}`, episode: e, map: 1, mapset: [...ep.mapset.slice(at), ...ep.mapset.slice(0, at)] } };
      });
    }
    const out = [{ title: iwad.episodes.find((x) => !x.deathmatch && !x.files?.length && !x.ml)?.title || iwad.title, ep }];
    const nerve = iwad.episodes.find((x) => x.nerve && x.files?.length);
    if (nerve) {
      out.push({ title: nerve.title, ep: { ...nerve, id: 'doom2.nerve.dm', deathmatch: true, map: 1, mapset: [1, 2, 3, 4, 5, 6, 7, 8] } });
    }
    if (iwad.game === 'doom2' && mlAvailable()) {
      const ml = mlEpisode(ORDERS[0].id);
      const mapset = mlMaps(ORDERS[0].id).map((m) => m.map).filter((n) => n <= 20);
      out.push({ title: 'Master Levels', ep: { ...ml, id: `${ml.id}.dm`, title: 'Master Levels', deathmatch: true, map: mapset[0], mapset } });
    }
    return out;
  };

  // The Master Levels (Doom II's episode once the player has them all, src/wads/masterlevels.js):
  // played through in one of the releases' orders, or one level at a time (back here after it).
  S.masterLevels = (iwad) => ({
    title: 'Master Levels',
    id: 'master-levels',
    items: () => [
      { type: 'heading', label: 'Play through' },
      ...ORDERS.map((o) => ({ type: 'action', label: o.title, run: () => app.menu.push(S.skill(iwad, mlEpisode(o.id))) })),
      { type: 'gap' },
      { type: 'heading', label: 'One level' },
      ...LEVELS.map((l) => ({ type: 'action', label: l.title, run: () => app.menu.push(S.skill(iwad, mlEpisode('lv-' + l.id))) })),
    ],
  });

  // (single player only: Ultra Nightmare is offered here and nowhere else)
  S.skill = (iwad, ep, { rando = false } = {}) => {
    const family = app.theme().name === 'doom' ? 'doom' : 'freedoom';
    const go = (i) => {
      update({ lastGame: { ...settings.lastGame, iwad: iwad.id, skill: i } });
      if (rando) randoStart(iwad, ep, i);
      else app.startGame(iwad, ep, i);
    };
    return {
      titlePic: 'M_SKILL',
      title: 'Choose Skill Level',
      big: true,
      items: [
        ...SKILLS.map((sk, i) => ({ type: 'action', pic: sk.pic, label: sk[family], run: () => go(i) })),
        // Nightmare's own picture after "Ultra" ("Total" before Freedoom's "Mayhem!")
        { type: 'action', pic: SKILLS[4].pic, picPrefix: family === 'doom' ? 'Ultra ' : 'Total ', label: UN[family], run: () => go(UN_SKILL) },
      ],
      selectIndex: Math.min(settings.lastGame.skill, UN_SKILL),
    };
  };

  // Multiplayer: online rooms (screens-online.js); splitscreen and bots join this menu later.
  const online = onlineScreens(app, S);
  S.multiplayer = () => online.multiplayer();

  // The Doom 1 look and the music source change the game's WADs. On the title the attract loop just
  // restarts; a game has to be reloaded (saved and loaded again with the new WADs; a skirmish or
  // splitscreen game, which cannot be saved, starts its map again), so it asks first; and a
  // network game, where every player must load the same WADs, cannot change them at all.
  const wadsLocked = () => !!app.netgame || !!app.current?.rando || !!app.current?.un || !!app.current?.wotd;   // (no saves to reload with)
  const changeWads = (patch) => {
    const inGame = (app.state === 'game' || app.state === 'paused') && !!app.current;
    if (!inGame) { update(patch); app.swapAssets(); if (settings.theme === 'auto') app.applyTheme(); return; }
    const saves = !app.current.local && !(app.current.args || []).includes('-sdrules');   // (a skirmish carries rules)
    app.menu.push({
      title: 'Reload the Game?',
      items: [
        P(saves ? 'This changes the game\'s WADs, so the game reloads: it is saved and loaded again with the change.'
          : 'This changes the game\'s WADs, so the game reloads and its map starts again.', { center: true }),
        GAP,
        { type: 'action', label: 'Reload', run: () => { app.menu.pop(); update(patch); app.swapAssets(); if (settings.theme === 'auto') app.applyTheme(); } },
        { type: 'action', label: 'Cancel', run: () => app.menu.pop() },
      ],
    });
  };

  S.options = () => ({
    titlePic: 'M_OPTTTL',
    title: 'Options',
    items: () => [
      // (the room knows this page by the name it came in with: changed after leaving it)
      { type: 'text', label: 'Player name', get: () => settings.name, set: (v) => update({ name: cleanName(v) }), disabled: !!app.online?.room },
      ...(app.online?.room ? [P('Leave the room to change your name.', { center: true, color: 'gray' })] : []),
      { type: 'choice', label: 'Theme', options: [['auto', 'Auto'], ['doom', 'Doom'], ['freedoom', 'Freedoom'], ['freedm', 'FreeDM']],
        get: () => settings.theme, set: (v) => { update({ theme: v }); app.applyTheme(); } },
      { type: 'choice', label: 'Title screen', options: IWADS.map((w) => [w.id, w.title]),
        get: () => settings.titleIwad, set: (v) => { update({ titleIwad: v }); app.applyTheme(); app.titleChanged(); } },
      { type: 'toggle', label: 'Doom 1 look on Freedoom', get: () => settings.doom1Overlay, disabled: wadsLocked(),
        set: (v) => changeWads({ doom1Overlay: v }) },
      ...(wadsLocked() ? [P(app.netgame ? 'Locked during a network game.' : 'Locked during this run.', { center: true, color: 'gray' })] : []),
      { type: 'gap' },
      { type: 'action', label: 'Game', run: () => app.menu.push(S.game()) },
      { type: 'action', label: 'Video', run: () => app.menu.push(S.video()) },
      { type: 'action', label: 'Sound', run: () => app.menu.push(S.sound()) },
      { type: 'action', label: 'Controls', run: () => app.menu.push(S.controls()) },
      { type: 'action', label: 'App', run: () => app.menu.push(S.app()) },
      { type: 'action', label: 'Import/Export', run: () => app.menu.push(S.transfer()) },
    ],
  });

  // Settings to and from a file or the clipboard (the Android app can't save files).
  const done = (msg) => app.menu.push(S.message('Settings', [msg]));
  const importFrom = (text) => {
    const next = parseExport(text);
    if (!next) return done('Not a ShareDoom settings file.');
    const { doom1Overlay, music, musicSynth, ...rest } = next;
    const title = settings.titleIwad;
    update(rest);
    app.applyTheme();
    if (settings.titleIwad !== title) app.titleChanged();
    if (musicSynth !== settings.musicSynth) chooseSynth(musicSynth);
    const wads = {};
    if (doom1Overlay !== settings.doom1Overlay) wads.doom1Overlay = doom1Overlay;
    if (music !== settings.music) wads.music = music;
    if (Object.keys(wads).length && !wadsLocked()) { app.menu.pop(); changeWads(wads); return; }
    done(Object.keys(wads).length ? 'Imported. The Doom 1 look and music stay as they are in this game.' : 'Imported.');
  };
  S.transfer = () => ({
    title: 'Import/Export',
    items: () => [
      { type: 'action', label: 'Export to file', run: () => {
        const url = URL.createObjectURL(new Blob([exportText()], { type: 'application/json' }));
        const a = Object.assign(document.createElement('a'), { href: url, download: 'sharedoom-settings.json' });
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      } },
      { type: 'action', label: 'Import from file', run: async () => {
        const file = await chooseFile('.json,application/json');
        if (file) importFrom(file.size < 1e6 ? await file.text() : '');
      } },
      { type: 'action', label: 'Copy to clipboard', run: async () => {
        try { await navigator.clipboard.writeText(exportText()); done('Copied.'); } catch { done('The clipboard is not available.'); }
      } },
      { type: 'action', label: 'Paste from clipboard', run: async () => {
        let text;
        try { text = await navigator.clipboard.readText(); } catch { return done('The clipboard is not available.'); }
        importFrom(text);
      } },
    ],
  });

  // Crispy Doom's own options and the vanilla fixes, applied at once.
  S.game = () => ({
    title: 'Game',
    items: () => [
      // (E1M10 Sewers and MAP33 Betray: off, no game has them and rooms this player hosts leave them out)
      { type: 'toggle', label: 'Enable Xbox Levels', get: () => settings.xboxLevels, set: (v) => update({ xboxLevels: v }) },
      { type: 'heading', label: 'Skirmish', left: true },
      botSkillItem(() => settings.botSkill, (v) => update({ botSkill: v })),
      { type: 'heading', label: 'Online', left: true },
      { type: 'toggle', label: 'Warn about custom WADs', get: () => settings.warnCustomWads, set: (v) => update({ warnCustomWads: v }) },
      ...GAME_OPTIONS.map(([name, label, options]) => (options
      ? { type: 'choice', label, options, get: () => settings.game[name],
          set: (v) => update({ game: { ...settings.game, [name]: v } }) }
      : { type: 'heading', label: name, left: true })),
    ],
  });

  S.video = () => ({
    title: 'Video',
    items: () => [
      ...(fullscreen.supported ? [{ type: 'toggle', label: 'Fullscreen', get: () => fullscreen.on,
        set: (v) => fullscreen.set(v).then(() => app.menu.render()) }] : []),
      { type: 'choice', label: 'Aspect ratio',
        options: [['fill', 'Fill window'], ['16:9', '16:9'], ['16:10', '16:10'], ['21:9', '21:9'], ['4:3', 'Original 4:3']],
        get: () => settings.aspect, set: (v) => update({ aspect: v }) },
      // (Light draws a smaller picture the screen scales up, for machines without a graphics
      // driver; Auto: light on a software renderer, src/engine/gpu.js)
      { type: 'choice', label: 'Quality', options: [['auto', `Auto (${gpuInfo().software ? 'light' : 'full'})`], ['high', 'Full'], ['low', 'Light']],
        get: () => settings.videoQuality, set: (v) => update({ videoQuality: v }) },
      { type: 'toggle', label: 'High resolution', get: () => settings.hires, set: (v) => update({ hires: v }) },
      { type: 'toggle', label: 'Smooth framerate', get: () => settings.uncapped, set: (v) => update({ uncapped: v }) },
      { type: 'toggle', label: 'Crosshair', get: () => settings.crosshair, set: (v) => update({ crosshair: v }) },
      // (as Zandronum's Bloodied screen brightness: 0 none, 10 the full red)
      { type: 'slider', label: 'Damage flash', min: 0, max: 10, get: () => settings.damageFlash, set: (v) => update({ damageFlash: v }) },
      { type: 'slider', label: 'Screen size', min: 3, max: 11, get: () => settings.screenSize, set: (v) => update({ screenSize: v }) },
      ...crtItems(app),
    ],
  });

  S.sound = () => ({
    titlePic: 'M_SVOL',
    title: 'Sound Volume',
    items: () => [
      { type: 'slider', label: 'Sound effects', min: 0, max: 15, get: () => settings.sfxVolume, set: (v) => update({ sfxVolume: v }) },
      { type: 'slider', label: 'Music', min: 0, max: 15, get: () => settings.musicVolume, set: (v) => update({ musicVolume: v }) },
      // (Doom's music on Freedoom comes with the Doom 1 look)
      { type: 'choice', label: 'Music', options: [['doom', 'Doom'], ['freedoom', 'Freedoom']], disabled: wadsLocked() || !settings.doom1Overlay,
        get: () => settings.music, set: (v) => changeWads({ music: v }) },
      // (a local choice, also in a network game: it changes no WAD and applies at once)
      { type: 'dropdown', label: 'Music synth', options: MUSIC_SYNTHS, get: () => settings.musicSynth, set: (v) => chooseSynth(v) },
      ...synthStatus(),
      { type: 'toggle', label: 'Menu sounds', get: () => settings.uiSounds, set: (v) => update({ uiSounds: v }) },
    ],
  });

  // General MIDI needs its SoundFont: asked once before the download, then kept in the browser.
  const chooseSynth = async (v) => {
    if (v !== 'gm' || gm.ready || gm.state === 'loading' || (await gm.cached())) {
      update({ musicSynth: v });
      if (v === 'gm') loadGm('opl3');
      return;
    }
    const before = settings.musicSynth;
    app.menu.push({
      title: 'General MIDI',
      items: [
        P(`Download the SoundFont? (${Math.round(SOUNDFONT.size / 1e6)} MB, once)`, { center: true }),
        GAP,
        { type: 'action', label: 'Download', run: () => { app.menu.pop(); update({ musicSynth: 'gm' }); loadGm(before); } },
        { type: 'action', label: 'Cancel', run: () => app.menu.pop() },
      ],
    });
  };
  const loadGm = (fallback) => gm.load().then((ok) => {
    if (ok || settings.musicSynth !== 'gm') return;
    update({ musicSynth: fallback === 'gm' ? 'opl3' : fallback });
    app.menu.push(S.message('General MIDI', ['The SoundFont could not be downloaded.', 'The music stays on OPL.']));
  });
  const synthStatus = () => {
    if (settings.musicSynth !== 'gm' || gm.ready) return [];
    const text = gm.state === 'loading' ? `Downloading the SoundFont: ${Math.round(gm.progress * 100)}%`
      : gm.state === 'failed' ? 'No SoundFont: playing OPL3.' : '';
    return text ? [P(text, { center: true, color: 'gray' })] : [];
  };

  S.controls = () => ({
    title: 'Controls',
    items: () => [
      { type: 'slider', label: 'Mouse speed', min: 0, max: 20, get: () => settings.mouseSensitivity, set: (v) => update({ mouseSensitivity: v }) },
      { type: 'toggle', label: 'Mouse look', get: () => settings.mouseLook, set: (v) => update({ mouseLook: v }) },
      { type: 'toggle', label: 'Invert mouse Y', get: () => settings.invertY, set: (v) => update({ invertY: v }) },
      { type: 'toggle', label: 'Always run', get: () => settings.autorun, set: (v) => update({ autorun: v }) },
      { type: 'gap' },
      { type: 'action', label: 'Key bindings', run: () => app.menu.push(S.bindings()) },
      { type: 'action', label: 'Gamepad', run: () => app.menu.push(S.gamepad()) },
      { type: 'action', label: 'Touch controls', run: () => app.menu.push(S.touch()) },
    ],
  });

  // As the Controls and Settings screens of Doom Classic for iOS.
  const size = (v) => 64 + v * 8;                 // stick size 64..128 in 9 steps
  const sizeStep = (v) => Math.round((v - 64) / 8);
  const askMotion = async () => {
    // iOS Safari only reports tilt after asking, from a tap.
    const DM = window.DeviceMotionEvent;
    if (DM?.requestPermission) { try { await DM.requestPermission(); } catch { /* denied */ } }
  };
  S.touch = () => ({
    title: 'Touch Controls',
    items: () => [
      { type: 'choice', label: 'Touch controls', options: [['auto', 'On touch screens'], ['on', 'Always'], ['off', 'Off']],
        get: () => settings.touchControls, set: (v) => update({ touchControls: v }) },
      { type: 'choice', label: 'Layout',
        options: [[0, 'Single thumbpad'], [1, 'Dual thumbpad'], [2, 'Direction wheel'], [3, 'Modern (swipe look)']],
        get: () => settings.touchScheme, set: (v) => update({ touchScheme: v, touchLayout: null }) },
      { type: 'action', label: 'Move the controls', run: () => app.editTouchLayout() },
      { type: 'gap' },
      { type: 'slider', label: 'Move stick size', min: 0, max: 8,
        get: () => sizeStep(settings.touchMoveSize), set: (v) => update({ touchMoveSize: size(v) }) },
      { type: 'slider', label: 'Turn stick size', min: 0, max: 8, disabled: settings.touchScheme === 3,
        get: () => sizeStep(settings.touchTurnSize), set: (v) => update({ touchTurnSize: size(v) }) },
      { type: 'slider', label: 'Look speed', min: 1, max: 10, disabled: settings.touchScheme !== 3,
        get: () => settings.touchLook, set: (v) => update({ touchLook: v }) },
      // (each slider sets only its own value)
      { type: 'slider', label: 'Tilt move speed', min: 0, max: 10, get: () => settings.tiltMove,
        set: (v) => { if (v && !settings.tiltMove) askMotion(); update({ tiltMove: v }); } },
      { type: 'slider', label: 'Tilt turn speed', min: 0, max: 10, get: () => settings.tiltTurn,
        set: (v) => { if (v && !settings.tiltTurn) askMotion(); update({ tiltTurn: v }); } },
      { type: 'gap' },
      { type: 'toggle', label: 'Center sticks', disabled: settings.touchScheme === 3, get: () => settings.centerSticks, set: (v) => update({ centerSticks: v }) },
      { type: 'toggle', label: 'Ramp turn', disabled: settings.touchScheme === 3, get: () => settings.rampTurn, set: (v) => update({ rampTurn: v }) },
      { type: 'toggle', label: 'Auto use', get: () => settings.autoUse, set: (v) => { update({ autoUse: v }); app.touchSettingsChanged(); } },
      { type: 'toggle', label: 'Show controls', get: () => settings.drawControls, set: (v) => update({ drawControls: v }) },
      { type: 'slider', label: 'Controls opacity', min: 1, max: 10, get: () => settings.touchOpacity, set: (v) => update({ touchOpacity: v }) },
      { type: 'toggle', label: 'Scoreboard button', get: () => settings.touchScoreboard, set: (v) => update({ touchScoreboard: v }) },
    ],
  });

  S.bindings = () => ({
    title: 'Key Bindings',
    hint: 'ENTER REBIND - DEL CLEAR - ESC BACK',
    items: () => [
      ...ACTIONS.map(([id, label]) => ({
        type: 'bind', label,
        get: () => settings.bindings[id],
        set: (slot, code) => {
          const b = { ...settings.bindings };
          // A key does one thing: remove it from any other action first.
          if (code) for (const k of Object.keys(b)) b[k] = b[k].map((c) => (c === code ? '' : c));
          const mine = [...b[id]];
          mine[slot] = code;
          b[id] = mine;
          update({ bindings: b });
        },
      })),
      { type: 'gap' },
      { type: 'action', label: 'Reset to defaults', run: () => { resetBindings(); app.menu.render(); } },
    ],
  });

  // ---- credits: one page per game ----------------------------------------

  // text pages: paragraphs centred unless they say otherwise
  const page = (title, items) => ({ title, page: true, items: items.map((it) => (it && it.type === 'para' && it.center === undefined ? { ...it, center: true } : it)) });
  const H = (label) => ({ type: 'heading', label });
  const P = (text, extra = {}) => ({ type: 'para', text, ...extra });
  const GAP = { type: 'gap' };
  const RULE = { type: 'rule' };

  S.credits = () => ({
    title: 'Credits',
    items: [
      { type: 'action', label: 'ShareDoom', run: () => app.menu.push(S.creditsShareDoom()) },
      { type: 'action', label: 'Doom Shareware', run: () => app.menu.push(S.creditsDoom()) },
      { type: 'action', label: 'Freedoom: Phase 1 and 2', run: () => app.menu.push(S.creditsFreedoom('freedoom2', 'Freedoom')) },
      { type: 'action', label: 'FreeDM', run: () => app.menu.push(S.creditsFreedoom('freedm', 'FreeDM')) },
      { type: 'action', label: 'LIMEWAR', run: () => app.menu.push(S.creditsLimewar()) },
      { type: 'action', label: 'Add-on WADs', run: () => app.menu.push(wadCredits()) },
      { type: 'gap' },
      { type: 'action', label: 'Licenses', run: () => app.menu.push(S.licences()) },
    ],
  });

  S.creditsShareDoom = () => page('ShareDoom', [
    P('Made by Vio.', { center: true, color: 'gold' }),
    P(VERSION === 'dev' ? 'Development copy.' : `Version ${VERSION}.`, { center: true }),
    RULE,
    H('Engine'),
    P('Crispy Doom by Fabian Greffrath, from Chocolate Doom by Simon Howard and the Doom source by id Software.'),
    H('Bots, teams and CTF'),
    P('From Doom 64 Splitscreen by Vio.'),
    H('Randomizer'),
    P('From PsyDoomX by Vio. Nightmare look from PsyDoom by BodbDearg, with PSXDOOM-RE by Erick194.'),
    H('Touch controls'),
    P('Based on Doom Classic for iOS by id Software.'),
    H('Music'),
    P('OPL3 emulation: Nuked OPL3 by Alexey Khokholov.'),
    P('DMXOPL3 instrument bank by sneakernets.'),
    P('General MIDI: SpessaSynth by Spessasus, TimGM6mb by Tim Brechbill.'),
    H('Built with'),
    P('Emscripten, WebAssembly and SDL2.'),
  ]);

  S.creditsDoom = () => page('Doom', [
    { type: 'picture', canvas: () => app.picture('doom1', 'CREDIT') },
    GAP,
    P('Doom Shareware (c) 1993 id Software.', { center: true, color: 'gold' }),
    P('Knee-Deep in the Dead, the shareware episode, shared unmodified.', { center: true }),
  ]);

  S.creditsFreedoom = (iwadId, name) => page(name, [
    { type: 'picture', canvas: () => app.picture(iwadId, 'CREDIT') },
    GAP,
    P(`${name} is by the Freedoom project and its contributors. BSD-style license.`, { center: true, color: 'gold' }),
    P('freedoom.github.io', { center: true }),
    RULE,
    H('Contributors'),
    { type: 'info', lines: FREEDOOM_CONTRIBUTORS, color: 'white' },
  ]);

  S.creditsLimewar = () => {
    const lw = LIMEWAR_INFO;
    return page('LIMEWAR', [
      P('A deathmatch level set by Vio.', { center: true, color: 'gold' }),
      RULE,
      H('Levels'),
      { type: 'info', lines: lw.maps.map(([n, title]) => `MAP${String(n).padStart(2, '0')}  ${title}`) },
      RULE,
      H('Music'),
      P('Remixes and covers by SilentZorah (ZoraSoft.net).'),
    ]);
  };

  S.licences = () => page('Licenses', [
    H('ShareDoom'),
    P('GNU GPL 3. Crispy Doom and Chocolate Doom: GPL 2 or later. Bots, teams, CTF and mutators from Doom 64 Splitscreen by Vio: GPL 3.', { center: true }),
    H('Freedoom and FreeDM'),
    P('BSD-style license.', { center: true }),
    H('Doom Shareware'),
    P('(C) id Software. Shareware, shared unmodified.', { center: true }),
    H('LIMEWAR'),
    P('By Vio. Free to share and change, with credit.', { center: true }),
    H('Music synths'),
    P('DMXOPL3 by sneakernets: MIT.', { center: true }),
    P('SpessaSynth by Spessasus: Apache 2.0.', { center: true }),
    P('TimGM6mb by Tim Brechbill and David Bolton: GPL 2.', { center: true }),
    H('Country flags'),
    P('country-flag-icons by catamphetamine: MIT.', { center: true }),
  ]);
  S.pause = () => ({
    titlePic: 'M_PAUSE',
    title: 'Paused',
    big: true,
    onBack: () => { app.resume(); return false; },
    items: [
      { type: 'action', label: 'Resume', run: () => app.resume() },
      { type: 'action', label: 'Options', run: () => app.menu.push(S.options()) },
      ...saves.pauseItems(),            // (plain single-player games only)
      // (in a room: the host's ends the game for everyone, back to the lobby; a member's leaves it alone)
      ...(app.netgame?.isHost
        ? [{ type: 'action', label: app.netgame.isHost() ? 'Return to Lobby' : 'Back to the Room', run: () => app.quitToTitle() }]
        : [{ type: 'action', label: 'Quit Game', pic: 'M_QUITG', run: () => app.quitToTitle() }]),
      ...runInfo(),
    ],
  });
  // Ultra Nightmare and the Randomizer's seed, under the pause menu
  const runInfo = () => {
    const c = app.current;
    if (!c || (!c.un && !c.rando)) return [];
    const parts = [c.un ? 'Ultra Nightmare' : null, c.rando ? `Seed ${seedText(c.rando.seed)}` : null].filter(Boolean);
    return [GAP, P(parts.join('   '), { center: true, color: c.un ? 'red' : 'gray' })];
  };

  S.message = (title, lines) => ({ title, items: [{ type: 'info', lines }] });

  localScreens(app, S);
  return S;
}
