// Local games over the apps' native connections (docs/LINK.md): the page side.
//
//   link://self/-<path>            this page's own room server (lanserver.js), when it hosts
//   link://<kind>/<target><path>   another device's, kind lan or bt, target as the native layer named it
//
// linkFetch() serves the room's HTTP requests at those addresses, and window.WebSocket is wrapped
// so that a WebSocket to one is a LinkSocket (the rest are real WebSockets). The engine's broker
// address can't be a link:// one (the engine makes ws:// addresses of it), so it is
// ws://sqlink.invalid while a local game runs, and setLinkRoot() says which link:// it stands for.
//
// One native connection to each device carries everything (the room's socket, the engine's,
// requests), framed as docs/LINK.md says. The host's side of those connections (Host) hands them
// to lanserver.js.

import { nativeLink } from './native-link.js';

export const APP = 'sharedoom';
export const BROKER_HOST = 'sdlink.invalid';
const OP = { HELLO: 1, INFO_REQ: 2, INFO: 3, HTTP_REQ: 4, HTTP_RES: 5, WS_OPEN: 6, WS_OPENED: 7, WS_TEXT: 8, WS_BIN: 9, WS_CLOSE: 10 };
const MAX_FRAME = (1 << 20) + 3;
const enc = new TextEncoder();
const dec = new TextDecoder();
const LINK_RE = /^link:\/\/(self|lan|bt)\/([^/]+)(\/.*)?$/;

export const isLink = (url) => typeof url === 'string' && url.startsWith('link://');
export function parseLink(url) {
  const m = LINK_RE.exec(url);
  return m ? { kind: m[1], target: decodeURIComponent(m[2]), path: m[3] || '/' } : null;
}
export const linkRoot = (kind, target) => (kind === 'self' ? 'link://self/-' : `link://${kind}/${encodeURIComponent(target)}`);

// ---- frames ---------------------------------------------------------------------------------------
function frame(chan, op, payload) {
  const p = typeof payload === 'string' ? enc.encode(payload) : payload || new Uint8Array(0);
  const f = new Uint8Array(7 + p.length);
  const dv = new DataView(f.buffer);
  dv.setUint32(0, p.length + 3, true);
  dv.setUint16(4, chan, true);
  f[6] = op;
  f.set(p, 7);
  return f;
}
const closePayload = (code, reason) => {
  const r = enc.encode(String(reason || '').slice(0, 120));
  const p = new Uint8Array(2 + r.length);
  new DataView(p.buffer).setUint16(0, code || 1000, true);
  p.set(r, 2);
  return p;
};
const readClose = (p) => (p.length >= 2 ? { code: new DataView(p.buffer, p.byteOffset).getUint16(0, true), reason: dec.decode(p.subarray(2)) } : { code: 1005, reason: '' });
const asBytes = (d) => (typeof d === 'string' ? enc.encode(d) : d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength));

/** A byte stream cut into frames: push(bytes) calls onFrame(chan, op, payload) for each whole one. */
class Framer {
  constructor(onFrame, onBad) { this.buf = new Uint8Array(0); this.onFrame = onFrame; this.onBad = onBad; }
  push(bytes) {
    let b = this.buf.length ? concat(this.buf, bytes) : bytes;
    let off = 0;
    while (b.length - off >= 4) {
      const n = new DataView(b.buffer, b.byteOffset + off).getUint32(0, true);
      if (n < 3 || n > MAX_FRAME) return this.onBad();
      if (b.length - off < 4 + n) break;
      const chan = b[off + 4] | (b[off + 5] << 8);
      const op = b[off + 6];
      const payload = b.slice(off + 7, off + 4 + n);
      off += 4 + n;
      this.onFrame(chan, op, payload);
    }
    this.buf = off < b.length ? b.slice(off) : new Uint8Array(0);
  }
}
function concat(a, b) { const c = new Uint8Array(a.length + b.length); c.set(a); c.set(b, a.length); return c; }

