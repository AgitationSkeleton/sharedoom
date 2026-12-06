// WAD reading for the shell: lump directory, palette, patches, flats, sounds
// and fonts. Everything the UI draws comes from the selected IWAD at runtime,
// so no game art lives in the repo.

const dec = new TextDecoder('latin1');
const MAX_LUMPS = 1 << 20;

export class Wad {
  /** @param {ArrayBuffer|Uint8Array} buf */
  constructor(buf, name = '') {
    this.bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    this.name = name;
    const dv = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    this.kind = dec.decode(this.bytes.subarray(0, 4));
    if (this.kind !== 'IWAD' && this.kind !== 'PWAD') throw new Error(`${name}: not a WAD`);
    const count = dv.getInt32(4, true);
    const dir = dv.getInt32(8, true);
    // (files come from other players and the internet: a directory must fit in the file, and no
    // real WAD has anywhere near a million lumps)
    if (count < 0 || count > MAX_LUMPS || (count && (dir < 12 || dir + count * 16 > this.bytes.length))) throw new Error(`${name}: damaged WAD directory`);
    this.lumps = new Array(count);
    this.index = new Map();          // last lump of a name wins, as in the engine
    for (let i = 0; i < count; i++) {
      const o = dir + i * 16;
      const nameBytes = this.bytes.subarray(o + 8, o + 16);
      const end = nameBytes.indexOf(0);
      const lname = dec.decode(end < 0 ? nameBytes : nameBytes.subarray(0, end)).toUpperCase();
      this.lumps[i] = { name: lname, pos: dv.getInt32(o, true), size: dv.getInt32(o + 4, true) };
      this.index.set(lname, i);
    }
  }

  has(name) { return this.index.has(name); }

  /** @returns {Uint8Array|null} */
  lump(name) {
    const i = this.index.get(name);
    if (i === undefined) return null;
    const l = this.lumps[i];
    return this.bytes.subarray(l.pos, l.pos + l.size);
  }

  /** Map names (ExMy / MAPxx) present in this WAD. */
  maps() {
    return this.lumps.map((l) => l.name).filter((n) => /^(E\dM\d|MAP\d\d)$/.test(n));
  }
}

/** A stack of WADs searched last-first (IWAD, then PWADs on top). */
export class WadStack {
  constructor(wads) { this.wads = wads; this._pal = null; }
  lump(name) {
    for (let i = this.wads.length - 1; i >= 0; i--) {
      const l = this.wads[i].lump(name);
      if (l) return l;
    }
    return null;
  }
  has(name) { return this.wads.some((w) => w.has(name)); }

  /** PLAYPAL palette 0 as Uint32 RGBA (little-endian ABGR) lookup. */
  palette() {
    if (this._pal) return this._pal;
    const p = this.lump('PLAYPAL');
    const pal = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      pal[i] = 0xff000000 | (p[i * 3 + 2] << 16) | (p[i * 3 + 1] << 8) | p[i * 3];
    }
    return (this._pal = pal);
  }

  patch(name) { const l = this.lump(name); return l ? decodePatch(l, this.palette()) : null; }
  flat(name) { const l = this.lump(name); return l && l.length >= 4096 ? decodeFlat(l, this.palette()) : null; }
  sound(name) { const l = this.lump(name); return l ? decodeDmxSound(l) : null; }
}

/**
 * Doom picture format -> { width, height, left, top, rgba: Uint32Array, mask: Uint8Array }
 */
export function decodePatch(d, pal) {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const width = dv.getUint16(0, true);
  const height = dv.getUint16(2, true);
  const left = dv.getInt16(4, true);
  const top = dv.getInt16(6, true);
  if (!width || !height || width > 4096 || height > 4096 || 8 + width * 4 > d.length) return null;
  const rgba = new Uint32Array(width * height);
  const mask = new Uint8Array(width * height);
  for (let x = 0; x < width; x++) {
    let p = dv.getUint32(8 + x * 4, true);
    let lastTop = -1;
    while (p < d.length && d[p] !== 0xff) {
      let topdelta = d[p];
      // DeePsea tall patches: a topdelta not above the last one is relative
      if (topdelta <= lastTop) topdelta += lastTop;
      lastTop = topdelta;
      const len = d[p + 1];
      for (let j = 0; j < len; j++) {
        const y = topdelta + j;
        if (y < height) {
          rgba[y * width + x] = pal[d[p + 3 + j]];
          mask[y * width + x] = 1;
        }
      }
      p += len + 4;
    }
  }
  return { width, height, left, top, rgba, mask };
}

