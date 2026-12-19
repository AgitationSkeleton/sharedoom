// A room: the lobby where up to four players gather and the games they then play, one Durable
// Object for each (named by the room's code). Everyone in it is connected by a WebSocket.
//
// The game runs on the host's browser: its engine is the game's clock and sends every tic to the
// others (engine/src/doom/sd_online.c); the room only relays the game's packets as binary
// WebSocket messages. A member's node number in the room is its `peer`: the host is 0, the others
// 1..250. Binary messages are one byte of peer, then the packet:
//   from the host:    [to peer][packet]   -> that member gets [0][packet]
//                     [255][packet]       -> every member in the game gets [0][packet]
//   from the others:  [0][packet]         -> the host gets [their peer][packet]
// (a member may only talk to the host; packets go only to and from members in the game).
// WAD transfer frames, in any phase: the host sends [253][to peer][payload]; the member gets
// [253][0][payload] (src/online/net.js frames it: kind, sha1, offset, total, bytes).
//
// The room stays open while anyone is in it: a game ending or a member leaving never closes it.
// When the host leaves, the member who came next becomes the host (peer 0 from then on), and a
// game under way goes on with that member's engine as its clock (handOff). A member whose
// connection drops has GRACE_MS to come back with the same token and keeps their place (and their
// slots in a game); a host in a game only HOST_GRACE_MS, since the game waits for them, and a host
// in a game not heard from for HOST_SILENT_MS (its engine sends 35 tics a second) is gone.
//
// Slots: four, Doom's players 0..3. Members bring 1..4 local (splitscreen) players each, at most
// four in all; their slots are consecutive when a game starts. Bots fill free slots up to
// `botQuota`. During a game slots never move: a member who drops in takes free slots (empty ones
// first, then bots'), a member who leaves frees theirs, and bots are added or removed to meet the
// quota. The host's engine applies the changes at a tic boundary on every node.
//
// JSON messages from the page:
//   hello {name, token, password, players, have: {iwads, wads}}   first, always
//   ping {t}  rtt {rtt}  chat {text}  ready {ready}  leave {}  have {iwads, wads}  players {players}
//   joingame {}  leavegame {}         a member in the room during a game: in, or out of it
//   team {local, team}                a member's (local player's) team for team games, in the lobby
//   wadreq {sha1}                     ask the host for an upload-source WAD of the game (or a curated
//                                     one marked free to share, e.g. SIGIL, if its source failed)
//   settings {name, game, botQuota, readyUp}  access {access, password}  kick {member}  start {}  ended {}
//   wadfail {sha1, member}            (the host)
// From the room:
//   welcome {you, peer, room}  room {room}  notice {text}  pong {t}
//   chat {from, name, text, slot}  joined {member, name}  left {member, name}
//   start {game, players: [{id, name, peer}], slots, dropin}   (dropin: only to a member joining
//                                     a game under way)
//   host {member, name, from}         the host left and this member is the host now
//   wadreq {sha1, member, peer} (to the host)  wadfail {sha1} (to the asker)
//   error {reason, need?}  kicked {}  bye {reason}
// Close codes: 4001 password, 4002 full, 4003 kicked, 4004 silent, 4006 missing commercial IWAD (or retail WADs: need.ml)
// (after error {reason: 'iwad', need: {iwad, title, sha1}}), 4007 too many wrong passwords (after
// error {reason: 'rate'}), 4008 too many sockets waiting for their hello, or no hello in time.
// Kicks ban the token and the address (not the host's own). docs/SECURITY-REVIEW.md: the limits.

import { DurableObject } from 'cloudflare:workers';
import { json, allowedOrigin, sha256Hex, cleanName, clientIp, ipKey, visible } from './http.js';
import { discord, plain, lasted, gameText } from './discord.js';
import catalog from '../../src/wads/catalog.json';

const CODE_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;
const SHA1_RE = /^[0-9a-f]{40}$/;
const MAX_PLAYERS = 4;
const MAX_BOTS = 3;
const GRACE_MS = 10000;         // how long a dropped connection's place is kept
const HOST_GRACE_MS = 3000;     // ... a host's, during a game (everyone waits for it)
const HOST_SILENT_MS = 6000;    // a host in a game not heard from for this long is gone
const EMPTY_MS = 60000;         // how long a room with nobody in it lasts
const HEARTBEAT_MS = 15000;     // how often a listed room tells the master server it is there
const SILENT_MS = 60000;        // a member not heard from for this long is gone (pages ping every 2 s)
const SWEEP_MS = 2000;
const SETTINGS_LOG_MS = 8000;   // settings changes are logged once they settle
const MAX_PACKET = 16448;       // (a drop-in snapshot goes in 16 KB chunks)
const MAX_WADFRAME = 65600;
const MAX_WAD = 64 * 1024 * 1024;
// curated WADs the host may also send (catalog.json 'share': SIGIL and SIGIL II, free to pass on)
const SHAREABLE = new Set(catalog.entries.filter((e) => e.share && e.kind === 'pwad').map((e) => e.sha1));
const PEER_ALL = 255;
const PEER_WAD = 253;
const MAX_PEER = 250;
const CHAT_MAX = 120;
// Rate limits, per connection and second: JSON messages, game packets (the host sends 35 tics a
// second, plus snapshot chunks), WAD frames.
const JSON_PER_S = 20;
// Sockets that have not said hello yet: at most MAX_WAITING at once, each for HELLO_MS.
const MAX_WAITING = 16;
const HELLO_MS = 10000;
// Wrong passwords: at most this many per address, and for the whole room, in PASS_WINDOW_MS.
const PASS_FAILS_IP = 5;
const PASS_FAILS_ROOM = 30;
const PASS_WINDOW_MS = 60000;
const MAX_BANNED = 64;
const PACKETS_PER_S = { host: 600, member: 200 };
const WADFRAMES_PER_S = 400;
const ACCESS = ['public', 'password', 'invite'];
const ACCESS_NAMES = { public: 'public', password: 'with a password', invite: 'invite only' };
const IWAD_TITLES = {
  doom1: 'Doom Shareware', doom: 'The Ultimate Doom', doom2: 'Doom II', plutonia: 'Final Doom: The Plutonia Experiment',
  tnt: 'Final Doom: TNT Evilution', chex: 'Chex Quest', freedoom1: 'Freedoom: Phase 1', freedoom2: 'Freedoom: Phase 2', freedm: 'FreeDM',
};
const RULE_KEYS = ['fraglimit', 'timelimit', 'weaponstay', 'itemrespawn', 'itemrespawntime', 'powerupsrespawn', 'friendlyfire',
  'dmexit', 'suicidefrags', 'spawnfarthest', 'spawnprotect', 'keepkeys', 'bots', 'botskill', 'maploop',
  'capturelimit', 'mutators'];
