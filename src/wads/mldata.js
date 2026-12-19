// The Master Levels for Doom II: what ShareDoom knows about them (no game data here). The
// player supplies them through My WADs, either as the 20 original PWADs (ATTACK.WAD ...
// VIRGIL.WAD, TEETH.WAD holding two maps) or as the 2024 re-release's masterlevels.wad. They
// are retail: never sent to anyone (src/wads/masterlevels.js builds the game's WAD on this
// device; a room only checks that every member has them).
//
// Orderings: the PlayStation 3 release (Doom Classic Complete, 2010; Crispy Doom's d_pwad.c
// "psn_slot"), the 2024 re-release (its masterlevels.wad UMAPINFO) and alphabetical by file
// name (the order of the files on the original CD). Each plays its levels as MAP01-MAP21 with
// Bad Dream, TEETH.WAD's secret map, always at MAP21 behind TEETH's secret exit.
//
// Music and sky per ordering: the 2024 order as its UMAPINFO has them; the PS3 order as that
// release (Doom II's track for the map number, its own sky table: Crispy's g_game.c and
// s_sound.c); alphabetical as Doom II would (the map number's track and sky), each level's own
// sky kept. A single level plays in its original slot with Doom II's music and sky for it, and
// the WAD's own sky where it has one, as when the PWAD is loaded by itself.

/** A room's stand-in WadRef sha1 for "the Master Levels" (no such file: each member builds its own). */
export const ML_SHA1 = 'efe2dd9a6f11132a0cd2855c3a72f8321ea6ba0a';

// sky: the WAD's own sky (2024 names: SKYM1 = COMBINE's RSKY1, SKYM2 = the Inferno set's RSKY1,
// SKYM3 = MANOR's and TTRAP's STARS); tag666: an original MAP07, where Doom II's Mancubus and
// Arachnotron deaths open tags 666 and 667 (Dead Simple's rule).
export const LEVELS = [
  { id: 'attack', file: 'ATTACK.WAD', lump: 'MAP01', slot: 1, title: 'Attack', author: 'Tim Willits' },
  { id: 'blacktwr', file: 'BLACKTWR.WAD', lump: 'MAP25', slot: 25, title: 'Black Tower', author: 'Sverre Kvernmo' },
  { id: 'bloodsea', file: 'BLOODSEA.WAD', lump: 'MAP07', slot: 7, title: 'Bloodsea Keep', author: 'Sverre Kvernmo', tag666: true },
  { id: 'canyon', file: 'CANYON.WAD', lump: 'MAP01', slot: 1, title: 'Canyon', author: 'Tim Willits' },
  { id: 'catwalk', file: 'CATWALK.WAD', lump: 'MAP01', slot: 1, title: 'The Catwalk', author: 'Christen Klie' },
  { id: 'combine', file: 'COMBINE.WAD', lump: 'MAP01', slot: 1, title: 'The Combine', author: 'Christen Klie', sky: 'SKYM1' },
  { id: 'fistula', file: 'FISTULA.WAD', lump: 'MAP01', slot: 1, title: 'The Fistula', author: 'Christen Klie' },
  { id: 'garrison', file: 'GARRISON.WAD', lump: 'MAP01', slot: 1, title: 'The Garrison', author: 'Christen Klie' },
  { id: 'geryon', file: 'GERYON.WAD', lump: 'MAP08', slot: 8, title: 'Geryon', author: 'John Anderson', sky: 'SKYM2' },
  { id: 'manor', file: 'MANOR.WAD', lump: 'MAP01', slot: 1, title: 'Titan Manor', author: 'Jim Flynn', sky: 'SKYM3' },
  { id: 'mephisto', file: 'MEPHISTO.WAD', lump: 'MAP07', slot: 7, title: "Mephisto's Maosoleum", author: 'Sverre Kvernmo', tag666: true },
  { id: 'minos', file: 'MINOS.WAD', lump: 'MAP05', slot: 5, title: "Minos' Judgement", author: 'John Anderson', sky: 'SKYM2' },
  { id: 'nessus', file: 'NESSUS.WAD', lump: 'MAP07', slot: 7, title: 'Nessus', author: 'John Anderson', sky: 'SKYM2', tag666: true },
  { id: 'paradox', file: 'PARADOX.WAD', lump: 'MAP01', slot: 1, title: 'Paradox', author: 'Tom Mustaine' },
  { id: 'subspace', file: 'SUBSPACE.WAD', lump: 'MAP01', slot: 1, title: 'Subspace', author: 'Christen Klie' },
  { id: 'subterra', file: 'SUBTERRA.WAD', lump: 'MAP01', slot: 1, title: 'Subterra', author: 'Christen Klie' },
  { id: 'teeth', file: 'TEETH.WAD', lump: 'MAP31', slot: 31, title: 'The Express Elevator to Hell', author: 'Sverre Kvernmo' },
  { id: 'baddream', file: 'TEETH.WAD', lump: 'MAP32', slot: 32, title: 'Bad Dream', author: 'Sverre Kvernmo', secret: true },
  { id: 'ttrap', file: 'TTRAP.WAD', lump: 'MAP01', slot: 1, title: 'Trapped on Titan', author: 'Jim Flynn', sky: 'SKYM3' },
  { id: 'vesperas', file: 'VESPERAS.WAD', lump: 'MAP09', slot: 9, title: 'Vesperas', author: 'John Anderson', sky: 'SKYM2' },
  { id: 'virgil', file: 'VIRGIL.WAD', lump: 'MAP03', slot: 3, title: "Virgil's Lead", author: 'John Anderson', sky: 'SKYM2' },
];
export const levelById = (id) => LEVELS.find((l) => l.id === id) || null;