export function decodeFlat(d, pal) {
  const rgba = new Uint32Array(4096);
  for (let i = 0; i < 4096; i++) rgba[i] = pal[d[i]];
  return { width: 64, height: 64, left: 0, top: 0, rgba, mask: new Uint8Array(4096).fill(1) };
}

/** DMX digital sound -> { rate, samples: Float32Array } */
export function decodeDmxSound(d) {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  if (d.length < 8 || dv.getUint16(0, true) !== 3) return null;
  const rate = dv.getUint16(2, true);
  let n = dv.getUint32(4, true);
  let start = 8;
  // Remove the 16 padding bytes at each end when present (as the engine does).
  if (n >= 32 && 8 + n <= d.length) { start += 16; n -= 32; }
  n = Math.min(n, d.length - start);
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) samples[i] = (d[start + i] - 128) / 128;
  return { rate, samples };
}

/** Image -> HTMLCanvasElement (1 px per Doom pixel). */
export function toCanvas(img) {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext('2d');
  const id = ctx.createImageData(img.width, img.height);
  new Uint32Array(id.data.buffer).set(img.rgba);
  ctx.putImageData(id, 0, 0);
  return c;
}

/** PackBits (ByteRun1) used by FON2 glyphs. */
function unpackBits(src, pos, outLen) {
  const out = new Uint8Array(outLen);
  let o = 0;
  while (o < outLen && pos < src.length) {
    const n = (src[pos] << 24) >> 24;      // signed byte
    pos++;
    if (n >= 0) {
      for (let i = 0; i <= n && o < outLen; i++) out[o++] = src[pos++];
    } else if (n !== -128) {
      const v = src[pos++];
      for (let i = 0; i < 1 - n && o < outLen; i++) out[o++] = v;
    }
  }
  return { out, pos };
}

/**
 * ZDoom FON2 font (Freedoom's DBIGFONT) -> { height, glyphs: Map<char, image>, space }
 * Colour 0 is transparent; the font carries its own palette.
 */
export function decodeFon2(d) {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  if (dec.decode(d.subarray(0, 4)) !== 'FON2') return null;
  const height = dv.getUint16(4, true);
  const first = d[6], last = d[7], constant = d[8], palSize = d[10], flags = d[11];
  let p = 12;
  if (flags & 1) p += 2;                    // kerning, unused here
  const count = last - first + 1;
  const widths = [];
  if (constant) {
    const w = dv.getUint16(p, true); p += 2;
    for (let i = 0; i < count; i++) widths.push(w);
  } else {
    for (let i = 0; i < count; i++) { widths.push(dv.getUint16(p, true)); p += 2; }
  }
  const pal = new Uint32Array(palSize + 1);
  for (let i = 0; i <= palSize; i++) {
    pal[i] = i === 0 ? 0 : (0xff000000 | (d[p + 2] << 16) | (d[p + 1] << 8) | d[p]);
    p += 3;
  }
  const glyphs = new Map();
  for (let i = 0; i < count; i++) {
    const w = widths[i];
    if (!w) continue;
    const r = unpackBits(d, p, w * height);
    p = r.pos;
    const rgba = new Uint32Array(w * height);
    const mask = new Uint8Array(w * height);
    for (let k = 0; k < r.out.length; k++) {
      if (r.out[k]) { rgba[k] = pal[r.out[k]]; mask[k] = 1; }
    }
    glyphs.set(String.fromCharCode(first + i), { width: w, height, left: 0, top: 0, rgba, mask });
  }
  const space = widths[32 - first] || Math.round(height / 2);
  return { height, glyphs, space, spacing: 1 };
}

/** STCFN small font (HUD/menu text) -> same shape as decodeFon2. */
export function smallFont(stack) {
  const glyphs = new Map();
  let height = 0;
  for (let c = 33; c <= 127; c++) {
    const name = 'STCFN' + String(c).padStart(3, '0');
    const img = stack.patch(name);
    if (!img) continue;
    // each glyph sits where its patch offset puts it, as in Doom's HUD: Doom 1's apostrophe,
    // comma, period and dash are short patches placed by their offsets, not on the baseline
    glyphs.set(String.fromCharCode(c), { ...img, top: -img.top });
    height = Math.max(height, img.height - img.top);
  }
  if (!glyphs.size) return null;
  const font = { height, glyphs, space: 4, spacing: 0, topAligned: true };
  ensureApostrophe(font);
  ensureHyphen(font);
  return font;
}

