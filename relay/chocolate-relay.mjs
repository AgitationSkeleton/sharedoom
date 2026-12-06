#!/usr/bin/env node
// ShareDoom's Chocolate Doom relay: browsers cannot send UDP, so each browser opens a WebSocket
// here and the relay carries its packets to Chocolate Doom servers (Chocolate, Crispy, Woof...)
// over UDP and back. Node 18+, no npm packages: the WebSocket server (RFC 6455) is below.
//
//   node relay/chocolate-relay.mjs [options]          (see relay/README.md, or --help)
//
// Every WebSocket gets its own UDP socket, so a server sees one ordinary client per browser.
//
// Frames (binary WebSocket messages, both ways):
//   [n: u8][address: n bytes ASCII "host:port"][UDP payload]
//   Browser -> relay: send the payload to that address. Relay -> browser: a packet from that
//   address (written as the browser wrote it, e.g. "play.example.org:2342", when it came from
//   the address that name resolved to). n = 0: a control message from the relay, JSON text:
//   {"error":"denied"|"rate"|"size"|"resolve", "addr":"host:port"}.
//
// HTTP: GET /servers -> JSON { now, master, servers: [ { addr, name, state, players, max,
//   gamemode, gamemission, version, protocol, firstSeen, lastSeen, pinned, alias } ] }
//   (polled from the master server every --poll seconds; pinned servers always listed first).
//   GET /health -> "ok".
//
// Limits: packets <= 1400 bytes; destinations only the master, servers the master lists, pinned
// servers and the --allow list (or any public host on an --open-ports port); per-connection
// packet and byte rates; idle timeout; Origin allow-list; connection caps (total, per IP).

import http from 'node:http';
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import net from 'node:net';
import crypto from 'node:crypto';

// ---- options ---------------------------------------------------------------------------------
const DEFAULTS = {
  port: 8790,
  host: '0.0.0.0',
  master: 'master.chocolate-doom.org:2342',
  poll: 30,                               // seconds between master polls (0: never)
  allow: [],                              // extra host:port destinations
  openPorts: [],                          // any public host on these ports (direct entry)
  allowPrivate: false,                    // private / loopback destinations (master list, --open-ports)
  pin: ['play.viosarcade.xyz:2342'],
  pinName: ["Vio's Arcade ChocDoom"],
  origins: ['https://doom.viosarcade.xyz', 'http://localhost:*', 'http://127.0.0.1:*', 'https://localhost', 'https://localhost:*', 'app://game', 'capacitor://localhost'],
  allowNoOrigin: false,                   // non-browser clients (no Origin header)
  maxConns: 200,
  maxPerIp: 8,
  idle: 120,                              // seconds without a frame from the browser
  pps: 200,                               // packets per second per connection (burst x2)
  bps: 200000,                            // bytes per second per connection (burst x2)
  trustProxy: false,                      // take the client IP from CF-Connecting-IP / X-Forwarded-For
  verbose: false,
};
const MAX_PACKET = 1400;

function parseArgs(argv) {
  const o = structuredClone(DEFAULTS);
  const list = (v) => String(v).split(',').map((s) => s.trim()).filter(Boolean);
  const env = process.env;
  if (env.RELAY_PORT) o.port = Number(env.RELAY_PORT);
  if (env.RELAY_ORIGINS) o.origins = list(env.RELAY_ORIGINS);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => argv[++i];
    switch (a) {
      case '--port': o.port = Number(v()); break;
      case '--host': o.host = v(); break;
      case '--master': o.master = v(); break;
      case '--no-master': o.master = ''; break;
      case '--poll': o.poll = Number(v()); break;
      case '--allow': o.allow.push(...list(v())); break;
      case '--open-ports': o.openPorts.push(...list(v()).map(Number)); break;
      case '--allow-private': o.allowPrivate = true; break;
      case '--pin': o.pin = list(v()); break;
      case '--pin-name': o.pinName = [v()]; break;
      case '--no-pin': o.pin = []; o.pinName = []; break;
      case '--origins': o.origins = list(v()); break;
      case '--add-origin': o.origins.push(...list(v())); break;
      case '--allow-no-origin': o.allowNoOrigin = true; break;
      case '--max-conns': o.maxConns = Number(v()); break;
      case '--max-per-ip': o.maxPerIp = Number(v()); break;
      case '--idle': o.idle = Number(v()); break;
      case '--pps': o.pps = Number(v()); break;
      case '--bps': o.bps = Number(v()); break;
      case '--trust-proxy': o.trustProxy = true; break;
      case '--verbose': case '-v': o.verbose = true; break;
      case '--help': case '-h':
        console.log(HELP);
        process.exit(0);
        break;
      default:
        console.error(`unknown option ${a} (--help)`);
        process.exit(2);
    }
  }
  return o;
}

