// The Master Levels for Doom II from the player's own files (src/wads/mldata.js): whether this
// device has all of them, and the one PWAD a game of them loads, built here from those files:
// the chosen ordering's maps as MAP01-MAP21 (or one level in its original slot), the three
// custom skies as textures SKYM1-SKYM3, the level name pictures and Doom 1 tracks where the
// source has them, and a UMAPINFO lump the engine reads (engine/src/doom/sd_ml.c, found by the
// SDMASTER lump before it): each map's music, sky, next and secret maps, and how the game ends.
// Nothing of it leaves this device; a room only checks that every member has the files.

import { library } from './library.js';
import { registerWad } from '../storage/wads.js';
import { Wad } from '../wad/wad.js';
import { writeWad } from '../wad/overlay.js';
import { ML_SHA1, ML_KEX, LEVELS, LAYOUTS, DOOM1_TRACKS, D2MUS, ORDERS, mlMaps, mlFileOf, mlFileName, levelById, orderById } from './mldata.js';

export { ML_SHA1, ORDERS, LEVELS, mlFileName };

const DATA = new Set(['THINGS', 'LINEDEFS', 'SIDEDEFS', 'VERTEXES', 'SEGS', 'SSECTORS', 'NODES', 'SECTORS', 'REJECT', 'BLOCKMAP']);
const two = (n) => String(n).padStart(2, '0');

/**
 * Where this device's Master Levels come from: { kind: 'wads', files: {NAME: entry} } (all 20
 * PWADs), { kind: 'single', entry } (masterlevels.wad), or null. The 20 files win when both are there.
 */
export function mlSource() {
  let list;
  try { list = library.list({ kind: 'pwad' }); } catch (e) { return null; }
  const files = {};
  let single = null;
  for (const e of list) {
    const f = mlFileOf(e);
    if (f === 'MASTERLEVELS.WAD') { if (!single || e.sha1 === ML_KEX.sha1) single = e; }
    else if (f && !files[f]) files[f] = e;
  }
  const needed = [...new Set(LEVELS.map((l) => l.file))];
  if (needed.every((f) => files[f])) return { kind: 'wads', files };
  if (single) return { kind: 'single', entry: single };
  return null;
}
export const mlAvailable = () => !!mlSource();
/** The library entries that are Master Levels files (hidden from the add-on list once the set is complete). */
export const isMlEntry = (e) => !!mlFileOf(e);
const sourceKey = (s) => (s.kind === 'wads' ? Object.values(s.files).map((e) => e.sha1).sort().join(',') : s.entry.sha1);

// ---- the game's PWAD ---------------------------------------------------------------------------

function mapLumps(w, marker, as) {
  const i = w.lumps.findIndex((l) => l.name === marker);
  if (i < 0) throw new Error(`${w.name}: ${marker} is missing.`);
  const out = [[as, new Uint8Array(0)]];
  for (let j = i + 1; j < w.lumps.length && DATA.has(w.lumps[j].name); j++) {
    const l = w.lumps[j];
    out.push([l.name, w.bytes.slice(l.pos, l.pos + l.size)]);
  }
  return out;
}

// TEXTURE1 and PNAMES for 256x128 skies of one patch each: [[texture, patch], ...]
function skyTextures(list) {
  const pn = new Uint8Array(4 + 8 * list.length);
  new DataView(pn.buffer).setInt32(0, list.length, true);
  const size = 4 + 4 * list.length + 32 * list.length;
  const tx = new Uint8Array(size);
  const dv = new DataView(tx.buffer);
  dv.setInt32(0, list.length, true);
  const put = (buf, at, s) => { for (let c = 0; c < 8; c++) buf[at + c] = c < s.length ? s.charCodeAt(c) : 0; };
  list.forEach(([tex, patch], i) => {
    put(pn, 4 + 8 * i, patch);
    const o = 4 + 4 * list.length + 32 * i;
    dv.setInt32(4 + 4 * i, o, true);
    put(tx, o, tex);
    dv.setInt32(o + 8, 0, true);          // masked
    dv.setInt16(o + 12, 256, true);       // width
    dv.setInt16(o + 14, 128, true);       // height
    dv.setInt32(o + 16, 0, true);         // (column directory, unused)
    dv.setInt16(o + 20, 1, true);         // one patch
    dv.setInt16(o + 22, 0, true);         // at 0,0
    dv.setInt16(o + 24, 0, true);
    dv.setInt16(o + 26, i, true);         // PNAMES index
    dv.setInt16(o + 28, 1, true);         // stepdir
    dv.setInt16(o + 30, 0, true);         // colormap
  });
  return { PNAMES: pn, TEXTURE1: tx };
}

/** The player's Doom IWAD (registered or Ultimate), for the 2024 order's Doom 1 tracks. */
async function doom1Music() {
  try {
    const e = library.list({ kind: 'iwad', game: 'doom' })[0];
    return e ? new Wad(await library.get(e.sha1), 'doom.wad') : null;
  } catch (err) { return null; }
}

