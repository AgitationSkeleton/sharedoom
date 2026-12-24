// Local play for the desktop app: LAN and Bluetooth connections for the page (docs/LINK.md).
//
// The page hosts and joins local games through window.sharedoomApp.link (preload.js); main.js
// hands every call to the object made here and pushes its events to the window. This file
// knows nothing of Electron (createLink takes an `emit` function), so test/link.test.js runs
// it under plain Node.
//
// LAN: the host listens on TCP (any free port, all interfaces) and broadcasts a UDP beacon
// every 1.5 s and at once on hostAdvert, `SDLAN1 <tcp port> <advert>`, to 255.255.255.255 and
// to every IPv4 interface's own broadcast address (on Windows a datagram to 255.255.255.255
// leaves by one interface only; the per-interface addresses reach the others). Scanning binds
// the beacon port with address reuse on, so several apps on one machine can scan at once, and
// names each host `<sender address>:<tcp port>`; silence for 6 s makes it lost.
//
// Bluetooth: a small helper program per OS (native/bt-*.c, bt-mac.m), started the first time
// Bluetooth is used and spoken to over its stdin/stdout in frames, [u32 LE n][u8 type][n - 1
// bytes]. Its connection numbers are its own; here they are mapped to the app's, which are
// unique across LAN and Bluetooth for the app's life. A missing or failing helper only makes
// caps() say Bluetooth is not available (btWhy says why, for people).
//
// Data is handed over as Uint8Array copies (exactly the bytes: a Buffer can be a view into a
// larger pooled block, and Electron's IPC would copy all of it).

'use strict';

const net = require('net');
const dgram = require('dgram');
const os = require('os');
const fs = require('fs');
const childProcess = require('child_process');

// What differs between ShareQuake and ShareDoom (docs/LINK.md).
const APP_ID = 'sharedoom';
const UDP_PORT = 26261;
const BEACON_PREFIX = 'SDLAN1';
const BT_UUID = '5a1e0c0e-7e1a-4c31-9b3a-51a4ec0de002';
const BT_NAME = 'ShareDoom';

const BEACON_MS = 1500;
const LOST_MS = 6000;
const CONNECT_MS = 8000;           // a LAN connect that hangs (a firewall dropping it) gives up
const HELPER_CAPS_MS = 4000;
const BT_CONNECT_MS = 30000;       // SDP lookup + RFCOMM connect (+ a pairing prompt on some OSes)
const MAX_ADVERT = 1200;

// helper frame types (docs/LINK.md)
const H = {
  CAPS: 1, HOST: 2, HOSTSTOP: 3, SCAN: 4, SCANSTOP: 5, CONNECT: 6, SEND: 7, CLOSE: 8,
  R_CAPS: 101, R_FOUND: 102, R_LOST: 103, R_CONN: 104, R_DATA: 105, R_CLOSE: 106,
  R_CONNECTED: 107, R_ERROR: 108, R_LOG: 109,
};

const helperExe = (platform) => (platform === 'win32' ? 'bt-win.exe' : platform === 'darwin' ? 'bt-mac' : 'bt-linux');

const bytes = (buf) => new Uint8Array(buf);     // a copy of exactly these bytes
const toBuffer = (data) => {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof Uint8Array) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (Array.isArray(data)) return Buffer.from(data);
  return null;
};
const errText = (e) => String((e && (e.message || e.code)) || e || 'error');

// Each IPv4 interface's broadcast address (address | ~netmask), loopback left out.
function broadcastAddresses(ifaces = os.networkInterfaces()) {
  const out = new Set();
  for (const list of Object.values(ifaces)) {
    for (const a of list || []) {
      if ((a.family !== 'IPv4' && a.family !== 4) || a.internal || !a.netmask) continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      if (ip.length !== 4 || mask.length !== 4) continue;
      out.add(ip.map((b, i) => (b | (~mask[i] & 255)) & 255).join('.'));
    }
  }
  return [...out];
}