// ---- glyphs a font lacks, made from its own letters (same palette, nothing stored) ----

const blankGlyph = (w, h, top) => ({ width: w, height: h, left: 0, top, rgba: new Uint32Array(w * h), mask: new Uint8Array(w * h) });
const ink = (g, x, y) => x >= 0 && y >= 0 && x < g.width && y < g.height && g.mask[y * g.width + x];
function copyPx(dst, src, x, y, dx = x, dy = y) {
  if (!ink(src, x, y) || dx < 0 || dy < 0 || dx >= dst.width || dy >= dst.height) return;
  dst.rgba[dy * dst.width + dx] = src.rgba[y * src.width + x];
  dst.mask[dy * dst.width + dx] = 1;
}
/** The inked width of the left stem on row y (for letters like E, U). */
function stemWidth(g, y) {
  // the bright fill, not the dark outline around it (which would join the stem to the rest)
  const lit = (x) => ink(g, x, y) && Math.max(g.rgba[y * g.width + x] & 0xff, (g.rgba[y * g.width + x] >> 8) & 0xff, (g.rgba[y * g.width + x] >> 16) & 0xff) > 120;
  let x = 0;
  while (x < g.width && !lit(x)) x++;
  const x0 = x;
  while (x < g.width && lit(x)) x++;
  return { x0, x1: x };
}
/** The row between a and b (fractions of the height) with the least ink: e.g. E's bare stem. */
function thinRow(g, a, b) {
  let best = Math.round(g.height * a), least = Infinity;
  for (let y = Math.round(g.height * a); y <= Math.round(g.height * b); y++) {
    let n = 0;
    for (let x = 0; x < g.width; x++) n += ink(g, x, y) ? 1 : 0;
    if (n && n < least) { least = n; best = y; }
  }
  return best;
}
/** Top rows top..bottom inclusive of a glyph's inked part. */
function inkRows(g) {
  let a = -1, b = -1;
  for (let y = 0; y < g.height; y++) for (let x = 0; x < g.width; x++) if (ink(g, x, y)) { if (a < 0) a = y; b = y; break; }
  return [a, b];
}

/**
 * A font without an apostrophe gets one: the top of its "!" (or "I"), the same strokes and
 * shading, at cap height and placed at the top. A font that has one keeps it.
 */
export function ensureApostrophe(font) {
  if (!font || font.glyphs.has("'")) return font;
  const src = font.glyphs.get('!') || font.glyphs.get('I') || font.glyphs.get('l');
  if (!src) return font;
  const [y0, y1] = inkRows(src);
  if (y0 < 0) return font;
  const n = Math.max(2, Math.round((y1 - y0 + 1) * 0.36));
  let xa = src.width, xb = -1;
  for (let y = y0; y < y0 + n; y++) for (let x = 0; x < src.width; x++) if (ink(src, x, y)) { xa = Math.min(xa, x); xb = Math.max(xb, x); }
  const w = xb - xa + 1;
  const top = font.topAligned ? (src.top || 0) + y0 : 0;
  const g = blankGlyph(w, font.topAligned ? n : src.height, top);
  for (let y = y0; y < y0 + n; y++) for (let x = xa; x <= xb; x++) copyPx(g, src, x, y, x - xa, font.topAligned ? y - y0 : y);
  font.glyphs.set("'", g);
  return font;
}

/**
 * A font without a hyphen gets one: the middle bar of its "E" (or "H"), fill and outline, at
 * the same height as in the letter. A font that has one keeps it.
 */