// ---- the native layer's events, to whoever listens --------------------------------------------------
const byConn = new Map();             // conn -> {data(bytes), close(error)}
const scanners = new Set();
let host = null;
let listening = false;
function listen() {
  const N = nativeLink();
  if (listening || !N) return N;
  listening = true;
  N.onEvent((ev) => {
    switch (ev.type) {
      case 'data': byConn.get(ev.conn)?.data(asBytes(ev.data)); break;
      case 'close': { const c = byConn.get(ev.conn); byConn.delete(ev.conn); c?.close(ev.error); break; }
      case 'conn': if (host && host.kinds.has(ev.kind)) host.accept(ev.conn, ev.peer); else N.close({ conn: ev.conn }); break;
      case 'found': case 'lost': for (const s of scanners) s.event(ev); break;
      case 'error': for (const s of scanners) s.event(ev); host?.error(ev); break;
      default: break;
    }
  });
  return N;
}

/** One native connection, framed: sends frames in order and counts the bytes not yet handed over. */
class Wire {
  constructor(conn, onFrame, onClose) {
    this.conn = conn;
    this.pending = 0;
    this.open = true;
    this.chain = Promise.resolve();
    this.onClose = onClose;
    const framer = new Framer(onFrame, () => this.close());
    byConn.set(conn, { data: (b) => framer.push(b), close: (e) => { if (!this.open) return; this.open = false; onClose(e); } });
  }
  send(chan, op, payload) {
    if (!this.open) return;
    const f = frame(chan, op, payload);
    this.pending += f.length;
    const N = nativeLink();
    this.chain = this.chain.then(() => N.send({ conn: this.conn, data: f })).catch(() => {}).then(() => { this.pending -= f.length; });
  }
  close() {
    if (!this.open) return;
    this.open = false;
    byConn.delete(this.conn);
    nativeLink()?.close({ conn: this.conn });
    this.onClose('closed');
  }
}

// ---- joining: a connection to another device's host -------------------------------------------------
const remotes = new Map();            // 'kind/target' -> Remote

class Remote {
  static get(kind, target) {
    const key = kind + '/' + target;
    let r = remotes.get(key);
    if (!r || r.dead) remotes.set(key, (r = new Remote(kind, target)));
    return r;
  }
  constructor(kind, target) {
    this.kind = kind;
    this.target = target;
    this.chans = new Map();
    this.nextChan = 1;
    this.infoWaits = [];
    this.dead = false;
    this.ready = this.connect();
    this.ready.catch(() => {});
  }
  async connect() {
    const N = listen();
    if (!N) throw new Error('Local games need the ShareDoom app.');
    const r = await N.connect({ kind: this.kind, target: this.target });
    if (!r?.ok) { this.dead = true; throw new Error(r?.error || 'Could not connect.'); }
    let helloed;
    const hello = new Promise((res, rej) => { helloed = { res, rej }; });
    this.wire = new Wire(r.conn, (chan, op, p) => {
      if (op === OP.HELLO) {
        let h = null;
        try { h = JSON.parse(dec.decode(p)); } catch { /* not ours */ }
        if (h?.app === APP && h.v === 1) helloed.res(); else { helloed.rej(new Error('That device runs something else.')); this.wire.close(); }
      } else this.frame(chan, op, p);
    }, (e) => this.lost(e));
    this.wire.send(0, OP.HELLO, JSON.stringify({ app: APP, v: 1 }));
    const t = setTimeout(() => helloed.rej(new Error('No answer.')), 8000);
    try { await hello; } finally { clearTimeout(t); }
  }
  lost(e) {
    this.dead = true;
    for (const w of this.infoWaits.splice(0)) w.rej(new Error(e || 'Lost the connection.'));
    for (const c of [...this.chans.values()]) c.remoteClose?.(1006, 'lost');
    this.chans.clear();
  }
  close() { this.wire?.close(); }
  frame(chan, op, p) {
    if (op === OP.INFO) {
      let a = null;
      try { a = JSON.parse(dec.decode(p)); } catch { /* bad */ }
      this.infoWaits.shift()?.res(a);
      return;
    }
    this.chans.get(chan)?.frame(op, p);
  }
  async info() {
    await this.ready;
    return new Promise((res, rej) => {
      this.infoWaits.push({ res, rej });
      this.wire.send(0, OP.INFO_REQ, null);
      setTimeout(() => rej(new Error('No answer.')), 6000);
    });
  }
  chan(handler) {
    const c = this.nextChan++;
    if (this.nextChan > 65535) this.nextChan = 1;
    this.chans.set(c, handler);
    return c;
  }
  async request(method, path, body) {
    await this.ready;
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.chans.delete(c); rej(new Error('No answer.')); }, 10000);
      const c = this.chan({
        frame: (op, p) => {
          if (op !== OP.HTTP_RES) return;
          clearTimeout(t);
          this.chans.delete(c);
          try { res(JSON.parse(dec.decode(p))); } catch { rej(new Error('Bad answer.')); }
        },
        remoteClose: () => { clearTimeout(t); rej(new Error('Lost the connection.')); },
      });
      this.wire.send(c, OP.HTTP_REQ, JSON.stringify({ method, path, body: body ?? null }));
    });
  }
}

