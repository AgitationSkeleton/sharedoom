// Online play: the master server's list, and a room over a WebSocket (the server:
// server/src/room.js, which describes the protocol).
//
// The game itself is Doom's own netcode: the host's engine runs the game server, the others
// connect to it, and the room relays the packets. This page owns the WebSocket; the engine's
// net module (engine/src/net_web.c) hands its packets here (Engine.start's `net.send`) and gets
// the room's through Engine.netRecv. A binary message is [peer][packet]: to the room, the peer
// it is for (a member only ever sends to the host, peer 0; the host may send to 255, everyone in
// the game); from the room, the peer it came from. The game's own protocol is the engine's
// (engine/src/doom/sd_online.c); src/online/session.js runs a game for a room.
//
// WADs a host added from its own files (source 'upload') travel host -> member through the room
// as binary frames [253][peer][kind 1][sha1 x20][offset u32][total u32][bytes], 60000 bytes at a
// time, at most 64 MB, checked by SHA-1 on arrival (requestWad / serveWads). Commercial IWADs are
// never sent: the room refuses anyone without the game's (close 4006, error {reason:'iwad', need}).

import { linkFetch } from './link.js';

const TOKEN_KEY = 'sharedoom.token';
export const DEFAULT_SERVER = 'https://sharedoomserver.viosarcade.xyz';

/**
 * Is this a development page (served from this machine or the LAN), where ?server=, ?relay= and
 * ?chocopin= may point it elsewhere? On the real site they are ignored: a link from a stranger
 * must not send a player's name, WAD list and games to a server of the stranger's choosing.
 */
export function devPage(host = location.hostname) {
  if (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.()) return false;   // (the app's https://localhost)
  host = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '::1' || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
}

/** The server; ?server=URL points a development page at another (a local one, for tests). */
export function serverRoot(params = new URLSearchParams(location.search), host = location.hostname) {
  const own = devPage(host) && params.get('server');
  return (own || DEFAULT_SERVER).replace(/\/+$/, '');
}

// This tab's secret for rooms: the room knows a member who lost their connection by it.
function token() {
  const make = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
  try {
    let t = sessionStorage.getItem(TOKEN_KEY);
    if (!t) sessionStorage.setItem(TOKEN_KEY, (t = make()));
    return t;
  } catch (e) {
    return make();
  }
}

export const CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;
export const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^23456789ABCDEFGHJKMNPQRSTUVWXYZ]/g, '').slice(0, 6);

// Why a room refused us, for people.
export const REASONS = {
  password: 'Wrong password.',
  full: 'The room is full.',
  kicked: 'You were asked to leave this room.',
  started: 'The game in this room has already started.',
  'no such room': 'There is no room with that code.',
  'host-left': 'The host left, so the room closed.',
  empty: 'The room closed.',
  closed: 'The room closed.',
  lost: 'Lost the connection to the room.',
  'not ready': 'Not everyone is ready yet.',
  'no game': 'Choose a game first.',
  'too many rooms': 'Too many rooms made from here. Wait a few minutes.',
  'could not connect': 'Could not reach the server.',
  iwad: 'This room plays a game you do not have the IWAD for.',
  'iwad mismatch': 'Someone in the room does not have the game\'s IWAD.',
  wads: 'Someone in the room does not have the game\'s WADs yet.',
  'wad failed': 'Could not get the WAD from the host.',
  rate: 'Too many wrong passwords. Wait a minute and try again.',
  busy: 'The room is busy. Try again in a moment.',
};
REASONS.full = 'That lobby is full.';

const WAD_FRAME = 253;
const WAD_CHUNK = 60000;
const WAD_MAX = 64 * 1024 * 1024;

/** A room's curated WAD marked free to pass between players (catalog.json 'share': SIGIL, SIGIL II). */
async function sharedCurated(w) {
  if (w.source !== 'catalog' || !w.catalogId) return false;
  const { catalog } = await import('../wads/library.js');     // (library.js imports this file)
  await catalog.ready();
  const c = catalog.get(w.catalogId);
  return !!(c?.share && c.sha1 === w.sha1);
}
const WAD_IDLE_MS = 60000;
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (s) => Uint8Array.from(s.match(/../g).map((h) => parseInt(h, 16)));
export async function sha1Hex(bytes) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-1', bytes)));
}
export const reasonText = (r) => REASONS[r] || String(r || 'Something went wrong.');