export function ensureHyphen(font) {
  if (!font || font.glyphs.has('-')) return font;
  const src = font.glyphs.get('E') || font.glyphs.get('H') || font.glyphs.get('e');
  if (!src) return font;
  const lit = (x, y) => ink(src, x, y) && Math.max(src.rgba[y * src.width + x] & 0xff, (src.rgba[y * src.width + x] >> 8) & 0xff, (src.rgba[y * src.width + x] >> 16) & 0xff) > 120;
  // the bar: the mid-height rows whose bright run reaches furthest right
  const reach = (y) => { let r = -1; for (let x = 0; x < src.width; x++) if (lit(x, y)) r = x; return r; };
  const [a, b] = inkRows(src);
  if (a < 0) return font;
  let best = -1, rows = [];
  for (let y = a + Math.round((b - a) * 0.3); y <= a + Math.round((b - a) * 0.7); y++) {
    const r = reach(y);
    if (r > best) { best = r; rows = [y]; } else if (r === best && rows[rows.length - 1] === y - 1) rows.push(y);
  }
  if (!rows.length) return font;
  const y0 = Math.max(0, rows[0] - 1), y1 = Math.min(src.height - 1, rows[rows.length - 1] + 1);
  // a clean bar: each row's colour from the middle of E's bar (so its shading), closed at both ends
  const mid = Math.max(0, Math.min(src.width - 1, Math.round(best * 0.6)));
  const h = y1 - y0 + 1, w = Math.max(4, Math.round((b - a + 1) * 0.45));
  const g = blankGlyph(w, font.topAligned ? h : src.height, font.topAligned ? (src.top || 0) + y0 : 0);
  const edge = ink(src, mid, y0) ? src.rgba[y0 * src.width + mid] : src.rgba[rows[0] * src.width + mid];
  for (let k = 0; k < h; k++) {
    const y = y0 + k, row = font.topAligned ? k : y;
    const fill = ink(src, mid, y) ? src.rgba[y * src.width + mid] : edge;
    for (let x = 0; x < w; x++) {
      g.rgba[row * w + x] = x === 0 || x === w - 1 ? edge : fill;
      g.mask[row * w + x] = 1;
    }
  }
  font.glyphs.set('-', g);
  return font;
}

/**
 * Letters Doom's menu pictures never spell (B, F, J, and its "!"), built from ones they do:
 * B is P's bowl over D's, F is E without its foot, J is U without its left stem above the
 * curve, ! is I with a gap. Lowercase (small capitals) the same way from p, d, e, u, i.
 */
function synthLetters(glyphs) {
  const g = (c) => glyphs.get(c);
  const two = (top, bottom, split) => {
    const w = Math.max(top.width, bottom.width), h = Math.max(top.height, bottom.height);
    const out = blankGlyph(w, h, top.top);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) copyPx(out, y < split ? top : bottom, x, y);
    return out;
  };
  const without = (src, keep) => {
    const out = blankGlyph(src.width, src.height, src.top);
    for (let y = 0; y < src.height; y++) for (let x = 0; x < src.width; x++) if (keep(x, y)) copyPx(out, src, x, y);
    return out;
  };
  for (const [P, D, E, U, I, B, F, J] of [['P', 'D', 'E', 'U', 'I', 'B', 'F', 'J'], ['p', 'd', 'e', 'u', 'i', 'b', 'f', 'j']]) {
    if (g(P) && g(D)) {
      // P down to the bar that closes its bowl (its widest bright row mid-height), then D's lower bowl
      const p = g(P);
      let bar = Math.floor(p.height / 2), most = -1;
      for (let y = Math.round(p.height * 0.3); y <= Math.round(p.height * 0.7); y++) {
        let n = 0;
        for (let x = 0; x < p.width; x++) if (ink(p, x, y) && (p.rgba[y * p.width + x] & 0xff) > 120) n++;
        if (n > most) { most = n; bar = y; }
      }
      glyphs.set(B, two(p, g(D), bar + 2));
    }
    if (!g(F) && g(E)) {
      const e = g(E), stem = stemWidth(e, thinRow(e, 0.15, 0.45)), foot = Math.round(e.height * 0.66);
      glyphs.set(F, without(e, (x, y) => y < foot || x < stem.x1 + 1));
    }
    if (!g(J) && g(U)) {
      // (U's stems stand apart: the left one ends at the first gap on a mid row)
      const u = g(U), row = thinRow(u, 0.2, 0.55);
      let gap = 0;
      while (gap < u.width && !ink(u, gap, row)) gap++;
      while (gap < u.width && ink(u, gap, row)) gap++;
      const stem = { x1: gap - 1 }, curve = Math.round(u.height * 0.62);
      glyphs.set(J, without(u, (x, y) => y >= curve || x >= stem.x1 + 1));
    }
    if (I === 'I' && !g('!') && g(I)) {
      const i = g(I), [a, b] = inkRows(i);
      glyphs.set('!', without(i, (x, y) => y < b - 3 || y > b - 2));
      void a;
    }
  }
}