// ---- a WebSocket over a link ----------------------------------------------------------------------
class LinkSocket {
  constructor(url, protocols) {
    this.url = url;
    this.readyState = 0;
    this.protocol = '';
    this.binaryType = 'blob';
    this.extensions = '';
    this.listeners = {};
    this.onopen = this.onmessage = this.onclose = this.onerror = null;
    const where = parseLink(url);
    const protos = protocols == null ? [] : Array.isArray(protocols) ? protocols : [protocols];
    setTimeout(() => this.start(where, protos.map(String)), 0);
  }
  get bufferedAmount() { return this.remote ? this.remote.wire?.pending || 0 : host ? host.pending() : 0; }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  removeEventListener(t, f) { const l = this.listeners[t]; if (l) { const i = l.indexOf(f); if (i >= 0) l.splice(i, 1); } }
  dispatchEvent(ev) {
    for (const f of [...(this.listeners[ev.type] || [])]) { try { f.call(this, ev); } catch (e) { console.error(e); } }
    const on = this['on' + ev.type];
    if (typeof on === 'function') { try { on.call(this, ev); } catch (e) { console.error(e); } }
    return true;
  }
  opened(protocol) {
    if (this.readyState !== 0) return;
    this.readyState = 1;
    this.protocol = protocol || '';
    this.dispatchEvent({ type: 'open', target: this });
  }
  message(data) {
    if (this.readyState !== 1) return;
    let d = data;
    if (typeof d !== 'string') {
      const ab = d instanceof ArrayBuffer ? d : d.slice().buffer;
      d = this.binaryType === 'arraybuffer' ? ab : new Blob([ab]);
    }
    this.dispatchEvent({ type: 'message', data: d, target: this });
  }
  ended(code, reason) {
    if (this.readyState === 3) return;
    const failed = this.readyState === 0;
    this.readyState = 3;
    if (failed || code === 1006) this.dispatchEvent({ type: 'error', target: this });
    this.dispatchEvent({ type: 'close', code: code || 1006, reason: reason || '', wasClean: code !== 1006, target: this });
  }
  async start(where, protos) {
    if (!where) return this.ended(1006, 'bad address');
    if (where.kind === 'self') {
      if (!host?.server) return this.ended(1006, 'not hosting');
      const r = await host.server.open({ path: where.path, protocols: protos, ip: '127.0.0.1' });
      if (!r.socket) return this.ended(1006, 'refused');
      const end = r.socket;
      this.end = end;
      if (end.readyState !== 1) return this.ended(1006, 'refused');
      this.opened(r.protocol);
      // (after open: what the room said already comes now, in order)
      end.addEventListener('close', (e) => this.ended(e.code, e.reason));
      end.addEventListener('message', (e) => this.message(e.data));
      return;
    }
    try {
      const remote = Remote.get(where.kind, where.target);
      this.remote = remote;
      await remote.ready;
      this.chan = remote.chan({
        frame: (op, p) => {
          if (op === OP.WS_OPENED) { let j = {}; try { j = JSON.parse(dec.decode(p)); } catch { /* none */ } this.opened(j.protocol); }
          else if (op === OP.WS_TEXT) this.message(dec.decode(p));
          else if (op === OP.WS_BIN) this.message(p);
          else if (op === OP.WS_CLOSE) { remote.chans.delete(this.chan); const c = readClose(p); this.ended(c.code, c.reason); }
        },
        remoteClose: (code, reason) => this.ended(code, reason),
      });
      remote.wire.send(this.chan, OP.WS_OPEN, JSON.stringify({ path: where.path, protocols: protos }));
    } catch (e) {
      this.ended(1006, e?.message || 'could not connect');
    }
  }
  send(data) {
    if (this.readyState === 0) throw new DOMException('Still connecting', 'InvalidStateError');
    if (this.readyState !== 1) return;
    if (this.end) return this.end.send(typeof data === 'string' ? data : asBytes(data));
    if (data instanceof Blob) { data.arrayBuffer().then((b) => this.send(b)); return; }
    if (typeof data === 'string') this.remote.wire.send(this.chan, OP.WS_TEXT, data);
    else this.remote.wire.send(this.chan, OP.WS_BIN, asBytes(data));
  }
  close(code = 1000, reason = '') {
    if (this.readyState >= 2) return;
    if (this.end) { this.end.close(code, reason); return; }
    if (this.readyState === 1 && this.remote?.wire) {
      this.remote.wire.send(this.chan, OP.WS_CLOSE, closePayload(code, reason));
      this.remote.chans.delete(this.chan);
    }
    this.readyState = 2;
    setTimeout(() => this.ended(code, reason), 0);
  }
}
LinkSocket.CONNECTING = 0; LinkSocket.OPEN = 1; LinkSocket.CLOSING = 2; LinkSocket.CLOSED = 3;

