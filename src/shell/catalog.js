// The games ShareDoom ships: IWADs and their episodes. An episode can bring its
// own PWAD: LIMEWAR is an episode of FreeDM (limewar.wad on freedm.wad).
// Commercial IWADs (COMMERCIAL_IWADS) are never shipped: they appear once the
// player adds their own copy (src/wads/library.js). Every episode has an `id`
// (a room's game.episode, docs/ROUND2.md).

import { isSkirmish, skirmishRules, rulesArgs } from './rules.js';
import { ML_EPISODES } from '../wads/mldata.js';
import { NERVE_EPISODE as NERVE } from '../wads/nerve.js';

// LIMEWAR by Vio: a deathmatch set for Doom 2, its own game in the list,
// played on a Doom 2 IWAD (Freedoom: Phase 2 or FreeDM here). Order is
// MAP01-11, then 31 and 32 (its MAPINFO points MAP31 at a missing MAP16).
// Skirmish rotation: MAP01-11 then 31; MAP32 is a secret map, never in it.
const LIMEWAR = {
    id: 'limewar', title: 'LIMEWAR', author: 'Vio', files: ['limewar.wad'], map: 1, deathmatch: true,
    mapset: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 31],
    maps: [
      [1, 'Hangway'], [2, 'Candlelight Virgil'], [3, 'Dwayne Go!'], [4, 'Barrels and Buckshot'],
      [5, 'Too Far'], [6, 'Twelve-Gauge Terrace'], [7, 'Alive Complex'], [8, 'Slime Time'],
      [9, "Satan's Coney Island Disco Palace"], [10, 'Sewers of Betrayal'],
      [11, "Costanza's Canyon"], [31, 'Call of the Aardwolf'], [32, 'Oops, All Entryway!'],
    ],
    credits: [
      'Maps by Vio.',
      'Music: remixes and covers by SilentZorah (ZoraSoft.net).',
    ],
};

// A game's own levels as a Deathmatch episode: started from Singleplayer it is a skirmish like
// FreeDM's (25 frags or 10 minutes, three bots, the maps looping). Secret maps (ExMy M9,
// MAP31/32) stay out of the rotation, as with LIMEWAR's MAP32.
function DM_EXMY(id, episodes) {
  return { id: `${id}.dm`, title: 'Deathmatch', episode: episodes[0], map: 1, deathmatch: true,
    mapset: episodes.flatMap((e) => Array.from({ length: 8 }, (_, i) => e * 10 + i + 1)) };
}

export const IWADS = [
  {
    id: 'doom1', file: 'doom1.wad', title: 'Doom Shareware', short: 'Doom SW', theme: 'doom', format: 'ExMy',
    episodes: [
      { id: 'doom1.e1', title: 'Knee-Deep in the Dead', episode: 1, map: 1,
        names: ['Hangar', 'Nuclear Plant', 'Toxin Refinery', 'Command Control', 'Phobos Lab', 'Central Processing',
          'Computer Station', 'Phobos Anomaly', 'Military Base'] },
      DM_EXMY('doom1', [1]),
    ],
  },
  {
    id: 'freedoom1', file: 'freedoom1.wad', title: 'Freedoom: Phase 1', short: 'Freedoom 1', theme: 'freedoom', format: 'ExMy',
    episodes: [
      { id: 'freedoom1.e1', title: 'Outpost Outbreak', episode: 1, map: 1 },
      { id: 'freedoom1.e2', title: 'Military Labs', episode: 2, map: 1 },
      { id: 'freedoom1.e3', title: 'Event Horizon', episode: 3, map: 1 },
      { id: 'freedoom1.e4', title: 'Double Impact', episode: 4, map: 1 },
      DM_EXMY('freedoom1', [1, 2, 3, 4]),
    ],
  },
  {
    id: 'freedoom2', file: 'freedoom2.wad', title: 'Freedoom: Phase 2', short: 'Freedoom 2', theme: 'freedoom', format: 'MAPxx',
    episodes: [
      { id: 'freedoom2', title: 'Freedoom: Phase 2', map: 1 },
      { id: 'freedoom2.dm', title: 'Deathmatch', map: 1, deathmatch: true, mapset: Array.from({ length: 30 }, (_, i) => i + 1) },
    ],
  },
  {
    id: 'freedm', file: 'freedm.wad', title: 'FreeDM', theme: 'freedm', format: 'MAPxx', deathmatch: true,
    episodes: [
      { id: 'freedm', title: 'FreeDM', map: 1, mapset: Array.from({ length: 32 }, (_, i) => i + 1) },
      LIMEWAR,
    ],
  },
];