// Doom's menu titles are pictures, not a font. For IWADs without a big font
// (doom1.wad) the shell cuts letters out of these pictures at runtime: every
// letter is separated by fully transparent columns. A picture whose segment
// count does not match its text is skipped, so a bad cut never shows up.
const MENU_TEXT = {
  M_NGAME: 'NEW GAME', M_OPTION: 'OPTIONS', M_LOADG: 'LOAD GAME', M_SAVEG: 'SAVE GAME',
  M_QUITG: 'QUIT GAME', M_RDTHIS: 'READ THIS!', M_ENDGAM: 'END GAME', M_MESSG: 'MESSAGES:',
  M_SVOL: 'SOUND VOLUME', M_MSENS: 'MOUSE SENSITIVITY', M_SCRNSZ: 'SCREEN SIZE',
  M_DETAIL: 'GRAPHIC DETAIL:', M_SFXVOL: 'SFX VOLUME', M_MUSVOL: 'MUSIC VOLUME',
  M_SKILL: 'CHOOSE SKILL LEVEL:', M_EPISOD: 'WHICH EPISODE?', M_NEWG: 'NEW GAME',
  M_HURT: 'HURT ME PLENTY.', M_ULTRA: 'ULTRA-VIOLENCE.', M_NMARE: 'NIGHTMARE!',
  M_JKILL: "I'M TOO YOUNG TO DIE.", M_ROUGH: 'HEY, NOT TOO ROUGH.',
  M_EPI1: 'KNEE-DEEP IN THE DEAD', M_EPI2: 'THE SHORES OF HELL', M_EPI3: 'INFERNO',
  M_PAUSE: 'PAUSE', M_DISP: 'DISPLAY', M_OPTTTL: 'OPTIONS', M_LGTTL: 'LOAD GAME', M_SGTTL: 'SAVE GAME',
};

function columnRuns(img) {
  const runs = [];
  let start = -1;
  for (let x = 0; x <= img.width; x++) {
    let any = false;
    if (x < img.width) for (let y = 0; y < img.height; y++) if (img.mask[y * img.width + x]) { any = true; break; }
    if (any && start < 0) start = x;
    if (!any && start >= 0) { runs.push([start, x]); start = -1; }
  }
  return runs;
}

function crop(img, x0, x1) {
  const w = x1 - x0;
  const rgba = new Uint32Array(w * img.height);
  const mask = new Uint8Array(w * img.height);
  for (let y = 0; y < img.height; y++) {
    rgba.set(img.rgba.subarray(y * img.width + x0, y * img.width + x1), y * w);
    mask.set(img.mask.subarray(y * img.width + x0, y * img.width + x1), y * w);
  }
  return { width: w, height: img.height, left: 0, top: 0, rgba, mask };
}

// Doom's menu letters touch: their dark outlines merge, so transparent columns
// only separate words. Each letter's fill is bright, though, and touching
// letters share a dark outline column. So inside a word, a letter is a run of
// columns holding bright pixels, plus one outline column on each side.
const BRIGHT = 120;
function brightColumns(img, a, b) {
  const out = [];
  for (let x = a; x < b; x++) {
    let n = 0, sum = 0;
    for (let y = 0; y < img.height; y++) {
      const i = y * img.width + x;
      if (!img.mask[i]) continue;
      const v = img.rgba[i];
      const br = Math.max(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff);
      sum += br;
      if (br >= BRIGHT) n++;
    }
    out.push({ n, sum });
  }
  return out;
}

function splitWord(img, a, b, k) {
  if (k === 1) return Object.assign([[a, b]], { clean: true });
  const cols = brightColumns(img, a, b);
  let runs = [];
  let s = -1;
  for (let x = 0; x <= cols.length; x++) {
    const on = x < cols.length && cols[x].n > 0;
    if (on && s < 0) s = x;
    if (!on && s >= 0) { runs.push([s, x]); s = -1; }
  }
  const clean = runs.length === k;     // every letter had its own bright run
  // Too many runs: a letter has a dark column inside. Merge the closest pair.
  while (runs.length > k) {
    let gi = 0, gw = Infinity;
    for (let i = 0; i + 1 < runs.length; i++) {
      const g = runs[i + 1][0] - runs[i][1];
      const w = (runs[i][1] - runs[i][0]) + (runs[i + 1][1] - runs[i + 1][0]);
      const score = g * 100 + w;           // smallest gap, then narrowest pair
      if (score < gw) { gw = score; gi = i; }
    }
    runs.splice(gi, 2, [runs[gi][0], runs[gi + 1][1]]);
  }
  // Too few: two fills touch. Split the widest run at its darkest column.
  while (runs.length < k) {
    let wi = 0;
    runs.forEach((r, i) => { if (r[1] - r[0] > runs[wi][1] - runs[wi][0]) wi = i; });
    const [r0, r1] = runs[wi];
    if (r1 - r0 < 4) return null;
    let cut = r0 + 2, low = Infinity;
    for (let x = r0 + 2; x < r1 - 2; x++) {
      if (cols[x].sum < low) { low = cols[x].sum; cut = x; }
    }
    runs.splice(wi, 1, [r0, cut], [cut + 1, r1]);
  }
  return Object.assign(runs.map(([r0, r1]) => [a + Math.max(0, r0 - 1), a + Math.min(cols.length, r1 + 1)]), { clean });
}

