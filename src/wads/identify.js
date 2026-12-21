// What a WAD the player adds is, and whether Crispy Doom can run it.
//
// IWADs: first the known releases (MD5/SHA-1 lists), then the lumps:
// ExMy/MAPxx levels, Freedoom's own marker lumps, Chex Quest's five levels,
// ENDOOM text and the file name for the Final Doom pair (they share Doom II's
// lump names). PWADs: refused when their levels are Hexen-format or UDMF
// (BEHAVIOR, TEXTMAP), need ZDoom (DECORATE, ZSCRIPT...), or carry compressed
// ZDoom nodes, which this engine build cannot read. A .deh/.bex patch becomes
// a one-lump PWAD (DEHACKED), which Crispy loads from any PWAD.
//
// Rejections are thrown as { reason, text } (reason: a short code, text: what
// the player reads).

import { Wad } from '../wad/wad.js';
import { sha1, md5 } from './sha1.js';

/** Every IWAD a game may run on: title, whether it is commercial (kept on this device only), Doom's game mode. */
export const IWAD_KINDS = {
  doom1: { title: 'Doom Shareware', commercial: false, mode: 'shareware', file: 'doom1.wad', format: 'ExMy' },
  doom: { title: 'Doom', commercial: true, mode: 'registered', file: 'doom.wad', format: 'ExMy' },
  doom2: { title: 'Doom II', commercial: true, mode: 'commercial', file: 'doom2.wad', format: 'MAPxx' },
  plutonia: { title: 'The Plutonia Experiment', commercial: true, mode: 'commercial', file: 'plutonia.wad', format: 'MAPxx' },
  tnt: { title: 'TNT: Evilution', commercial: true, mode: 'commercial', file: 'tnt.wad', format: 'MAPxx' },
  chex: { title: 'Chex Quest', commercial: true, mode: 'retail', file: 'chex.wad', format: 'ExMy' },
  freedoom1: { title: 'Freedoom: Phase 1', commercial: false, mode: 'retail', file: 'freedoom1.wad', format: 'ExMy' },
  freedoom2: { title: 'Freedoom: Phase 2', commercial: false, mode: 'commercial', file: 'freedoom2.wad', format: 'MAPxx' },
  freedm: { title: 'FreeDM', commercial: false, mode: 'commercial', file: 'freedm.wad', format: 'MAPxx' },
};

// Known releases. MD5 from the classic lists (Chocolate Doom, the Doom Wiki), SHA-1 where known.
// A file that is in no list is still identified by its lumps.
export const KNOWN_IWADS = [
  { game: 'doom', release: 'Doom 1.1', md5: '981b03e6d1dc033301aa3095acc437ce' },
  { game: 'doom', release: 'Doom 1.2', md5: '792fd1fea023d61210857089a7c1e351' },
  { game: 'doom', release: 'Doom 1.666', md5: '54978d12de87f162b9bcc011676cb3c0' },
  { game: 'doom', release: 'Doom 1.8', md5: '11e1cd216801ea2657723abc86ecb01f' },
  { game: 'doom', release: 'Doom 1.9', md5: '1cd63c5ddff1bf8ce844237f580e9cf3', sha1: '7742089b4468a736cadb659a7deca3320fe6dcbd' },
  { game: 'doom', release: 'The Ultimate Doom', md5: 'c4fe9fd920207691a9f493668e0a2083', sha1: '9b07b02ab3c275a6a7570c3f73cc20d63a0e3833' },
  { game: 'doom', release: 'Doom (BFG Edition)', md5: 'fb35c4a5a9fd49ec29ab6e900572c524' },
  { game: 'doom2', release: 'Doom II 1.666', md5: '30e3c2d0350b67bfbf47271970b74b2f' },
  { game: 'doom2', release: 'Doom II 1.666 (German)', md5: 'd9153ced9fd5b898b36cc5844e35b520' },
  { game: 'doom2', release: 'Doom II 1.7', md5: 'ea74a47a791fdef2e9f2ea8b8a9da13b' },
  { game: 'doom2', release: 'Doom II 1.8', md5: 'c236745bb01d89bbb866c8fed81b6f8c' },
  { game: 'doom2', release: 'Doom II 1.9', md5: '25e1459ca71d321525f84628f45ca8cd', sha1: '7ec7652fcfce8ddc6e801839291f0e28ef1f5ae7' },
  { game: 'doom2', release: 'Doom II (BFG Edition)', md5: 'c3bea40570c23e511a7ed3ebcd9865f7' },
  { game: 'plutonia', release: 'Final Doom: Plutonia', md5: '75c8cf89566741fa9d22447604053bd7', sha1: '90361e2a538d2388506657252ae41aceeb1ba360' },
  { game: 'plutonia', release: 'Final Doom: Plutonia (id Anthology)', md5: '3493be7e1e2588bc9c8b31eab2587a04' },
  { game: 'tnt', release: 'Final Doom: TNT', md5: '4e158d9953c79ccf97bd0663244cc6b6', sha1: '9fbc66aedef7fe3bae0986cdb9323d2b8db4c9d3' },
  { game: 'tnt', release: 'Final Doom: TNT (id Anthology)', md5: '1d39e405bf6ee3df69a8d2646c8d5c49' },
  { game: 'chex', release: 'Chex Quest', md5: '25485721882b050afa96a56e5758dd52', sha1: '5b2e249b9c5133ec987b3ea77596381dc0d6bc1d' },
];