const HELP = `ShareDoom Chocolate Doom relay (WebSocket <-> UDP)
  --port N            HTTP/WebSocket port (default 8790; env RELAY_PORT)
  --host ADDR         listen address (default 0.0.0.0)
  --master H:P        master server (default master.chocolate-doom.org:2342)
  --no-master         no master server (only pins and --allow)
  --poll S            seconds between master polls (default 30, 0 = never)
  --allow H:P,...     extra destinations browsers may use
  --open-ports P,...  any public host on these UDP ports (direct entry of private servers)
  --allow-private     allow private/loopback addresses from the master and --open-ports (tests, LAN)
  --pin H:P,...       servers listed first (default play.viosarcade.xyz:2342)
  --pin-name NAME     a server with this name is pinned too (default "Vio's Arcade ChocDoom")
  --no-pin            nothing pinned
  --origins O,...     allowed page origins (* matches a port); env RELAY_ORIGINS
  --add-origin O,...  more allowed origins
  --allow-no-origin   accept clients that send no Origin (not browsers)
  --max-conns N       total WebSockets (default 200)
  --max-per-ip N      WebSockets per client IP (default 8)
  --idle S            close after S seconds without a frame (default 120)
  --pps N / --bps N   per-connection packet / byte rate (defaults 200 / 200000)
  --trust-proxy       client IP from CF-Connecting-IP / X-Forwarded-For, from loopback peers only (cloudflared)
  --verbose           log every connection`;

const opt = parseArgs(process.argv.slice(2));
const log = (...a) => console.log(new Date().toISOString(), ...a);
const debug = (...a) => { if (opt.verbose) log(...a); };

// ---- addresses -------------------------------------------------------------------------------
function splitAddr(s) {
  const m = /^\[?([^\]]+?)\]?:(\d{1,5})$/.exec(String(s || '').trim());
  if (!m) return null;
  const port = Number(m[2]);
  if (port < 1 || port > 65535) return null;
  return { host: m[1].toLowerCase(), port };
}

function isPrivate(ip) {
  if (net.isIPv4(ip)) {
    const [a, b, c] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
      || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 198 && (b === 18 || b === 19))
      || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113);
  }
  return true;     // (IPv6: not used for Chocolate's IPv4 servers)
}

// Names are looked up only when they could be allowed (see mayResolve), so browsers cannot make
// the relay look up names of their choosing, and the cache has a size limit.
const DNS_MAX = 1000;
const dnsCache = new Map();   // host -> { ip, at } (ip null: the lookup failed, kept 30 s)
async function resolve(host) {
  if (net.isIPv4(host)) return host;
  const c = dnsCache.get(host);
  if (c && Date.now() - c.at < (c.ip ? 300000 : 30000)) {
    if (!c.ip) throw new Error('unresolved');
    return c.ip;
  }
  let ip = null;
  try { ip = (await dns.lookup(host, { family: 4 })).address; } finally {
    if (dnsCache.size >= DNS_MAX) dnsCache.delete(dnsCache.keys().next().value);
    dnsCache.delete(host);
    dnsCache.set(host, { ip, at: Date.now() });
  }
  return ip;
}

// Destinations allowed right now, as "ip:port": the master, the master's list, pins, --allow.
const allowed = new Set();
const fixedAllowed = new Set();
const fixedNames = new Set();   // host names in the master / pin / --allow addresses
let masterKey = '';