/**
 * Doom's menu font cut from doom1.wad's menu pictures with a crop table
 * (src/wad/doomfont.js, made by tools/gen_doomfont.py from a hand-separated
 * reference): clean letters, joined with a one-pixel kerning like Doom's own
 * art. Returns null if the pictures are not there (another IWAD).
 */
const TABLE_CHARS = /^[A-Za-z0-9.,'!?:_-]$/;
export function tableFont(stack, table) {
  const glyphs = new Map();
  const pics = new Map();
  let height = table.height;
  for (const [ch, [lump, x, y, w, h, top, drop]] of Object.entries(table.glyphs)) {
    if (!TABLE_CHARS.test(ch)) continue;
    if (!pics.has(lump)) pics.set(lump, stack.patch(lump));
    const pic = pics.get(lump);
    if (!pic || x + w > pic.width || y + h > pic.height) continue;
    const g = crop(pic, x, x + w);
    const rgba = new Uint32Array(w * h), mask = new Uint8Array(w * h);
    for (let yy = 0; yy < h; yy++) {
      rgba.set(g.rgba.subarray((y + yy) * w, (y + yy + 1) * w), yy * w);
      mask.set(g.mask.subarray((y + yy) * w, (y + yy + 1) * w), yy * w);
    }
    for (const [dx, dy] of drop) { rgba[dy * w + dx] = 0; mask[dy * w + dx] = 0; }
    glyphs.set(ch, { width: w, height: h, left: 0, top, rgba, mask });
    height = Math.max(height, top + h);
  }
  // the crop table's "b" is not a B (no doom1 menu picture spells one): rebuilt with the rest
  glyphs.delete('b');
  glyphs.delete('B');
  synthLetters(glyphs);
  return glyphs.size >= 40 ? { height, glyphs, space: table.space, spacing: table.kerning, topAligned: true } : null;
}

/** The menu picture that shows exactly this text (e.g. 'New Game' -> M_NGAME), if any. */
export function menuPictureFor(text) {
  const key = String(text).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!key) return null;
  for (const [lump, t] of Object.entries(MENU_TEXT)) if (t.replace(/[^A-Z0-9]/g, '') === key) return lump;
  return null;
}

/**
 * Build a big font from the menu title pictures. Doom draws the first letter
 * of each word as a tall capital and the rest as small caps, so word-initial
 * letters become the uppercase glyphs and the others the lowercase ones:
 * "ShareDoom" then renders the way Doom's own menus look. Every letter is
 * cut from several pictures; the median-width cut wins, so an odd split in
 * one picture never shows.
 */
export function menuPictureFont(stack) {
  const cand = new Map();
  let height = 0;
  for (const [lump, text] of Object.entries(MENU_TEXT)) {
    const img = stack.patch(lump);
    if (!img) continue;
    const words = text.split(' ');
    let runs = columnRuns(img);
    // Merge the runs with the smallest gaps until there is one run per word.
    while (runs.length > words.length) {
      let gi = 0, gw = Infinity;
      for (let i = 0; i + 1 < runs.length; i++) {
        const g = runs[i + 1][0] - runs[i][1];
        if (g < gw) { gw = g; gi = i; }
      }
      runs.splice(gi, 2, [runs[gi][0], runs[gi + 1][1]]);
    }
    if (runs.length !== words.length) continue;
    words.forEach((word, wi) => {
      const [a, b] = runs[wi];
      const cuts = splitWord(img, a, b, word.length) || [];
      cuts.forEach(([x0, x1], i) => {
        if (x1 <= x0) return;
        const raw = crop(img, x0, x1);
        // Capitals start at the top of the picture; small caps start lower.
        let top = 0;
        while (top < raw.height && !raw.mask.subarray(top * raw.width, (top + 1) * raw.width).some((v) => v)) top++;
        const ch = /[A-Z]/.test(word[i]) ? (top <= 1 ? word[i] : word[i].toLowerCase()) : word[i];
        if (!cand.has(ch)) cand.set(ch, []);
        const g = trimRows(trimCols(raw));
        g.clean = !!cuts.clean;
        g.src = lump;
        cand.get(ch).push(g);
      });
    });
    height = Math.max(height, img.height);
  }
  const glyphs = new Map();
  for (const [ch, all] of cand) {
    // only letters from words that split cleanly; then the median width
    const list = all.filter((g) => g.clean);
    if (!list.length) continue;
    list.sort((p, q) => p.width - q.width);
    glyphs.set(ch, list[(list.length - 1) >> 1]);
  }
  // Neighbouring letters share their one-pixel outline, as in Doom's pictures.
  return glyphs.size >= 20 ? { height, glyphs, space: Math.round(height * 0.4), spacing: -1, merge: true, baseline: true } : null;
}

