// A map's automap, drawn from its lumps (VERTEXES, LINEDEFS, SIDEDEFS,
// SECTORS) in Doom's automap colours (am_map.c): one-sided walls red,
// floor-height changes brown, ceiling-height changes yellow; secret lines look
// like walls and ML_DONTDRAW lines are left out, as in the game. Two-sided
// lines with no height change only show with the computer map, so not here.

const ML_SECRET = 32, ML_DONTDRAW = 128;
const REDS = 176, BROWNS = 64, YELLOWS = 231;     // PLAYPAL indices (am_map.c)

/**
 * The lines of map `lump` (E1M1, MAP01...) in a WadStack: the topmost WAD with
 * that map wins, as in the engine. Null if no WAD has it.
 * @returns {{lines: Int16Array[], colors: number[], box: number[]} | null}
 */
export function mapLines(stack, lump) {
  for (let w = stack.wads.length - 1; w >= 0; w--) {
    const wad = stack.wads[w];
    const at = wad.index.get(lump);
    if (at === undefined) continue;
    const part = {};
    for (let i = at + 1; i < Math.min(wad.lumps.length, at + 12); i++) {
      const l = wad.lumps[i];
      if (/^(E\dM\d|MAP\d\d)$/.test(l.name)) break;
      if (!part[l.name]) part[l.name] = wad.bytes.subarray(l.pos, l.pos + l.size);
    }
    if (!part.VERTEXES || !part.LINEDEFS) return null;
    return decode(part);
  }
  return null;
}

function decode(p) {
  const dv = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
  const V = dv(p.VERTEXES), L = dv(p.LINEDEFS);
  const S = p.SIDEDEFS ? dv(p.SIDEDEFS) : null, SEC = p.SECTORS ? dv(p.SECTORS) : null;
  const hexen = !!p.BEHAVIOR;
  const size = hexen ? 16 : 14;
  const sideOff = hexen ? 12 : 10;
  const nv = Math.floor(p.VERTEXES.length / 4);
  const ns = S ? Math.floor(p.SIDEDEFS.length / 30) : 0;
  const nsec = SEC ? Math.floor(p.SECTORS.length / 26) : 0;
  const sector = (side) => {
    if (side < 0 || side >= ns) return -1;
    const s = S.getUint16(side * 30 + 28, true);
    return s < nsec ? s : -1;
  };
  const lines = [], colors = [];
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i + size <= p.LINEDEFS.length; i += size) {
    const v1 = L.getUint16(i, true), v2 = L.getUint16(i + 2, true), flags = L.getUint16(i + 4, true);
    if (v1 >= nv || v2 >= nv || flags & ML_DONTDRAW) continue;
    const front = sector(L.getInt16(i + sideOff, true)), back = sector(L.getInt16(i + sideOff + 2, true));
    let color;
    if (back < 0 || front < 0 || flags & ML_SECRET) color = REDS;
    else if (SEC.getInt16(front * 26, true) !== SEC.getInt16(back * 26, true)) color = BROWNS;
    else if (SEC.getInt16(front * 26 + 2, true) !== SEC.getInt16(back * 26 + 2, true)) color = YELLOWS;
    else continue;
    const x1 = V.getInt16(v1 * 4, true), y1 = V.getInt16(v1 * 4 + 2, true);
    const x2 = V.getInt16(v2 * 4, true), y2 = V.getInt16(v2 * 4 + 2, true);
    lines.push([x1, y1, x2, y2]);
    colors.push(color);
    box[0] = Math.min(box[0], x1, x2); box[1] = Math.min(box[1], y1, y2);
    box[2] = Math.max(box[2], x1, x2); box[3] = Math.max(box[3], y1, y2);
  }
  return lines.length ? { lines, colors, box } : null;
}

/**
 * Draw a map into a canvas: fitted with a margin, north up, one-pixel lines
 * (Bresenham, like the automap itself) on black. Returns the lines drawn.
 */
export function drawMap(canvas, map, palette) {
  const W = canvas.width, H = canvas.height;
  const g = canvas.getContext('2d');
  const img = g.createImageData(W, H);
  const px = new Uint32Array(img.data.buffer);
  px.fill(0xff000000);
  if (map) {
    const [x0, y0, x1, y1] = map.box;
    const m = 4;
    const k = Math.min((W - 2 * m) / Math.max(1, x1 - x0), (H - 2 * m) / Math.max(1, y1 - y0));
    const ox = (W - (x1 - x0) * k) / 2, oy = (H - (y1 - y0) * k) / 2;
    // walls last, so they win where lines meet
    const order = map.colors.map((c, i) => i).sort((a, b) => (map.colors[a] === REDS) - (map.colors[b] === REDS));
    for (const i of order) {
      const [ax, ay, bx, by] = map.lines[i];
      line(px, W, H,
        Math.round(ox + (ax - x0) * k), Math.round(H - oy - (ay - y0) * k),
        Math.round(ox + (bx - x0) * k), Math.round(H - oy - (by - y0) * k), palette[map.colors[i]]);
    }
  }
  g.putImageData(img, 0, 0);
  return map ? map.lines.length : 0;
}

function line(px, W, H, x0, y0, x1, y1, c) {
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    if (x0 >= 0 && y0 >= 0 && x0 < W && y0 < H) px[y0 * W + x0] = c;
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}