const reject = (reason, text) => { const e = new Error(text); e.reason = reason; e.text = text; throw e; };

const MAP = /^(E\dM\d|MAP\d\d)$/;
const ZDOOM_ONLY = ['DECORATE', 'ZSCRIPT', 'ZMAPINFO', 'GLDEFS', 'KEYCONF', 'LOADACS', 'SNDSEQ', 'TEXTURES', 'SBARINFO', 'MENUDEF', 'GAMEINFO', 'TERRAIN'];
const latin1 = new TextDecoder('latin1');

/** Levels in a WAD (names in order) and what their lumps say about the format. */
// Monsters by editor number (Doom and Doom II): a level for deathmatch has few or none
const MONSTERS = new Set([3004, 9, 65, 3001, 3002, 58, 3005, 3006, 3003, 69, 68, 67, 64, 66, 71, 16, 7, 84, 72]);

function levels(w) {
  const maps = [];
  const out = { maps, hexen: false, udmf: false, znodes: false, compressedNodes: false, maxVerts: 0, maxLines: 0, things: [] };
  w.lumps.forEach((l, i) => {
    if (l.name === 'TEXTMAP' || l.name === 'ENDMAP') out.udmf = true;
    if (!MAP.test(l.name)) return;
    if (!maps.includes(l.name)) maps.push(l.name);
    for (let j = i + 1; j < Math.min(w.lumps.length, i + 13); j++) {
      const s = w.lumps[j];
      if (s.name === 'BEHAVIOR') out.hexen = true;
      else if (s.name === 'TEXTMAP') out.udmf = true;
      else if (s.name === 'ZNODES') out.znodes = true;
      else if (s.name === 'NODES' && s.size >= 4) {
        const sig = latin1.decode(w.bytes.subarray(s.pos, s.pos + 4));
        if (sig === 'ZNOD' || sig === 'ZGLN' || sig === 'ZGL2' || sig === 'ZGL3') out.compressedNodes = true;
      } else if (s.name === 'VERTEXES') out.maxVerts = Math.max(out.maxVerts, s.size / 4);
      else if (s.name === 'LINEDEFS') out.maxLines = Math.max(out.maxLines, s.size / 14);
      else if (s.name === 'THINGS' && s.size % 10 === 0) {
        // (deathmatch starts and monsters, ExMy/MAPxx Doom format: 10 bytes a thing, its type at 6)
        const dv = new DataView(w.bytes.buffer, w.bytes.byteOffset + s.pos, s.size);
        let dm = 0, monsters = 0;
        const coop = new Set();
        for (let o = 0; o + 10 <= s.size; o += 10) {
          const t = dv.getInt16(o + 6, true);
          if (t === 11) dm++;
          else if (t >= 2 && t <= 4) coop.add(t);
          else if (MONSTERS.has(t)) monsters++;
        }
        out.things.push({ dm, monsters, coop: coop.size });
      }
      else if (MAP.test(s.name)) break;
    }
  });
  return out;
}