// Commercial IWADs: the player's own copy only (identified by the wads library;
// `id` matches its IWAD_KINDS). Never bundled, never sent to anyone.
const exmy = (id, titles) => titles.map((title, i) => ({ id: `${id}.e${i + 1}`, title, episode: i + 1, map: 1 }));
export const COMMERCIAL_IWADS = [
  { id: 'doom', file: null, commercial: true, title: 'Doom', theme: 'doom', format: 'ExMy',
    episodes: exmy('doom', ['Knee-Deep in the Dead', 'The Shores of Hell', 'Inferno', 'Thy Flesh Consumed']) },
  { id: 'doom2', file: null, commercial: true, title: 'Doom II', theme: 'doom', format: 'MAPxx',
    // (the Master Levels' orders: rooms only, for a host who has them; src/wads/masterlevels.js)
    // (No Rest for the Living: rooms only, for a host who has nerve.wad; Singleplayer's comes from library.js iwadGame)
    episodes: [{ id: 'doom2', title: 'Hell on Earth', map: 1 }, NERVE, LIMEWAR, ...ML_EPISODES] },
  { id: 'plutonia', file: null, commercial: true, title: 'The Plutonia Experiment', short: 'Plutonia', theme: 'doom', format: 'MAPxx',
    episodes: [{ id: 'plutonia', title: 'The Plutonia Experiment', map: 1 }] },
  { id: 'tnt', file: null, commercial: true, title: 'TNT: Evilution', short: 'TNT', theme: 'doom', format: 'MAPxx',
    episodes: [{ id: 'tnt', title: 'TNT: Evilution', map: 1 }] },
  { id: 'chex', file: null, commercial: true, title: 'Chex Quest', theme: 'doom', format: 'ExMy',
    episodes: exmy('chex', ['Chex Quest']) },
];

/** An IWAD's short name for tight places (High Scores rows): Plutonia, TNT, Freedoom 2... */
export const iwadShort = (id) => { const w = iwadInfo(id); return w ? w.short || w.title : String(id || ''); };

/** Any IWAD the catalog knows, bundled or commercial (null if unknown). */
export const iwadInfo = (id) => IWADS.find((w) => w.id === id) || COMMERCIAL_IWADS.find((w) => w.id === id) || null;

/** An IWAD's episode by id (its first episode if the id is unknown). */
export function episodeById(iwad, id) {
  return iwad.episodes.find((e) => e.id === id) || iwad.episodes[0];
}

/** Commercial IWADs use Doom 2's sounds when they are Doom 2 games (Crispy: gamemode commercial). */
export const isCommercialMode = (iwad) => iwad.format === 'MAPxx' && iwad.id !== 'chex';

/**
 * The maps of an episode: [{ map, episode, lump, label }]. ExMy episodes have
 * their nine maps; an episode with its own list (LIMEWAR) has that; other
 * MAPxx games MAP01-32, and the Xbox levels where they belong (E1M10 Sewers,
 * MAP33; xbox false leaves them out: the screensaver, which may not have them).
 * MAP33 is labelled as Doom II's other maps are (number only), its name kept.
 */
export function mapsOf(iwad, ep, { xbox = true } = {}) {
  const two = (n) => String(n).padStart(2, '0');
  if (ep.maps) return ep.maps.map(([n, title]) => ({ map: n, episode: 0, lump: 'MAP' + two(n), label: `MAP${two(n)} ${title}`, name: title }));
  // (the Xbox levels, src/wad/xbox.js: E1M10 Sewers in Knee-Deep in the Dead, MAP33 Betray in Doom II)
  const game = iwad.game || iwad.id;
  if (iwad.format === 'ExMy') {
    const out = Array.from({ length: 9 }, (_, i) => ({ map: i + 1, episode: ep.episode || 1, lump: `E${ep.episode || 1}M${i + 1}`,
      label: `E${ep.episode || 1}M${i + 1}` + (ep.names?.[i] ? ' ' + ep.names[i] : ''), name: ep.names?.[i] || null }));
    if (xbox && (game === 'doom' || game === 'doom1') && (ep.episode || 1) === 1 && !ep.files?.length) {
      out.push({ map: 10, episode: 1, lump: 'E1M10', label: 'E1M10 Sewers', name: 'Sewers' });
    }
    return out;
  }
  const out = Array.from({ length: 32 }, (_, i) => ({ map: i + 1, episode: 0, lump: 'MAP' + two(i + 1), label: 'MAP' + two(i + 1) }));
  if (xbox && game === 'doom2' && !ep.files?.length) out.push({ map: 33, episode: 0, lump: 'MAP33', label: 'MAP33', name: 'Betray' });
  return out;
}