/** The 20 files (Steam's "Master Levels of Doom", the same as the 1995 CD's): sha1 and size. */
export const ML_FILES = {
  'ATTACK.WAD': ['e0b93dcb87875544cc57306088983cb21ca45165', 185135],
  'BLACKTWR.WAD': ['53cd0db349198a721162282f95d15c2ec407a555', 199534],
  'BLOODSEA.WAD': ['51a02e02ed92ee22ae8aff0dfeee5b41e55d23a4', 258942],
  'CANYON.WAD': ['33a10a0515a52ce2a017648d121d719adccc3900', 157529],
  'CATWALK.WAD': ['5dcd681b968098f24b774e3f3cab19a38e40a091', 151817],
  'COMBINE.WAD': ['f94d5e96923b7d148639c471a2700e64f3a6bad1', 141548],
  'FISTULA.WAD': ['a7a45f5becf6cb470be3e19ffa46153f156641fe', 104654],
  'GARRISON.WAD': ['5a07c230ca351c9865f838bda0ece4e46ba0b412', 116403],
  'GERYON.WAD': ['2889354437b3814197c5de030e392ed0061f968b', 221009],
  'MANOR.WAD': ['6698a16408d5d337f13a444d5dc71051ea5fcad4', 245444],
  'MEPHISTO.WAD': ['6335ff2e8c767f49fd2545d1a0493a7721757385', 121406],
  'MINOS.WAD': ['5fc46a9bd60b9fc2ed00cad3e7f57fe0cc43422b', 351712],
  'NESSUS.WAD': ['395fcfdf94b9d2514a1d0e7e53f0738a077ecee5', 158514],
  'PARADOX.WAD': ['26f96ac183be4383ad7f3daed2c16548fa69dd42', 223555],
  'SUBSPACE.WAD': ['485758921ddb3686763c53b5638699d1b65a5ac0', 105780],
  'SUBTERRA.WAD': ['d91fbab728132dbecb9f7c9cea9212a3dfd795ee', 127480],
  'TEETH.WAD': ['5bbf0b9d52b831fe47dc09ac5a51d923bed03e3e', 190531],
  'TTRAP.WAD': ['50a68fcb4761f6155febceca947e663d6b442845', 286220],
  'VESPERAS.WAD': ['8341faf0e8469e43178b0be3fe7ebb40d5a33b03', 235353],
  'VIRGIL.WAD': ['e3de77406aff3b6e5f06c3d450d70b8e6c6a34f9', 171232],
};
/** The 2024 re-release's masterlevels.wad (Steam's DOOM + DOOM II). */
export const ML_KEX = { sha1: '32e7937fda52c4cecc8ddc75ddd41b5e0dfe6892', size: 3920169 };