/** May a browser's address text be looked up? IPs always; names only if they could pass. */
function mayResolve(a) {
  return net.isIPv4(a.host) || fixedNames.has(a.host) || opt.openPorts.includes(a.port);
}

async function refreshFixed() {
  fixedNames.clear();
  for (const s of [...opt.allow, ...opt.pin, ...(opt.master ? [opt.master] : [])]) {
    const a = splitAddr(s);
    if (a && !net.isIPv4(a.host)) fixedNames.add(a.host);
  }
  const next = new Set();
  for (const s of [...opt.allow, ...opt.pin, ...(opt.master ? [opt.master] : [])]) {
    const a = splitAddr(s);
    if (!a) continue;
    try { next.add(`${await resolve(a.host)}:${a.port}`); } catch (e) { debug('resolve failed', s); }
  }
  fixedAllowed.clear();
  for (const k of next) fixedAllowed.add(k);
  if (opt.master) {
    const m = splitAddr(opt.master);
    try { masterKey = `${await resolve(m.host)}:${m.port}`; } catch (e) { masterKey = ''; }
  }
}

// Destinations reached only through --open-ports must answer: until one has sent the relay a
// packet, all browsers together may send it at most UNVERIFIED_MAX packets a minute, so the
// relay cannot be used to flood a host that is not a game server.
const UNVERIFIED_MAX = 32;
const verified = new Map();     // "ip:port" -> last time it sent the relay a packet
const unverified = new Map();   // "ip:port" -> { n, at }
function openPortOk(key) {
  const now = Date.now();
  const v = verified.get(key);
  if (v && now - v < 600000) return true;
  let u = unverified.get(key);
  if (!u || now - u.at > 60000) {
    if (unverified.size >= 10000) unverified.delete(unverified.keys().next().value);
    unverified.delete(key);
    unverified.set(key, (u = { n: 0, at: now }));
  }
  return ++u.n <= UNVERIFIED_MAX;
}
function heardFrom(key) {
  if (!unverified.has(key) && !verified.has(key)) return;    // (only --open-ports destinations)
  if (verified.size >= 10000 && !verified.has(key)) verified.delete(verified.keys().next().value);
  verified.set(key, Date.now());
  unverified.delete(key);
}

function destinationOk(ip, port) {
  const key = `${ip}:${port}`;
  if (fixedAllowed.has(key) || allowed.has(key)) return true;
  return opt.openPorts.includes(port) && (opt.allowPrivate || !isPrivate(ip)) && openPortOk(key);
}

// What a browser may send the master: the packets a Chocolate client sends (net_query.c):
// QUERY 2, GET_METADATA 4, SIGN_START 6, SIGN_END 8, NAT_HOLE_PUNCH 10. Never ADD (0), which
// would list the relay's own address as a game server.
const MASTER_TYPES = new Set([2, 4, 6, 8, 10]);
const masterPacketOk = (payload) => payload.length >= 2 && MASTER_TYPES.has(payload.readUInt16BE(0));

// ---- the server list (master poll) -----------------------------------------------------------
const servers = new Map();    // "ip:port" -> entry
let lastPoll = 0;
const MISSION = { 0: 'doom', 1: 'doom2', 2: 'tnt', 3: 'plutonia', 4: 'chex', 5: 'hacx', 6: 'heretic', 7: 'hexen', 8: 'strife' };

function readString(buf, pos) {
  const end = buf.indexOf(0, pos);
  if (end < 0) return null;
  return { s: buf.toString('latin1', pos, end), pos: end + 1 };
}

/** NET_PACKET_TYPE_QUERY_RESPONSE (14) -> fields, or null. */
function parseQueryResponse(buf) {
  if (buf.length < 2 || buf.readUInt16BE(0) !== 14) return null;
  let r = readString(buf, 2);
  if (!r || r.pos + 5 > buf.length) return null;
  const version = r.s;
  let p = r.pos;
  const state = buf[p++], players = buf[p++], max = buf[p++], gamemode = buf[p++], gamemission = buf[p++];
  r = readString(buf, p);
  if (!r) return null;
  const name = r.s.replace(/[^\x20-\x7e]/g, '');
  p = r.pos;
  const protocols = [];
  if (p < buf.length) {
    const n = buf[p++];
    for (let i = 0; i < n; i++) {
      const s = readString(buf, p);
      if (!s) break;
      protocols.push(s.s);
      p = s.pos;
    }
  }
  return { version: version.replace(/[^\x20-\x7e]/g, ''), state, players, max, gamemode, gamemission, name, protocols };
}

