// The Doom 1 look for Freedoom, Freedoom 2 and FreeDM: every non-level asset
// that doom1.wad also has (sounds, sprites, menus, status bar, intermission,
// fonts, flats, wall patches, music, OPL bank) replaces Freedoom's, as if
// doom1.wad were loaded on top - but done safely, at runtime, from the
// unmodified doom1.wad:
//   - textures are merged by name into new TEXTURE1/PNAMES (plain -file would
//     replace Freedoom's texture list and break Freedoom 2's maps);
//   - sprites are swapped per sprite name as whole sets (mixing frames from
//     both WADs makes the engine abort on rotation conflicts);
//   - Freedoom's DEHACKED is filtered: Doom's own text replaces Freedoom's
//     (pickups, messages, obituaries, menus), but level names, episode
//     story texts and par times stay with Freedoom's levels; frame tweaks for
//     sprites now taken from doom1 are dropped;
//   - levels, demos (they would desync) and the palette stay.
// The result is a new IWAD in memory under the same file name, built in a few
// tens of milliseconds and cached for the session.

import { Wad } from './wad.js';
import { STATE_SPRITES } from './states.js';

const LEVEL_SUB = new Set(['THINGS', 'LINEDEFS', 'SIDEDEFS', 'VERTEXES', 'SEGS', 'SSECTORS', 'NODES',
  'SECTORS', 'REJECT', 'BLOCKMAP', 'BEHAVIOR', 'SCRIPTS', 'LEAFS', 'LIGHTS', 'MACROS', 'GL_VERT',
  'GL_SEGS', 'GL_SSECT', 'GL_NODES', 'GL_PVS']);
const IS_MAP = /^(E\dM\d|MAP\d\d)$/;
const KEEP = new Set(['PLAYPAL', 'COLORMAP', 'TEXTURE1', 'TEXTURE2', 'PNAMES', 'DEHACKED', 'ENDOOM',
  'DEMO1', 'DEMO2', 'DEMO3', 'DEMO4', 'GENMIDI_KEEP']);
const IS_MARKER = /^(S|SS|F|FF|F1|F2|F3|P|PP|P1|P2|P3)_(START|END)$/;
// Each game keeps its own face: title, credit and help screens stay, and so does everything
// about its levels between them: the intermission screens (backgrounds, level-name pictures,
// the par/time/kills captions and digits: WI*, CWILV*, INTERPIC) belong to Freedoom's levels.
const IDENTITY_SET = new Set(['TITLEPIC', 'CREDIT', 'HELP', 'HELP1', 'HELP2', 'M_DOOM', 'INTERPIC']);
const IDENTITY = { has: (n) => IDENTITY_SET.has(n) || /^(WI|CWILV)/.test(n) };
// Music: the tracks and the OPL / GUS instrument banks they are voiced with.
const isMusic = (n) => /^D_/.test(n) || n === 'GENMIDI' || /^DMXGUS/.test(n);

const dec = new TextDecoder('latin1');
const name8 = (b, o) => { const s = b.subarray(o, o + 8); const z = s.indexOf(0); return dec.decode(z < 0 ? s : s.subarray(0, z)).toUpperCase(); };

/** Lump names between two markers (e.g. S_START..S_END), as a Set of indices. */
function section(wad, starts, ends) {
  const out = new Set();
  let inside = false;
  wad.lumps.forEach((l, i) => {
    if (starts.includes(l.name)) { inside = true; return; }
    if (ends.includes(l.name)) { inside = false; return; }
    if (inside && l.size > 0) out.add(i);
  });
  return out;
}

// ---- textures -----------------------------------------------------------

function parsePnames(d) {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const n = Math.min(dv.getInt32(0, true), Math.floor((d.length - 4) / 8));   // (never past the lump)
  const out = [];
  for (let i = 0; i < n; i++) out.push(name8(d, 4 + i * 8));
  return out;
}