/**
 * Add-on games (PWADs) and the IWADs they can run on, first = default: the
 * Singleplayer menu's own LIMEWAR entry (LIMEWAR is also FreeDM's episode).
 */
export const PWADS = [
  { id: 'limewar', title: 'LIMEWAR', author: 'Vio', bases: ['freedoom2', 'freedm'], play: 'freedm', episodes: [LIMEWAR] },
];
export const LIMEWAR_INFO = LIMEWAR;

export const SKILLS = [
  { pic: 'M_JKILL', doom: "I'm too young to die", freedoom: "Please don't kill me!" },
  { pic: 'M_ROUGH', doom: 'Hey, not too rough', freedoom: 'Will this hurt?' },
  { pic: 'M_HURT', doom: 'Hurt me plenty', freedoom: 'Bring on the pain.' },
  { pic: 'M_ULTRA', doom: 'Ultra-Violence', freedoom: 'Extreme carnage.' },
  { pic: 'M_NMARE', doom: 'Nightmare!', freedoom: 'Mayhem!' },
];

// Ultra Nightmare: Nightmare with no saves, and death restarts the IWAD's first map. Single
// player only (the Singleplayer skill screen), never deathmatch, multiplayer or Chocolate.
// Skill index 5 in gameArgs (the engine runs it as Nightmare with -sdun).
export const UN_SKILL = 5;
export const UN = { doom: 'Ultra Nightmare!', freedoom: 'Total mayhem!' };

/** A new Randomizer seed (32 bits). */
export const newSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];
/** A seed as shown: 8 hex digits. */
export const seedText = (seed) => (seed >>> 0).toString(16).toUpperCase().padStart(8, '0');
/** A typed seed: hex digits as they are, any other text hashed (null for none). */
export function parseSeed(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  if (/^[0-9a-f]{1,8}$/i.test(t)) return parseInt(t, 16) >>> 0;
  let h = 0x811c9dc5;
  for (const ch of t) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193);
  return h >>> 0;
}

export const THEME_WAD = { doom: 'doom1', freedoom: 'freedoom2', freedm: 'freedm' };

export const iwadById = (id) => IWADS.find((w) => w.id === id) || IWADS[0];

/**
 * Engine arguments for a start from the Singleplayer menu, built from scratch
 * every time: deathmatch sets (FreeDM, LIMEWAR) start as a skirmish with
 * bots, everything else as plain single player (vanilla rules). `rules`
 * (rules.js) replaces that choice, e.g. for multiplayer screens and tests.
 */
export function gameArgs(iwad, ep, skill, { botSkill = 1, rules = null, rando = null } = {}) {
  const un = skill === UN_SKILL && !rules && !isSkirmish(iwad, ep);
  const args = ['-skill', String(un ? 5 : Math.min(skill, 4) + 1)];
  if (un) args.push('-sdun');
  // the Randomizer: plain single player only
  if (rando && !rules && !isSkirmish(iwad, ep)) args.push('-sdrando', String(rando.seed >>> 0));
  if (iwad.format === 'ExMy') args.push('-warp', String(ep.episode), String(ep.map));
  else args.push('-warp', String(ep.map).padStart(2, '0'));
  if (rules) args.push(...rulesArgs(rules));
  // a skirmish is deathmatch against bots: no monsters (FreeDM and LIMEWAR have none anyway)
  else if (isSkirmish(iwad, ep)) args.push('-nomonsters', ...rulesArgs(skirmishRules(ep, botSkill)));
  return args;
}
