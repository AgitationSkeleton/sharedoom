// The Randomizer's "Doom Shareware with Freedoom 2 monsters and items": doom1.wad with the
// sprites and sounds of Freedoom: Phase 2 that doom1.wad lacks (Doom II's monsters, the super
// shotgun, the megasphere...) added to it, as a new IWAD in memory. The engine refuses PWADs
// on the shareware IWAD, so they go into the IWAD itself; it is still the shareware game
// (no E2M1, so Crispy sees doom1). Sprites are added as whole sets per sprite name, never mixed
// with doom1's frames; everything doom1 has stays doom1's. The engine's own states already
// cover every Doom II type: only the art and sounds were missing.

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

/** @param {import('./wad.js').Wad} d1 doom1.wad  @param {import('./wad.js').Wad} fd2 freedoom2.wad */
export function buildRandoDoom1(d1, fd2) {
  const data = (w, i) => w.bytes.subarray(w.lumps[i].pos, w.lumps[i].pos + w.lumps[i].size);
  const d1Sprites = new Set(section(d1, ['S_START', 'SS_START'], ['S_END', 'SS_END']).map((i) => d1.lumps[i].name.slice(0, 4)));
  const extraSprites = section(fd2, ['S_START', 'SS_START'], ['S_END', 'SS_END']).filter((i) => !d1Sprites.has(fd2.lumps[i].name.slice(0, 4)));
  const extraSounds = fd2.lumps.map((l, i) => i).filter((i) => /^DS/.test(fd2.lumps[i].name) && !d1.has(fd2.lumps[i].name));
  const out = [];
  let added = false;
  d1.lumps.forEach((l, i) => {
    if (!added && (l.name === 'S_END' || l.name === 'SS_END')) {
      for (const j of extraSprites) out.push([fd2.lumps[j].name, data(fd2, j)]);
      added = true;
    }
    out.push([l.name, data(d1, i)]);
  });
  for (const j of extraSounds) out.push([fd2.lumps[j].name, data(fd2, j)]);
  return writeWad('IWAD', out);
}