export class Online {
  /**
   * @param {string} root server URL
   * @param {object} on  { room(room), notice(text), chat(m), joined(m), left(m), start(m), closed(reason),
   *                       status(text), packet(peer, bytes) }  (callbacks may also be set later on `online.on`)
   */
  constructor(root, on = {}) {
    this.root = root;
    this.onlineRoot = root;
    this.wsRoot = root.replace(/^http/, 'ws');
    this.on = on;
    this.ws = null;
    this.code = null;
    this.room = null;
    this.you = null;
    this.peer = null;
    this.token = token();
    this.wadsIn = new Map();        // sha1 -> { resolve, reject, buf, got, total, timer }
    this.wadSource = null;          // host: sha1 -> Promise<Uint8Array|null>
  }

  get isHost() { return !!(this.room && this.you && this.room.host === this.you); }
  /**
   * Rooms from here on are at `root`: a local game's room server (a link:// address, docs/LINK.md),
   * or the online one again (null). Only between rooms.
   */
  useServer(root) {
    this.root = root || this.onlineRoot;
    this.wsRoot = this.root.replace(/^http/, 'ws');
  }
  get local() { return /^link:/.test(this.root); }
  get me() { return this.room?.members.find((m) => m.id === this.you) || null; }

  // ---- the master server ----------------------------------------------------------------------
  async list() {
    const r = await linkFetch(this.root + '/lobbies', { cache: 'no-store' });
    if (!r.ok) throw new Error('could not connect');
    return (await r.json()).rooms || [];
  }

  async info(code) {
    const r = await linkFetch(this.root + '/rooms/' + code, { cache: 'no-store' });
    if (r.status === 404) return { exists: false };
    if (!r.ok) throw new Error('could not connect');
    return r.json();
  }

  async create(opts) {
    let r;
    try {
      r = await linkFetch(this.root + '/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts || {}) });
    } catch (e) {
      throw new Error('could not connect');
    }
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.code) throw new Error(j.error || 'could not connect');
    return j.code;
  }

  // ---- a room ---------------------------------------------------------------------------------
  /**
   * Join a room; resolves with the room, or rejects with a reason (REASONS); a refusal for a
   * missing commercial IWAD rejects with Error('iwad') whose .need is {iwad, title, sha1}.
   * who: { name, password, players (1-4 local players), have: {iwads: [sha1], wads: [sha1]} }
   */
  join(code, who) {
    this.leave();
    this.code = String(code).toUpperCase();
    this.who = who;
    this.closing = false;
    this.retries = 0;
    return new Promise((resolve, reject) => {
      this.pendingJoin = { resolve, reject };
      this.connect();
    });
  }

