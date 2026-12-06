// Chocolate Doom servers through ShareDoom's UDP relay (relay/chocolate-relay.mjs).
//
// Browsers cannot send UDP, so a WebSocket to the relay carries Chocolate Doom's own packets
// (net_defs.h) to and from servers. Frames, both ways: [n: u8][n bytes "host:port"][payload];
// n = 0 is a JSON control message from the relay ({error, addr}). The server list comes from the
// relay's GET /servers (it polls master.chocolate-doom.org); ping is measured here, through our
// own relay socket, with Chocolate's NET_PACKET_TYPE_QUERY.
//
//   ?relay=ws://host:port    another relay (tests); ?chocopin=host:port  another pinned server

import { devPage } from './net.js';

const PARAMS = new URLSearchParams(location.search);

export const RELAY_DEFAULT = 'wss://chocorelay.viosarcade.xyz';   // (the relay behind Cloudflare Tunnel; ?relay= for a local one)
/** The relay: ?relay= only on a development page (see devPage). */
export const relayUrl = (params = PARAMS, host = location.hostname) => (devPage(host) && params.get('relay')) || RELAY_DEFAULT;
export const RELAY_URL = relayUrl();
/** The relay's HTTP root for /servers (ws -> http, wss -> https). */
export const RELAY_HTTP = RELAY_URL.replace(/^ws/i, 'http').replace(/\/(ws)?$/, '');

/** The user's own server: listed first. Matched by address or by name. ?chocopin= on a development page. */
export function pinFor(params = PARAMS, host = location.hostname) {
  const pin = devPage(host) && params.get('chocopin');
  return { addr: pin || 'play.viosarcade.xyz:2342', name: pin ? '' : "Vio's Arcade ChocDoom" };
}
export const PIN = pinFor();

// Chocolate's enums (d_mode.h, net_defs.h)
export const MISSION = { 0: 'Doom', 1: 'Doom II', 2: 'TNT', 3: 'Plutonia', 4: 'Chex Quest', 5: 'Hacx', 6: 'Heretic', 7: 'Hexen', 8: 'Strife' };
export const MODE = { SHAREWARE: 0, REGISTERED: 1, COMMERCIAL: 2, RETAIL: 3, INDETERMINED: 4 };
export const STATE = { WAITING: 0, STARTING: 1, IN_GAME: 2 };
export const PACKET = { QUERY: 13, QUERY_RESPONSE: 14, DISCONNECT: 8, REJECTED: 2 };

const enc = new TextEncoder();
const dec = new TextDecoder('latin1');

export const validAddr = (s) => /^[a-z0-9.-]{1,120}:\d{1,5}$/i.test(String(s || '').trim()) && Number(String(s).split(':').pop()) <= 65535;

/** NET_PACKET_TYPE_QUERY_RESPONSE -> {version, state, players, max, gamemode, gamemission, name, protocols} */
export function parseQueryResponse(b) {
  if (b.length < 2 || ((b[0] << 8) | b[1]) !== PACKET.QUERY_RESPONSE) return null;
  let p = 2;
  const str = () => {
    const e = b.indexOf(0, p);
    if (e < 0) return null;
    const s = dec.decode(b.subarray(p, e));
    p = e + 1;
    return s.replace(/[^\x20-\x7e]/g, '');
  };
  const version = str();
  if (version === null || p + 5 > b.length) return null;
  const [state, players, max, gamemode, gamemission] = b.subarray(p, p + 5);
  p += 5;
  const name = str();
  if (name === null) return null;
  const protocols = [];
  if (p < b.length) {
    const n = b[p++];
    for (let i = 0; i < n; i++) { const s = str(); if (s === null) break; protocols.push(s); }
  }
  return { version, state, players, max, gamemode, gamemission, name, protocols };
}

/** The relay's server list (GET /servers). */
export async function fetchServers(signal) {
  const r = await fetch(RELAY_HTTP + '/servers', { signal, cache: 'no-store' });
  if (!r.ok) throw new Error('relay ' + r.status);
  return r.json();
}

/** One WebSocket to the relay = one UDP socket there = one client as the servers see it. */
export class Relay {
  constructor(url = RELAY_URL) {
    this.url = url;
    this.ws = null;
    this.handlers = new Map();      // addr -> fn(bytes)
    this.controls = new Map();      // addr -> fn(control message about it)
    this.onControl = null;
    this.onClose = null;
  }