/** NET_MASTER_PACKET_TYPE_QUERY_RESPONSE (3) -> ["ip:port", ...] or null. */
function parseMasterResponse(buf) {
  if (buf.length < 2 || buf.readUInt16BE(0) !== 3) return null;
  const out = [];
  let p = 2;
  while (p < buf.length) {
    const r = readString(buf, p);
    if (!r) break;
    out.push(r.s);
    p = r.pos;
  }
  return out;
}

const pollSock = dgram.createSocket('udp4');
pollSock.on('error', (e) => log('poll socket error', e.message));
const queryTimes = new Map();   // "ip:port" -> send time
let masterAsked = 0, masterAnswered = false, queryTimer = 0;
pollSock.on('message', (msg, rinfo) => {
  const key = `${rinfo.address}:${rinfo.port}`;
  if (key === masterKey) {
    // (only answers to our own query, within 10 s; a long list may come in several packets,
    // so the list is replaced by the first packet of each answer and extended by the rest)
    if (!masterAsked || Date.now() - masterAsked > 10000) return;
    const list = parseMasterResponse(msg);
    if (!list) return;
    if (!masterAnswered) { allowed.clear(); masterAnswered = true; }
    for (const s of list) {
      const a = splitAddr(s);
      if (!a || !net.isIPv4(a.host) || (!opt.allowPrivate && isPrivate(a.host))) continue;
      allowed.add(`${a.host}:${a.port}`);
    }
    debug(`master listed ${allowed.size} servers`);
    clearTimeout(queryTimer);
    queryTimer = setTimeout(queryAll, 300);
    return;
  }
  const q = parseQueryResponse(msg);
  if (!q || !queryTimes.has(key)) return;
  const now = Date.now();
  const old = servers.get(key);
  const firstSeen = old && now - old.lastSeen < 10 * 60000 ? old.firstSeen : now;
  servers.set(key, { addr: key, ...q, ping: now - queryTimes.get(key), firstSeen, lastSeen: now });
});

const pinKeys = new Map();   // "ip:port" -> pin text
async function queryAll() {
  pinKeys.clear();
  for (const s of opt.pin) {
    const a = splitAddr(s);
    if (!a) continue;
    try { pinKeys.set(`${await resolve(a.host)}:${a.port}`, s); } catch (e) { /* unresolved */ }
  }
  const targets = new Set([...allowed, ...pinKeys.keys(), ...opt.allow.map((s) => {
    const a = splitAddr(s);
    return a && net.isIPv4(a.host) ? `${a.host}:${a.port}` : null;
  }).filter(Boolean)]);
  let i = 0;
  for (const key of targets) {
    const [ip, port] = [key.slice(0, key.lastIndexOf(':')), Number(key.slice(key.lastIndexOf(':') + 1))];
    setTimeout(() => {
      queryTimes.set(key, Date.now());
      pollSock.send(Buffer.from([0, 13]), port, ip);
    }, 20 * i++);
  }
}

async function poll() {
  lastPoll = Date.now();
  await refreshFixed();
  if (masterKey) {
    const [ip, port] = [masterKey.slice(0, masterKey.lastIndexOf(':')), Number(masterKey.slice(masterKey.lastIndexOf(':') + 1))];
    masterAsked = Date.now();
    masterAnswered = false;
    pollSock.send(Buffer.from([0, 2]), port, ip);
    // (the server queries follow the master's answer; pins are queried even without one)
    setTimeout(() => { if (Date.now() - lastPoll > 2500) return; queryAll(); }, 2500);
  } else {
    queryAll();
  }
  // forget servers not heard from for 5 minutes (firstSeen survives a 10-minute gap)
  for (const [k, s] of servers) if (Date.now() - s.lastSeen > 5 * 60000) servers.delete(k);
}