// Keep only the pixels joined (4-way: no corner hops) to the letter's own fill: bits
// of a neighbouring letter's outline that ended up in the cut drop away.
// Then trim empty edge columns.
function trimCols(img) {
  const W = img.width, H = img.height;
  const keep = new Uint8Array(W * H);
  const stack = [];
  for (let i = 0; i < W * H; i++) {
    if (!img.mask[i]) continue;
    const v = img.rgba[i];
    if (Math.max(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff) >= BRIGHT) { keep[i] = 1; stack.push(i); }
  }
  if (!stack.length) return img;
  while (stack.length) {
    const i = stack.pop(), x = i % W, y = (i / W) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const j = ny * W + nx;
      if (img.mask[j] && !keep[j]) { keep[j] = 1; stack.push(j); }
    }
  }
  const rgba = img.rgba.slice(), mask = img.mask.slice();
  for (let i = 0; i < W * H; i++) if (!keep[i]) { rgba[i] = 0; mask[i] = 0; }
  // dark specks with at most one neighbour are scraps of another letter
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < W * H; i++) {
      if (!mask[i]) continue;
      const v = rgba[i];
      if (Math.max(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff) >= BRIGHT) continue;
      const x = i % W, y = (i / W) | 0;
      let n = 0;
      if (x > 0 && mask[i - 1]) n++;
      if (x < W - 1 && mask[i + 1]) n++;
      if (y > 0 && mask[i - W]) n++;
      if (y < H - 1 && mask[i + W]) n++;
      if (n <= 1) { rgba[i] = 0; mask[i] = 0; }
    }
  }
  const out = { ...img, rgba, mask };
  const empty = (x) => { for (let y = 0; y < H; y++) if (mask[y * W + x]) return false; return true; };
  const dark = (x) => { for (let y = 0; y < H; y++) { const i = y * W + x; if (mask[i] && Math.max(rgba[i] & 0xff, (rgba[i] >> 8) & 0xff, (rgba[i] >> 16) & 0xff) >= BRIGHT) return false; } return true; };
  let a = 0, b = W;
  while (b - a > 1 && empty(a)) a++;
  while (b - a > 1 && empty(b - 1)) b--;
  // one outline column per side: neighbours share it when words are composed
  while (b - a > 3 && dark(a) && dark(a + 1)) a++;
  while (b - a > 3 && dark(b - 1) && dark(b - 2)) b--;
  return a === 0 && b === W ? out : crop(out, a, b);
}
// Drop empty rows at the bottom so glyphs of different pictures share a baseline.
function trimRows(img) {
  let h = img.height;
  while (h > 1 && !img.mask.subarray((h - 1) * img.width, h * img.width).some((v) => v)) h--;
  if (h === img.height) return img;
  return { ...img, height: h, rgba: img.rgba.slice(0, h * img.width), mask: img.mask.slice(0, h * img.width) };
}

/**
 * Draw text in a font to a canvas. Lowercase falls back to uppercase, and
 * missing characters fall back to `fallback` (scaled to the same height).
 */
// Colour ramps for recolouring text while keeping its shading, the way Doom's
// colour translation tables recolour its red font (gold values, white
// highlights, grey disabled). Each pixel's brightness picks a point on the ramp.
export const RAMPS = {
  gold: [[0, 0x2a1400], [0.45, 0xb8740c], [0.75, 0xf0c040], [1, 0xfff4b0]],
  white: [[0, 0x202020], [0.5, 0x9c9c9c], [0.8, 0xdcdcdc], [1, 0xffffff]],
  green: [[0, 0x062206], [0.5, 0x2c9a2c], [0.8, 0x6fe06f], [1, 0xd0ffd0]],
  gray: [[0, 0x141414], [0.6, 0x5c5c5c], [1, 0x8c8c8c]],
  red: [[0, 0x2a0000], [0.5, 0x9c0000], [0.8, 0xe03030], [1, 0xff9090]],
  blue: [[0, 0x000828], [0.5, 0x2a4ac8], [0.8, 0x6a8cff], [1, 0xd0dcff]],
};