  open() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      let ws;
      try { ws = new WebSocket(this.url); } catch (e) { reject(e); return; }
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      const timer = setTimeout(() => { reject(new Error('timeout')); try { ws.close(); } catch (e) { /* */ } }, 8000);
      ws.onopen = () => { clearTimeout(timer); resolve(this); };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('relay')); };
      ws.onclose = () => { this.closed = true; this.onClose?.(); };
      ws.onmessage = (e) => this.message(new Uint8Array(e.data));
    });
    this.ready.catch(() => { this.ready = null; });
    return this.ready;
  }

  message(b) {
    if (!b.length) return;
    const n = b[0];
    if (n === 0) {
      let m = null;
      try { m = JSON.parse(dec.decode(b.subarray(1))); } catch (e) { return; }
      this.controls.get(m?.addr)?.(m);
      this.onControl?.(m);
      return;
    }
    const addr = dec.decode(b.subarray(1, 1 + n));
    this.handlers.get(addr)?.(b.subarray(1 + n));
  }

  /** Listen to packets from one address (null: stop). */
  on(addr, fn) { if (fn) this.handlers.set(addr, fn); else this.handlers.delete(addr); }

  send(addr, bytes) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    const a = enc.encode(addr);
    const out = new Uint8Array(1 + a.length + bytes.length);
    out[0] = a.length;
    out.set(a, 1);
    out.set(bytes, 1 + a.length);
    this.ws.send(out);
    return true;
  }

  close() {
    this.handlers.clear();
    this.controls.clear();
    try { this.ws?.close(); } catch (e) { /* closed */ }
    this.ws = null;
    this.ready = null;
  }
}

/**
 * Query one server through a relay: resolves {info, ping} or rejects (timeout, refused by the
 * relay). Several queries to one address share the answer.
 */
export function queryServer(relay, addr, timeout = 2500) {
  relay.inflight ??= new Map();
  if (relay.inflight.has(addr)) return relay.inflight.get(addr);
  const q = queryOnce(relay, addr, timeout);
  relay.inflight.set(addr, q);
  const forget = () => { if (relay.inflight.get(addr) === q) relay.inflight.delete(addr); };
  q.then(forget, forget);
  return q;
}

function queryOnce(relay, addr, timeout) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const done = (fn, v) => {
      clearTimeout(timer);
      relay.on(addr, null);
      relay.controls.delete(addr);
      fn(v);
    };
    relay.controls.set(addr, (m) => done(reject, new Error(m.error || 'relay')));
    relay.on(addr, (b) => {
      const info = parseQueryResponse(b);
      if (info) done(resolve, { info, ping: Math.round(performance.now() - t0) });
    });
    const timer = setTimeout(() => done(reject, new Error('timeout')), timeout);
    if (!relay.send(addr, new Uint8Array([0, PACKET.QUERY]))) done(reject, new Error('relay'));
  });
}

/** What a game is to a Chocolate server: [gamemode, gamemission] of an IWAD kind. */
export function iwadMode(kind, maps = null) {
  switch (kind) {
    case 'doom1': return [MODE.SHAREWARE, 0];
    case 'freedoom1': return [MODE.RETAIL, 0];
    case 'doom': return [maps && !maps.includes('E4M1') ? MODE.REGISTERED : MODE.RETAIL, 0];
    case 'chex': return [MODE.SHAREWARE, 4];
    case 'tnt': return [MODE.COMMERCIAL, 2];
    case 'plutonia': return [MODE.COMMERCIAL, 3];
    default: return [MODE.COMMERCIAL, 1];       // doom2, freedoom2, freedm
  }
}

/**
 * Chocolate's W_Checksum (w_checksum.c) of a WAD stack, IWAD first then PWADs, as hex: SHA-1 over
 * every directory entry's name (with its NUL), file number, position and size (big-endian).
 * The server hands the controller's to every client in WAITING_DATA; equal means same files.
 */
export async function wadChecksum(wads) {
  const parts = [];
  wads.forEach((b, file) => {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const n = dv.getInt32(4, true), ofs = dv.getInt32(8, true);
    for (let k = 0; k < n; k++) {
      const e = ofs + 16 * k;
      let len = 0;
      while (len < 8 && b[e + 8 + len]) len++;
      const rec = new Uint8Array(len + 1 + 12);
      rec.set(b.subarray(e + 8, e + 8 + len), 0);
      const r = new DataView(rec.buffer);
      r.setUint32(len + 1, file);
      r.setUint32(len + 5, dv.getUint32(e, true));
      r.setUint32(len + 9, dv.getUint32(e + 4, true));
      parts.push(rec);
    }
  });
  const all = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  const h = new Uint8Array(await crypto.subtle.digest('SHA-1', all));
  return Array.from(h, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** "3h", "2d", "5m" */
export function since(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// ---- extra flags -------------------------------------------------------------------------------
// The game options a Chocolate controller sends in net_gamesettings_t (d_net.c SaveGameSettings,
// d_loop.c D_InitNetGameSettings), as the command-line flags that set them.
const FLAG0 = ['-nomonsters', '-fast', '-respawn', '-avg', '-oldsync', '-deathmatch', '-altdeath', '-shorttics'];
const FLAG1 = ['-timer', '-dup', '-extratics', '-skill'];

/** Parse "Extra flags" text: { args, unknown } (only the supported flags pass). */
export function parseFlags(text) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  const args = [], unknown = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i].toLowerCase();
    if (FLAG0.includes(w)) args.push(w);
    else if (FLAG1.includes(w) && /^\d{1,3}$/.test(words[i + 1] || '')) args.push(w, words[++i]);
    else if (w === '-warp' && /^\d{1,2}$/.test(words[i + 1] || '')) {
      args.push(w, words[++i]);
      if (/^\d$/.test(words[i + 1] || '')) args.push(words[++i]);
    } else unknown.push(words[i]);
  }
  return { args, unknown };
}