  connect() {
    const ws = new WebSocket(this.wsRoot + '/rooms/' + this.code + '/ws');
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ type: 'hello', token: this.token, ...this.who }));
    });
    ws.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string') {
        const b = new Uint8Array(ev.data);
        if (b.length > 2 && b[0] === WAD_FRAME) this.wadFrame(b.subarray(2));
        else if (b.length > 1) this.on.packet?.(b[0], b.subarray(1));
        return;
      }
      let m;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      this.message(m);
    });
    ws.addEventListener('close', (ev) => this.closed(ws, ev));
    clearInterval(this.pinger);
    this.pinger = setInterval(() => this.send({ type: 'ping', t: performance.now() }), 2000);
  }

  closed(ws, ev) {
    if (ws !== this.ws) return;
    clearInterval(this.pinger);
    this.ws = null;
    const refused = { 4001: 'password', 4002: 'full', 4003: 'kicked', 4005: 'started', 4006: 'iwad', 4007: 'rate', 4008: 'busy' }[ev.code];
    for (const w of this.wadsIn.values()) w.fail('lost');
    if (this.pendingJoin) {
      const err = new Error(refused || this.lastError || 'could not connect');
      if (err.message === 'iwad') err.need = this.lastNeed || null;
      this.pendingJoin.reject(err);
      this.pendingJoin = null;
      this.code = null;
      return;
    }
    // Lost: try again for a few seconds (the room keeps our place for ten). (A local host gone:
    // no room to come back to.)
    if (ev.code === 4010) this.bye ||= ev.reason || 'host-left';
    if (!this.closing && !refused && !this.bye && this.code && this.retries < 5) {
      this.retries++;
      this.on.status?.('Connection lost: trying again...');
      setTimeout(() => { if (!this.closing && !this.ws && this.code) this.connect(); }, 400 * this.retries);
      return;
    }
    const was = this.code;
    this.code = null;
    this.room = null;
    if (was && !this.closing) this.on.closed?.(this.bye || refused || this.lastError || 'lost');
  }

  send(m) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m));
  }

  /** A game packet from our engine to a peer. */
  sendPacket(peer, bytes) {
    if (!this.ws || this.ws.readyState !== 1) return;
    const frame = new Uint8Array(bytes.length + 1);
    frame[0] = peer;
    frame.set(bytes, 1);
    this.ws.send(frame);
  }

  leave() {
    this.closing = true;
    clearInterval(this.pinger);
    if (this.ws) {
      try {
        if (this.ws.readyState === 1) this.ws.send(JSON.stringify({ type: 'leave' }));
        this.ws.close(1000, 'leaving');
      } catch (e) { /* closed */ }
    }
    this.ws = null;
    this.code = null;
    this.room = null;
    this.you = null;
    this.peer = null;
    this.bye = null;
    this.lastError = null;
  }

  message(m) {
    switch (m.type) {
      case 'welcome':
        this.you = m.you;
        this.peer = m.peer;
        this.room = m.room;
        this.retries = 0;
        if (this.pendingJoin) { this.pendingJoin.resolve(m.room); this.pendingJoin = null; }
        this.on.status?.('');
        this.on.room?.(this.room);
        break;
      case 'room':
        this.room = m.room;
        this.on.room?.(this.room);
        break;
      case 'notice':
        this.on.notice?.(m.text);
        break;
      case 'chat':
        this.on.chat?.(m);
        break;
      case 'joined':
        this.on.joined?.(m);
        break;
      case 'left':
        this.on.left?.(m);
        break;
      case 'wadreq':
        this.serveWad(m);
        break;
      case 'wadfail':
        this.wadsIn.get(m.sha1)?.fail('wad failed');
        break;
      case 'pong':
        this.rtt = Math.round(performance.now() - m.t);
        this.send({ type: 'rtt', rtt: this.rtt });
        break;
      case 'start':
        this.on.start?.(m);
        break;
      case 'host':
        if (m.member === this.you) this.peer = 0;
        this.on.host?.(m);
        break;
      case 'kicked':
        this.bye = 'kicked';
        break;
      case 'bye':
        this.bye = m.reason || 'closed';
        break;
      case 'error':
        this.lastError = m.reason;
        if (m.need) this.lastNeed = m.need;
        if (!this.pendingJoin) this.on.status?.(reasonText(m.reason));
        break;
      default:
        break;
    }
  }

  // The room's commands.
  setSettings(name, game, botQuota) { this.send({ type: 'settings', name, game, botQuota }); }
  /** The host: the room's game (docs/ROUND2.md shape) and bot quota (0-3); either may be undefined. */
  setGame(game, botQuota) { this.send({ type: 'settings', game, botQuota }); }
  setBotQuota(n) { this.send({ type: 'settings', botQuota: n }); }
  /** Lobby and in-game chat alike. */
  chat(text) { this.send({ type: 'chat', text: String(text || '').slice(0, 120) }); }
  /** After a download: what this page has now. */
  setHave(have) { if (this.who) this.who.have = have; this.send({ type: 'have', iwads: have?.iwads || [], wads: have?.wads || [] }); }
  /** Local (splitscreen) players this member brings, 1-4 (in the lobby). */
  setPlayers(n) { if (this.who) this.who.players = n; this.send({ type: 'players', players: n }); }
  /** During a game: into it (from the lobby), or out of it (the room stays). */
  /** Team games: one of this page's players picks a team (in the lobby). */
  setTeam(local, team) { this.send({ type: 'team', local, team }); }
  joinGame() { this.send({ type: 'joingame' }); }
  leaveGame() { this.send({ type: 'leavegame' }); }
  setAccess(access, password) { this.send({ type: 'access', access, password }); }
  ready(on) { this.send({ type: 'ready', ready: !!on }); }
  kick(member) { this.send({ type: 'kick', member }); }
  start() { this.send({ type: 'start' }); }
  ended() { this.send({ type: 'ended' }); }

  // ---- WADs from the host ---------------------------------------------------------------------
  /** A WAD of the room's game that the host added from its files; resolves with its bytes. */
  requestWad(sha1) {
    sha1 = String(sha1).toLowerCase();
    if (this.wadsIn.has(sha1)) return this.wadsIn.get(sha1).promise;
    let resolve, reject;
    const promise = new Promise((a, b) => { resolve = a; reject = b; });
    const w = { promise, buf: null, got: 0, total: 0, timer: 0 };
    const done = () => { clearTimeout(w.timer); this.wadsIn.delete(sha1); };
    w.fail = (why) => { done(); reject(new Error(why || 'wad failed')); };
    w.ok = (bytes) => { done(); resolve(bytes); };
    w.idle = () => { clearTimeout(w.timer); w.timer = setTimeout(() => w.fail('wad failed'), WAD_IDLE_MS); };
    this.wadsIn.set(sha1, w);
    w.idle();
    this.send({ type: 'wadreq', sha1 });
    return promise;
  }

  async wadFrame(f) {
    if (f.length < 29 || f[0] !== 1) return;
    const sha1 = hex(f.subarray(1, 21));
    const w = this.wadsIn.get(sha1);
    if (!w) return;
    const dv = new DataView(f.buffer, f.byteOffset, f.byteLength);
    const off = dv.getUint32(21, true), total = dv.getUint32(25, true);
    const data = f.subarray(29);
    if (!total || total > WAD_MAX || off + data.length > total) return w.fail('wad failed');
    if (!w.buf) { w.buf = new Uint8Array(total); w.total = total; }
    if (total !== w.total) return w.fail('wad failed');
    w.buf.set(data, off);
    w.got += data.length;
    w.idle();
    if (w.got < w.total) return;
    const bytes = w.buf;
    w.buf = null;
    if ((await sha1Hex(bytes)) === sha1) w.ok(bytes);
    else w.fail('wad failed');
  }

  /** The host: where requested WADs come from (sha1 -> Promise<Uint8Array|null>). */
  serveWads(getBytes) { this.wadSource = getBytes; }

  async serveWad(m) {
    // only the host serves, and only a WAD of its own game that it added from its files, or a
    // curated one free to pass on (SIGIL) for a player whose download failed (the source decides
    // the rest: library.shareable never hands out an IWAD)
    const w = this.isHost && this.room?.game?.wads?.find((x) => x.sha1 === m.sha1);
    const ref = w && (w.source === 'upload' || await sharedCurated(w)) ? w : null;
    let bytes = null;
    try { bytes = ref && this.wadSource ? await this.wadSource(m.sha1) : null; } catch (e) { bytes = null; }
    if (!bytes || bytes.length > WAD_MAX || (await sha1Hex(bytes)) !== m.sha1) {
      this.send({ type: 'wadfail', sha1: m.sha1, member: m.member });
      return;
    }
    const head = unhex(m.sha1);
    for (let off = 0; off < bytes.length; off += WAD_CHUNK) {
      // (the socket's own buffer paces it; game packets go in between)
      while (this.ws && this.ws.bufferedAmount > 1 << 20) await new Promise((r) => setTimeout(r, 20));
      if (!this.ws || this.ws.readyState !== 1) return;
      const n = Math.min(WAD_CHUNK, bytes.length - off);
      const frame = new Uint8Array(2 + 29 + n);
      const dv = new DataView(frame.buffer);
      frame[0] = WAD_FRAME;
      frame[1] = m.peer;
      frame[2] = 1;
      frame.set(head, 3);
      dv.setUint32(23, off, true);
      dv.setUint32(27, bytes.length, true);
      frame.set(bytes.subarray(off, off + n), 31);
      this.ws.send(frame);
      if ((off / WAD_CHUNK) % 300 === 299) await new Promise((r) => setTimeout(r, 1000));   // (the room's 400 frames/s)
    }
  }
}
