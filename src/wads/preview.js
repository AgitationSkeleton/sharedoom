// Automap thumbnails: a level's line geometry, the way Doom's automap draws it
// (walls, floor steps, ceiling steps; secret-hidden lines left out), snapped to
// a small grid and merged so a whole map is a few hundred lines. Read from a
// WAD at runtime, or from a pre-made file (src/wads/previews/<id>.json, made by
// tools/gen_previews.py with the same rules) when the WAD is not on this device.
//
// A preview: { lines: [[x1, y1, x2, y2, kind]...], bounds: { minX, minY, maxX, maxY } }
// in map units; kind 0 one-sided (wall), 1 two-sided with a floor change,
// 2 two-sided with only a ceiling change.

export const GRID = 128;
const ML_DONTDRAW = 0x80;

/** Raw automap lines of one map in a parsed Wad (wad.js), or null. */
export function mapLines(wad, mapName) {
  const i = wad.lumps.findLastIndex((l) => l.name === mapName);   // the engine uses the last of a name
  if (i < 0) return null;
  const sub = {};
  for (let j = i + 1; j < Math.min(wad.lumps.length, i + 12); j++) {
    const l = wad.lumps[j];
    if (/^(E\dM\d|MAP\d\d)$/.test(l.name)) break;
    if (!(l.name in sub)) sub[l.name] = wad.bytes.subarray(l.pos, l.pos + l.size);
  }
  const V = sub.VERTEXES, L = sub.LINEDEFS, SD = sub.SIDEDEFS, SE = sub.SECTORS;
  if (!V || !L || !SD || !SE || sub.BEHAVIOR) return null;
  const dv = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
  const v = dv(V), l = dv(L), sd = dv(SD), se = dv(SE);
  const nv = V.length / 4, nsd = SD.length / 30, nse = SE.length / 26;
  const sector = (side) => {
    if (side >= nsd) return -1;
    const s = sd.getUint16(side * 30 + 28, true);
    return s < nse ? s : -1;
  };
  const out = [];
  for (let o = 0; o + 14 <= L.length; o += 14) {
    const a = l.getUint16(o, true), b = l.getUint16(o + 2, true), flags = l.getUint16(o + 4, true);
    const front = l.getUint16(o + 10, true), back = l.getUint16(o + 12, true);
    if (a >= nv || b >= nv || flags & ML_DONTDRAW) continue;
    let kind = 0;
    const fs = sector(front), bs = back === 0xffff ? -1 : sector(back);
    if (fs >= 0 && bs >= 0) {
      const ff = se.getInt16(fs * 26, true), bf = se.getInt16(bs * 26, true);
      const fc = se.getInt16(fs * 26 + 2, true), bc = se.getInt16(bs * 26 + 2, true);
      if (ff !== bf) kind = 1;
      else if (fc !== bc) kind = 2;
      else continue;                         // no height change: the automap leaves it out
    }
    out.push([v.getInt16(a * 4, true), v.getInt16(a * 4 + 2, true), v.getInt16(b * 4, true), v.getInt16(b * 4 + 2, true), kind]);
  }
  return out;
}

const gcd = (a, b) => { a = Math.abs(a); b = Math.abs(b); while (b) [a, b] = [b, a % b]; return a || 1; };

/**
 * Snap lines to a GRID x GRID box and merge collinear, touching or overlapping
 * lines of one kind. Returns { q: [[x1,y1,x2,y2,kind] grid units], bounds }.
 */
export function quantise(lines, grid = GRID) {
  if (!lines?.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x1, y1, x2, y2] of lines) {
    minX = Math.min(minX, x1, x2); maxX = Math.max(maxX, x1, x2);
    minY = Math.min(minY, y1, y2); maxY = Math.max(maxY, y1, y2);
  }
  const scale = (grid - 1) / Math.max(1, maxX - minX, maxY - minY);
  const groups = new Map();
  for (const [x1, y1, x2, y2, k] of lines) {
    let a = [Math.round((x1 - minX) * scale), Math.round((y1 - minY) * scale)];
    let b = [Math.round((x2 - minX) * scale), Math.round((y2 - minY) * scale)];
    if (a[0] === b[0] && a[1] === b[1]) continue;
    if (a[0] > b[0] || (a[0] === b[0] && a[1] > b[1])) [a, b] = [b, a];
    const g = gcd(b[0] - a[0], b[1] - a[1]);
    const dx = (b[0] - a[0]) / g, dy = (b[1] - a[1]) / g;
    const c = dy * a[0] - dx * a[1];
    const key = `${k}|${dx}|${dy}|${c}`;
    const t0 = a[0] * dx + a[1] * dy, t1 = b[0] * dx + b[1] * dy;
    if (!groups.has(key)) groups.set(key, { k, t: [] });
    groups.get(key).t.push([t0, t1, a, b]);
  }
  const q = [];
  for (const g of groups.values()) {
    g.t.sort((p, r) => p[0] - r[0]);
    let cur = null;
    for (const s of g.t) {
      if (cur && s[0] <= cur[1]) { if (s[1] > cur[1]) { cur[1] = s[1]; cur[3] = s[3]; } continue; }
      if (cur) q.push([...cur[2], ...cur[3], g.k]);
      cur = [s[0], s[1], s[2], s[3]];
    }
    if (cur) q.push([...cur[2], ...cur[3], g.k]);
  }
  return { q, bounds: { minX, minY, maxX, maxY }, scale };
}

/** Grid lines back to map units. */
export function expand({ q, bounds, scale }) {
  const s = 1 / scale;
  return {
    lines: q.map(([x1, y1, x2, y2, k]) => [Math.round(bounds.minX + x1 * s), Math.round(bounds.minY + y1 * s),
      Math.round(bounds.minX + x2 * s), Math.round(bounds.minY + y2 * s), k]),
    bounds: { ...bounds },
  };
}

/** A preview from a parsed WAD, or null. */
export function previewFromWad(wad, mapName) {
  const r = quantise(mapLines(wad, mapName));
  return r ? expand(r) : null;
}

/**
 * Pack grid lines into the previews file's string: 4 bytes a line (x1 | kind bit 0 << 7,
 * y1 | kind bit 1 << 7, x2, y2), base64. GRID must be 128 or less.
 */
export function pack(q) {
  const b = new Uint8Array(q.length * 4);
  q.forEach(([x1, y1, x2, y2, k], i) => { b.set([x1 | ((k & 1) << 7), y1 | ((k & 2) << 6), x2, y2], i * 4); });
  let s = '';
  for (const c of b) s += String.fromCharCode(c);
  return btoa(s);
}

/** A previews file entry { b: [minX, minY, maxX, maxY], d: base64 } -> a preview. */
export function unpack(e) {
  const bin = atob(e.d);
  const q = [];
  for (let i = 0; i + 3 < bin.length; i += 4) {
    const x1 = bin.charCodeAt(i), y1 = bin.charCodeAt(i + 1);
    q.push([x1 & 127, y1 & 127, bin.charCodeAt(i + 2), bin.charCodeAt(i + 3), (x1 >> 7) | ((y1 >> 7) << 1)]);
  }
  const [minX, minY, maxX, maxY] = e.b;
  return expand({ q, bounds: { minX, minY, maxX, maxY }, scale: (GRID - 1) / Math.max(1, maxX - minX, maxY - minY) });
}