// `SDLAN1 <port> <advert>` -> {port, advert} (null if not ours)
function parseBeacon(msg, prefix) {
  const s = msg.toString('utf8');
  if (!s.startsWith(prefix + ' ')) return null;
  const rest = s.slice(prefix.length + 1);
  const sp = rest.indexOf(' ');
  const port = Number(sp < 0 ? rest : rest.slice(0, sp));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { port, advert: sp < 0 ? '{}' : rest.slice(sp + 1) };
}

// A name for a LAN host's list entry: the room's name from its advert, if it has one.
function advertName(advert) {
  try {
    const a = JSON.parse(advert);
    return String(a.name || a.host || '');
  } catch {
    return '';
  }
}

// Frames [u32 LE n][u8 type][n - 1 bytes] from a byte stream.
function frameReader(onFrame) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= 4) {
      const n = buf.readUInt32LE(0);
      if (n < 1 || n > (1 << 24)) throw new Error('bad helper frame');
      if (buf.length < 4 + n) break;
      onFrame(buf[4], buf.subarray(5, 4 + n));
      buf = buf.subarray(4 + n);
    }
  };
}
function frame(type, payload) {
  const p = payload == null ? Buffer.alloc(0) : Buffer.isBuffer(payload) ? payload : Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload), 'utf8');
  const head = Buffer.alloc(5);
  head.writeUInt32LE(p.length + 1, 0);
  head[4] = type;
  return Buffer.concat([head, p]);
}
const u32 = (n, rest) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0, 0);
  return rest ? Buffer.concat([b, rest]) : b;
};