// ws://sqlink.invalid/... (the engine's broker) stands for the room's link:// address
let brokerRoot = null;
/** The link:// address the engine's broker host stands for (null: none). */
export function setLinkRoot(root) { brokerRoot = root; }

if (typeof window !== 'undefined' && window.WebSocket && !window.WebSocket.__link) {
  const Real = window.WebSocket;
  const Wrapped = function WebSocket(url, protocols) {
    let u = String(url);
    const m = /^wss?:\/\/([^/:]+)(?::\d+)?(\/.*)?$/.exec(u);
    if (m && m[1] === BROKER_HOST && brokerRoot) u = brokerRoot + (m[2] || '/');
    if (window.__linkDebug) console.log('[link] WebSocket', String(url), '->', u, protocols);
    if (isLink(u)) return new LinkSocket(u, protocols);
    return protocols === undefined ? new Real(url) : new Real(url, protocols);
  };
  Wrapped.prototype = Real.prototype;
  Object.assign(Wrapped, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3, __link: true });
  window.WebSocket = Wrapped;
}

/** fetch() for room addresses: link:// ones go to the room server they name; the rest are fetch's. */
export async function linkFetch(url, init = {}) {
  if (!isLink(url)) return fetch(url, init);
  const where = parseLink(url);
  if (!where) throw new TypeError('bad address');
  const method = init.method || 'GET';
  const body = init.body == null ? null : String(init.body);
  let r;
  if (where.kind === 'self') {
    if (!host?.server) throw new TypeError('not hosting');
    r = await host.server.request({ method, path: where.path, body, ip: '127.0.0.1' });
  } else {
    r = await Remote.get(where.kind, where.target).request(method, where.path, body);
  }
  return new Response(r.body ?? '', { status: r.status || 500, headers: { 'Content-Type': 'application/json' } });
}

