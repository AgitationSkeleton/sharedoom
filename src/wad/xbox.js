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
// menu lettering from the player's IWAD (no picture comes with the levels). The shareware has no
// E2M1 music: Freedoom: Phase 1's goes in with Sewers there.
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

/** A level-name picture: the text in Doom's menu lettering (cut from the IWAD's own menu pictures). */
export function namePicture(stack, text) {
  const font = tableFont(stack, DOOM_MENU_FONT);
  if (!font) return null;
  const canvas = renderText(font, text);
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return encodePatch(canvas.width, canvas.height, new Uint32Array(img.data.buffer), stack.palette());
}

/**
 * The PWAD for a game (iwadBytes: its IWAD; level: the Xbox level's WAD bytes; e2m1: a D_E2M1
 * music lump for the shareware, else null). Null if the game has no Xbox level slot.
 */
export function buildXboxWad(game, iwadBytes, level, { e2m1 = null } = {}) {
  const which = xboxLevelFor(game);
  if (!which || !level) return null;
  const stack = new WadStack([new Wad(iwadBytes)]);
  const lumps = which === 'sewers' ? levelLumps(level, 'E3M1', 'E1M10') : levelLumps(level, 'MAP01', 'MAP33');
  const pic = namePicture(stack, which === 'sewers' ? 'Sewers' : 'Betray');
  if (pic) lumps.push([which === 'sewers' ? 'SEWERS' : 'CWILV32', pic]);
  if (which === 'sewers' && !stack.has('D_E2M1') && e2m1) lumps.push(['D_E2M1', e2m1]);
  return writeWad('PWAD', lumps);
}
