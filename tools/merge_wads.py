"""Merge a release's WADs into one PWAD, as src/wads/library.js mergedFile does in the browser.

    "C:/Program Files/Python313/python.exe" tools/merge_wads.py OUT.wad A.wad B.wad ...

Lumps in order (A's, then B's), lump names upper-case; the layout is fixed (12-byte header, each
lump's data in turn, then the directory; an empty lump at offset 0), so the SHA-1 printed is the one
the catalog pins for an entry with `members` (Back to Saturn X's a and b halves). The output is for
checking only: catalog WADs are never stored in this repository.
"""
import hashlib, struct, sys


def lumps(path):
    b = open(path, 'rb').read()
    kind, n, d = struct.unpack('<4sii', b[:12])
    out = []
    for i in range(n):
        pos, size, name = struct.unpack('<ii8s', b[d + 16 * i:d + 16 * i + 16])
        out.append((name.split(b'\0')[0].decode('latin1').upper(), b[pos:pos + size]))
    return out


def merge(paths):
    ls = [l for p in paths for l in lumps(p)]
    body = sum(len(d) for _, d in ls)
    out = bytearray(b'PWAD' + struct.pack('<ii', len(ls), 12 + body))
    dirs = bytearray()
    pos = 12
    for name, d in ls:
        out += d
        dirs += struct.pack('<ii', pos if d else 0, len(d)) + name.encode('latin1')[:8].ljust(8, b'\0')
        pos += len(d)
    return bytes(out + dirs)


if __name__ == '__main__':
    data = merge(sys.argv[2:])
    open(sys.argv[1], 'wb').write(data)
    print(sys.argv[1], len(data), hashlib.sha1(data).hexdigest())