function parseTextures(d, pnames) {
  if (!d) return [];
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const n = dv.getInt32(0, true);
  const list = [];
  for (let i = 0; i < n; i++) {
    const o = dv.getInt32(4 + i * 4, true);
    const count = dv.getInt16(o + 20, true);
    const patches = [];
    for (let p = 0; p < count; p++) {
      const po = o + 22 + p * 10;
      patches.push({
        x: dv.getInt16(po, true), y: dv.getInt16(po + 2, true),
        name: pnames[dv.getInt16(po + 4, true)] || '-',
        step: dv.getInt16(po + 6, true), cmap: dv.getInt16(po + 8, true),
      });
    }
    list.push({
      name: name8(d, o), masked: dv.getInt32(o + 8, true),
      width: dv.getInt16(o + 12, true), height: dv.getInt16(o + 14, true), patches,
    });
  }
  return list;
}

function writeTextures(list) {
  const pnames = [];
  const index = new Map();
  for (const t of list) for (const p of t.patches) if (!index.has(p.name)) { index.set(p.name, pnames.length); pnames.push(p.name); }
  const size = 4 + list.length * 4 + list.reduce((a, t) => a + 22 + t.patches.length * 10, 0);
  const tex = new Uint8Array(size);
  const dv = new DataView(tex.buffer);
  dv.setInt32(0, list.length, true);
  let o = 4 + list.length * 4;
  list.forEach((t, i) => {
    dv.setInt32(4 + i * 4, o, true);
    for (let c = 0; c < 8; c++) tex[o + c] = c < t.name.length ? t.name.charCodeAt(c) : 0;
    dv.setInt32(o + 8, t.masked, true);
    dv.setInt16(o + 12, t.width, true);
    dv.setInt16(o + 14, t.height, true);
    dv.setInt32(o + 16, 0, true);
    dv.setInt16(o + 20, t.patches.length, true);
    t.patches.forEach((p, k) => {
      const po = o + 22 + k * 10;
      dv.setInt16(po, p.x, true); dv.setInt16(po + 2, p.y, true);
      dv.setInt16(po + 4, index.get(p.name), true);
      dv.setInt16(po + 6, p.step, true); dv.setInt16(po + 8, p.cmap, true);
    });
    o += 22 + t.patches.length * 10;
  });
  const pn = new Uint8Array(4 + pnames.length * 8);
  new DataView(pn.buffer).setInt32(0, pnames.length, true);
  pnames.forEach((n, i) => { for (let c = 0; c < 8; c++) pn[4 + i * 8 + c] = c < n.length ? n.charCodeAt(c) : 0; });
  return { texture1: tex, pnames: pn };
}

// ---- the build ----------------------------------------------------------

/**
 * @param {Wad} fd   Freedoom / Freedoom 2 / FreeDM IWAD
 * @param {Wad} d1   doom1.wad
 * @param {{assets?: boolean, music?: boolean}} [opt]  what to take from doom1
 * @returns {Uint8Array} a new IWAD
 */
