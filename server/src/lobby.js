// The master server: every listed room (public, or with a password; invite-only rooms are never
// listed), one Durable Object for everyone. Rooms tell it about themselves when they change and
// every 15 s; a room not heard from for a while is asked whether it is still there, and one
// silent for longer is gone. The list is kept in storage too, so it survives a restart.
// It also counts rooms made per address, so that nobody can make thousands.
//
//   GET /lobbies[?q=text]   {rooms: [{code, name, hostName, game: {iwad, episode, map, mapName, mode,
//                           wads}, players (people only), bots, maxPlayers, inGame, access, customWads,
//                           country, hostRtt, created, ...}]}
// Full rooms are listed too (players === maxPlayers; bots never fill a room). q filters on the server: every word must
// appear in the room's name, the host's name or its game (IWAD, map, mode, WAD titles).

import { DurableObject } from 'cloudflare:workers';
import { json } from './http.js';

const STALE_MS = 45000;          // (rooms report every 15 s)
const CHECK_MS = 20000;          // a room not heard from for this long is asked if it is there
const MAKE_WINDOW_MS = 10 * 60000;
const MAKE_MAX = 12;             // rooms one address may make in that window

export class Lobby extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.rooms = new Map();
    this.made = new Map();       // address -> [times]
    ctx.blockConcurrencyWhile(async () => {
      for (const [code, r] of await ctx.storage.list()) this.rooms.set(code, r);
    });
  }

  async update(entry) {
    if (!entry || !entry.code) return;
    if (entry.closed) {
      this.rooms.delete(entry.code);
      await this.ctx.storage.delete(entry.code);
    } else {
      const r = Object.assign({}, entry, { seen: Date.now() });
      this.rooms.set(entry.code, r);
      await this.ctx.storage.put(entry.code, r);
    }
  }

  // May this address make another room?
  async allowMake(ip) {
    const now = Date.now();
    const times = (this.made.get(ip) || []).filter((t) => now - t < MAKE_WINDOW_MS);
    if (times.length >= MAKE_MAX) return false;
    times.push(now);
    this.made.set(ip, times);
    if (this.made.size > 5000) for (const [k, v] of this.made) if (!v.some((t) => now - t < MAKE_WINDOW_MS)) this.made.delete(k);
    return true;
  }

  async list(q) {
    const now = Date.now();
    const gone = [];
    const asked = [];
    for (const [code, r] of this.rooms) {
      if (now - r.seen > STALE_MS) gone.push(code);
      else if (now - r.seen > CHECK_MS && now - (r.asked || 0) > CHECK_MS) {
        r.asked = now;
        const stub = this.env.ROOM.get(this.env.ROOM.idFromName(code));
        asked.push(stub.info().then((info) => { if (!info || !info.exists) gone.push(code); }, () => {}));
      }
    }
    await Promise.all(asked);
    for (const code of gone) this.rooms.delete(code);
    if (gone.length) await this.ctx.storage.delete(gone);
    const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    const hay = (r) => [r.name, r.hostName, r.game && r.game.iwad, r.game && r.game.mapName, r.game && r.game.mode,
      r.game && r.game.episode, ...((r.game && r.game.wads) || []).map((w) => `${w.title} ${w.name}`)].join(' ').toLowerCase();
    return [...this.rooms.values()].filter((r) => !words.length || words.every((w) => hay(r).includes(w)))
      .sort((a, b) => a.created - b.created).map(({ seen, asked, ...r }) => r);
  }
}

export async function handleLobbies(request, env) {
  const stub = env.LOBBY.get(env.LOBBY.idFromName('global'));
  const q = new URL(request.url).searchParams.get('q') || '';
  return json(env, request, { rooms: await stub.list(q.slice(0, 80)) });
}
