"""ShareDoom's app icons, drawn from Freedoom's big font (DBIGFONT in
wads/freedoom2.wad, BSD-licensed): "SHARE" over "DOOM" on a dark tile. No id
Software art is used. These are the committed, neutral icons; the built site
and the apps ship Doomguy's face instead, drawn at build time by
tools/gen_icons.py (never committed).

Writes:
  icons/icon-192.png, icons/icon-512.png      rounded tile (manifest "any")
  icons/icon-maskable-512.png                 full bleed, logo in the middle 60%
  icons/apple-touch-icon.png                  180x180 opaque (iOS rounds it)
  icons/favicon.png                           64x64
  client/icon.png                             512x512 for electron-builder
  mobile/android/app/src/main/res/...         launcher icons + splash screens,
                                              when the Android project exists

    "C:/Program Files/Python313/python.exe" tools/make_icons.py
"""
import os
import struct
import sys

from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from wadlib import Wad  # noqa: E402

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
S = 1024                       # master size
BG_TOP, BG_BOTTOM = (34, 6, 4), (6, 4, 4)
EDGE = (120, 16, 8)


def unpack_bits(src, pos, n):
    out = bytearray()
    while len(out) < n and pos < len(src):
        c = struct.unpack('b', src[pos:pos + 1])[0]
        pos += 1
        if c >= 0:
            out += src[pos:pos + c + 1]
            pos += c + 1
        elif c != -128:
            out += bytes([src[pos]]) * (1 - c)
            pos += 1
    return bytes(out[:n]), pos


def fon2(data):
    """ZDoom FON2 -> (height, {char: RGBA image}, space width). As src/wad/wad.js decodeFon2."""
    assert data[:4] == b'FON2'
    height = struct.unpack_from('<H', data, 4)[0]
    first, last, constant, pal_size, flags = data[6], data[7], data[8], data[10], data[11]
    p = 12 + (2 if flags & 1 else 0)
    count = last - first + 1
    if constant:
        widths = [struct.unpack_from('<H', data, p)[0]] * count
        p += 2
    else:
        widths = list(struct.unpack_from('<%dH' % count, data, p))
        p += 2 * count
    pal = [(0, 0, 0, 0)]
    for i in range(pal_size + 1):
        r, g, b = data[p], data[p + 1], data[p + 2]
        p += 3
        if i:
            pal.append((r, g, b, 255))
    glyphs = {}
    for i, w in enumerate(widths):
        if not w:
            continue
        px, p = unpack_bits(data, p, w * height)
        img = Image.new('RGBA', (w, height))
        img.putdata([pal[v] if v < len(pal) else (0, 0, 0, 0) for v in px])
        glyphs[chr(first + i)] = img
    return height, glyphs, widths[32 - first] or height // 2


def text(font, s):
    height, glyphs, space = font
    widths = [glyphs[c].width if c in glyphs else space for c in s]
    out = Image.new('RGBA', (sum(widths) + len(s) - 1, height))
    x = 0
    for c, w in zip(s, widths):
        if c in glyphs:
            out.alpha_composite(glyphs[c], (x, 0))
        x += w + 1
    return out


def logo(font):
    """SHARE over DOOM, centred, in font pixels (with a 1px drop shadow)."""
    a, b = text(font, 'SHARE'), text(font, 'DOOM')
    gap = 2
    w, h = max(a.width, b.width) + 1, a.height + gap + b.height + 1
    out = Image.new('RGBA', (w, h))
    for img, y in ((a, 0), (b, a.height + gap)):
        x = (w - 1 - img.width) // 2
        shadow = Image.new('RGBA', img.size, (0, 0, 0, 255))
        shadow.putalpha(img.getchannel('A'))
        out.alpha_composite(shadow, (x + 1, y + 1))
        out.alpha_composite(img, (x, y))
    return out


def background(size):
    bg = Image.new('RGBA', (size, size))
    d = ImageDraw.Draw(bg)
    for y in range(size):
        t = y / (size - 1)
        d.line((0, y, size, y), fill=tuple(round(BG_TOP[i] * (1 - t) + BG_BOTTOM[i] * t) for i in range(3)) + (255,))
    return bg