const GAME_MODES = ['coop', 'dm', 'altdeath', 'tdm', 'ctf'];

export function newCode() {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return [...b].map((x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
}

function randomId(n = 8) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return [...b].map((x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
}

const str = (v, n = 24) => (typeof v === 'string' ? v.replace(/[^\w .:'!,&()+/-]/g, '').slice(0, n) : undefined);
const int = (v, lo, hi) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Math.round(Number(v)))) : undefined);
const sha1 = (v) => (typeof v === 'string' && SHA1_RE.test(v.toLowerCase()) ? v.toLowerCase() : null);

// A WAD's file name: the pages write it into the engine's file system as it is, so never a path
// (letters, digits, "_", "." and "-" only, no leading dot).
const fileName = (v) => (typeof v === 'string' ? v.replace(/[^A-Za-z0-9_.-]/g, '').replace(/^\.+/, '').slice(0, 64) : '') || null;
// An idgames file's path: the same pattern as the WAD proxy's (wads.js IDGAMES_PATH), never "..".
const IDGAMES_PATH = /^(levels\/(doom|doom2)\/[A-Za-z0-9_\-/]+|themes\/chex\/chexdeh)$/;
const idgamesPath = (v) => (typeof v === 'string' && v.length <= 160 && IDGAMES_PATH.test(v) && !v.includes('//') ? v : null);

function cleanWad(w) {
  if (!w || typeof w !== 'object' || !sha1(w.sha1)) return null;
  return {
    sha1: sha1(w.sha1), name: fileName(w.name) || 'PWAD.WAD', size: int(w.size, 0, 2 ** 31) || 0,
    title: str(w.title, 64) || '', author: str(w.author, 64) || '',
    source: w.source === 'upload' ? 'upload' : 'catalog', catalogId: str(w.catalogId, 64) || null,
    // retail (the Master Levels' stand-in ref): never sent, every member must have it, like a commercial IWAD
    ...(w.retail && w.source !== 'upload' ? { retail: true } : {}),
    // a PWAD every page ships (an episode's own, e.g. LIMEWAR), and an idgames file's path
    ...(fileName(w.bundled) ? { bundled: fileName(w.bundled), episode: !!w.episode } : {}),
    ...(idgamesPath(w.idgames) ? { idgames: idgamesPath(w.idgames) }
      : w.idgames && typeof w.idgames === 'object' && idgamesPath(w.idgames.path) ? { idgames: { path: idgamesPath(w.idgames.path) } } : {}),
  };
}

function cleanRules(r) {
  if (!r || typeof r !== 'object') return undefined;
  const out = {};
  for (const k of RULE_KEYS) {
    const v = int(r[k], 0, 9999);
    if (v !== undefined) out[k] = v;
  }
  if (Array.isArray(r.mapset)) out.mapset = r.mapset.slice(0, 40).map((m) => int(m, 0, 99)).filter((m) => m);
  if (['coop', 'deathmatch', 'altdeath', 'tdm', 'ctf'].includes(r.mode)) out.mode = r.mode;
  return out;
}

// The game a host chose, as the page describes it (docs/ROUND2.md): only known fields, small values.
export function cleanGame(g) {
  if (!g || typeof g !== 'object') return null;
  const out = {
    iwad: str(g.iwad), iwadSha1: sha1(g.iwadSha1), commercial: !!g.commercial,
    episode: typeof g.episode === 'string' ? str(g.episode, 32) : int(g.episode, 0, 9),
    map: int(g.map, 1, 99), mapName: str(g.mapName, 48), mode: GAME_MODES.includes(g.mode) ? g.mode : 'coop',
    skill: int(g.skill, 0, 4), rules: cleanRules(g.rules),
    wads: Array.isArray(g.wads) ? g.wads.slice(0, 16).map(cleanWad).filter(Boolean) : [],
    overlay: !!g.overlay, music: str(g.music, 12),
    xbox: g.xbox !== false,     // the Xbox levels (E1M10, MAP33): the host's choice, every node the same
    // (the first round's shape, still sent by older pages)
    pwad: str(g.pwad) || null, fraglimit: int(g.fraglimit, 0, 999), timelimit: int(g.timelimit, 0, 999),
    monsters: g.monsters !== false,
  };
  if (!out.iwad || !Object.hasOwn(IWAD_TITLES, out.iwad)) return null;   // (only the IWADs the pages know)
  if (out.commercial && !out.iwadSha1) out.commercial = false;      // (nothing to check against)
  if (!out.commercial) out.iwadSha1 = null;
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

const customWads = (g) => !!(g && (g.wads || []).some((w) => w.source !== 'catalog'));

function cleanHave(h) {
  const list = (a) => (Array.isArray(a) ? a.slice(0, 200).map(sha1).filter(Boolean) : []);
  return { iwads: list(h && h.iwads), wads: list(h && h.wads) };
}

// ---- the Worker's side: making a room, finding one, connecting to one -------------------------
export async function handleRooms(request, env, url) {
  const parts = url.pathname.split('/').filter(Boolean);            // rooms, CODE, ws
  if (parts.length === 1 && request.method === 'POST') {
    const origin = request.headers.get('Origin');
    if (origin && !allowedOrigin(env, origin)) return json(env, request, { error: 'origin' }, 403);
    let body = {};
    try {
      body = await request.json();
    } catch (e) {
      // (no settings: a public room)
    }
    const lobby = env.LOBBY.get(env.LOBBY.idFromName('global'));
    if (!(await lobby.allowMake(ipKey(clientIp(request))))) return json(env, request, { error: 'too many rooms' }, 429);
    for (let i = 0; i < 6; i++) {
      const code = newCode();
      const stub = env.ROOM.get(env.ROOM.idFromName(code));
      const r = await stub.init(code, { access: body.access, password: body.password, name: body.name, game: body.game, botQuota: body.botQuota, readyUp: body.readyUp });
      if (r.ok) return json(env, request, { code });
    }
    return json(env, request, { error: 'busy' }, 503);
  }
  const code = String(parts[1] || '').toUpperCase();
  if (!CODE_RE.test(code)) return json(env, request, { error: 'no such room' }, 404);
  const stub = env.ROOM.get(env.ROOM.idFromName(code));
  if (parts[2] === 'ws') {
    if (request.headers.get('Upgrade') !== 'websocket') return json(env, request, { error: 'expected a WebSocket' }, 426);
    const origin = request.headers.get('Origin');
    if (origin && !allowedOrigin(env, origin)) return json(env, request, { error: 'origin' }, 403);
    return stub.fetch(request);
  }
  if (parts.length === 2 && request.method === 'GET') return json(env, request, await stub.info());
  return json(env, request, { error: 'not found' }, 404);
}

// ---- the room ---------------------------------------------------------------------------------
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;
    this.members = new Map();       // id -> member (see hello)
    this.timers = { grace: {} };
    this.waiting = new Set();       // connections that have not said hello yet
    this.passFails = new Map();     // address -> [times of wrong passwords] ('' : the whole room)
  }

  // ---- made by the Worker -----------------------------------------------------------------------
  async init(code, opts) {
    if (this.room) return { ok: false };
    const access = ACCESS.includes(opts.access) ? opts.access : 'public';
    this.room = {
      code,
      name: cleanName(opts.name, 32) || 'A game',
      access,
      passHash: access === 'password' && opts.password ? await sha256Hex(code + '|' + String(opts.password)) : null,
      created: Date.now(),
      host: null,
      inGame: false,
      game: cleanGame(opts.game),
      botQuota: int(opts.botQuota, 0, MAX_BOTS) || 0,
      // the start: everyone else says they are ready first (true), or whenever the host likes
      readyUp: opts.readyUp !== false,
      slots: [0, 1, 2, 3].map(() => ({ kind: 'empty', member: null, local: 0, name: '' })),
      banned: [],
      nextPeer: 1,
      games: 0,
      version: 0,
      country: null,
    };
    this.expireSoon();
    return { ok: true };
  }

  async info() {
    if (!this.room) return { code: null, exists: false };
    const r = this.room;
    return {
      code: r.code, exists: true, phase: r.inGame ? 'playing' : 'lobby', inGame: r.inGame, access: r.access, name: r.name, game: r.game,
      players: this.humans(), humans: this.humans(), bots: this.bots(), slots: MAX_PLAYERS, maxPlayers: MAX_PLAYERS, customWads: customWads(r.game),
      commercial: !!(r.game && r.game.commercial),
    };
  }

  players() {
    return [...this.members.values()].sort((a, b) => a.peer - b.peer);
  }

  humans() {
    let n = 0;
    for (const m of this.members.values()) n += m.players;
    return n;
  }

  // (bots never count toward the room's limit: a player who comes takes a bot's slot, and the bot
  // comes back when a slot frees up; the lists show people, with the bots beside them)
  bots() {
    return this.room.slots.filter((s) => s.kind === 'bot').length;
  }

  // ---- slots ------------------------------------------------------------------------------------
  slotOf(mem) {
    const i = this.room.slots.findIndex((s) => s.kind === 'human' && s.member === mem.id);
    return i >= 0 ? i : null;
  }

  humanSlot(mem, local) {
    const team = mem.teams?.[local];
    return { kind: 'human', member: mem.id, local, name: local ? `${mem.name} ${local + 1}` : mem.name,
      ...(Number.isInteger(team) ? { team } : {}) };
  }

  botSlot(i) {
    return { kind: 'bot', member: null, local: 0, name: 'Bot ' + (i + 1) };
  }

  // In the lobby: humans first, in the order they came (the host first), then bots.
  layoutLobby() {
    const r = this.room;
    const slots = [];
    const order = [...this.members.values()].sort((a, b) => (a.id === r.host ? -1 : b.id === r.host ? 1 : a.joined - b.joined));
    for (const m of order) for (let l = 0; l < m.players && slots.length < MAX_PLAYERS; l++) slots.push(this.humanSlot(m, l));
    for (let b = 0; b < r.botQuota && slots.length < MAX_PLAYERS; b++) slots.push(this.botSlot(slots.length));
    while (slots.length < MAX_PLAYERS) slots.push({ kind: 'empty', member: null, local: 0, name: '' });
    r.slots = slots;
  }

  // In a game: bots come and go to meet the quota; nobody else moves.
  fixBots() {
    const r = this.room;
    const free = r.slots.map((s, i) => (s.kind === 'human' ? -1 : i)).filter((i) => i >= 0);
    const want = Math.min(r.botQuota, free.length);
    let bots = free.filter((i) => r.slots[i].kind === 'bot');
    while (bots.length > want) r.slots[bots.pop()] = { kind: 'empty', member: null, local: 0, name: '' };
    for (const i of free) {
      if (bots.length >= want) break;
      if (r.slots[i].kind === 'empty') {
        r.slots[i] = this.botSlot(i);
        bots.push(i);
      }
    }
  }

  layout() {
    if (this.room.inGame) this.fixBots();
    else this.layoutLobby();
  }

  // A member into the game under way: free slots, empty ones first, then bots'.
  takeSlots(mem) {
    const r = this.room;
    const free = [...r.slots.keys()].filter((i) => r.slots[i].kind === 'empty')
      .concat([...r.slots.keys()].filter((i) => r.slots[i].kind === 'bot'));
    if (free.length < mem.players) return false;
    free.slice(0, mem.players).sort((a, b) => a - b).forEach((i, l) => { r.slots[i] = this.humanSlot(mem, l); });
    this.fixBots();
    return true;
  }

  freeSlots(mem) {
    const r = this.room;
    r.slots.forEach((s, i) => { if (s.kind === 'human' && s.member === mem.id) r.slots[i] = { kind: 'empty', member: null, local: 0, name: '' }; });
  }

  missing(mem) {
    const g = this.room.game;
    if (!g) return { iwad: false, wads: [] };
    return {
      iwad: !!(g.commercial && g.iwadSha1 && !mem.have.iwads.includes(g.iwadSha1)),
      wads: (g.wads || []).map((w) => w.sha1).filter((s) => !mem.have.wads.includes(s)),
    };
  }

  canPlay(mem) {
    const miss = this.missing(mem);
    return !miss.iwad && !miss.wads.length;
  }

  // ---- connections ------------------------------------------------------------------------------
  async fetch(request) {
    if (!this.room) return new Response('no such room', { status: 404 });
    const pair = new WebSocketPair();
    const [client, ws] = Object.values(pair);
    ws.accept();
    const country = request.cf && typeof request.cf.country === 'string' ? request.cf.country.slice(0, 2).toUpperCase() : null;
    // (rate: per second; a member's own once it has said hello, so a new connection starts no
    // budget afresh)
    const conn = { ws, member: null, rate: { second: 0, json: 0, packet: 0, wad: 0 }, country, ip: ipKey(clientIp(request)) };
    // Nobody holds sockets open without joining: a few may wait for their hello, briefly.
    if (this.waiting.size >= MAX_WAITING) {
      ws.close(4008, 'busy');
      return new Response(null, { status: 101, webSocket: client });
    }
    this.waiting.add(conn);
    setTimeout(() => {
      if (!this.waiting.delete(conn)) return;
      try { ws.close(4008, 'hello'); } catch (e) { /* gone */ }
    }, HELLO_MS);
    ws.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string') {
        // (a Blob in some runtimes: read in order, one after another)
        if (ev.data instanceof ArrayBuffer && !conn.reading) return this.packet(conn, ev.data);
        const data = ev.data;
        conn.reading = (conn.reading || Promise.resolve())
          .then(() => (data instanceof ArrayBuffer ? data : data.arrayBuffer()))
          .then((buf) => this.packet(conn, buf), () => {});
        return;
      }
      if (!this.allow(conn, 'json')) return;
      let m;
      try {
        m = JSON.parse(ev.data);
      } catch (e) {
        return;
      }
      try {
        this.onMessage(conn, m);
      } catch (e) {
        console.error(e);
        this.send(ws, { type: 'error', reason: 'server' });
      }
    });
    const closed = () => { this.waiting.delete(conn); this.onClose(conn); };
    ws.addEventListener('close', closed);
    ws.addEventListener('error', closed);
    return new Response(null, { status: 101, webSocket: client });
  }

  // Per-second budgets; what goes over is dropped.
  allow(conn, kind) {
    const s = Math.floor(Date.now() / 1000);
    const r = conn.rate;
    if (s !== r.second) {
      r.second = s;
      r.json = 0;
      r.packet = 0;
      r.wad = 0;
    }
    if (kind === 'json') return ++r.json <= JSON_PER_S;
    if (kind === 'wad') return ++r.wad <= WADFRAMES_PER_S;
    const host = conn.member && conn.member.id === this.room.host;
    return ++r.packet <= PACKETS_PER_S[host ? 'host' : 'member'];
  }

  send(ws, m) {
    try {
      ws.send(JSON.stringify(m));
    } catch (e) {
      // (gone: its close will come)
    }
  }

  broadcast(m) {
    const s = JSON.stringify(m);
    for (const mem of this.members.values()) {
      if (mem.connected && mem.ws) {
        try {
          mem.ws.send(s);
        } catch (e) {
          // (as above)
        }
      }
    }
  }

  // The room as the pages see it (no tokens, no password).
  view() {
    const r = this.room;
    return {
      code: r.code, name: r.name, access: r.access, host: r.host, inGame: r.inGame, phase: r.inGame ? 'playing' : 'lobby',
      game: r.game, botQuota: r.botQuota, readyUp: r.readyUp !== false, slots: r.slots, maxPlayers: MAX_PLAYERS, customWads: customWads(r.game),
      members: this.players().map((m) => ({
        id: m.id, name: m.name, peer: m.peer, players: m.players, ready: m.ready, connected: m.connected, rtt: m.rtt || 0,
        host: m.id === r.host, playing: !!m.playing, missing: this.missing(m),
      })),
      version: r.version,
    };
  }

  changed() {
    this.room.version++;
    this.broadcast({ type: 'room', room: this.view() });
    this.tellLobby();
  }

  notice(text) {
    this.broadcast({ type: 'notice', text });
  }

  onMessage(conn, m) {
    if (conn.member) conn.member.heard = Date.now();
    if (!m || typeof m.type !== 'string') return;
    if (m.type === 'ping') return this.send(conn.ws, { type: 'pong', t: Number.isFinite(m.t) ? m.t : 0 });
    if (!conn.member) {
      if (m.type === 'hello') return this.hello(conn, m);
      return this.send(conn.ws, { type: 'error', reason: 'hello first' });
    }
    const mem = conn.member;
    const r = this.room;
    const host = mem.id === r.host;
    switch (m.type) {
      case 'rtt':
        mem.rtt = Math.max(0, Math.min(5000, Math.round(Number(m.rtt) || 0)));
        break;
      case 'chat': {
        // (the member's own budget: it carries over a reconnection)
        const now = Date.now();
        mem.chat = (mem.chat || []).filter((t) => now - t < 5000);
        if (mem.chat.length >= 5) return;
        mem.chat.push(now);
        const text = visible(String(m.text || '')).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, CHAT_MAX);
        if (text) this.broadcast({ type: 'chat', from: mem.id, name: mem.name, text, slot: this.slotOf(mem) });
        break;
      }
      case 'ready':
        if (r.inGame) return;
        mem.ready = !!m.ready;
        this.changed();
        break;
      case 'have':
        mem.have = cleanHave(m);
        if (r.inGame && mem.wantPlay && !mem.playing && this.canPlay(mem)) this.dropIn(mem);
        this.changed();
        break;
      case 'players': {
        if (r.inGame && mem.playing) return;
        const n = int(m.players, 1, MAX_PLAYERS) || 1;
        if (this.humans() - mem.players + n > MAX_PLAYERS) return this.send(conn.ws, { type: 'error', reason: 'full' });
        mem.players = n;
        this.layout();
        this.changed();
        break;
      }
      case 'joingame':
        if (!r.inGame || mem.playing || host) return;
        mem.wantPlay = true;
        if (!this.canPlay(mem)) return this.send(conn.ws, { type: 'error', reason: this.missing(mem).iwad ? 'iwad mismatch' : 'wads' });
        this.dropIn(mem);
        this.changed();
        break;
      case 'team': {
        // team games: a member's own players pick their teams before the game
        if (r.inGame) return;
        const local = int(m.local, 0, MAX_PLAYERS - 1) || 0;
        const team = int(m.team, 0, 3);
        if (team === undefined) return;
        mem.teams = [...(mem.teams || [])];
        mem.teams[local] = team;
        this.layout();
        this.changed();
        break;
      }
      case 'leavegame':
        if (!r.inGame || !mem.playing || host) return;
        this.outOfGame(mem, 'left the game');
        this.changed();
        break;
      case 'settings': {
        if (!host) return;
        if (JSON.stringify(m).length > 8000) return;
        let changedGame = false;
        if (m.game !== undefined && !r.inGame) {
          const game = cleanGame(m.game);
          if (!game) return;
          if (JSON.stringify(game) !== JSON.stringify(r.game)) {
            r.game = game;
            changedGame = true;
          }
        }
        const name = m.name !== undefined ? cleanName(m.name, 32) || r.name : r.name;
        const quota = m.botQuota !== undefined ? int(m.botQuota, 0, MAX_BOTS) : r.botQuota;
        const readyUp = typeof m.readyUp === 'boolean' ? m.readyUp : r.readyUp !== false;
        if (!changedGame && name === r.name && quota === r.botQuota && readyUp === (r.readyUp !== false)) return;
        r.readyUp = readyUp;
        r.name = name;
        r.botQuota = quota === undefined ? r.botQuota : quota;
        // a new game: everyone says again that they are ready for it
        if (changedGame) for (const x of this.members.values()) if (x.id !== r.host) x.ready = false;
        this.layout();
        this.logSettingsSoon();
        this.changed();
        break;
      }
      case 'access':
        if (!host) return;
        if (ACCESS.includes(m.access)) r.access = m.access;
        if (r.access === 'password' && m.password) {
          sha256Hex(r.code + '|' + String(m.password)).then((h) => { r.passHash = h; this.logSettingsSoon(); this.changed(); });
          return;
        }
        if (r.access !== 'password') r.passHash = null;
        this.logSettingsSoon();
        this.changed();
        break;
      case 'kick': {
        if (!host) return;
        const target = this.members.get(String(m.member));
        if (!target || target.id === mem.id) return;
        // Banned by token and by address (a new token is free to make), unless the host shares
        // that address (a LAN party: the others there may still come).
        r.banned.push(target.token);
        if (target.ip && target.ip !== mem.ip) r.banned.push('ip:' + target.ip);
        if (r.banned.length > MAX_BANNED) r.banned.splice(0, r.banned.length - MAX_BANNED);
        if (target.ws) this.send(target.ws, { type: 'kicked' });
        this.drop(target, 'kicked');
        break;
      }
      case 'wadreq': {
        // only the game's upload-source WADs (and curated ones free to share), and only from the
        // host (never a commercial IWAD)
        const want = sha1(m.sha1);
        const ref = want && r.game && (r.game.wads || []).find((w) => w.sha1 === want && (w.source === 'upload' || SHAREABLE.has(w.sha1)));
        const h = this.members.get(r.host);
        if (!ref || ref.size > MAX_WAD || host || !h || !h.ws) return this.send(conn.ws, { type: 'wadfail', sha1: want });
        this.send(h.ws, { type: 'wadreq', sha1: want, member: mem.id, peer: mem.peer });
        break;
      }
      case 'wadfail': {
        if (!host) return;
        const to = this.members.get(String(m.member));
        if (to && to.ws) this.send(to.ws, { type: 'wadfail', sha1: sha1(m.sha1) });
        break;
      }
      case 'start':
        if (host) this.start(mem);
        break;
      case 'ended':
        if (host) this.ended();
        break;
      case 'leave':
        this.drop(mem, 'left');
        break;
      default:
        break;
    }
  }

  // Wrong passwords in the last PASS_WINDOW_MS, for an address ('' : the whole room).
  passFailures(key, add) {
    const now = Date.now();
    const times = (this.passFails.get(key) || []).filter((t) => now - t < PASS_WINDOW_MS);
    if (add) times.push(now);
    if (times.length) this.passFails.set(key, times);
    else this.passFails.delete(key);
    return times.length;
  }

  async hello(conn, m) {
    // (one hello at a time: a second one while a password is checked would be a second member)
    if (conn.helloing) return;
    conn.helloing = true;
    try {
      await this.helloNow(conn, m);
    } finally {
      conn.helloing = false;
    }
  }

  async helloNow(conn, m) {
    const r = this.room;
    const token = String(m.token || '').slice(0, 64);
    if (!token || token.length < 12) return this.send(conn.ws, { type: 'error', reason: 'token' });
    if (r.banned.includes(token) || r.banned.includes('ip:' + conn.ip)) {
      this.send(conn.ws, { type: 'kicked' });
      return conn.ws.close(4003, 'kicked');
    }
    const have = cleanHave(m.have);
    const players = int(m.players, 1, MAX_PLAYERS) || 1;
    let mem = [...this.members.values()].find((x) => x.token === token);
    let arrived = false;
    if (!mem) {
      arrived = true;
      const first = !r.host;
      // The first in is the room's maker: no password for them (they set it).
      if (!first && r.passHash) {
        // Guessing is slow: a few wrong passwords per address a minute, and a few dozen for the room.
        if (this.passFailures(conn.ip) >= PASS_FAILS_IP || this.passFailures('') >= PASS_FAILS_ROOM) {
          this.send(conn.ws, { type: 'error', reason: 'rate' });
          return conn.ws.close(4007, 'rate');
        }
        if ((await sha256Hex(r.code + '|' + String(m.password || ''))) !== r.passHash) {
          this.passFailures(conn.ip, true);
          this.passFailures('', true);
          this.send(conn.ws, { type: 'error', reason: 'password' });
          return conn.ws.close(4001, 'password');
        }
      }
      if (!this.room || this.room !== r) return;    // (closed while the hash was worked out)
      // A commercial IWAD is never sent to anyone: without it, no way in.
      const g = r.game;
      if (!first && g && g.commercial && g.iwadSha1 && !have.iwads.includes(g.iwadSha1)) {
        this.send(conn.ws, { type: 'error', reason: 'iwad', need: { iwad: g.iwad, title: IWAD_TITLES[g.iwad] || g.iwad, sha1: g.iwadSha1 } });
        return conn.ws.close(4006, 'iwad');
      }
      const retail = !first && g && (g.wads || []).find((w) => w.retail && !have.wads.includes(w.sha1));
      if (retail) {
        this.send(conn.ws, { type: 'error', reason: 'iwad', need: { iwad: g.iwad, title: retail.title || 'its WADs', sha1: null, ml: true } });
        return conn.ws.close(4006, 'iwad');
      }
      if (this.humans() + players > MAX_PLAYERS) {
        this.send(conn.ws, { type: 'error', reason: 'full' });
        return conn.ws.close(4002, 'full');
      }
      let peer = 0;
      if (!first) {
        const used = new Set([...this.members.values()].map((x) => x.peer));
        for (let i = 0; i < MAX_PEER && (used.has(r.nextPeer) || r.nextPeer === 0); i++) r.nextPeer = (r.nextPeer % MAX_PEER) + 1;
        peer = r.nextPeer;
        r.nextPeer = (r.nextPeer % MAX_PEER) + 1;
      }
      mem = {
        id: randomId(), token, name: cleanName(m.name, 16) || 'Player', peer, ws: null, connected: false, ready: first,
        joined: Date.now(), players, have, playing: false, wantPlay: r.inGame, ip: conn.ip, rate: conn.rate, chat: [],
      };
      this.members.set(mem.id, mem);
      if (first) {
        r.host = mem.id;
        r.country = conn.country;
      }
    } else {
      if (mem.ws && mem.ws !== conn.ws) {
        // (the same member from a new connection: the old one is let go)
        try {
          mem.ws.close(4000, 'replaced');
        } catch (e) {
          // (already gone)
        }
      }
      if (m.have) mem.have = have;
    }
    mem.ws = conn.ws;
    mem.connected = true;
    mem.heard = Date.now();
    conn.member = mem;
    conn.rate = mem.rate;
    this.waiting.delete(conn);
    clearTimeout(this.timers.grace[mem.id]);
    delete this.timers.grace[mem.id];
    if (!r.announced) {
      r.announced = true;
      discord(this.env, this.ctx, `\u{1F195} **Room created:** ${plain(r.name)} by ${plain(mem.name)} (${ACCESS_NAMES[r.access]}): ${r.game ? gameText(r.game) : 'no game chosen yet'}`);
    }
    clearTimeout(this.timers.expire);
    this.startHeartbeat();
    if (arrived && !r.inGame) this.layout();
    this.send(conn.ws, { type: 'welcome', you: mem.id, peer: mem.peer, room: this.view() });
    if (arrived && this.members.size > 1) {
      this.notice(mem.name + ' joined');
      this.broadcast({ type: 'joined', member: mem.id, name: mem.name });
    }
    // Into the game under way at once, if it has what the game needs.
    if (arrived && r.inGame && this.canPlay(mem)) this.dropIn(mem);
    else if (!arrived && r.inGame && mem.playing) this.send(conn.ws, this.startMessage(true));
    this.changed();
  }

  // ---- the game's packets -----------------------------------------------------------------------
  packet(conn, data) {
    const mem = conn.member;
    const r = this.room;
    if (!mem || !r) return;
    mem.heard = Date.now();
    const bytes = new Uint8Array(data);
    const host = mem.id === r.host;
    if (bytes.length >= 3 && bytes[0] === PEER_WAD) {
      // a WAD for a member, from the host, in any phase
      if (!host || bytes.length > MAX_WADFRAME || !this.allow(conn, 'wad')) return;
      const to = [...this.members.values()].find((x) => x.peer === bytes[1] && x.id !== r.host);
      if (!to || !to.connected || !to.ws) return;
      bytes[1] = 0;
      try {
        to.ws.send(bytes);
      } catch (e) {
        // (gone)
      }
      return;
    }
    if (!r.inGame || (!host && !mem.playing)) return;
    if (bytes.length < 2 || bytes.length > MAX_PACKET + 1) return;
    if (!this.allow(conn, 'packet')) return;
    let targets;
    if (host) {
      if (bytes[0] === PEER_ALL) targets = [...this.members.values()].filter((x) => x.id !== r.host && x.playing);
      else targets = [...this.members.values()].filter((x) => x.peer === bytes[0] && x.id !== r.host && x.playing);
      bytes[0] = 0;
    } else {
      if (bytes[0] !== 0) return;                   // (members talk to the host only)
      targets = [this.members.get(r.host)];
      bytes[0] = mem.peer;
    }
    for (const to of targets) {
      if (!to || !to.connected || !to.ws) continue;
      try {
        to.ws.send(bytes);
      } catch (e) {
        // (gone)
      }
    }
  }

  // ---- leaving ----------------------------------------------------------------------------------
  onClose(conn) {
    const mem = conn.member;
    if (!mem || mem.ws !== conn.ws || !this.room) return;
    mem.connected = false;
    mem.ws = null;
    // Their place is kept a moment, in case the connection comes back.
    const grace = mem.id === this.room.host && this.room.inGame ? HOST_GRACE_MS : GRACE_MS;
    this.timers.grace[mem.id] = setTimeout(() => {
      delete this.timers.grace[mem.id];
      if (!mem.connected && this.members.get(mem.id) === mem) this.drop(mem, 'gone');
    }, grace);
    this.changed();
  }

  drop(mem, why) {
    const r = this.room;
    if (!r || this.members.get(mem.id) !== mem) return;
    this.members.delete(mem.id);
    clearTimeout(this.timers.grace[mem.id]);
    delete this.timers.grace[mem.id];
    if (mem.ws) {
      try {
        mem.ws.close(4000, why);
      } catch (e) {
        // (gone)
      }
    }
    mem.ws = null;
    mem.connected = false;
    if (!this.members.size) return this.close(r.host === mem.id ? 'host-left' : 'empty');
    if (r.host === mem.id) return this.handOff(mem, why);
    if (r.inGame && mem.playing) this.outOfGame(mem, why === 'kicked' ? 'was asked to leave' : 'left');
    else this.layout();
    this.notice(mem.name + (why === 'kicked' ? ' was asked to leave' : ' left'));
    this.broadcast({ type: 'left', member: mem.id, name: mem.name });
    this.changed();
  }

  // The host left: the member who came next is the host, peer 0 (packets to and from "the host"
  // are theirs from now on). In a game, the next one playing it, whose engine takes over as the
  // game's clock; if nobody else plays it, the game ends.
  handOff(old, why) {
    const r = this.room;
    const rest = [...this.members.values()].sort((a, b) => (b.connected - a.connected)
      || (r.inGame ? (b.playing ? 1 : 0) - (a.playing ? 1 : 0) : 0) || a.joined - b.joined);
    const next = rest[0];
    r.host = next.id;
    next.peer = 0;
    next.ready = true;
    if (r.inGame) {
      if (old.playing) {
        old.playing = false;
        this.freeSlots(old);
      }
      if (next.playing) this.fixBots();
      else this.ended();
    } else {
      this.layoutLobby();
    }
    const left = why === 'kicked' ? ' was asked to leave' : ' left';
    this.notice(`${old.name}${left}. ${next.name} is the host now.`);
    this.broadcast({ type: 'left', member: old.id, name: old.name });
    this.broadcast({ type: 'host', member: next.id, name: next.name, from: old.id });
    discord(this.env, this.ctx, `\u{1F451} ${plain(next.name)} is the host of ${plain(r.name)} now (${plain(old.name)}${left})`, { silent: true });
    this.changed();
  }

  // A member leaves the game under way (the room or just the game): their slots free up, and a
  // bot takes one if the quota says so.
  outOfGame(mem, what) {
    const r = this.room;
    mem.playing = false;
    mem.wantPlay = false;
    this.freeSlots(mem);
    this.fixBots();
    discord(this.env, this.ctx, `\u{2796} ${plain(mem.name)} ${what} in ${plain(r.name)}`, { silent: true });
  }

  dropIn(mem) {
    const r = this.room;
    if (!r.inGame || mem.playing) return;
    if (!this.takeSlots(mem)) return this.send(mem.ws, { type: 'error', reason: 'full' });
    mem.playing = true;
    mem.wantPlay = false;
    discord(this.env, this.ctx, `\u{2795} ${plain(mem.name)} joined the game in ${plain(r.name)}`, { silent: true });
    if (mem.ws) this.send(mem.ws, this.startMessage(true));
  }

  startMessage(dropin) {
    const r = this.room;
    const playing = this.players().filter((m) => m.playing);
    return { type: 'start', game: r.game, players: playing.map((m) => ({ id: m.id, name: m.name, peer: m.peer })), slots: r.slots, botQuota: r.botQuota, dropin: !!dropin };
  }

  expireSoon() {
    clearTimeout(this.timers.expire);
    this.timers.expire = setTimeout(() => this.close('empty'), EMPTY_MS);
  }

  close(reason) {
    const r = this.room;
    if (!r) return;
    if (r.announced) {
      const played = r.games ? ', ' + r.games + (r.games === 1 ? ' game' : ' games') + ' played' : '';
      const why = { 'host-left': 'the host left', empty: 'nobody left in it', silent: 'nobody heard from' }[reason] || reason;
      discord(this.env, this.ctx, `\u{1F6AA} **Room closed:** ${plain(r.name)} (${why}; open ${lasted(Date.now() - r.created)}${played})`);
    }
    for (const mem of this.members.values()) {
      if (!mem.ws) continue;
      this.send(mem.ws, { type: 'bye', reason });
      try {
        mem.ws.close(4000, reason);
      } catch (e) {
        // (gone)
      }
    }
    this.members.clear();
    for (const t of Object.values(this.timers.grace)) clearTimeout(t);
    this.timers.grace = {};
    clearTimeout(this.timers.expire);
    clearTimeout(this.timers.settingsLog);
    clearTimeout(this.timers.tellLater);
    clearInterval(this.timers.heartbeat);
    clearInterval(this.timers.sweep);
    this.timers.heartbeat = this.timers.sweep = null;
    this.tellLobby(true);
    this.room = null;
  }

  // ---- the master server's list -------------------------------------------------------------------
  startHeartbeat() {
    if (this.timers.heartbeat) return;
    this.timers.heartbeat = setInterval(() => this.tellLobby(), HEARTBEAT_MS);
    this.timers.sweep = setInterval(() => this.sweep(), SWEEP_MS);
  }

  // Members whose connection has gone silent (a network lost, a computer asleep) are dropped.
  sweep() {
    const now = Date.now();
    for (const mem of [...this.members.values()]) {
      const quiet = mem.id === this.room.host && this.room.inGame ? HOST_SILENT_MS : SILENT_MS;
      if (!mem.connected || !mem.ws || now - (mem.heard || mem.joined) < quiet) continue;
      const ws = mem.ws;
      try {
        ws.close(4004, 'silent');
      } catch (e) {
        // (already gone)
      }
      this.onClose({ member: mem, ws });
    }
  }

  tellLobby(closed) {
    const r = this.room;
    if (!r) return;
    const now = Date.now();
    if (!closed && this.lastTold && now - this.lastTold < 1000) {
      if (!this.timers.tellLater) this.timers.tellLater = setTimeout(() => { this.timers.tellLater = null; this.tellLobby(); }, 1000);
      return;
    }
    this.lastTold = now;
    const host = this.members.get(r.host);
    const listed = !closed && r.access !== 'invite' && host && host.connected;
    const g = r.game;
    const entry = listed ? {
      code: r.code, name: r.name, hostName: host.name, host: host.name, access: r.access,
      game: g ? { iwad: g.iwad, episode: g.episode, map: g.map, mapName: g.mapName, mode: g.mode, commercial: !!g.commercial, wads: g.wads || [], pwad: g.pwad || null } : null,
      players: this.humans(), humans: this.humans(), bots: this.bots(), maxPlayers: MAX_PLAYERS, slots: MAX_PLAYERS,
      inGame: r.inGame, phase: r.inGame ? 'playing' : 'lobby', customWads: customWads(g),
      country: r.country || null, hostRtt: host.rtt || 0, created: r.created,
    } : { code: r.code, closed: true };
    const lobby = this.env.LOBBY.get(this.env.LOBBY.idFromName('global'));
    this.ctx.waitUntil(lobby.update(entry).catch(() => {}));
  }

  // ---- the owner's log of settings, once they settle ----------------------------------------------
  logSettingsSoon() {
    clearTimeout(this.timers.settingsLog);
    this.timers.settingsLog = setTimeout(() => {
      const r = this.room;
      if (!r || !r.announced) return;
      const said = JSON.stringify([r.name, r.access, r.game, r.botQuota]);
      if (said === r.loggedSettings) return;
      r.loggedSettings = said;
      discord(this.env, this.ctx, `\u{2699}\u{FE0F} **Settings updated** in ${plain(r.name)} (${ACCESS_NAMES[r.access]}): ${r.game ? gameText(r.game) : 'no game'}${r.botQuota ? `, ${r.botQuota} bots` : ''}`);
    }, SETTINGS_LOG_MS);
  }

  // ---- the game ---------------------------------------------------------------------------------
  // The host starts once everyone else is ready and has the game's WADs. Every page then starts
  // its engine: the host's runs the game, the others follow it through this room.
  start(hostMem) {
    const r = this.room;
    if (r.inGame || !r.game) return this.send(hostMem.ws, { type: 'error', reason: 'no game' });
    const players = this.players().filter((m) => m.connected);
    if (r.readyUp !== false && players.some((m) => m.id !== r.host && !m.ready)) return this.send(hostMem.ws, { type: 'error', reason: 'not ready' });
    if (players.some((m) => this.missing(m).iwad)) return this.send(hostMem.ws, { type: 'error', reason: 'iwad mismatch' });
    if (players.some((m) => this.missing(m).wads.length)) return this.send(hostMem.ws, { type: 'error', reason: 'wads' });
    // (members whose connection is down this moment are left out of the start)
    for (const m of this.members.values()) m.playing = m.connected;
    this.layoutLobby();
    r.slots.forEach((s, i) => { if (s.kind === 'human' && !this.members.get(s.member).playing) r.slots[i] = { kind: 'empty', member: null, local: 0, name: '' }; });
    r.inGame = true;
    this.fixBots();
    r.games++;
    r.started = Date.now();
    clearTimeout(this.timers.settingsLog);
    discord(this.env, this.ctx, `\u{25B6}\u{FE0F} **Game started** in ${plain(r.name)}: ${players.length} ${players.length === 1 ? 'player' : 'players'} (${players.map((m) => plain(m.name)).join(', ')})${r.botQuota ? ` + bots` : ''}, ${gameText(r.game)}`);
    this.broadcast(this.startMessage(false));
    this.changed();
  }

  // The host's game is over (they quit it, or it ended): back to the lobby for everyone; the room
  // stays.
  ended() {
    const r = this.room;
    if (!r.inGame) return;
    r.inGame = false;
    for (const m of this.members.values()) {
      m.playing = false;
      m.wantPlay = false;
      if (m.id !== r.host) m.ready = false;
    }
    this.layoutLobby();
    this.changed();
  }
}