/** A Freedoom/Doom IWAD's game from its lumps (no hash matched). */
function iwadFromLumps(w, name, lv) {
  const has = (n) => w.has(n);
  if (lv.hexen) reject('not doom', 'This is a Hexen IWAD. ShareDoom runs Doom games only.');
  if (has('M_HTIC') || (has('TITLE') && !has('TITLEPIC') && has('E1M1'))) reject('not doom', 'This is a Heretic IWAD. ShareDoom runs Doom games only.');
  if (has('ENDSTRF') || has('STRFTEXT')) reject('not doom', 'This is a Strife IWAD. ShareDoom runs Doom games only.');
  if (!has('PLAYPAL') || !lv.maps.length) reject('not iwad', 'This IWAD has no Doom levels or palette.');
  const zdoom = ZDOOM_ONLY.filter(has);
  const chexish = /chex/i.test(name) || has('CHEX') || lv.maps.every((m) => /^E1M[1-5]$/.test(m));
  if (zdoom.length || lv.udmf) {
    if (chexish || /chex/i.test(name)) reject('chex3', 'Chex Quest 3 needs ZDoom and cannot run in Crispy Doom. Chex Quest (chex.wad) and Chex Quest 2 work.');
    reject('zdoom', `This IWAD needs ZDoom (${zdoom.join(', ') || 'UDMF levels'}); Crispy Doom cannot run it.`);
  }
  if (has('FREEDM')) return 'freedm';
  if (has('FREEDOOM')) return lv.maps.some((m) => m.startsWith('MAP')) ? 'freedoom2' : 'freedoom1';
  const exmy = lv.maps.filter((m) => m.startsWith('E'));
  if (exmy.length && !lv.maps.some((m) => m.startsWith('MAP'))) {
    if (exmy.every((m) => /^E1M[1-5]$/.test(m)) && exmy.length === 5) return 'chex';
    if (exmy.every((m) => m.startsWith('E1'))) return 'doom1';
    return 'doom';
  }
  // MAPxx: Doom II, or one of Final Doom's pair (same lump names): ENDOOM text, then the file name.
  const endoom = w.lump('ENDOOM');
  let text = '';
  if (endoom) for (let i = 0; i < endoom.length; i += 2) text += String.fromCharCode(endoom[i]);
  if (/PLUTONIA/i.test(text) || /plut/i.test(name)) return 'plutonia';
  if (/EVILUTION/i.test(text) || /\btnt\b|^tnt/i.test(name)) return 'tnt';
  return 'doom2';
}

/**
 * Identify and validate a file. Returns
 *   { kind: 'iwad'|'pwad', game, sha1, md5?, release?, bytes, name, maps, format, warnings: [], known? }
 * where game is an IWAD_KINDS id (for a PWAD: the IWAD it is meant for) and
 * bytes may differ from the input (a .deh is wrapped in a PWAD). known: a catalog id for a PWAD
 * recognized by its lumps whatever the release ('sigil', 'sigil2'), else null.
 */