// ---- hosting ----------------------------------------------------------------------------------------
class Host {
  constructor(server, kinds) {
    this.server = server;
    this.kinds = new Set(kinds);
    this.wires = new Set();
    this.advert = '{}';
  }
  pending() { let n = 0; for (const w of this.wires) n += w.pending; return n; }
  error() {}
  accept(conn, peer) {
    const chans = new Map();          // chan -> the room's end of its WebSocket
    let helloed = false;
    const wire = new Wire(conn, async (chan, op, p) => {
      if (op === OP.HELLO) {
        let h = null;
        try { h = JSON.parse(dec.decode(p)); } catch { /* not ours */ }
        if (h?.app !== APP || h.v !== 1) return wire.close();
        helloed = true;
        return;
      }
      if (!helloed) return wire.close();
      if (op === OP.INFO_REQ) return wire.send(0, OP.INFO, this.advert);
      if (op === OP.HTTP_REQ) {
        let q = {};
        try { q = JSON.parse(dec.decode(p)); } catch { /* bad */ }
        const r = await this.server.request({ method: q.method, path: String(q.path || '/'), body: q.body ?? null, ip: peer });
        return wire.send(chan, OP.HTTP_RES, JSON.stringify(r));
      }
      if (op === OP.WS_OPEN) {
        let q = {};
        try { q = JSON.parse(dec.decode(p)); } catch { /* bad */ }
        const r = await this.server.open({ path: String(q.path || '/'), protocols: Array.isArray(q.protocols) ? q.protocols.map(String) : [], ip: peer });
        if (!r.socket || r.socket.readyState !== 1) return wire.send(chan, OP.WS_CLOSE, closePayload(1006, 'refused'));
        const end = r.socket;
        chans.set(chan, end);
        Object.defineProperty(end, 'bufferedAmount', { get: () => wire.pending, configurable: true });
        wire.send(chan, OP.WS_OPENED, JSON.stringify({ protocol: r.protocol || '' }));
        end.addEventListener('close', (e) => { if (chans.delete(chan)) wire.send(chan, OP.WS_CLOSE, closePayload(e.code, e.reason)); });
        end.addEventListener('message', (e) => wire.send(chan, typeof e.data === 'string' ? OP.WS_TEXT : OP.WS_BIN, typeof e.data === 'string' ? e.data : new Uint8Array(e.data)));
        return;
      }
      const end = chans.get(chan);
      if (!end) return;
      if (op === OP.WS_TEXT) end.send(dec.decode(p));
      else if (op === OP.WS_BIN) end.send(p);
      else if (op === OP.WS_CLOSE) { chans.delete(chan); const c = readClose(p); end.close(c.code, c.reason); }
    }, () => {
      this.wires.delete(wire);
      for (const end of chans.values()) { try { end.close(1006, 'lost'); } catch { /* gone */ } }
      chans.clear();
    });
    this.wires.add(wire);
    wire.send(0, OP.HELLO, JSON.stringify({ app: APP, v: 1 }));
  }
}

/** Is there a native layer, and what can it do: {lan, bt, btWhy} (all false on the website). */
export async function linkCaps() {
  const N = nativeLink();
  if (!N) return { lan: false, bt: false, web: true };
  try { return { lan: false, bt: false, ...(await N.caps()) }; } catch { return { lan: false, bt: false }; }
}

/**
 * Host local games of `kind` ('lan' or 'bt') with the room server in this page; resolves with
 * stop(). The advert (this page's room as lists show it) goes out as the room changes.
 */