export function buildDoom1Overlay(fd, d1, { assets = true, music = true, keepPatches = null } = {}) {
  const data = (w, i) => w.bytes.subarray(w.lumps[i].pos, w.lumps[i].pos + w.lumps[i].size);

  // doom1 lumps by category
  const d1Sprites = section(d1, ['S_START', 'SS_START'], ['S_END', 'SS_END']);
  const d1Flats = section(d1, ['F_START', 'FF_START'], ['F_END', 'FF_END']);
  const d1Patches = section(d1, ['P_START', 'PP_START'], ['P_END', 'PP_END']);
  const spritePrefixes = new Set(assets ? [...d1Sprites].map((i) => d1.lumps[i].name.slice(0, 4)) : []);
  const d1Plain = new Map();      // name -> index, for non-section, non-level lumps
  let inLevel = 0;
  d1.lumps.forEach((l, i) => {
    if (IS_MAP.test(l.name)) { inLevel = 1; return; }
    if (inLevel && LEVEL_SUB.has(l.name)) return;
    inLevel = 0;
    if (d1Sprites.has(i) || d1Flats.has(i) || d1Patches.has(i)) return;
    if (KEEP.has(l.name) || IDENTITY.has(l.name) || IS_MARKER.test(l.name) || l.size === 0) return;
    if (isMusic(l.name) ? !music : !assets) return;
    d1Plain.set(l.name, i);
  });
  const d1FlatByName = new Map(assets ? [...d1Flats].map((i) => [d1.lumps[i].name, i]) : []);
  const d1PatchByName = new Map(assets ? [...d1Patches].map((i) => [d1.lumps[i].name, i]) : []);

  // merged textures
  const fdPn = parsePnames(fd.lump('PNAMES'));
  const d1Pn = parsePnames(d1.lump('PNAMES'));
  const fdTex = [...parseTextures(fd.lump('TEXTURE1'), fdPn), ...parseTextures(fd.lump('TEXTURE2'), fdPn)];
  const d1Tex = new Map(assets ? parseTextures(d1.lump('TEXTURE1'), d1Pn).map((t) => [t.name, t]) : []);
  // A texture drawn from patches the game's PWADs bring (e.g. LIMEWAR's RSKY1-3 skies) keeps
  // Freedoom's definition, so the PWAD's art shows instead of Doom 1's.
  const pwadOwned = (t) => !!keepPatches && t.patches.some((p) => keepPatches.has(p.name));
  const merged = fdTex.map((t) => (pwadOwned(t) ? t : d1Tex.get(t.name) || t));
  const { texture1, pnames } = writeTextures(merged);
  const neededPatches = new Set(merged.flatMap((t) => t.patches.map((p) => p.name)));

  // walk Freedoom's directory, replacing as we go
  const fdSprites = section(fd, ['S_START', 'SS_START'], ['S_END', 'SS_END']);
  const fdFlats = section(fd, ['F_START', 'FF_START'], ['F_END', 'FF_END']);
  const fdPatches = section(fd, ['P_START', 'PP_START'], ['P_END', 'PP_END']);
  const fdNames = new Set(fd.lumps.map((l) => l.name));
  const out = [];
  let level = 0;
  let addedPatches = false;
  fd.lumps.forEach((l, i) => {
    const n = l.name;
    if (IS_MAP.test(n)) { level = 1; out.push([n, data(fd, i)]); return; }
    if (level && LEVEL_SUB.has(n)) { out.push([n, data(fd, i)]); return; }
    level = 0;

    if (n === 'DEHACKED') { out.push([n, assets ? filterDehacked(data(fd, i), spritePrefixes) : data(fd, i)]); return; }
    if (n === 'TEXTURE1') { out.push([n, texture1]); return; }
    if (n === 'TEXTURE2') return;                       // merged into TEXTURE1
    if (n === 'PNAMES') { out.push([n, pnames]); return; }

    if (fdSprites.has(i)) {
      if (!spritePrefixes.has(n.slice(0, 4))) out.push([n, data(fd, i)]);
      return;
    }
    if ((n === 'S_END' || n === 'SS_END')) {
      if (assets) for (const j of d1Sprites) out.push([d1.lumps[j].name, data(d1, j)]);
      out.push([n, data(fd, i)]);
      return;
    }
    if (fdFlats.has(i)) {
      const j = d1FlatByName.get(n);
      out.push([n, j !== undefined ? data(d1, j) : data(fd, i)]);
      return;
    }
    if (fdPatches.has(i)) {
      const j = d1PatchByName.get(n);
      out.push([n, j !== undefined ? data(d1, j) : data(fd, i)]);
      return;
    }
    if ((n === 'P_END' || n === 'PP_END') && !addedPatches) {
      // doom1 wall patches the merged textures need but Freedoom lacks
      for (const [pn, j] of d1PatchByName) if (!fdNames.has(pn) && neededPatches.has(pn)) out.push([pn, data(d1, j)]);
      addedPatches = true;
      out.push([n, data(fd, i)]);
      return;
    }
    const j = d1Plain.get(n);
    out.push([n, j !== undefined && !KEEP.has(n) && !IDENTITY.has(n) ? data(d1, j) : data(fd, i)]);
  });
  if (!addedPatches) {
    for (const [pn, j] of d1PatchByName) if (!fdNames.has(pn) && neededPatches.has(pn)) out.push([pn, data(d1, j)]);
  }
  return writeWad('IWAD', out);
}

