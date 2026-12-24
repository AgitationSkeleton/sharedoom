// A stand-in Bluetooth helper for test/link.test.js: speaks the helper protocol of
// docs/LINK.md on stdin/stdout, with a pretend radio that connects to itself. A connect to any
// device, while hosting, makes both ends here: the joiner's conn (107 connected) and the host's
// (104 conn), and what is sent on one arrives on the other. Scanning finds one device, which is
// lost 300 ms later.
//
//   node fake-bthelper.js [mode] <uuid> <name>     mode: "off" (caps says no), "crash" (exits
//                                                  when asked to scan)

'use strict';

const args = process.argv.slice(2);
const mode = args.length > 2 ? args[0] : '';

const out = (type, payload) => {
  const p = Buffer.isBuffer(payload) ? payload : Buffer.from(payload == null ? '' : typeof payload === 'string' ? payload : JSON.stringify(payload));
  const head = Buffer.alloc(5);
  head.writeUInt32LE(p.length + 1, 0);
  head[4] = type;
  process.stdout.write(Buffer.concat([head, p]));
};
const u32 = (n, rest) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n, 0);
  return Buffer.concat([b, rest || Buffer.alloc(0)]);
};

let hosting = false;
let next = 100;
const peer = new Map();            // conn -> the other end's conn

function onFrame(type, p) {
  switch (type) {
    case 1:
      out(101, mode === 'off' ? { bt: false, why: 'No Bluetooth adapter was found.' } : { bt: true });
      break;
    case 2:
      hosting = true;
      out(109, `hosting ${JSON.parse(p).uuid}`);
      break;
    case 3:
      hosting = false;
      break;
    case 4:
      if (mode === 'crash') process.exit(3);
      out(102, { target: 'AA:BB:CC:DD:EE:FF', name: 'Fake Phone' });
      setTimeout(() => out(103, { target: 'AA:BB:CC:DD:EE:FF' }), 300);
      break;
    case 6: {
      const { id, target } = JSON.parse(p);
      if (!hosting) { out(107, { id, error: 'no service' }); break; }
      const a = next++;
      const b = next++;
      peer.set(a, b);
      peer.set(b, a);
      out(104, u32(b, Buffer.from(target)));
      out(107, { id, conn: a });
      break;
    }
    case 7: {
      const other = peer.get(p.readUInt32LE(0));
      if (other !== undefined) out(105, u32(other, p.subarray(4)));
      break;
    }
    case 8: {
      const c = p.readUInt32LE(0);
      const other = peer.get(c);
      peer.delete(c);
      if (other !== undefined) { peer.delete(other); out(106, u32(other, Buffer.from(''))); }
      break;
    }
    default:
      break;
  }
}

let buf = Buffer.alloc(0);
process.stdin.on('data', (d) => {
  buf = Buffer.concat([buf, d]);
  while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
    const n = buf.readUInt32LE(0);
    onFrame(buf[4], buf.subarray(5, 4 + n));
    buf = buf.subarray(4 + n);
  }
});
process.stdin.on('end', () => process.exit(0));
