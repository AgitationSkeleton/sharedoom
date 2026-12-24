// A stand-in for the apps' native connections in tests (docs/LINK.md): every test page's fake
// native layer (fakelink.js) talks to this over a WebSocket, and this plays the network between
// them: hosts and their adverts, scanning (found / lost), connections and their bytes, for kinds
// lan and bt alike (bt hosts are found without an advert, as Bluetooth's are, so the page asks).
//     node tools/verify/linkrelay.mjs <port>
// Messages are JSON; data is base64. Uses the ws package from server/node_modules.

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { WebSocketServer } = createRequire(path.join(ROOT, 'server', 'package.json'))('ws');
const port = Number(process.argv[2] || 8939);
// --real: each page's LAN calls go to its own client/link.js (the desktop app's LAN code: TCP and
// UDP beacons on 127.0.0.1), not to the stand-in here; Bluetooth stays the stand-in's.
const REAL = process.argv.includes('--real') ? createRequire(import.meta.url)('../../client/link.js') : null;
const REAL_UDP = Number(process.env.LINK_UDP_PORT || 26371);
const pages = new Map();            // id -> page
const conns = new Map();            // conn -> {page, peer (conn)}
let nextConn = 1000000;        // (apart from client/link.js's own numbers, with --real)

const emit = (pg, ev) => { try { pg.ws.send(JSON.stringify({ ev })); } catch { /* gone */ } };
const hostsOf = (kind) => [...pages.values()].filter((p) => p.hosting.has(kind));
const found = (to, host, kind) => {
  const h = host.hosting.get(kind);
  emit(to, { type: 'found', kind, target: host.id, name: host.id, ...(kind === 'lan' && h.advert ? { advert: h.advert } : {}) });
};
const toScanners = (kind, f) => { for (const p of pages.values()) if (p.scanning.has(kind)) f(p); };

function closeConn(c, error) {
  const a = conns.get(c);
  if (!a) return;
  conns.delete(c);
  const b = conns.get(a.peer);
  conns.delete(a.peer);
  emit(a.page, { type: 'close', conn: c, ...(error ? { error } : {}) });
  if (b) emit(b.page, { type: 'close', conn: a.peer, ...(error ? { error } : {}) });
}

const wss = new WebSocketServer({ port, host: '127.0.0.1' });
wss.on('connection', (ws, req) => {
  const id = new URL(req.url, 'http://x').searchParams.get('id') || 'page' + Math.random().toString(16).slice(2, 8);
  const pg = { id, ws, hosting: new Map(), scanning: new Set() };
  pages.set(id, pg);
  const own = new Set();              // (--real: conns of this page's own link.js)
  if (REAL) {
    pg.real = REAL.createLink({
      udpPort: REAL_UDP, bindHost: '127.0.0.1', beaconExtra: ['127.0.0.1'],
      emit: (ev) => {
        if (ev.type === 'conn') own.add(ev.conn);
        emit(pg, ev.type === 'data' ? { ...ev, data: Buffer.from(ev.data).toString('base64') } : ev);
      },
    });
  }
  ws.on('message', async (raw) => {
    let m;
    try { m = JSON.parse(String(raw)); } catch { return; }
    const reply = (r) => { try { ws.send(JSON.stringify({ re: m.re, r })); } catch { /* gone */ } };
    const { kind } = m;
    if (REAL && (kind === 'lan' || ((m.op === 'send' || m.op === 'close') && own.has(m.conn)))) {
      const args = m.op === 'send' ? { conn: m.conn, data: new Uint8Array(Buffer.from(m.data, 'base64')) } : m;
      const r = await pg.real[m.op](args);
      if (m.op === 'connect' && r?.ok) own.add(r.conn);
      return reply(r);
    }
    if (REAL && m.op === 'caps') return reply({ ...(await pg.real.caps()), lan: true, bt: true });
    switch (m.op) {
      case 'caps': return reply({ lan: true, bt: true });
      case 'hostStart':
        pg.hosting.set(kind, { name: m.name, advert: '' });
        toScanners(kind, (p) => found(p, pg, kind));
        return reply({ ok: true });
      case 'hostAdvert': {
        const h = pg.hosting.get(kind);
        if (h) { h.advert = m.advert; if (kind === 'lan') toScanners(kind, (p) => found(p, pg, kind)); }
        return reply({ ok: true });
      }
      case 'hostStop':
        pg.hosting.delete(kind);
        toScanners(kind, (p) => emit(p, { type: 'lost', kind, target: pg.id }));
        return reply({ ok: true });
      case 'scanStart':
        pg.scanning.add(kind);
        for (const h of hostsOf(kind)) found(pg, h, kind);
        return reply({ ok: true });
      case 'scanStop':
        pg.scanning.delete(kind);
        return reply({ ok: true });
      case 'connect': {
        const host = pages.get(m.target);
        if (!host || !host.hosting.has(kind)) return reply({ ok: false, error: 'No such host.' });
        const a = nextConn++, b = nextConn++;
        conns.set(a, { page: pg, peer: b });
        conns.set(b, { page: host, peer: a });
        emit(host, { type: 'conn', kind, conn: b, peer: pg.id });
        return reply({ ok: true, conn: a });
      }
      case 'send': {
        const a = conns.get(m.conn);
        const b = a && conns.get(a.peer);
        if (b) emit(b.page, { type: 'data', conn: a.peer, data: m.data });
        return reply({ ok: !!b });
      }
      case 'close':
        closeConn(m.conn);
        return reply({ ok: true });
      default: return reply({ ok: false, error: 'unknown' });
    }
  });
  ws.on('close', () => {
    pages.delete(id);
    pg.real?.shutdown();
    for (const [c, a] of [...conns]) if (a.page === pg) closeConn(c, 'gone');
    for (const kind of pg.hosting.keys()) toScanners(kind, (p) => emit(p, { type: 'lost', kind, target: pg.id }));
  });
});
console.log('linkrelay on', port);