function rampColor(ramp, t) {
  let i = 1;
  while (i < ramp.length - 1 && t > ramp[i][0]) i++;
  const [t0, c0] = ramp[i - 1], [t1, c1] = ramp[i];
  const f = Math.max(0, Math.min(1, (t - t0) / (t1 - t0 || 1)));
  const ch = (s) => Math.round(((c0 >> s) & 255) + (((c1 >> s) & 255) - ((c0 >> s) & 255)) * f);
  return 0xff000000 | (ch(0) << 16) | (ch(8) << 8) | ch(16);      // ABGR
}

const recolorCache = new WeakMap();
/** A copy of a glyph image recoloured along a ramp (cached per glyph). */
export function recolor(img, rampName) {
  const ramp = RAMPS[rampName];
  if (!ramp) return img;
  let per = recolorCache.get(img);
  if (!per) recolorCache.set(img, (per = {}));
  if (per[rampName]) return per[rampName];
  const rgba = new Uint32Array(img.rgba.length);
  for (let i = 0; i < rgba.length; i++) {
    if (!img.mask[i]) continue;
    const v = img.rgba[i];
    const b = Math.max(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff) / 255;
    rgba[i] = rampColor(ramp, b);
  }
  return (per[rampName] = { ...img, rgba });
}

export function renderText(font, text, { fallback = null, tint = null, color = null } = {}) {
  const parts = [];
  let w = 0;
  for (const raw of text) {
    if (raw === ' ') { parts.push(null); w += font.space; continue; }
    let g = font.glyphs.get(raw) || font.glyphs.get(raw.toUpperCase()) || font.glyphs.get(raw.toLowerCase());
    let scale = 1;
    if (!g && fallback) {
      g = fallback.glyphs.get(raw) || fallback.glyphs.get(raw.toUpperCase());
      scale = g ? font.height / fallback.height : 1;
    }
    if (!g) { parts.push(null); w += font.space; continue; }
    parts.push({ g, scale });
    w += Math.round(g.width * scale) + font.spacing;
  }
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, font.height);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  // Menu-picture fonts overlap neighbours by their outline columns and keep the
  // brighter pixel where they overlap, so letter fills meet the way they do in
  // Doom's own pictures instead of leaving a dark seam between letters.
  const buf = font.merge ? new Uint32Array(c.width * c.height) : null;
  const lum = (v) => Math.max(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff);
  let x = 0;
  const seams = [];
  let prevMerged = false;
  for (const p of parts) {
    if (!p) { x += font.space; prevMerged = false; continue; }
    if (buf && p.scale === 1) {
      const g = color ? recolor(p.g, color) : p.g;
      const top = font.height - g.height;
      for (let yy = 0; yy < g.height; yy++) for (let xx = 0; xx < g.width; xx++) {
        const si = yy * g.width + xx;
        if (!g.mask[si]) continue;
        const di = (top + yy) * c.width + x + xx;
        if (x + xx < 0 || x + xx >= c.width || top + yy < 0) continue;
        const d = buf[di];
        if (!d || lum(g.rgba[si]) >= lum(d)) buf[di] = g.rgba[si];
      }
      if (x > 0 && prevMerged) seams.push(x);           // the shared outline column
      prevMerged = true;
      x += g.width + font.spacing;
      continue;
    }
    prevMerged = false;
    const gc = glyphCanvas(color ? recolor(p.g, color) : p.g);
    const gw = Math.round(p.g.width * p.scale), gh = Math.round(p.g.height * p.scale);
    ctx.drawImage(gc, x, font.topAligned && p.scale === 1 ? p.g.top : font.height - gh, gw, gh);
    x += gw + font.spacing;
  }
  if (buf) {
    // draw the merged letters under anything drawn with the fallback font
    const id = ctx.createImageData(c.width, c.height);
    new Uint32Array(id.data.buffer).set(buf);
    const tmp = document.createElement('canvas');
    tmp.width = c.width; tmp.height = c.height;
    tmp.getContext('2d').putImageData(id, 0, 0);
    ctx.globalCompositeOperation = 'destination-over';
    ctx.drawImage(tmp, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
  }
  if (tint) {
    ctx.globalCompositeOperation = 'source-atop';
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, c.width, c.height);
  }
  return c;
}

const glyphCache = new WeakMap();
function glyphCanvas(g) {
  let c = glyphCache.get(g);
  if (!c) { c = toCanvas(g); glyphCache.set(g, c); }
  return c;
}
