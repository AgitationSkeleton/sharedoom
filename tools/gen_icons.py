"""ShareDoom's app icons with Freedoom's status-bar face (STFST01, looking
straight ahead), drawn at BUILD time from wads/freedoom2.wad into build output only.

The face is id Software's art: it is never committed. The repository keeps the
neutral icons that tools/make_icons.py draws from Freedoom's font (icons/,
client/icon.png, the Android launcher icons in mobile/android); this script
replaces them in what gets built and shipped:

  --web DIR       DIR/favicon.png (64, transparent), apple-touch-icon.png (180,
                  opaque), icon-192.png, icon-512.png (rounded tile, manifest
                  "any"), icon-maskable-512.png (full bleed). tools/build_site.py
                  runs this on build/site/icons/, so the manifest, the Electron
                  app (client/electron-builder.js) and Pages get them.
  --android RES   an Android res/ overlay: mipmap-*/ic_launcher.png,
                  ic_launcher_round.png, ic_launcher_foreground.png and the
                  adaptive background colour. mobile/web.mjs (npm run sync) writes
                  mobile/android/app/src/sharedoom/res/ (gitignored), which
                  app/build.gradle layers over src/main/res.

Pixels are scaled by whole numbers (nearest neighbour), so the face stays crisp.
No dependencies beyond Python's standard library (CI runs it as is).

    python tools/gen_icons.py --web build/site/icons [--android DIR] [--wad wads/doom1.wad]
"""
import argparse
import os
import struct
import sys
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from wadlib import Wad  # noqa: E402

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
LUMP = 'STFST01'
BG_TOP, BG_BOTTOM = (34, 6, 4), (6, 4, 4)       # as tools/make_icons.py
EDGE = (120, 16, 8)


def face(wad_path):
    """STFST01 through PLAYPAL -> (w, h, [(r, g, b, a)] row by row)."""
    w = Wad.load(wad_path)
    lumps = {n: d for n, d in w.lumps}
    d, pal = lumps.get(LUMP), lumps.get('PLAYPAL')
    if not d or not pal:
        raise SystemExit(f'{wad_path}: no {LUMP} or PLAYPAL')
    width, height = struct.unpack_from('<HH', d, 0)
    px = [(0, 0, 0, 0)] * (width * height)
    for x in range(width):
        p = struct.unpack_from('<I', d, 8 + 4 * x)[0]
        last = -1
        while p < len(d) and d[p] != 0xFF:
            top, n = d[p], d[p + 1]
            if top <= last:
                top += last                  # tall patches
            last = top
            for j in range(n):
                y = top + j
                if y < height:
                    c = d[p + 3 + j] * 3
                    px[y * width + x] = (pal[c], pal[c + 1], pal[c + 2], 255)
            p += n + 4
    return width, height, px