const SHA1S = new Set([...Object.values(ML_FILES).map(([h]) => h), ML_KEX.sha1]);
/** Which Master Levels file a library entry is: an ML_FILES name, 'MASTERLEVELS.WAD', or null. */
export function mlFileOf(e) {
  if (!e || e.kind !== 'pwad') return null;
  const name = String(e.name || '').toUpperCase();
  if (e.sha1 === ML_KEX.sha1) return 'MASTERLEVELS.WAD';
  for (const [f, [h, size]] of Object.entries(ML_FILES)) if (e.sha1 === h || (name === f && e.size === size)) return f;
  // another release of the single file (the PS3 / Unity one): by its name and its 21 maps
  const maps = e.maps || [];
  if (name === 'MASTERLEVELS.WAD' && maps.length >= 21 && maps.includes('MAP01') && maps.includes('MAP21')) return 'MASTERLEVELS.WAD';
  return null;
}
/** A retail Master Levels file: kept on this device, never sent to anyone. */
export const isRetailMl = (e) => !!e && (SHA1S.has(e.sha1) || !!mlFileOf(e));

// The single masterlevels.wad layouts: its MAP01-MAP21 in the 2024 order (with UMAPINFO), or in
// the PS3 order (the PlayStation Network / Doom Classic Complete file, also in the Unity port).
const KEX_IDS = ['attack', 'canyon', 'catwalk', 'fistula', 'combine', 'subspace', 'paradox', 'subterra', 'garrison',
  'blacktwr', 'virgil', 'minos', 'nessus', 'geryon', 'vesperas', 'manor', 'ttrap', 'teeth', 'bloodsea', 'mephisto', 'baddream'];
const PSN_IDS = ['attack', 'canyon', 'catwalk', 'combine', 'fistula', 'garrison', 'manor', 'paradox', 'subspace', 'subterra',
  'ttrap', 'virgil', 'minos', 'bloodsea', 'mephisto', 'nessus', 'geryon', 'vesperas', 'blacktwr', 'teeth', 'baddream'];
const ALPHA_IDS = ['attack', 'blacktwr', 'bloodsea', 'canyon', 'catwalk', 'combine', 'fistula', 'garrison', 'geryon', 'manor',
  'mephisto', 'minos', 'nessus', 'paradox', 'subspace', 'subterra', 'teeth', 'ttrap', 'vesperas', 'virgil', 'baddream'];
export const LAYOUTS = { kex: KEX_IDS, psn: PSN_IDS };

// Doom II's music for MAP01-MAP32.
export const D2MUS = ['RUNNIN', 'STALKS', 'COUNTD', 'BETWEE', 'DOOM', 'THE_DA', 'SHAWN', 'DDTBLU', 'IN_CIT', 'DEAD', 'STLKS2',
  'THEDA2', 'DOOM2', 'DDTBL2', 'RUNNI2', 'DEAD2', 'STLKS3', 'ROMERO', 'SHAWN2', 'MESSAG', 'COUNT2', 'DDTBL3', 'AMPIE',
  'THEDA3', 'ADRIAN', 'MESSG2', 'ROMER2', 'TENSE', 'SHAWN3', 'OPENIN', 'EVIL', 'ULTIMA'].map((m) => 'D_' + m);
const d2sky = (n) => (n < 12 ? 'SKY1' : n < 21 ? 'SKY2' : 'SKY3');

// The 2024 re-release's UMAPINFO music and skies for its MAP01-MAP21.
const KEX_MUS = ['D_DM2INT', 'D_E2M2', 'D_THE_DA', 'D_E1M6', 'D_DEAD', 'D_STALKS', 'D_IN_CIT', 'D_DDTBLU', 'D_E3M3', 'D_VICTOR',
  'D_E1M5', 'D_E2M6', 'D_ROMERO', 'D_E2M7', 'D_E1M8', 'D_MESSAG', 'D_E1M7', 'D_E3M1', 'D_TENSE', 'D_READ_M', 'D_OPENIN'];
