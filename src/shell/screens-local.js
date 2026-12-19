// Local multiplayer (splitscreen) setup and the gamepad options. Adds
// S.splitscreen, S.gamepad and S.padBindings to the shell's screens.

import { IWADS, PWADS, SKILLS, iwadById, gameArgs } from './catalog.js';
import { settings, update, PAD_ACTIONS, PAD_SET, resetPadBindings, cleanName } from './settings.js';import { GamepadInput } from '../input/gamepad.js';
import { makeRules, BOT_SKILLS, isTeamMode, teamsOf, slotTeams, STANDIN_MUTATORS } from './rules.js';
import { DOOM1_GAMES } from '../wad/randopool.js';
import { mutatorItems, CAPTURE_LIMITS } from './screens-rules.js';

/** Every game a local match can be played on: IWAD episodes and add-ons on each base. */
export function localGames() {
  const games = [];
  for (const w of IWADS) {
    w.episodes.forEach((ep, i) => games.push({
      key: `${w.id}:${i}`, iwad: w, ep,
      label: w.episodes.length > 1 ? `${w.title}: ${ep.title}` : w.title,
      deathmatch: !!(w.deathmatch || ep.deathmatch),
    }));
  }
  for (const p of PWADS) {
    for (const base of p.bases) {
      const iwad = iwadById(base);
      if (iwad.episodes.includes(p.episodes[0])) continue;   // already one of its episodes (LIMEWAR on FreeDM)
      games.push({ key: `${p.id}@${base}`, iwad, ep: p.episodes[0], label: `${p.title} on ${iwad.title}`, deathmatch: !!p.episodes[0].deathmatch });
    }
  }
  return games;
}

/** The maps of a game: [number, label]. */
export function localMaps(g) {
  if (g.ep.maps) return g.ep.maps.map(([n, title]) => [n, `MAP${String(n).padStart(2, '0')} ${title}`]);
  if (g.iwad.format === 'ExMy') return Array.from({ length: 9 }, (_, i) => [i + 1, `E${g.ep.episode}M${i + 1}`]);
  return Array.from({ length: 32 }, (_, i) => [i + 1, `MAP${String(i + 1).padStart(2, '0')}`]);
}

/**
 * Everything the shell needs to start a local match from a setup
 * (settings.local): engine arguments and each player's device.
 */
/**
 * Another local player in an online room is offered on computers, not on phones and tablets (a
 * touch screen with no mouse or trackpad): online, touch drives one player only. (Splitscreen on
 * this screen is everywhere: on a phone every touch player gets controls in their own view.)
 */
export const splitscreenAvailable = () =>
  !(matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches);

export function localStart(setup) {
  const games = localGames();
  const g = games.find((x) => x.key === setup.game) || games[0];
  const maps = localMaps(g);
  const map = maps.some(([n]) => n === setup.map) ? setup.map : maps[0][0];
  const n = setup.players;
  // the shared rules (rules.js -> sd_rules): mode, limits, bots in the free slots, teams
  // (the players' choices; bots fill the smallest team), mutators
  const rules = makeRules({
    mode: { coop: 'coop', dm: 'deathmatch', altdeath: 'altdeath', tdm: 'tdm', ctf: 'ctf' }[setup.mode],
    fraglimit: setup.mode !== 'coop' ? setup.fraglimit : 0,
    timelimit: setup.timelimit,
    bots: Math.min(setup.bots, 4 - n), botskill: setup.botskill,
    capturelimit: setup.capturelimit ?? 5,
    team: slotTeams(setup.mode, [0, 1, 2, 3].map((i) => (i < n ? setup.teams?.[i] : null)), [0, 1, 2, 3].map((i) => i >= n)),
    mutators: setup.mutators || 0, seed: (Math.random() * 0x7fffffff) | 0,
  });
  const args = [...gameArgs(g.iwad, { ...g.ep, map }, setup.skill, { rules }), '-sdlocal', String(n)];
  if (!setup.monsters) args.push('-nomonsters');
  const devices = setup.devices.slice(0, n);
  // Facing (2 players, one with touch): player 2's view and touch controls turned 180 degrees
  const facing = n === 2 && devices.includes('touch') && setup.facing !== false;
  // Orientation (2 players, one with touch): Portrait, the phone upright, a player at either end, one
  // view above the other; Landscape, the two views as Two views says; Auto: as the screen is held now
  const orient = n === 2 && devices.includes('touch') ? setup.orient || 'auto' : null;
  const upright = orient === 'portrait' || (orient === 'auto' && innerHeight > innerWidth);
  const side = upright ? false : setup.side;
  // (mutators that may place Doom II's things: a Doom 1 game gets its stand-ins, main.js)
  const standins = !!(rules.mutators & STANDIN_MUTATORS) && DOOM1_GAMES.includes(g.iwad.game || g.iwad.id);
  return { iwad: g.iwad, files: g.ep.files || [], args, devices, names: setup.names.slice(0, n), side, facing, orient, standins };
}