// ---- DEHACKED -----------------------------------------------------------

// Freedoom strings that belong to Freedoom's levels and story, kept.
const KEEP_STRING = /^(HUSTR_E\dM\d|HUSTR_\d+|PHUSTR_\d+|THUSTR_\d+|[ECPT]\dTEXT|BGFLAT\w*)$/;

/** Keep only what belongs to Freedoom's levels; Doom supplies everything else. */
export function filterDehacked(bytes, replacedSprites) {
  const lines = dec.decode(bytes).split(/\r?\n/);
  const out = [];
  let mode = 'head';            // head | frame | strings | pars | other
  let keepBlock = true;
  let cont = false;             // a kept/dropped string continues (trailing \)
  let keepCont = false;
  for (const line of lines) {
    const t = line.trim();
    if (cont) {
      if (keepCont) out.push(line);
      cont = /\\\s*$/.test(line);
      continue;
    }
    const frame = /^Frame\s+(\d+)/i.exec(t);
    if (frame) {
      mode = 'frame';
      const spr = STATE_SPRITES[Number(frame[1])];
      keepBlock = !(spr && replacedSprites.has(spr));
      if (keepBlock) out.push(line);
      continue;
    }
    if (/^\[STRINGS\]/i.test(t)) { mode = 'strings'; out.push(line); continue; }
    if (/^\[PARS\]/i.test(t)) { mode = 'pars'; out.push(line); continue; }
    if (/^\[/.test(t) || /^(Thing|Sound|Ammo|Weapon|Pointer|Cheat|Misc|Text|Sprite)\b/i.test(t)) {
      mode = 'other'; keepBlock = true; out.push(line); continue;
    }
    if (mode === 'frame') { if (keepBlock || !t) out.push(line); if (!t) mode = 'head'; continue; }
    if (mode === 'strings') {
      const m = /^([A-Za-z0-9_]+)\s*=/.exec(t);
      if (!m) { out.push(line); continue; }
      const keep = KEEP_STRING.test(m[1]);
      if (keep) out.push(line);
      cont = /\\\s*$/.test(line);
      keepCont = keep;
      continue;
    }
    out.push(line);
  }
  return new TextEncoder().encode(out.join('\n'));
}
export function writeWad(kind, lumps) {
  const body = lumps.reduce((a, [, d]) => a + d.length, 0);
  const buf = new Uint8Array(12 + body + lumps.length * 16);
  const dv = new DataView(buf.buffer);
  for (let c = 0; c < 4; c++) buf[c] = kind.charCodeAt(c);
  dv.setInt32(4, lumps.length, true);
  dv.setInt32(8, 12 + body, true);
  let pos = 12;
  let dir = 12 + body;
  for (const [name, d] of lumps) {
    buf.set(d, pos);
    dv.setInt32(dir, d.length ? pos : 0, true);
    dv.setInt32(dir + 4, d.length, true);
    for (let c = 0; c < 8; c++) buf[dir + 8 + c] = c < name.length ? name.charCodeAt(c) : 0;
    pos += d.length;
    dir += 16;
  }
  return buf;
}

/** Quick self-check for tests: does the result parse and keep every level? */
export function describe(bytes) {
  const w = new Wad(bytes);
  return { lumps: w.lumps.length, maps: w.maps().length, kind: w.kind };
}