function serverList() {
  const now = Date.now();
  const list = [...servers.values()].filter((s) => now - s.lastSeen < 3 * opt.poll * 1000 + 15000).map((s) => ({
    addr: s.addr, name: s.name, state: s.state, players: s.players, max: s.max,
    gamemode: s.gamemode, gamemission: s.gamemission, game: MISSION[s.gamemission] || null,
    version: s.version, protocol: s.protocols[0] || null, firstSeen: s.firstSeen, lastSeen: s.lastSeen,
    pinned: pinKeys.has(s.addr) || opt.pinName.includes(s.name), alias: pinKeys.get(s.addr) || null,
  }));
  list.sort((a, b) => (b.pinned - a.pinned) || (b.players - a.players) || a.name.localeCompare(b.name));
  return { now, master: opt.master || null, servers: list };
}

// ---- origins ---------------------------------------------------------------------------------
function originOk(origin) {
  if (!origin) return opt.allowNoOrigin;
  return opt.origins.some((o) => {
    if (o === '*') return true;
    if (o.endsWith(':*')) return origin.startsWith(o.slice(0, -1)) && /^\d+$/.test(origin.slice(o.length - 1));
    return origin === o;
  });
}

// ---- HTTP ------------------------------------------------------------------------------------
// (slow or never-finished request headers are cut off after 10 s)
const httpServer = http.createServer({ headersTimeout: 10000, requestTimeout: 15000, connectionsCheckingInterval: 2000, maxHeaderSize: 8192 }, (req, res) => {
  const origin = req.headers.origin;
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (origin && originOk(origin)) { headers['Access-Control-Allow-Origin'] = origin; headers.Vary = 'Origin'; }
  const path = (req.url || '/').split('?')[0];
  if (req.method === 'OPTIONS') { res.writeHead(204, { ...headers, 'Access-Control-Allow-Methods': 'GET' }); res.end(); return; }
  if (req.method === 'GET' && path === '/servers') {
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(serverList()));
    return;
  }
  if (req.method === 'GET' && path === '/health') {
    res.writeHead(200, { ...headers, 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }
  res.writeHead(404, { ...headers, 'Content-Type': 'text/plain' });
  res.end('not found');
});

// ---- WebSocket (RFC 6455) --------------------------------------------------------------------
const conns = new Set();
const perIp = new Map();
const MAX_FRAME = 2048;

const MAX_QUEUED = 1 << 20;      // bytes waiting to go to one browser: more and it is cut off

const isLoopback = (a) => /^(127\.|::1$|::ffff:127\.)/.test(String(a || ''));
/** The key the per-IP cap counts by: an IPv4 address, or an IPv6 /64 (one home or host). */
function ipKey(ip) {
  ip = String(ip || '?').trim();
  if (ip.startsWith('::ffff:') && net.isIPv4(ip.slice(7))) return ip.slice(7);
  if (!net.isIPv6(ip)) return ip;
  const [head, tail = ''] = ip.split('::');
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const full = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return full.slice(0, 4).map((x) => (parseInt(x, 16) || 0).toString(16)).join(':') + '::/64';
}

function clientIp(req) {
  const peer = req.socket.remoteAddress || '?';
  // the proxy's header only from the proxy itself (cloudflared on this machine): a relay that is
  // also reachable directly would otherwise take anyone's word for their address
  if (opt.trustProxy && isLoopback(peer)) {
    const h = String(req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0]).trim();
    if (net.isIP(h)) return ipKey(h);
  }
  return ipKey(peer);
}

