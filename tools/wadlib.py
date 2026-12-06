"""Minimal WAD reader/writer used by the build tools (no dependencies)."""
import struct


class Wad:
    def __init__(self, kind=b'PWAD', lumps=None):
        self.kind = kind
        self.lumps = lumps or []          # list of [name(str), data(bytes)]

    @classmethod
    def load(cls, path):
        data = open(path, 'rb').read()
        kind, count, diroff = struct.unpack('<4sii', data[:12])
        lumps = []
        for i in range(count):
            off, size, name = struct.unpack('<ii8s', data[diroff + 16 * i: diroff + 16 * i + 16])
            lumps.append([name.rstrip(b'\0').decode('latin1'), data[off:off + size]])
        return cls(kind, lumps)

    def find(self, name):
        return [i for i, (n, _) in enumerate(self.lumps) if n == name]

    def save(self, path):
        body = bytearray()
        dirents = []
        pos = 12
        for name, data in self.lumps:
            dirents.append(struct.pack('<ii8s', pos if data else 0, len(data), name.encode('latin1')[:8]))
            body += data
            pos += len(data)
        with open(path, 'wb') as f:
            f.write(struct.pack('<4sii', self.kind, len(self.lumps), 12 + len(body)))
            f.write(body)
            f.write(b''.join(dirents))
