// The Xbox levels: E1M10 "Sewers" (Xbox Ultimate Doom) and MAP33 "Betray" (Xbox Doom II), as the
// Xbox IWADs carry them, built on this device into one small PWAD, sdxbox.wad, that the engine
// loads with the game. From ClassicDOOM.com's xboxspec.zip, the authors' corrected editions
// (catalog: xbox-sewers, xbox-betray; Betray is never sent between players, each fetches it):
//   SEWERS.WAD's E3M1 -> E1M10, with a SEWERS level-name picture
//   BETRAY.WAD's MAP01 -> MAP33, with a CWILV32 level-name picture
// exactly the lumps the Xbox IWADs add, so Crispy's own Xbox support takes over (d_main.c
// havee1m10 / havemap33: the secret exits' destination, the intermission, par times, MAP33's
// name and READ_M music, E1M10's E2M1 music). The engine gives E1M1's line 268 and MAP02's line
// 283 the Xbox's secret exit switch (sd_xbox.c). The name pictures are drawn here in Doom's own
// menu lettering from the player's IWAD (no picture comes with the levels), white as the
// intermission's. The shareware has no E2M1 music and none of episode 3's textures, flats or the
// Cacodemon's and Lost Soul's pictures and sounds: Freedoom: Phase 1's go in with Sewers there.
import { Wad, WadStack, tableFont, renderText } from './wad.js';
import { DOOM_MENU_FONT } from './doomfont.js';
import { writeWad } from './overlay.js';

export const XBOX_FILE = 'sdxbox.wad';
const MAP_LUMPS = ['THINGS', 'LINEDEFS', 'SIDEDEFS', 'VERTEXES', 'SEGS', 'SSECTORS', 'NODES', 'SECTORS', 'REJECT', 'BLOCKMAP'];

/** Which Xbox level a game has a slot for: 'sewers' (Doom, any edition), 'betray' (Doom II), else null. */
export function xboxLevelFor(game) {
  if (game === 'doom' || game === 'doom1') return 'sewers';
  if (game === 'doom2') return 'betray';
  return null;
}

/** A level's lumps from a PWAD, under a new marker name. */
function levelLumps(bytes, from, to) {
  const w = new Wad(bytes);
  const i = w.lumps.findIndex((l) => l.name === from);
  if (i < 0) throw new Error(`No ${from} in the level's WAD.`);
  const out = [[to, new Uint8Array(0)]];
  for (const l of w.lumps.slice(i + 1, i + 1 + MAP_LUMPS.length)) {
    if (!MAP_LUMPS.includes(l.name)) break;
    out.push([l.name, w.bytes.subarray(l.pos, l.pos + l.size).slice()]);
  }
  return out;
}

/** The Xbox level alone, in its slot (E1M10 / MAP33): the lobby's map preview. */
export function xboxLevelWad(which, level) {
  const lumps = which === 'sewers' ? levelLumps(level, 'E3M1', 'E1M10') : levelLumps(level, 'MAP01', 'MAP33');
  return new Wad(writeWad('PWAD', lumps), 'xbox-level.wad');
}