def place(canvas, art, inner):
    """Scale art by a whole number (crisp pixels) to fit `inner` of canvas, centred."""
    k = max(1, int(canvas.width * inner / max(art.width, art.height)))
    big = art.resize((art.width * k, art.height * k), Image.NEAREST)
    canvas.alpha_composite(big, ((canvas.width - big.width) // 2, (canvas.height - big.height) // 2))
    return canvas


def tile(art):
    """Rounded dark tile with a red edge: the 'any' icon."""
    t = place(background(S), art, 0.74)
    mask = Image.new('L', (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle((24, 24, S - 24, S - 24), radius=170, fill=255)
    out = Image.new('RGBA', (S, S))
    out.paste(t, (0, 0), mask)
    ImageDraw.Draw(out).rounded_rectangle((24, 24, S - 24, S - 24), radius=170, outline=EDGE + (255,), width=20)
    return out


def full(art, inner):
    return place(background(S), art, inner)


def save(img, size, *path):
    p = os.path.join(ROOT, *path)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    img.resize((size, size), Image.LANCZOS).save(p, optimize=True)
    print(os.path.relpath(p, ROOT).replace('\\', '/'))


DENSITIES = {'mdpi': 1, 'hdpi': 1.5, 'xhdpi': 2, 'xxhdpi': 3, 'xxxhdpi': 4}


def android(res, art, any_icon):
    for name, k in DENSITIES.items():
        n = round(48 * k)
        save(any_icon, n, res, 'mipmap-' + name, 'ic_launcher.png')
        disc = full(art, 0.62)
        mask = Image.new('L', (S, S), 0)
        ImageDraw.Draw(mask).ellipse((0, 0, S, S), fill=255)
        r = Image.new('RGBA', (S, S))
        r.paste(disc, (0, 0), mask)
        save(r, n, res, 'mipmap-' + name, 'ic_launcher_round.png')
        # adaptive icon foreground: 108dp of which the middle 66dp always shows
        f = place(Image.new('RGBA', (S, S)), art, 0.5)
        save(f, round(108 * k), res, 'mipmap-' + name, 'ic_launcher_foreground.png')
    for dirpath, _, files in os.walk(res):
        if 'splash.png' in files and os.path.basename(dirpath).startswith('drawable'):
            p = os.path.join(dirpath, 'splash.png')
            w, h = Image.open(p).size
            sp = Image.new('RGBA', (w, h), BG_BOTTOM + (255,))
            k = max(1, int(min(w, h) * 0.5 / art.width))
            big = art.resize((art.width * k, art.height * k), Image.NEAREST)
            sp.alpha_composite(big, ((w - big.width) // 2, (h - big.height) // 2))
            sp.convert('RGB').save(p, optimize=True)
    bg = os.path.join(res, 'values', 'ic_launcher_background.xml')
    if os.path.isfile(bg):
        open(bg, 'w', encoding='utf-8', newline='\n').write(
            '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
            '    <color name="ic_launcher_background">#%02X%02X%02X</color>\n</resources>\n' % BG_TOP)
    print('mobile/android/app/src/main/res/ (launcher icons, splash screens)')


def main():
    w = Wad.load(os.path.join(ROOT, 'wads', 'freedoom2.wad'))
    lump = w.lumps[w.find('DBIGFONT')[0]][1]
    art = logo(fon2(lump))
    any_icon = tile(art)
    save(any_icon, 192, 'icons', 'icon-192.png')
    save(any_icon, 512, 'icons', 'icon-512.png')
    save(full(art, 0.6), 512, 'icons', 'icon-maskable-512.png')
    save(full(art, 0.78).convert('RGB'), 180, 'icons', 'apple-touch-icon.png')
    save(any_icon, 64, 'icons', 'favicon.png')
    save(any_icon, 512, 'client', 'icon.png')
    res = os.path.join(ROOT, 'mobile', 'android', 'app', 'src', 'main', 'res')
    if os.path.isdir(res):
        android(res, art, any_icon)


if __name__ == '__main__':
    main()