const kexSky = (n) => (n === 10 ? 'SKY3' : n <= 9 ? 'SKYM1' : n <= 15 ? 'SKYM2' : 'SKYM3');
/** Doom 1 tracks the 2024 order plays: in its masterlevels.wad, else taken from the player's Doom IWAD. */
export const DOOM1_TRACKS = [...new Set(KEX_MUS.filter((m) => /^D_(E\dM\d|VICTOR)$/.test(m)))];

// PS3 skies (Crispy: masterlevels psn/unity skies); MAP21 keeps Doom II's.
const psnSky = (n) => (n >= 21 ? 'SKY3' : n < 12 || n === 14 || n === 15 ? 'SKY1' : n >= 19 ? 'SKY3' : 'SKY2');

export const ORDERS = [
  { id: 'kex', title: '2024 Re-release', ids: KEX_IDS, music: (n) => KEX_MUS[n - 1], sky: (n) => kexSky(n) },
  { id: 'psn', title: 'PlayStation 3', ids: PSN_IDS, music: (n) => D2MUS[n - 1], sky: (n) => psnSky(n) },
  { id: 'alpha', title: 'Alphabetical', ids: ALPHA_IDS, music: (n) => D2MUS[n - 1], sky: (n, l) => l.sky || d2sky(n) },
];
export const orderById = (id) => ORDERS.find((o) => o.id === id) || null;

/**
 * A game's maps: [{ map, level, music, sky, next, secret, end, text }] for an ordering id or
 * 'lv-<level id>' (one level in its original slot). next/secret: the map number an exit goes to
 * (0: none); end: 'finale' (the Master Levels' ending text, then the cast) or 'return' (back to
 * the menu after the intermission); text: the ending's text, 1 "most of", 2 "all the", 3 by
 * whether the secret exit was taken.
 */
export function mlMaps(mode) {
  if (String(mode).startsWith('lv-')) {
    const l = levelById(String(mode).slice(3));
    if (!l) return [];
    const one = (lv, extra = {}) => ({ map: lv.slot, level: lv, music: D2MUS[lv.slot - 1], sky: lv.sky || d2sky(lv.slot), next: 0, secret: 0, end: 'return', ...extra });
    // TEETH.WAD's secret exit goes to its MAP32 as in Doom II
    return l.id === 'teeth' ? [one(l, { secret: 32 }), one(levelById('baddream'))] : [one(l)];
  }
  const o = orderById(mode);
  if (!o) return [];
  const teeth = o.ids.indexOf('teeth') + 1;
  return o.ids.map((id, i) => {
    const n = i + 1, l = levelById(id);
    const m = { map: n, level: l, music: o.music(n, l), sky: o.sky(n, l), next: n + 1, secret: 0, end: null };
    if (n === teeth) m.secret = 21;
    if (n === 20) Object.assign(m, { next: 0, end: 'finale', text: 3 });
    if (n === 21) Object.assign(m, teeth < 20 ? { next: teeth + 1 } : { next: 0, end: 'finale', text: 2 });
    return m;
  });
}

/** Room episodes (catalog.js, Doom II): one per ordering; its maps for the Map drop-down. */
export const ML_EPISODES = ORDERS.map((o) => ({
  id: 'doom2.ml.' + o.id, title: `Master Levels: ${o.title}`, ml: o.id, map: 1,
  maps: o.ids.map((id, i) => [i + 1, levelById(id).title]),
}));
export const isMlEpisode = (id) => typeof id === 'string' && id.startsWith('doom2.ml.');
export const mlOrderOf = (id) => (isMlEpisode(id) ? id.slice(9) : null);

/** The engine file name of a Master Levels game (main.js and saves find it by this name). */
export const mlFileName = (mode) => `ml-${mode}.wad`;
export const mlModeOf = (file) => { const m = /^ml-([a-z0-9-]+)\.wad$/.exec(String(file || '')); return m && mlMaps(m[1]).length ? m[1] : null; };