httpServer.on('upgrade', (req, socket) => {
  socket.on('error', () => socket.destroy());       // (a reset before the Conn takes over)
  const refuse = (code, text) => {
    socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };
  const ip = clientIp(req);
  if ((req.url || '/').split('?')[0] !== '/' && (req.url || '').split('?')[0] !== '/ws') return refuse(404, 'Not Found');
  if (String(req.headers.upgrade).toLowerCase() !== 'websocket' || !req.headers['sec-websocket-key']) return refuse(400, 'Bad Request');
  if (!originOk(req.headers.origin)) { debug('origin refused', req.headers.origin); return refuse(403, 'Forbidden'); }
  if (conns.size >= opt.maxConns || (perIp.get(ip) || 0) >= opt.maxPerIp) return refuse(503, 'Busy');
  const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);
  new Conn(socket, ip);
});

class Conn {
  constructor(socket, ip) {
    this.socket = socket;
    this.ip = ip;
    this.buf = Buffer.alloc(0);
    this.frag = null;
    this.names = new Map();       // "ip:port" -> the address texts the browser used (a Set)
    this.sentTo = new Set();      // "ip:port" this connection has sent to (replies only from those)
    this.tokens = { p: opt.pps * 2, b: opt.bps * 2, at: Date.now() };
    this.lastFrame = Date.now();
    this.closed = false;
    conns.add(this);
    perIp.set(ip, (perIp.get(ip) || 0) + 1);
    this.udp = dgram.createSocket('udp4');
    this.udp.on('message', (msg, rinfo) => this.fromUdp(msg, rinfo));
    this.udp.on('error', (e) => { debug('udp error', e.message); this.close(1011); });
    this.udp.bind(0);
    socket.on('data', (d) => this.data(d));
    socket.on('end', () => this.cleanup());        // (the browser went: its half of the TCP connection closed)
    socket.on('close', () => this.cleanup());
    socket.on('error', () => this.cleanup());
    this.timer = setInterval(() => this.tick(), 10000);
    debug(`+ ${ip} (${conns.size})`);
  }

  tick() {
    if (Date.now() - this.lastFrame > opt.idle * 1000) { this.close(1000); return; }
    this.sendFrame(0x9, Buffer.alloc(0));          // ping: keeps proxies (cloudflared) awake
  }