export async function identify(bytes, fileName = '') {
  const lower = fileName.toLowerCase();
  if (/\.(deh|bex)$/.test(lower) || (bytes.length > 20 && /^Patch File for DeHackEd/.test(latin1.decode(bytes.subarray(0, 24))))) {
    return identifyDeh(bytes, fileName);
  }
  if (/\.(pk3|pk7|ipk3|zip|7z)$/.test(lower)) reject('format', 'This is a ZDoom package (pk3/zip). Crispy Doom runs .wad files (and .deh patches) only.');
  let w;
  try { w = new Wad(bytes, fileName); } catch { reject('format', 'This is not a WAD file.'); }
  if (w.lumps.length && w.lumps.some((l) => l.pos < 0 || l.size < 0 || l.pos + l.size > bytes.length)) reject('format', 'This WAD is damaged (its lump directory points past the end of the file).');
  const lv = levels(w);
  const hash = await sha1(bytes);
  const warnings = [];

  // (old one-level releases now and then say IWAD in their header: id's own idmap01.wad. Levels and
  // no palette: a PWAD in all but name. The engine is given a copy that says PWAD; the SHA-1 stays
  // the file's own, so the catalog still knows it.)
  if (w.kind === 'IWAD' && !w.has('PLAYPAL') && lv.maps.length) {
    bytes = bytes.slice();
    bytes.set([0x50], 0);                      // 'IWAD' -> 'PWAD'
    w = new Wad(bytes, fileName);
    warnings.push('Its header says IWAD, but it holds levels only: it is played as a PWAD.');
  }

  if (w.kind === 'IWAD') {
    const sum = md5(bytes);
    const known = KNOWN_IWADS.find((k) => k.md5 === sum || k.sha1 === hash);
    const game = known ? known.game : iwadFromLumps(w, lower, lv);
    if (!known) warnings.push('Not a release ShareDoom knows by its checksum: identified by its levels.');
    return { kind: 'iwad', game, sha1: hash, md5: sum, release: known?.release || IWAD_KINDS[game].title, bytes, name: IWAD_KINDS[game].file.toUpperCase(),
      maps: lv.maps, format: IWAD_KINDS[game].format, warnings };
  }

  // PWAD
  if (lv.hexen) reject('hexen', 'Its levels are in Hexen format (BEHAVIOR lumps): they need ZDoom or another advanced port. Crispy Doom runs Doom-format levels only.');
  if (lv.udmf) reject('udmf', 'Its levels are UDMF (TEXTMAP): they need an advanced port. Crispy Doom runs Doom-format levels only.');
  if (lv.znodes || lv.compressedNodes) reject('znodes', 'Its levels use compressed ZDoom nodes, which ShareDoom\'s engine cannot read.');
  const zdoom = ZDOOM_ONLY.filter((n) => w.has(n));
  if (zdoom.includes('DECORATE') || zdoom.includes('ZSCRIPT')) reject('zdoom', `It needs ZDoom (${zdoom.join(', ')}): Crispy Doom cannot run it.`);
  if (zdoom.length) warnings.push(`Has ZDoom lumps (${zdoom.join(', ')}) that Crispy Doom ignores.`);
  if (w.has('MAPINFO') || w.has('UMAPINFO')) warnings.push('Its MAPINFO is not read: level order and names may differ.');
  if (lv.maxVerts > 65535 || lv.maxLines > 65535) reject('limits', 'A level is too big for Crispy Doom (more than 65535 vertices or lines).');
  if (!lv.maps.length && !w.has('DEHACKED') && !w.lumps.length) reject('empty', 'This WAD is empty.');
  const exmy = lv.maps.filter((m) => m.startsWith('E')), mapxx = lv.maps.filter((m) => m.startsWith('MAP'));
  if (exmy.length && mapxx.length) warnings.push('Has both ExMy and MAPxx levels: only one set can be played.');
  let game = mapxx.length >= exmy.length ? 'doom2' : 'doom';
  if (!lv.maps.length) game = null;            // graphics, sounds or a DEHACKED patch: any IWAD
  if (/chex/i.test(lower) && exmy.length && !mapxx.length) game = 'chex';    // Chex Quest 2 is a PWAD for chex.wad
  // The engine plays MUS and MIDI music only (OPL or the SoundFont synth): an MP3 or OGG track is silent.
  const songs = w.lumps.filter((l) => /^D_/.test(l.name) && l.size >= 4);
  const odd = songs.filter((l) => !/^(MUS\x1a|MThd)/.test(latin1.decode(w.bytes.subarray(l.pos, l.pos + 4))));
  if (odd.length) warnings.push(`${odd.length === songs.length ? 'Its' : `${odd.length} of its`} music tracks are not MIDI or MUS (MP3, OGG...): they play silent.`);
  // SIGIL and SIGIL II by their lumps (Romero's releases, or the 2024 re-release's sigil.wad / sigil2.wad)
  const only = (e) => exmy.length && !mapxx.length && exmy.every((m) => m.startsWith(`E${e}M`));
  // No Rest for the Living (Doom 3: BFG Edition's nerve.wad, or the 2024 re-release's): MAP01-09 with
  // their nine level-name pictures. Retail: never sent to another player (library.js)
  const nrftl = mapxx.length === 9 && !exmy.length && [...mapxx].sort().every((m, i) => m === 'MAP0' + (i + 1))
    && w.has('CWILV08') && !w.has('CWILV09');
  const known = only(5) && w.has('M_EPI5') ? 'sigil' : only(6) && w.has('M_EPI6') ? 'sigil2' : nrftl ? 'nerve' : null;
  if (known === 'nerve') {                   // (Crispy plays it as its own expansion: its UMAPINFO isn't needed)
    const i = warnings.findIndex((t) => /MAPINFO is not read/.test(t));
    if (i >= 0) warnings.splice(i, 1);
  }
  // Made for deathmatch (its own judgement, for a WAD from no idgames deathmatch folder): every
  // level has deathmatch starts and the levels have hardly any monsters
  const dmLike = lv.things.length > 0 && lv.things.every((t) => t.dm >= 2)
    && lv.things.reduce((a, t) => a + t.monsters, 0) <= 2 * lv.things.length;
  // Starts for a network game on every level: players 2-4, and the four deathmatch starts vanilla needs
  const multiStarts = lv.things.length > 0 && lv.things.every((t) => t.coop === 3 && t.dm >= 4);
  return { kind: 'pwad', game, sha1: hash, bytes, name: cleanFileName(fileName, 'PWAD.WAD'), maps: lv.maps,
    format: game ? IWAD_KINDS[game].format : null, warnings, deathmatch: dmLike, known, multiStarts };
}