/** Why a setup cannot start, or null. */
export function localProblem(setup) {
  const devices = setup.devices.slice(0, setup.players);
  // (touch is shared: every touch player has their own controls in their own view)
  const dup = devices.find((d, i) => d !== 'touch' && devices.indexOf(d) !== i);
  if (dup) return 'Two players have the same controller. Give every player their own.';
  return null;
}

const DEVICE_LABEL = { kbd: 'Keyboard + mouse', touch: 'Touch screen' };
/** Touch for every player on a touch screen (else player 1 only, as before). */
const touchScreen = () => matchMedia('(any-pointer: coarse)').matches || navigator.maxTouchPoints > 0;

export function localScreens(app, S) {
  const set = (patch) => update({ local: { ...settings.local, ...patch } });
  const padLabel = (i) => {
    const p = GamepadInput.pads().find((x) => x.index === i);
    return `Gamepad ${i + 1}${p ? '' : ' (none)'}`;
  };

  S.splitscreen = () => ({
    title: 'Splitscreen',
    items: () => {
      const L = settings.local;
      const games = localGames();
      const g = games.find((x) => x.key === L.game) || games[0];
      const maps = localMaps(g);
      const family = app.theme().name === 'doom' ? 'doom' : 'freedoom';
      const items = [
        { type: 'choice', label: 'Players', options: [[2, '2'], [3, '3'], [4, '4']],
          get: () => settings.local.players, set: (v) => set({ players: v }) },
      ];
      for (let i = 0; i < L.players; i++) {
        const options = [['kbd', DEVICE_LABEL.kbd], ...[0, 1, 2, 3].map((k) => [`pad${k}`, padLabel(k)])];
        if (i === 0 || touchScreen() || settings.local.devices[i] === 'touch') options.push(['touch', DEVICE_LABEL.touch]);
        items.push(
          { type: 'heading', label: `Player ${i + 1}`, left: true },
          { type: 'choice', label: 'Controller', options,
            get: () => settings.local.devices[i],
            set: (v) => { const d = [...settings.local.devices]; d[i] = v; set({ devices: d }); } },
          { type: 'text', label: 'Name',
            get: () => settings.local.names[i],
            set: (v) => { const d = [...settings.local.names]; d[i] = cleanName(v); set({ names: d }); } },
        );
        if (isTeamMode(L.mode)) {
          items.push({ type: 'choice', label: 'Team', id: `team-${i}`, options: teamsOf(L.mode),
            get: () => settings.local.teams[i] & (L.mode === 'ctf' ? 1 : 3),
            set: (v) => { const d = [...settings.local.teams]; d[i] = v; set({ teams: d }); } });
        }
      }
      items.push(
        { type: 'gap' },
        { type: 'choice', label: 'Game', options: games.map((x) => [x.key, x.label]),
          get: () => g.key,
          set: (v) => {
            const ng = games.find((x) => x.key === v);
            set({ game: v, map: localMaps(ng)[0][0], mode: ng.deathmatch ? 'dm' : settings.local.mode });
          } },
        { type: 'choice', label: 'Map', options: maps,
          get: () => (maps.some(([n]) => n === settings.local.map) ? settings.local.map : maps[0][0]),
          set: (v) => set({ map: v }) },
        { type: 'choice', label: 'Mode', options: [['coop', 'Co-op'], ['dm', 'Deathmatch'], ['altdeath', 'Deathmatch 2.0'], ['tdm', 'Team DM'], ['ctf', 'CTF']],
          get: () => settings.local.mode, set: (v) => set({ mode: v }) },
        { type: 'choice', label: 'Skill', options: SKILLS.map((sk, i) => [i, sk[family]]),
          get: () => settings.local.skill, set: (v) => set({ skill: v }) },
        { type: 'toggle', label: 'Monsters', get: () => settings.local.monsters, set: (v) => set({ monsters: v }) },
      );
      if (L.mode === 'ctf') {
        items.push({ type: 'choice', label: 'Capture limit', options: CAPTURE_LIMITS,
          get: () => settings.local.capturelimit, set: (v) => set({ capturelimit: v }) });
      } else if (L.mode !== 'coop') {
        items.push({ type: 'choice', label: 'Frag limit',
          options: [0, 5, 10, 15, 20, 30, 50, 100].map((v) => [v, v ? String(v) : 'None']),
          get: () => settings.local.fraglimit, set: (v) => set({ fraglimit: v }) });
      }
      items.push(
        { type: 'choice', label: 'Time limit',
          options: [0, 5, 10, 15, 20, 30, 60].map((v) => [v, v ? `${v} min` : 'None']),
          get: () => settings.local.timelimit, set: (v) => set({ timelimit: v }) },
      );
      if (L.players < 4) {
        items.push(
          { type: 'slider', label: 'Bots', min: 0, max: 4 - L.players,
            get: () => Math.min(settings.local.bots, 4 - settings.local.players), set: (v) => set({ bots: v }) },
          { type: 'choice', label: 'Bot skill', options: BOT_SKILLS,
            get: () => settings.local.botskill, set: (v) => set({ botskill: v }) },
        );
      }
      if (L.players === 2) {
        items.push({ type: 'choice', label: 'Two views', options: [[false, 'Top and bottom'], [true, 'Side by side']],
          get: () => settings.local.side, set: (v) => set({ side: v }) });
        // touch players around a phone lying flat: player 2 across the table, view turned to them
        if (L.devices.slice(0, 2).includes('touch')) {
          items.push({ type: 'choice', label: 'Seats', id: 'facing', options: [[true, 'Facing'], [false, 'Same way']],
            get: () => settings.local.facing, set: (v) => set({ facing: v }) });
          // the phone upright, a player at either end (one view above the other), or on its side
          items.push({ type: 'choice', label: 'Orientation', id: 'orient', options: [['auto', 'Auto'], ['portrait', 'Portrait'], ['landscape', 'Landscape']],
            get: () => settings.local.orient, set: (v) => set({ orient: v }) });
        }
      }
      items.push({ type: 'heading', label: 'Mutators', left: true },
        ...mutatorItems(() => settings.local.mutators, (v) => set({ mutators: v })));
      items.push(
        { type: 'gap' },
        { type: 'action', label: 'Start', run: () => {
          const problem = localProblem(settings.local);
          if (problem) app.menu.push(S.message('Splitscreen', [problem]));
          else app.startLocal(localStart(settings.local));
        } },
      );
      return items;
    },
  });

  S.gamepad = () => ({
    title: 'Gamepad',
    items: () => [
      { type: 'slider', label: 'Turn speed', min: 1, max: 10, get: () => settings.padTurn, set: (v) => update({ padTurn: v }) },
      { type: 'slider', label: 'Look speed', min: 1, max: 10, get: () => settings.padLook, set: (v) => update({ padLook: v }) },
      { type: 'slider', label: 'Stick dead zone', min: 0, max: 10, get: () => settings.padDeadzone, set: (v) => update({ padDeadzone: v }) },
      { type: 'toggle', label: 'Look with right stick', get: () => settings.mouseLook, set: (v) => update({ mouseLook: v }) },
      { type: 'toggle', label: 'Invert look', get: () => settings.padInvertY, set: (v) => update({ padInvertY: v }) },
      { type: 'gap' },
      // (Auto: from the pad's name; Nintendo pads put B at the bottom, A on the right)
      { type: 'choice', label: 'Layout', options: [['auto', 'Auto'], ['standard', 'Standard'], ['nintendo', 'Nintendo']],
        get: () => settings.padType, set: (v) => update({ padType: v }) },
      { type: 'action', label: 'Button bindings', run: () => app.menu.push(S.padBindings()) },
    ],
  });

  // The binding set of the connected pad's layout (or the forced one), its buttons by its labels.
  S.padBindings = () => {
    const kind = () => GamepadInput.shownKind(settings);
    const key = () => PAD_SET[kind()];
    return {
      title: 'Gamepad Buttons',
      items: () => [
        { type: 'info', lines: [kind() === 'nintendo' ? 'Nintendo layout' : 'Standard layout'], color: 'gray' },
        ...PAD_ACTIONS.map(([id, label]) => ({
          type: 'bind', pad: true, label, padKind: kind(),
          get: () => settings[key()][id],
          set: (slot, code) => {
            const b = { ...settings[key()] };
            if (code) for (const k of Object.keys(b)) b[k] = b[k].map((c) => (c === code ? '' : c));
            const mine = [...b[id]];
            mine[slot] = code;
            b[id] = mine;
            update({ [key()]: b });
          },
        })),
        { type: 'gap' },
        { type: 'action', label: 'Reset to defaults', run: () => { resetPadBindings(kind()); app.menu.render(); } },
      ],
    };
  };

  return S;
}
