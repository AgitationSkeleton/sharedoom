// Stand-ins for a Doom 1 game (the Randomizer, and mutators online or in splitscreen): the
// Doom 1 IWAD with the sprites and sounds it lacks (Doom II's monsters, the super shotgun, the
// megasphere...; for shareware also registered Doom's cyberdemon, plasma rifle, BFG...) added
// from other IWADs, as a new IWAD in memory. The engine refuses PWADs on the shareware IWAD,
// so they go into the IWAD itself; it is still the same game (Crispy sees the same levels).
//
// Sources in order of preference, each sprite taken as a whole set per sprite name from the
// first that has it (never mixed with another WAD's frames), each sound likewise. The base
// IWAD always wins: only what it lacks is added. The engine's own states already cover every
// Doom II type: only the art and sounds were missing. -sdstandins tells the engine (sd_rando.c
// SD_Standins): the megasphere works, shareware may use the plasma rifle and BFG.

import { writeWad } from './overlay.js';

function section(wad, starts, ends) {
  const out = [];
  let inside = false;
  wad.lumps.forEach((l, i) => {
    if (starts.includes(l.name)) { inside = true; return; }
    if (ends.includes(l.name)) { inside = false; return; }
    if (inside && l.size > 0) out.push(i);
  });
  return out;
}

const SPRITES = [['S_START', 'SS_START'], ['S_END', 'SS_END']];
const isSound = (n) => /^D[SP]/.test(n);

/**
 * @param {import('./wad.js').Wad} base     the Doom 1 IWAD (as it will run, e.g. with the Doom 1 look)
 * @param {import('./wad.js').Wad[]} sources first = preferred (e.g. doom2.wad, then freedoom2.wad)
 * @returns {Uint8Array} a new IWAD
 */
export function buildStandins(base, sources) {
  const data = (w, i) => w.bytes.subarray(w.lumps[i].pos, w.lumps[i].pos + w.lumps[i].size);
  const have = new Set(section(base, ...SPRITES).map((i) => base.lumps[i].name.slice(0, 4)));
  const sprites = [], sounds = [], soundNames = new Set();
  for (const w of sources) {
    const mine = section(w, ...SPRITES).filter((i) => !have.has(w.lumps[i].name.slice(0, 4)));
    for (const i of mine) sprites.push([w.lumps[i].name, data(w, i)]);
    for (const i of mine) have.add(w.lumps[i].name.slice(0, 4));
    w.lumps.forEach((l, i) => {
      if (l.size > 0 && isSound(l.name) && !base.has(l.name) && !soundNames.has(l.name)) {
        soundNames.add(l.name);
        sounds.push([l.name, data(w, i)]);
      }
    });
  }
  const out = [];
  let added = false;
  base.lumps.forEach((l, i) => {
    if (!added && SPRITES[1].includes(l.name)) {
      out.push(...sprites);
      added = true;
    }
    out.push([l.name, data(base, i)]);
  });
  out.push(...sounds);
  return writeWad('IWAD', out);
}

/** Doom 1 games that can take stand-ins: catalog / library game ids. */
export const DOOM1_GAMES = ['doom1', 'doom', 'freedoom1'];
/** Commercial Doom II-family IWADs, in order of preference. */
export const DOOM2_GAMES = ['doom2', 'plutonia', 'tnt'];