class Img:
    def __init__(self, size, fill=None):
        self.size = size
        if fill == 'gradient':
            self.px = []
            for y in range(size):
                t = y / max(1, size - 1)
                c = tuple(round(BG_TOP[i] * (1 - t) + BG_BOTTOM[i] * t) for i in range(3)) + (255,)
                self.px += [c] * size
        else:
            self.px = [fill or (0, 0, 0, 0)] * (size * size)

    def place(self, art, inner):
        """The art scaled by a whole number to fit `inner` of the side, centred."""
        w, h, src = art
        k = max(1, int(self.size * inner / max(w, h)))
        ox, oy = (self.size - w * k) // 2, (self.size - h * k) // 2
        for y in range(h * k):
            ty = oy + y
            if not 0 <= ty < self.size:
                continue
            row = src[(y // k) * w:(y // k) * w + w]
            for x in range(w * k):
                tx = ox + x
                c = row[x // k]
                if c[3] and 0 <= tx < self.size:
                    self.px[ty * self.size + tx] = c
        return self

    def mask(self, inside):
        s = self.size
        for y in range(s):
            for x in range(s):
                if not inside(x + 0.5, y + 0.5):
                    self.px[y * s + x] = (0, 0, 0, 0)
        return self

    def outline(self, inside, width, color):
        """Paint pixels inside the shape but within `width` of its edge."""
        s = self.size
        for y in range(s):
            for x in range(s):
                if inside(x + 0.5, y + 0.5) and not inside_shrunk(inside, x + 0.5, y + 0.5, width):
                    self.px[y * s + x] = color + (255,)
        return self

    def png(self):
        s = self.size
        raw = bytearray()
        for y in range(s):
            raw.append(0)
            for c in self.px[y * s:(y + 1) * s]:
                raw += bytes(c)
        def chunk(t, b):
            return struct.pack('>I', len(b)) + t + b + struct.pack('>I', zlib.crc32(t + b) & 0xFFFFFFFF)
        return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', s, s, 8, 6, 0, 0, 0))
                + chunk(b'IDAT', zlib.compress(bytes(raw), 9)) + chunk(b'IEND', b''))


def inside_shrunk(inside, x, y, d):
    return all(inside(x + dx, y + dy) for dx, dy in ((d, 0), (-d, 0), (0, d), (0, -d), (d * .7, d * .7), (-d * .7, d * .7), (d * .7, -d * .7), (-d * .7, -d * .7)))


def rounded(size):
    m, r = size * 24 / 1024, size * 170 / 1024
    def inside(x, y):
        if not (m <= x <= size - m and m <= y <= size - m):
            return False
        cx = min(max(x, m + r), size - m - r)
        cy = min(max(y, m + r), size - m - r)
        return (x - cx) ** 2 + (y - cy) ** 2 <= r * r
    return inside


def disc(size):
    return lambda x, y: (x - size / 2) ** 2 + (y - size / 2) ** 2 <= (size / 2) ** 2


def tile(art, size):
    """The manifest's "any" icon: a rounded dark tile with a red edge."""
    shape = rounded(size)
    return Img(size, 'gradient').place(art, 0.74).mask(shape).outline(shape, max(1, size * 20 / 1024), EDGE)


def save(img, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'wb') as f:
        f.write(img.png())


def web(art, out):
    save(Img(64).place(art, 1.0), os.path.join(out, 'favicon.png'))
    save(Img(180, 'gradient').place(art, 0.8), os.path.join(out, 'apple-touch-icon.png'))
    save(tile(art, 192), os.path.join(out, 'icon-192.png'))
    save(tile(art, 512), os.path.join(out, 'icon-512.png'))
    save(Img(512, 'gradient').place(art, 0.6), os.path.join(out, 'icon-maskable-512.png'))


DENSITIES = {'mdpi': 1, 'hdpi': 1.5, 'xhdpi': 2, 'xxhdpi': 3, 'xxxhdpi': 4}


def android(art, res):
    for name, k in DENSITIES.items():
        n = round(48 * k)
        d = os.path.join(res, 'mipmap-' + name)
        save(tile(art, n), os.path.join(d, 'ic_launcher.png'))
        save(Img(n, 'gradient').place(art, 0.62).mask(disc(n)), os.path.join(d, 'ic_launcher_round.png'))
        # adaptive icon foreground: 108dp, of which the middle 66dp always shows
        save(Img(round(108 * k)).place(art, 0.5), os.path.join(d, 'ic_launcher_foreground.png'))
    v = os.path.join(res, 'values')
    os.makedirs(v, exist_ok=True)
    with open(os.path.join(v, 'ic_launcher_background.xml'), 'w', encoding='utf-8', newline='\n') as f:
        f.write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
                '    <color name="ic_launcher_background">#%02X%02X%02X</color>\n</resources>\n' % BG_TOP)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--wad', default=os.path.join(ROOT, 'wads', 'freedoom2.wad'))   # Freedoom's face (BSD): no id art in builds
    ap.add_argument('--web', metavar='DIR')
    ap.add_argument('--android', metavar='RES')
    a = ap.parse_args()
    if not (a.web or a.android):
        ap.error('nothing to do: give --web and/or --android')
    art = face(a.wad)
    if a.web:
        web(art, a.web)
        print(f'{a.web}: icons from {os.path.basename(a.wad)} {LUMP} ({art[0]}x{art[1]})')
    if a.android:
        android(art, a.android)
        print(f'{a.android}: Android launcher icons from {os.path.basename(a.wad)} {LUMP}')


if __name__ == '__main__':
    main()