export async function startHosting(kind, name) {
  const N = listen();
  if (!N) throw new Error('Local games need the ShareDoom app.');
  const { createLanServer } = await import('./lanserver.js');
  stopHosting();
  const h = new Host(null, [kind]);
  h.server = createLanServer({
    advert: (entry) => {
      const a = entry ? { ...entry, v: 1 } : {};
      h.advert = JSON.stringify(a);
      if (host === h) N.hostAdvert({ kind, advert: h.advert.length <= 1200 ? h.advert : JSON.stringify({ ...a, game: { mode: a.game?.mode } }) });
    },
  });
  host = h;
  const r = await N.hostStart({ kind, name });
  if (!r?.ok) { if (host === h) host = null; h.server.stop(); throw new Error(r?.error || 'Could not host.'); }
  return () => { if (host === h) stopHosting(); };
}

export function stopHosting() {
  const h = host;
  if (!h) return;
  host = null;
  h.server?.stop('host-left');
  // (the room's goodbyes go out first: the native hostStop drops every guest's connection)
  setTimeout(() => {
    for (const w of [...h.wires]) w.close();
    for (const k of h.kinds) nativeLink()?.hostStop({ kind: k });
  }, 400);
}
export const hosting = () => !!host;
export const hostingKind = () => (host ? [...host.kinds][0] : null);
export const hostedCode = () => { try { return JSON.parse(host?.advert || '{}').code || null; } catch { return null; } };

// ---- finding hosts ----------------------------------------------------------------------------------
/**
 * Look for local rooms of `kind`; onChange(rooms) whenever the list changes. Each room is the host's
 * list entry (GET /lobbies's shape) with `server`, the link:// address to join it at. Resolves with
 * stop(); rejects if the native layer can't look.
 */
export async function scanRooms(kind, onChange) {
  const N = listen();
  if (!N) throw new Error('Local games need the ShareDoom app.');
  const found = new Map();            // target -> {name, advert}
  let said = null;
  const emit = () => {
    const own = hostedCode();
    const rooms = [...found.entries()].filter(([, f]) => f.advert?.code && f.advert.code !== own)
      .map(([target, f]) => ({ ...f.advert, server: linkRoot(kind, target), device: f.name || '' }));
    const text = JSON.stringify(rooms);
    if (text === said) return;          // (beacons repeat: only a change goes on)
    said = text;
    onChange(rooms);
  };
  const probe = async (target) => {                  // (Bluetooth: ask the device for its room)
    const f = found.get(target);
    if (!f || f.probing) return;
    f.probing = true;
    try { f.advert = await Remote.get(kind, target).info(); } catch { f.advert = null; }
    f.probing = false;
    if (found.has(target)) emit();
  };
  const s = {
    event(ev) {
      if (ev.kind !== kind) return;
      if (ev.type === 'found') {
        let advert = null;
        if (ev.advert) { try { advert = JSON.parse(ev.advert); } catch { /* bad */ } }
        const f = found.get(ev.target) || {};
        found.set(ev.target, { ...f, name: ev.name, advert: advert || f.advert || null });
        if (kind === 'bt' && !ev.advert) probe(ev.target); else emit();
      } else if (ev.type === 'lost') {
        found.delete(ev.target);
        emit();
      }
    },
  };
  scanners.add(s);
  const r = await N.scanStart({ kind });
  if (!r?.ok) { scanners.delete(s); throw new Error(r?.error || 'Could not look for games.'); }
  const poll = kind === 'bt' ? setInterval(() => { for (const t of found.keys()) probe(t); }, 4000) : 0;
  emit();
  /** keep: the link:// address of a room being joined (its connection stays open). */
  return (keep) => {
    clearInterval(poll);
    scanners.delete(s);
    N.scanStop({ kind });
    // (connections made only to ask for rooms close; one a room uses stays)
    if (kind === 'bt') {
      for (const t of found.keys()) {
        const r = remotes.get('bt/' + t);
        if (r && !r.chans.size && linkRoot(kind, t) !== keep) { r.close(); remotes.delete('bt/' + t); }
      }
    }
  };
}