  data(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    if (this.buf.length > MAX_FRAME * 4) { this.close(1009); return; }
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = b[0] & 0x80, op = b[0] & 0x0f, masked = b[1] & 0x80;
      let len = b[1] & 0x7f, p = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); p = 4; }
      else if (len === 127) { this.close(1009); return; }
      if (!masked || (b[0] & 0x70)) { this.close(1002); return; }            // (no extensions)
      if (op >= 0x8 && (!fin || len > 125)) { this.close(1002); return; }   // control frames
      if (len > MAX_FRAME) { this.close(1009); return; }
      if (b.length < p + 4 + len) return;
      const mask = b.subarray(p, p + 4);
      const payload = Buffer.from(b.subarray(p + 4, p + 4 + len));
      for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
      this.buf = b.subarray(p + 4 + len);
      this.lastFrame = Date.now();
      if (op === 0x8) { this.close(1000); return; }
      if (op === 0x9) { if (this.rateOk(0)) this.sendFrame(0xA, payload); continue; }   // (pings count as packets)
      if (op === 0xA) continue;
      if (op === 0x1 || op === 0x2 || op === 0x0) {
        // a message: one frame, or a first frame and continuations (text messages are ignored)
        if ((op === 0x0) !== !!this.frag) { this.close(1002); return; }
        const msg = op === 0x0 ? Buffer.concat([this.frag.msg, payload]) : payload;
        const text = op === 0x0 ? this.frag.text : op === 0x1;
        if (msg.length > MAX_FRAME) { this.close(1009); return; }
        if (!fin) { this.frag = { msg, text }; continue; }
        this.frag = null;
        if (!text) this.fromBrowser(msg).catch((e) => debug('send failed', e.message));
        continue;
      }
      this.close(1003);
      return;
    }
  }

  control(obj) {
    const t = Buffer.from(JSON.stringify(obj));
    this.sendFrame(0x2, Buffer.concat([Buffer.from([0]), t]));
  }

  rateOk(bytes) {
    const t = this.tokens, now = Date.now(), dt = (now - t.at) / 1000;
    t.at = now;
    t.p = Math.min(opt.pps * 2, t.p + dt * opt.pps);
    t.b = Math.min(opt.bps * 2, t.b + dt * opt.bps);
    if (t.p < 1 || t.b < bytes) return false;
    t.p -= 1; t.b -= bytes;
    return true;
  }

  async fromBrowser(msg) {
    if (msg.length < 1) return;
    const n = msg[0];
    if (!n || msg.length < 1 + n) return;
    const text = msg.toString('latin1', 1, 1 + n);
    const payload = msg.subarray(1 + n);
    if (payload.length > MAX_PACKET || !payload.length) { this.control({ error: 'size', addr: text }); return; }
    if (!this.rateOk(payload.length)) { if (!this.rateWarned) this.control({ error: 'rate', addr: text }); this.rateWarned = true; return; }
    this.rateWarned = false;
    const a = splitAddr(text);
    if (!a) { this.control({ error: 'resolve', addr: text }); return; }
    if (!mayResolve(a)) { this.control({ error: 'denied', addr: text }); return; }
    let ip;
    try { ip = await resolve(a.host); } catch (e) { this.control({ error: 'resolve', addr: text }); return; }
    if (!destinationOk(ip, a.port)) { this.control({ error: 'denied', addr: text }); return; }
    const key = `${ip}:${a.port}`;
    if (key === masterKey && !masterPacketOk(payload)) { this.control({ error: 'denied', addr: text }); return; }
    // (one server may be asked under several names, its IP and a host name: every name gets
    // the replies, or the query under the other name would never hear back)
    if (!this.names.has(key)) this.names.set(key, new Set());
    const names = this.names.get(key);
    if (!names.has(text) && names.size < 8) names.add(text);
    this.sentTo.add(key);
    if (!this.closed) this.udp.send(payload, a.port, ip);
  }

  fromUdp(msg, rinfo) {
    const key = `${rinfo.address}:${rinfo.port}`;
    if (!this.sentTo.has(key) || msg.length > MAX_PACKET) return;       // only replies
    heardFrom(key);
    if (this.socket.writableLength > MAX_QUEUED / 2) return;             // (a browser not reading: dropped)
    for (const text of this.names.get(key) || [key]) {
      const name = Buffer.from(text, 'latin1');
      this.sendFrame(0x2, Buffer.concat([Buffer.from([name.length]), name, msg]));
    }
  }

  sendFrame(op, payload) {
    if (this.closed) return;
    if (this.socket.writableLength > MAX_QUEUED) { this.cleanup(); return; }   // not reading at all
    const len = payload.length;
    const head = len < 126 ? Buffer.from([0x80 | op, len]) : Buffer.from([0x80 | op, 126, len >> 8, len & 255]);
    this.socket.write(Buffer.concat([head, payload]));
  }

  close(code) {
    if (this.closed) return;
    const p = Buffer.alloc(2);
    p.writeUInt16BE(code, 0);
    this.sendFrame(0x8, p);
    this.closed = true;
    this.socket.end();
    this.cleanup();
  }

  cleanup() {
    if (this.gone) return;
    this.gone = true;
    this.closed = true;
    clearInterval(this.timer);
    try { this.udp.close(); } catch (e) { /* closed */ }
    conns.delete(this);
    const n = (perIp.get(this.ip) || 1) - 1;
    if (n > 0) perIp.set(this.ip, n); else perIp.delete(this.ip);
    this.socket.destroy();
    debug(`- ${this.ip} (${conns.size})`);
  }
}

// ---- start -----------------------------------------------------------------------------------
httpServer.listen(opt.port, opt.host, () => {
  log(`chocolate relay on ${opt.host}:${opt.port}; master ${opt.master || 'none'}; pins ${opt.pin.join(', ') || 'none'}`);
});
pollSock.bind(0, () => {
  poll().catch((e) => log('poll failed', e.message));
  if (opt.poll > 0) setInterval(() => poll().catch((e) => log('poll failed', e.message)), opt.poll * 1000);
});
const stop = () => { for (const c of conns) c.close(1001); httpServer.close(); pollSock.close(); setTimeout(() => process.exit(0), 200); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