async function identifyDeh(bytes, fileName) {
  const text = latin1.decode(bytes);
  if (!/Patch File for DeHackEd|^\s*(Thing|Frame|Pointer|Sound|Ammo|Weapon|Text|Misc|Cheat|\[STRINGS\]|\[PARS\]|\[CODEPTR\])/im.test(text)) {
    reject('format', 'This is not a DeHackEd patch.');
  }
  // one lump, DEHACKED, in a PWAD: header, data, directory
  const wad = new Uint8Array(12 + bytes.length + 16);
  const dv = new DataView(wad.buffer);
  wad.set([0x50, 0x57, 0x41, 0x44]);
  dv.setInt32(4, 1, true);
  dv.setInt32(8, 12 + bytes.length, true);
  wad.set(bytes, 12);
  dv.setInt32(12 + bytes.length, 12, true);
  dv.setInt32(16 + bytes.length, bytes.length, true);
  wad.set([...'DEHACKED'].map((c) => c.charCodeAt(0)), 20 + bytes.length);
  return { kind: 'pwad', game: null, sha1: await sha1(wad), bytes: wad, name: cleanFileName(fileName.replace(/\.(deh|bex)$/i, '.wad'), 'PATCH.WAD'),
    maps: [], format: null, warnings: ['A DeHackEd patch: it changes the game on any IWAD it is loaded with.'], deh: true };
}

/** An 8.3-style upper-case file name the engine's file system takes. */
export function cleanFileName(name, fallback) {
  const base = String(name || '').split(/[\\/]/).pop().replace(/[^A-Za-z0-9_.-]/g, '').toUpperCase();
  return /\.WAD$/.test(base) && base.length > 4 ? base.slice(0, 40) : fallback;
}

/** The IWADs a PWAD can be played on, best first. */
export function basesFor(entry) {
  if (entry.game === 'chex') return ['chex'];
  if (entry.format === 'ExMy') return ['doom', 'freedoom1', 'chex'];
  if (entry.format === 'MAPxx') return ['doom2', 'freedoom2', 'freedm', 'plutonia', 'tnt'];
  return ['doom2', 'freedoom2', 'freedm', 'doom', 'freedoom1', 'plutonia', 'tnt'];
}