// options:
//   emit(ev)              where events go (main.js: to the window)
//   helperPath            the Bluetooth helper (null: Bluetooth is not available)
//   helperArgs            arguments for it before the service UUID and name, which every helper
//                         is given (tests run a Node script as the helper)
//   btMissing             btWhy when there is no helper
//   udpPort, prefix, app, btUuid, btName      (tests: another port)
//   beaconMs, lostMs      (tests: shorter)
//   capsMs                how long the helper may take to answer caps (tests, on a busy machine:
//                         longer; a Node script starts slower than the real helper)
//   beaconExtra           more beacon destinations (tests: ['127.0.0.1'])
//   bindHost              the address to listen on (tests: '127.0.0.1', which no firewall asks about)
//   log(text)             the helper's log lines
function createLink(options = {}) {
  const emit = options.emit || (() => {});
  const log = options.log || (() => {});
  const UDP = options.udpPort || UDP_PORT;
  const PREFIX = options.prefix || BEACON_PREFIX;
  const BEACON = options.beaconMs || BEACON_MS;
  const LOST = options.lostMs || LOST_MS;
  const EXTRA = options.beaconExtra || [];
  const BIND = options.bindHost || undefined;
  const CAPS_MS = options.capsMs || HELPER_CAPS_MS;
  const btUuid = options.btUuid || BT_UUID;
  const btName = options.btName || BT_NAME;

  let nextConn = 1;
  const conns = new Map();          // app conn -> {kind, sock} (lan) / {kind, h} (bt: helper conn)

  function ended(conn, error) {
    if (!conns.delete(conn)) return;
    emit(error ? { type: 'close', conn, error } : { type: 'close', conn });
  }

  // ---- LAN ----

  let server = null;                // our TCP listener while hosting
  let starting = null;              // hostStart's promise while it starts listening
  let beacon = null;                // {sock, timer, port, advert}
  let scan = null;                  // {sock, timer, hosts: Map target -> {advert, at}}

  function lanSocket(sock) {
    const conn = nextConn++;
    sock.setNoDelay(true);
    conns.set(conn, { kind: 'lan', sock });
    sock.on('data', (d) => { if (conns.has(conn)) emit({ type: 'data', conn, data: bytes(d) }); });
    sock.on('error', (e) => ended(conn, errText(e)));
    sock.on('close', () => ended(conn));
    return conn;
  }

  function sendBeacon() {
    if (!beacon) return;
    const msg = Buffer.from(`${PREFIX} ${beacon.port} ${beacon.advert}`, 'utf8');
    for (const to of new Set(['255.255.255.255', ...broadcastAddresses(), ...EXTRA])) {
      beacon.sock.send(msg, UDP, to, () => {});    // (an unreachable network is no matter)
    }
  }

  function lanHostStart() {
    if (server) return Promise.resolve({ ok: true });
    if (starting) return starting;
    starting = new Promise((resolve) => {
      const srv = net.createServer((sock) => {
        if (server !== srv) { sock.destroy(); return; }
        const conn = lanSocket(sock);
        conns.get(conn).host = true;
        emit({ type: 'conn', kind: 'lan', conn, peer: String(sock.remoteAddress || '').replace(/^::ffff:/, '') });
      });
      srv.once('error', (e) => resolve({ ok: false, error: errText(e) }));
      srv.listen(0, BIND, () => {
        server = srv;
        srv.on('error', (e) => { emit({ type: 'error', kind: 'lan', error: errText(e) }); lanHostStop(); });
        const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        sock.on('error', (e) => emit({ type: 'error', kind: 'lan', error: errText(e) }));
        sock.bind(0, BIND, () => {
          try { sock.setBroadcast(true); } catch {}
          if (!beacon) return;
          sendBeacon();
        });
        beacon = { sock, timer: setInterval(sendBeacon, BEACON), port: srv.address().port, advert: '{}' };
        resolve({ ok: true });
      });
    }).finally(() => { starting = null; });
    return starting;
  }

  function lanHostStop() {
    if (beacon) {
      clearInterval(beacon.timer);
      try { beacon.sock.close(); } catch {}
      beacon = null;
    }
    if (server) {
      const srv = server;
      server = null;
      srv.close();
      // the room lives on the host: its guests go with it
      for (const [conn, c] of conns) if (c.kind === 'lan' && c.host) { c.sock.destroy(); ended(conn); }
    }
  }

  function lanScanStart() {
    if (scan) return Promise.resolve({ ok: true });
    return new Promise((resolve) => {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      const hosts = new Map();
      let up = false;
      sock.on('error', (e) => {
        if (!up) { try { sock.close(); } catch {} resolve({ ok: false, error: errText(e) }); return; }
        emit({ type: 'error', kind: 'lan', error: errText(e) });
        lanScanStop();
      });
      sock.on('message', (msg, rinfo) => {
        const b = parseBeacon(msg, PREFIX);
        if (!b || !scan || scan.sock !== sock) return;
        const target = `${rinfo.address}:${b.port}`;
        const known = hosts.get(target);
        if (known) {
          known.at = Date.now();
          if (known.advert === b.advert) return;
          known.advert = b.advert;
        } else {
          hosts.set(target, { advert: b.advert, at: Date.now() });
        }
        emit({ type: 'found', kind: 'lan', target, name: advertName(b.advert), advert: b.advert });
      });
      sock.bind(UDP, BIND, () => {
        up = true;
        const timer = setInterval(() => {
          const now = Date.now();
          for (const [target, h] of hosts) {
            if (now - h.at < LOST) continue;
            hosts.delete(target);
            emit({ type: 'lost', kind: 'lan', target });
          }
        }, Math.max(50, Math.min(1000, LOST / 4)));
        scan = { sock, timer, hosts };
        resolve({ ok: true });
      });
    });
  }

  function lanScanStop() {
    if (!scan) return;
    clearInterval(scan.timer);
    try { scan.sock.close(); } catch {}
    scan = null;
  }

  function lanConnect(target) {
    const m = /^(.+):(\d+)$/.exec(String(target || ''));
    if (!m) return Promise.resolve({ ok: false, error: 'bad target' });
    return new Promise((resolve) => {
      const sock = net.connect({ host: m[1].replace(/^\[|\]$/g, ''), port: Number(m[2]) });
      const timer = setTimeout(() => { sock.destroy(); resolve({ ok: false, error: 'timed out' }); }, CONNECT_MS);
      sock.once('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: errText(e) }); });
      sock.once('connect', () => {
        clearTimeout(timer);
        sock.removeAllListeners('error');
        resolve({ ok: true, conn: lanSocket(sock) });
      });
    });
  }

  // ---- Bluetooth (the helper) ----

  let helper = null;                // {proc, write(type, payload)}
  let helperWhy = null;             // why the helper is not there (set when it failed)
  const byH = new Map();            // helper conn -> app conn
  const capsWaiting = [];
  const connectWaiting = new Map(); // request id -> resolve
  let nextReq = 1;
  let btHosting = false;
  let btScanning = false;

  function helperFrame(type, p) {
    switch (type) {
      case H.R_CAPS: {
        let c = {};
        try { c = JSON.parse(p.toString('utf8')); } catch {}
        const r = c.bt ? { bt: true } : { bt: false, why: String(c.why || 'Bluetooth is not available') };
        for (const f of capsWaiting.splice(0)) f(r);
        break;
      }
      case H.R_FOUND: {
        let f = {};
        try { f = JSON.parse(p.toString('utf8')); } catch {}
        if (f.target && btScanning) emit({ type: 'found', kind: 'bt', target: String(f.target), name: String(f.name || f.target) });
        break;
      }
      case H.R_LOST: {
        let f = {};
        try { f = JSON.parse(p.toString('utf8')); } catch {}
        if (f.target && btScanning) emit({ type: 'lost', kind: 'bt', target: String(f.target) });
        break;
      }
      case H.R_CONN: {
        if (p.length < 4) break;
        const h = p.readUInt32LE(0);
        const conn = nextConn++;
        conns.set(conn, { kind: 'bt', h, host: true });
        byH.set(h, conn);
        emit({ type: 'conn', kind: 'bt', conn, peer: p.subarray(4).toString('utf8') });
        break;
      }
      case H.R_DATA: {
        if (p.length < 4) break;
        const conn = byH.get(p.readUInt32LE(0));
        if (conn !== undefined && conns.has(conn)) emit({ type: 'data', conn, data: bytes(p.subarray(4)) });
        break;
      }
      case H.R_CLOSE: {
        if (p.length < 4) break;
        const h = p.readUInt32LE(0);
        const conn = byH.get(h);
        byH.delete(h);
        if (conn !== undefined) ended(conn, p.subarray(4).toString('utf8') || undefined);
        break;
      }
      case H.R_CONNECTED: {
        let c = {};
        try { c = JSON.parse(p.toString('utf8')); } catch {}
        const done = connectWaiting.get(c.id);
        connectWaiting.delete(c.id);
        if (c.error || !Number.isInteger(c.conn)) {
          if (done) done({ ok: false, error: String(c.error || 'could not connect') });
          break;
        }
        if (!done) { helper?.write(H.CLOSE, u32(c.conn)); break; }    // (given up on already)
        const conn = nextConn++;
        conns.set(conn, { kind: 'bt', h: c.conn });
        byH.set(c.conn, conn);
        done({ ok: true, conn });
        break;
      }
      case H.R_ERROR: {
        let c = {};
        try { c = JSON.parse(p.toString('utf8')); } catch {}
        emit({ type: 'error', kind: 'bt', error: String(c.error || 'Bluetooth stopped working') });
        break;
      }
      case H.R_LOG:
        log(p.toString('utf8'));
        break;
      default:
        break;
    }
  }

  // The helper, started if it is not running. null (helperWhy says why) if it cannot be.
  function startHelper() {
    if (helper) return helper;
    const file = options.helperPath;
    if (!file || !fs.existsSync(file)) {
      helperWhy = options.btMissing || 'Bluetooth is not available in this build of the app.';
      return null;
    }
    let proc;
    try {
      proc = (options.spawn || childProcess.spawn)(file, [...(options.helperArgs || []), btUuid, btName], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    } catch (e) {
      helperWhy = `Bluetooth could not start (${errText(e)}).`;
      return null;
    }
    const me = {
      proc,
      write(type, payload) {
        if (helper !== me) return;
        try { proc.stdin.write(frame(type, payload)); } catch {}
      },
    };
    const read = frameReader(helperFrame);
    proc.stdout.on('data', (d) => {
      if (helper !== me) return;
      try { read(d); } catch (e) { gone(`Bluetooth helper: ${errText(e)}`); proc.kill(); }
    });
    proc.stdin.on('error', () => {});
    const gone = (why) => {
      if (helper !== me) return;
      helper = null;
      helperWhy = why;
      for (const f of capsWaiting.splice(0)) f({ bt: false, why });
      for (const f of connectWaiting.values()) f({ ok: false, error: why });
      connectWaiting.clear();
      for (const conn of byH.values()) ended(conn, why);
      byH.clear();
      if (btHosting || btScanning) emit({ type: 'error', kind: 'bt', error: why });
      btHosting = btScanning = false;
    };
    proc.on('error', (e) => gone(`Bluetooth could not start (${errText(e)}).`));
    proc.on('exit', (code, signal) => gone(`Bluetooth stopped working (helper ended: ${signal || code}).`));
    helper = me;
    helperWhy = null;
    return me;
  }

  function btCaps() {
    const h = startHelper();
    if (!h) return Promise.resolve({ bt: false, why: helperWhy });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const i = capsWaiting.indexOf(done);
        if (i >= 0) capsWaiting.splice(i, 1);
        resolve({ bt: false, why: 'Bluetooth did not answer.' });
      }, CAPS_MS);
      const done = (r) => { clearTimeout(timer); resolve(r); };
      capsWaiting.push(done);
      h.write(H.CAPS);
    });
  }

  // Hosting and scanning ask first whether Bluetooth is there, to say why not at once; later
  // failures come as error events.
  async function btReady() {
    const c = await btCaps();
    return c.bt ? null : c.why;
  }

  async function btHostStart() {
    const why = await btReady();
    if (why) return { ok: false, error: why };
    btHosting = true;
    // (the SDP record's name is the app's, as on Android; the page's name is not used)
    helper.write(H.HOST, { uuid: btUuid, name: btName });
    return { ok: true };
  }

  function btHostStop() {
    if (!btHosting) return;
    btHosting = false;
    helper?.write(H.HOSTSTOP);
    for (const [conn, c] of conns) {
      if (c.kind === 'bt' && c.host) { helper?.write(H.CLOSE, u32(c.h)); byH.delete(c.h); ended(conn); }
    }
  }

  async function btScanStart() {
    const why = await btReady();
    if (why) return { ok: false, error: why };
    btScanning = true;
    helper.write(H.SCAN);
    return { ok: true };
  }

  function btScanStop() {
    if (!btScanning) return;
    btScanning = false;
    helper?.write(H.SCANSTOP);
  }

  async function btConnect(target) {
    if (!/^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$/.test(String(target || ''))) return { ok: false, error: 'bad target' };
    const why = await btReady();
    if (why) return { ok: false, error: why };
    return new Promise((resolve) => {
      const id = nextReq++;
      const timer = setTimeout(() => {
        if (connectWaiting.delete(id)) resolve({ ok: false, error: 'timed out' });
      }, BT_CONNECT_MS);
      connectWaiting.set(id, (r) => { clearTimeout(timer); resolve(r); });
      helper.write(H.CONNECT, { id, target: String(target).toUpperCase() });
    });
  }

  // ---- the page's methods (docs/LINK.md) ----

  const kindOf = (a) => (a && (a.kind === 'lan' || a.kind === 'bt') ? a.kind : null);
  const badKind = { ok: false, error: 'unknown kind' };

  const api = {
    async caps() {
      const c = await btCaps();
      return c.bt ? { lan: true, bt: true } : { lan: true, bt: false, btWhy: c.why };
    },
    async hostStart(a = {}) {
      const k = kindOf(a);
      if (k === 'lan') return lanHostStart();
      if (k === 'bt') return btHostStart();
      return badKind;
    },
    async hostAdvert(a = {}) {
      const k = kindOf(a);
      const advert = String(a.advert == null ? '{}' : a.advert);
      if (Buffer.byteLength(advert, 'utf8') > MAX_ADVERT) return { ok: false, error: 'advert too long' };
      if (k === 'lan') {
        if (!beacon) return { ok: false, error: 'not hosting' };
        beacon.advert = advert.replace(/[\r\n]/g, ' ');
        sendBeacon();
        return { ok: true };
      }
      // Bluetooth: the advert is the page's own answer to INFO_REQ (docs/LINK.md), nothing here
      if (k === 'bt') return { ok: true };
      return badKind;
    },
    async hostStop(a = {}) {
      const k = kindOf(a);
      if (k === 'lan') lanHostStop();
      else if (k === 'bt') btHostStop();
      else return badKind;
      return { ok: true };
    },
    async scanStart(a = {}) {
      const k = kindOf(a);
      if (k === 'lan') return lanScanStart();
      if (k === 'bt') return btScanStart();
      return badKind;
    },
    async scanStop(a = {}) {
      const k = kindOf(a);
      if (k === 'lan') lanScanStop();
      else if (k === 'bt') btScanStop();
      else return badKind;
      return { ok: true };
    },
    async connect(a = {}) {
      const k = kindOf(a);
      if (k === 'lan') return lanConnect(a.target);
      if (k === 'bt') return btConnect(a.target);
      return badKind;
    },
    async send(a = {}) {
      const c = conns.get(a.conn);
      const data = toBuffer(a.data);
      if (!c || !data) return { ok: false, error: c ? 'bad data' : 'no such connection' };
      if (c.kind === 'lan') c.sock.write(Buffer.from(data));    // (a copy: the page may reuse its array)
      else helper?.write(H.SEND, u32(c.h, data));
      return { ok: true };
    },
    async close(a = {}) {
      const c = conns.get(a.conn);
      if (!c) return { ok: true };
      if (c.kind === 'lan') c.sock.end();                        // (what was sent still goes)
      else { helper?.write(H.CLOSE, u32(c.h)); byH.delete(c.h); }
      ended(a.conn);
      return { ok: true };
    },
  };

  // Everything stops: the app quits or its window went away (or the page loaded again).
  function shutdown() {
    lanHostStop();
    lanScanStop();
    for (const [conn, c] of conns) {
      if (c.kind === 'lan') c.sock.destroy();
      conns.delete(conn);
    }
    byH.clear();
    if (helper) {
      const h = helper;
      btHosting = btScanning = false;
      h.write(H.HOSTSTOP);
      h.write(H.SCANSTOP);
      helper = null;
      try { h.proc.stdin.end(); } catch {}
      // (the helper ends when its stdin does; if it hangs, it is killed)
      setTimeout(() => { try { h.proc.kill(); } catch {} }, 1000).unref?.();
    }
    for (const f of capsWaiting.splice(0)) f({ bt: false, why: 'stopped' });
    for (const f of connectWaiting.values()) f({ ok: false, error: 'stopped' });
    connectWaiting.clear();
  }

  return { ...api, shutdown };
}

const METHODS = ['caps', 'hostStart', 'hostAdvert', 'hostStop', 'scanStart', 'scanStop', 'connect', 'send', 'close'];

// Where the helper is: beside the app's resources when packaged, else native/build.
function helperPath({ packaged, resourcesPath, dir, platform = process.platform }) {
  const path = require('path');
  return packaged ? path.join(resourcesPath, 'bthelper', helperExe(platform)) : path.join(dir, 'native', 'build', helperExe(platform));
}

module.exports = {
  createLink, helperPath, helperExe, METHODS, broadcastAddresses, parseBeacon, frame, frameReader,
  APP_ID, UDP_PORT, BEACON_PREFIX, BT_UUID, BT_NAME, H,
};