const q = (s) => '"' + String(s).replace(/"/g, "'") + '"';

/** The PWAD of a game: mode is an ordering id or 'lv-<level id>'. Resolves its bytes. */
export async function buildMl(mode, source = mlSource()) {
  if (!source) throw new Error('The Master Levels are not on this device.');
  const maps = mlMaps(mode);
  if (!maps.length) throw new Error('Unknown Master Levels game.');
  const wads = new Map();
  const open = async (e) => {
    if (!wads.has(e.sha1)) wads.set(e.sha1, new Wad(await library.get(e.sha1), e.name));
    return wads.get(e.sha1);
  };
  // where each level, sky patch and picture is
  let single = null, layout = null;
  if (source.kind === 'single') {
    single = await open(source.entry);
    layout = single.has('UMAPINFO') || single.has('MSKY1') ? LAYOUTS.kex : LAYOUTS.psn;
  }
  const levelLumps = async (l, as) => (single
    ? mapLumps(single, 'MAP' + two(layout.indexOf(l.id) + 1), as)
    : mapLumps(await open(source.files[l.file]), l.lump, as));
  const skyPatch = async (tex) => {
    if (single) return single.lump('MSKY' + tex.slice(-1));
    const [file, lump] = { SKYM1: ['COMBINE.WAD', 'RSKY1'], SKYM2: ['VIRGIL.WAD', 'RSKY1'], SKYM3: ['MANOR.WAD', 'STARS'] }[tex];
    return (await open(source.files[file])).lump(lump);
  };
  const picture = (l) => (single ? single.lump('CWILV' + two(layout.indexOf(l.id))) : null);
  let d1 = null;
  const track = async (name) => {
    if (!DOOM1_TRACKS.includes(name)) return true;          // Doom II's own
    if (single?.has(name)) return single.lump(name);
    d1 ??= (await doom1Music()) || false;
    return (d1 && d1.lump(name)) || null;
  };

  const lumps = [], skies = new Map(), music = new Map(), info = [];
  for (const m of maps) {
    let sky = m.sky;
    if (/^SKYM\d$/.test(sky)) {
      if (!skies.has(sky)) skies.set(sky, await skyPatch(sky));
      if (!skies.get(sky)) sky = 'SKY' + sky.slice(-1);    // (a release without it: Doom II's of the same number)
    }
    let mus = m.music;
    if (!music.has(mus)) music.set(mus, await track(mus));
    if (!music.get(mus)) mus = D2MUS[m.map - 1];     // (no Doom 1 tracks here: Doom II's for the map number)
    const pic = picture(m.level);
    if (pic) lumps.push(['CWILV' + two(m.map - 1), pic.slice()]);
    lumps.push(...(await levelLumps(m.level, 'MAP' + two(m.map))));
    info.push([
      `map MAP${two(m.map)}`, '{',
      `\tlevelname = ${q(m.level.title)}`, `\tauthor = ${q(m.level.author)}`,
      `\tskytexture = ${q(sky)}`, `\tmusic = ${q(mus)}`,
      ...(m.next ? [`\tnext = "MAP${two(m.next)}"`] : []),
      ...(m.secret ? [`\tnextsecret = "MAP${two(m.secret)}"`] : []),
      ...(m.end ? [`\tsd_end = "${m.end}"`] : []),
      ...(m.text ? [`\tsd_text = ${m.text}`] : []),
      ...(m.level.tag666 ? ['\tsd_tag666 = true'] : []),
      '}', '',
    ].join('\n'));
  }
  const head = [['SDMASTER', new TextEncoder().encode(mode)], ['UMAPINFO', new TextEncoder().encode(info.join('\n'))]];
  const sky = [...skies].filter(([, p]) => p);
  if (sky.length) {
    // (this TEXTURE1 comes first in the engine's list: a placeholder takes texture number 0,
    // which Doom treats as "no texture")
    const t = skyTextures([['SDMLNULL', 'SDMLSKY1'], ...sky.map(([tex], i) => [tex, 'SDMLSKY' + (i + 1)])]);
    head.push(['PNAMES', t.PNAMES], ['TEXTURE1', t.TEXTURE1], ...sky.map(([, p], i) => ['SDMLSKY' + (i + 1), p.slice()]));
  }
  for (const [name, b] of music) if (b && b !== true) head.push([name, b.slice()]);
  return writeWad('PWAD', [...head, ...lumps]);
}

/** Register a game's PWAD under its engine file name (built when the engine loads it). */
export function registerMl(mode) {
  const src = mlSource();
  const name = mlFileName(mode);
  registerWad(name, src ? `${mode}|${sourceKey(src)}` : `${mode}|none`, () => buildMl(mode, src));
  return name;
}

/** An episode for app.startGame: an ordering, or one level ('lv-<id>'). */
export function mlEpisode(mode) {
  const maps = mlMaps(mode);
  const lv = String(mode).startsWith('lv-') ? levelById(mode.slice(3)) : null;
  return {
    id: 'doom2.ml.' + mode, title: lv ? lv.title : `Master Levels: ${orderById(mode)?.title}`, author: lv?.author || '',
    files: [registerMl(mode)], map: maps[0].map, ml: mode,
  };
}

/** A room's stand-in WadRef: every member builds the game's PWAD from their own files. */
export const ML_REF = Object.freeze({ sha1: ML_SHA1, name: 'MASTERLV.WAD', size: 0, title: 'Master Levels for Doom II', author: '',
  source: 'catalog', catalogId: 'masterlevels', episode: true, retail: true });

/**
 * The file browser for the Master Levels: any number of files at once (the 20 WADs, or
 * masterlevels.wad), each added to the library. Resolves how many were added.
 */
export function pickMlFiles() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = '.wad,.WAD';
    input.style.display = 'none';
    let done = false;
    const finish = async (files) => {
      if (done) return;
      done = true;
      input.remove();
      let n = 0;
      for (const f of files || []) {
        try { await library.addFile(f); n++; } catch (e) { /* not a WAD: skipped */ }
      }
      resolve(n);
    };
    input.addEventListener('change', () => finish([...(input.files || [])]));
    input.addEventListener('cancel', () => finish([]));
    document.body.append(input);
    input.click();
  });
}
