"""Automap thumbnails for the curated catalog: src/wads/previews/<id>.json.

    "C:/Program Files/Python313/python.exe" tools/gen_previews.py FOLDER

FOLDER holds downloaded catalog files (bare .wad, or the idgames .zip); each is matched
to src/wads/catalog.json by SHA-1, so only the exact catalog file is used. The output is
derived line geometry only (the same rules as src/wads/preview.js: automap lines,
snapped to a 128 grid, collinear lines merged, 4 bytes a line); never the WAD itself.
"""
import base64, hashlib, json, math, os, re, struct, sys, zipfile

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
GRID = 128
MAP = re.compile(r'^(E\dM\d|MAP\d\d)$')


def lumps(b):
    kind, n, d = struct.unpack('<4sii', b[:12])
    out = []
    for i in range(n):
        p, s, nm = struct.unpack('<ii8s', b[d + 16 * i:d + 16 * i + 16])
        out.append((nm.split(b'\0')[0].decode('latin1').upper(), p, s))
    return out


def map_lines(b, ls, i):
    sub = {}
    for name, p, s in ls[i + 1:i + 12]:
        if MAP.match(name):
            break
        sub.setdefault(name, b[p:p + s])
    V, L, SD, SE = (sub.get(k) for k in ('VERTEXES', 'LINEDEFS', 'SIDEDEFS', 'SECTORS'))
    if not (V and L and SD and SE) or 'BEHAVIOR' in sub:
        return None
    nv, nsd, nse = len(V) // 4, len(SD) // 30, len(SE) // 26

    def sector(side):
        if side >= nsd:
            return -1
        s = struct.unpack_from('<H', SD, side * 30 + 28)[0]
        return s if s < nse else -1
    out = []
    for o in range(0, len(L) - 13, 14):
        a, bb, flags, _, _, front, back = struct.unpack_from('<HHHHHHH', L, o)
        if a >= nv or bb >= nv or flags & 0x80:
            continue
        kind = 0
        fs = sector(front)
        bs = -1 if back == 0xFFFF else sector(back)
        if fs >= 0 and bs >= 0:
            ff, fc = struct.unpack_from('<hh', SE, fs * 26)
            bf, bc = struct.unpack_from('<hh', SE, bs * 26)
            if ff != bf:
                kind = 1
            elif fc != bc:
                kind = 2
            else:
                continue
        x1, y1 = struct.unpack_from('<hh', V, a * 4)
        x2, y2 = struct.unpack_from('<hh', V, bb * 4)
        out.append((x1, y1, x2, y2, kind))
    return out


def jsround(v):
    return math.floor(v + 0.5)


def quantise(lines):
    xs = [c for l in lines for c in (l[0], l[2])]
    ys = [c for l in lines for c in (l[1], l[3])]
    minx, maxx, miny, maxy = min(xs), max(xs), min(ys), max(ys)
    scale = (GRID - 1) / max(1, maxx - minx, maxy - miny)
    groups = {}
    for x1, y1, x2, y2, k in lines:
        a = (jsround((x1 - minx) * scale), jsround((y1 - miny) * scale))
        b = (jsround((x2 - minx) * scale), jsround((y2 - miny) * scale))
        if a == b:
            continue
        if a > b:
            a, b = b, a
        g = math.gcd(b[0] - a[0], b[1] - a[1]) or 1
        dx, dy = (b[0] - a[0]) // g, (b[1] - a[1]) // g
        c = dy * a[0] - dx * a[1]
        groups.setdefault((k, dx, dy, c), []).append((a[0] * dx + a[1] * dy, b[0] * dx + b[1] * dy, a, b))
    q = []
    for (k, *_), segs in groups.items():
        segs.sort(key=lambda s: s[0])
        cur = None
        for s in segs:
            if cur and s[0] <= cur[1]:
                if s[1] > cur[1]:
                    cur = [cur[0], s[1], cur[2], s[3]]
                continue
            if cur:
                q.append((*cur[2], *cur[3], k))
            cur = list(s)
        if cur:
            q.append((*cur[2], *cur[3], k))
    return q, [minx, miny, maxx, maxy]


def pack(q):
    b = bytearray()
    for x1, y1, x2, y2, k in q:
        b += bytes([x1 | ((k & 1) << 7), y1 | ((k & 2) << 6), x2, y2])
    return base64.b64encode(bytes(b)).decode()


def wads_in(path):
    data = open(path, 'rb').read()
    if data[:2] == b'PK':
        z = zipfile.ZipFile(path)
        for info in z.infolist():
            if info.filename.lower().endswith('.wad'):
                yield z.read(info)
    elif data[:4] in (b'PWAD', b'IWAD'):
        yield data


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    cat = json.load(open(os.path.join(ROOT, 'src', 'wads', 'catalog.json'), encoding='utf-8'))
    by_sha = {e['sha1']: e for e in cat['entries'] if e['kind'] == 'pwad'}
    out_dir = os.path.join(ROOT, 'src', 'wads', 'previews')
    os.makedirs(out_dir, exist_ok=True)
    done = set()
    for f in sorted(os.listdir(sys.argv[1])):
        if not os.path.isfile(os.path.join(sys.argv[1], f)):
            continue
        for b in wads_in(os.path.join(sys.argv[1], f)):
            e = by_sha.get(hashlib.sha1(b).hexdigest())
            if not e or e['id'] in done:
                continue
            ls = lumps(b)
            maps = {}
            last = {name: i for i, (name, _, _) in enumerate(ls) if MAP.match(name)}   # the engine uses the last of a name
            for name, i in last.items():
                lines = map_lines(b, ls, i)
                if lines:
                    q, bounds = quantise(lines)
                    maps[name] = {'b': bounds, 'd': pack(q)}
            maps = dict(sorted(maps.items()))
            doc = {'v': 1, 'grid': GRID, 'id': e['id'], 'sha1': e['sha1'], 'maps': maps}
            path = os.path.join(out_dir, e['id'] + '.json')
            with open(path, 'w', encoding='utf-8', newline='\n') as fh:
                json.dump(doc, fh, separators=(',', ':'))
            sizes = sorted(len(m['d']) for m in maps.values())
            print(f"{e['id']}: {len(maps)} maps, {os.path.getsize(path)} bytes, largest map {sizes[-1] if sizes else 0} chars")
            done.add(e['id'])
    missing = [e['id'] for e in by_sha.values() if e['id'] not in done]
    if missing:
        print('not found:', ', '.join(missing))


if __name__ == '__main__':
    main()