/** RGBA pixels (Uint32 ABGR, alpha 0 = clear) as a Doom picture in the given palette. */
export function encodePatch(width, height, px, pal, left = 0, top = 0) {
  const index = new Map();
  for (let i = 0; i < 256; i++) if (!index.has(pal[i])) index.set(pal[i], i);
  const nearest = (c) => {
    let best = 0, bd = Infinity;
    for (let i = 0; i < 256; i++) {
      const p = pal[i];
      const d = ((p & 255) - (c & 255)) ** 2 + (((p >> 8) & 255) - ((c >> 8) & 255)) ** 2 + (((p >> 16) & 255) - ((c >> 16) & 255)) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    index.set(c, best);
    return best;
  };
  const cols = [];
  for (let x = 0; x < width; x++) {
    const bytes = [];
    let y = 0;
    while (y < height) {
      while (y < height && !(px[y * width + x] >>> 24)) y++;
      if (y >= height) break;
      const start = y;
      const run = [];
      while (y < height && (px[y * width + x] >>> 24) && run.length < 128) {
        const c = (px[y * width + x] | 0xff000000) >>> 0;
        run.push(index.has(c) ? index.get(c) : nearest(c));
        y++;
      }
      bytes.push(start, run.length, run[0], ...run, run[run.length - 1]);
    }
    bytes.push(255);
    cols.push(bytes);
  }
  const head = 8 + 4 * width;
  const total = head + cols.reduce((a, c) => a + c.length, 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setInt16(0, width, true); dv.setInt16(2, height, true); dv.setInt16(4, left, true); dv.setInt16(6, top, true);
  let pos = head;
  cols.forEach((c, x) => { dv.setInt32(8 + 4 * x, pos, true); out.set(c, pos); pos += c.length; });
  return out;
}

/** A level-name picture: the text in Doom's menu lettering (cut from the IWAD's own menu pictures), in white. */
export function namePicture(stack, text) {
  const font = tableFont(stack, DOOM_MENU_FONT);
  if (!font) return null;
  const canvas = renderText(font, text);
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  // the intermission's level names are white and grey (WILV / CWILV), the menu lettering red: each
  // pixel takes the grey as bright as its red
  const px = new Uint32Array(img.data.buffer);
  for (let i = 0; i < px.length; i++) {
    if (!(px[i] >>> 24)) continue;
    const v = Math.max(px[i] & 255, (px[i] >> 8) & 255, (px[i] >> 16) & 255);
    px[i] = (0xff000000 | (v << 16) | (v << 8) | v) >>> 0;
  }
  return encodePatch(canvas.width, canvas.height, px, stack.palette());
}

// ---- what an IWAD lacks for the level (the shareware: Sewers is an episode 3 level) ----------------

const dec = new TextDecoder('latin1');
const name8 = (b, o) => { const s = dec.decode(b.subarray(o, o + 8)); const z = s.indexOf('\0'); return (z < 0 ? s : s.slice(0, z)).toUpperCase(); };
const put8 = (b, o, s) => { for (let i = 0; i < 8; i++) b[o + i] = i < s.length ? s.charCodeAt(i) : 0; };

/** A WAD's texture definitions: name -> { bytes (the maptexture_t), patches: [patch names] }. */
function textureDefs(w) {
  const out = new Map();
  const pn = w.lump('PNAMES');
  if (!pn) return out;
  const pdv = new DataView(pn.buffer, pn.byteOffset, pn.byteLength);
  const pnames = Array.from({ length: pdv.getInt32(0, true) }, (_, i) => name8(pn, 4 + 8 * i));
  for (const t of ['TEXTURE1', 'TEXTURE2']) {
    const b = w.lump(t);
    if (!b) continue;
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (let i = 0, n = dv.getInt32(0, true); i < n; i++) {
      const o = dv.getInt32(4 + 4 * i, true);
      const count = dv.getInt16(o + 20, true);
      const name = name8(b, o);
      if (out.has(name)) continue;
      out.set(name, { bytes: b.subarray(o, o + 22 + 10 * count), patches: Array.from({ length: count }, (_, k) => pnames[dv.getInt16(o + 22 + 10 * k + 4, true)]) });
    }
  }
  return out;
}

/** The lumps between a WAD's markers (F_START / F_END...), in order: [{ name, data }]. */
function between(w, starts, ends) {
  const out = [];
  let inside = false;
  for (const l of w.lumps) {
    if (starts.includes(l.name)) { inside = true; continue; }
    if (ends.includes(l.name)) { inside = false; continue; }
    if (inside && l.size > 0) out.push({ name: l.name, data: w.bytes.subarray(l.pos, l.pos + l.size) });
  }
  return out;
}

// Doom's animations (Crispy's animdefs): a frame missing brings the whole run, in order; a switch
// brings its other half
const TEX_ANIMS = [['BLODGR1', 'BLODGR4'], ['SLADRIP1', 'SLADRIP3'], ['BLODRIP1', 'BLODRIP4'], ['FIREWALA', 'FIREWALL'],
  ['GSTFONT1', 'GSTFONT3'], ['FIRELAV3', 'FIRELAVA'], ['FIREMAG1', 'FIREMAG3'], ['FIREBLU1', 'FIREBLU2'], ['ROCKRED1', 'ROCKRED3']];
const FLAT_ANIMS = [['NUKAGE1', 'NUKAGE3'], ['FWATER1', 'FWATER4'], ['SWATER1', 'SWATER4'], ['LAVA1', 'LAVA4'], ['BLOOD1', 'BLOOD3']];
// the things Sewers has that the shareware has no pictures for (the Cacodemon, the Lost Soul)
const THING_SPRITES = { 3005: ['HEAD'], 3006: ['SKUL'], 16: ['CYBR'], 7: ['SPID'], 2004: ['PLAS'], 2006: ['BFUG'] };

/** A run's members, in the source's order (the texture or flat list between its first and last). */
function runOf(order, [first, last]) {
  const a = order.indexOf(first), b = order.indexOf(last);
  return a >= 0 && b >= a ? order.slice(a, b + 1) : [];
}

/**
 * The lumps a level needs that the IWAD lacks, from another IWAD (src: Freedoom: Phase 1): its
 * textures (their own TEXTURE1 and PNAMES, the patches under names of their own, SDXP0000..., so
 * they never cover the IWAD's patches of the same name), flats, sprites and sounds.
 */
export function fillFrom(iwad, levelLumpList, src) {
  const lev = new Map(levelLumpList);
  const have = textureDefs(iwad), theirs = textureDefs(src);
  const used = new Set();
  const sd = lev.get('SIDEDEFS');
  for (let o = 0; sd && o + 30 <= sd.length; o += 30) for (const k of [4, 12, 20]) used.add(name8(sd, o + k));
  used.delete('-');
  const srcTexOrder = [...theirs.keys()];
  const want = new Set();
  for (const t of used) {
    if (have.has(t) || !theirs.has(t)) continue;
    want.add(t);
    for (const run of TEX_ANIMS) if (runOf(srcTexOrder, run).includes(t)) runOf(srcTexOrder, run).forEach((x) => want.add(x));
    const other = t.startsWith('SW1') ? 'SW2' + t.slice(3) : t.startsWith('SW2') ? 'SW1' + t.slice(3) : null;
    if (other && !have.has(other) && theirs.has(other)) want.add(other);
  }
  const texList = srcTexOrder.filter((t) => want.has(t));
  const out = [];
  if (texList.length) {
    const patchNames = [];
    const patchIndex = new Map();
    const defs = texList.map((t) => {
      const d = theirs.get(t), bytes = d.bytes.slice(), dv = new DataView(bytes.buffer);
      d.patches.forEach((p, k) => {
        if (!patchIndex.has(p)) { patchIndex.set(p, patchNames.length); patchNames.push(p); }
        dv.setInt16(22 + 10 * k + 4, patchIndex.get(p), true);
      });
      return bytes;
    });
    const tex = new Uint8Array(4 + 4 * defs.length + defs.reduce((a, d) => a + d.length, 0));
    const tdv = new DataView(tex.buffer);
    tdv.setInt32(0, defs.length, true);
    let pos = 4 + 4 * defs.length;
    defs.forEach((d, i) => { tdv.setInt32(4 + 4 * i, pos, true); tex.set(d, pos); pos += d.length; });
    const own = patchNames.map((_, i) => 'SDXP' + String(i).padStart(4, '0'));
    const pn = new Uint8Array(4 + 8 * own.length);
    new DataView(pn.buffer).setInt32(0, own.length, true);
    own.forEach((n, i) => put8(pn, 4 + 8 * i, n));
    out.push(['TEXTURE1', tex], ['PNAMES', pn], ['P_START', new Uint8Array(0)]);
    patchNames.forEach((p, i) => { const d = src.lump(p); if (d) out.push([own[i], d.slice()]); });
    out.push(['P_END', new Uint8Array(0)]);
  }
  // flats: the sector's floors and ceilings the IWAD lacks, animations whole
  const haveFlats = new Set(between(iwad, ['F_START', 'FF_START'], ['F_END', 'FF_END']).map((f) => f.name));
  const srcFlats = between(src, ['F_START', 'FF_START'], ['F_END', 'FF_END']);
  const flatOrder = srcFlats.map((f) => f.name);
  const se = lev.get('SECTORS');
  const wantFlats = new Set();
  for (let o = 0; se && o + 26 <= se.length; o += 26) {
    for (const f of [name8(se, o + 4), name8(se, o + 12)]) {
      if (haveFlats.has(f) || !flatOrder.includes(f)) continue;
      wantFlats.add(f);
      for (const run of FLAT_ANIMS) if (runOf(flatOrder, run).includes(f)) runOf(flatOrder, run).forEach((x) => wantFlats.add(x));
    }
  }
  if (wantFlats.size) {
    out.push(['F_START', new Uint8Array(0)]);
    for (const f of srcFlats) if (wantFlats.has(f.name) && !haveFlats.has(f.name)) out.push([f.name, f.data.slice()]);
    out.push(['F_END', new Uint8Array(0)]);
  }
  // sprites: whole sets the level's things need and the IWAD has none of
  const th = lev.get('THINGS');
  const haveSprites = new Set(between(iwad, ['S_START', 'SS_START'], ['S_END', 'SS_END']).map((x) => x.name.slice(0, 4)));
  const wantSprites = new Set();
  for (let o = 0; th && o + 10 <= th.length; o += 10) {
    const type = th[o + 6] | (th[o + 7] << 8);
    for (const sp of THING_SPRITES[type] || []) if (!haveSprites.has(sp)) wantSprites.add(sp);
  }
  const sprites = between(src, ['S_START', 'SS_START'], ['S_END', 'SS_END']).filter((x) => wantSprites.has(x.name.slice(0, 4)));
  if (sprites.length) out.push(['S_START', new Uint8Array(0)], ...sprites.map((x) => [x.name, x.data.slice()]), ['S_END', new Uint8Array(0)]);
  // sounds the IWAD has none of (the Cacodemon's and the Lost Soul's among them)
  for (const l of src.lumps) if (/^DS/.test(l.name) && l.size > 0 && !iwad.has(l.name)) out.push([l.name, src.bytes.subarray(l.pos, l.pos + l.size).slice()]);
  return out;
}

/**
 * The PWAD for a game (iwadBytes: its IWAD; level: the Xbox level's WAD bytes). fill: Freedoom:
 * Phase 1's bytes, for an IWAD that lacks what the level needs (the shareware: its E2M1 music and
 * episode 3's textures, flats, monsters' pictures and sounds), else null. Null if the game has no
 * Xbox level slot.
 */
export function buildXboxWad(game, iwadBytes, level, { fill = null } = {}) {
  const which = xboxLevelFor(game);
  if (!which || !level) return null;
  const iwad = new Wad(iwadBytes);
  const stack = new WadStack([iwad]);
  const lumps = which === 'sewers' ? levelLumps(level, 'E3M1', 'E1M10') : levelLumps(level, 'MAP01', 'MAP33');
  const pic = namePicture(stack, which === 'sewers' ? 'Sewers' : 'Betray');
  const extra = [];
  if (pic) extra.push([which === 'sewers' ? 'SEWERS' : 'CWILV32', pic]);
  if (which === 'sewers' && fill) {
    const src = new Wad(fill);
    if (!iwad.has('D_E2M1') && src.has('D_E2M1')) extra.push(['D_E2M1', src.lump('D_E2M1').slice()]);
    extra.push(...fillFrom(iwad, lumps, src));
  }
  return writeWad('PWAD', [...lumps, ...extra]);
}
