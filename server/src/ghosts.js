// Ultra Nightmare's death ghosts: where players died, per IWAD and map, for the game to draw
// (the page: src/shell/ghosts.js). One Durable Object for everyone (SQLite storage).
//
//   POST /ghosts/start  {iwad}                       -> {token}   a run starts
//   POST /ghosts        {token, name, iwad, map, x, y, angle, secs[, rando]}  a death
//                       -> {ok, stored, shown}
//   GET  /ghosts?iwad=doom1&map=E1M1                 -> {ghosts: [{name, x, y, angle, secs, t}], deaths}
//
// Checks: the page's Origin must be allowed (POST); per address at most START_MAX run starts and
// DEATH_MAX deaths in WINDOW_MS; a known IWAD id and a map name of its kind; x and y in Doom's
// map range, angle 0-359; a name of at most 15 characters. The token is the server's own (HMAC
// with a key kept in storage), used once, at most a day old, and the time survived may not be
// longer than the time since the token was made (plus SLACK_S): a run cannot claim more time
// than really passed.
//
// A name outside the name rules (names.js) still counts as a death (the map's deaths count),
// without the name: no ghost and no name anywhere. A Randomizer run's death (rando: true) is never stored:
// a seed moves every monster and item, so its spot means nothing to anyone else. Each accepted
// death goes to the owner's log (discord.js, silent): name, IWAD and map, time survived.
// Ghosts are kept PER_MAP newest per map, for KEEP_MS.

import { DurableObject } from 'cloudflare:workers';
import { json, clientIp, ipKey, cleanName, allowedOrigin } from './http.js';
import { discord, plain } from './discord.js';
import { nameOk } from './names.js';
import { GHOST_IWADS, mapOk, intIn, clock } from './records.js';
import { initScores, scoreStart, scoreSubmit, scoreList, scoreAdmin } from './scores.js';

const PER_MAP = 200;
const KEEP_MS = 30 * 24 * 3600 * 1000;
const TOKEN_MS = 24 * 3600 * 1000;
const SLACK_S = 10;
const WINDOW_MS = 10 * 60000;
const START_MAX = 40;
const DEATH_MAX = 20;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export class Ghosts extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.hits = new Map();       // "kind:address" -> [times]
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS ghosts (id INTEGER PRIMARY KEY AUTOINCREMENT, iwad TEXT, map TEXT,
      name TEXT, x INTEGER, y INTEGER, angle INTEGER, secs INTEGER, t INTEGER, shown INTEGER)`);
    this.sql.exec('CREATE INDEX IF NOT EXISTS ghosts_map ON ghosts (iwad, map, t)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS used (nonce TEXT PRIMARY KEY, t INTEGER)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)');
    initScores(this.sql);
  }

  // High Scores (scores.js) live in this object too: the same tokens, limits and storage.
  scoreStart(ip, body) { return scoreStart(this, ip, body); }
  scoreSubmit(ip, body) { return scoreSubmit(this, ip, body); }
  scoreList(q) { return scoreList(this, q); }
  scoreAdmin(op, args) { return scoreAdmin(this, op, args); }

  async key() {
    if (this._key) return this._key;
    let row = [...this.sql.exec("SELECT v FROM meta WHERE k = 'hmac'")][0];
    if (!row) {
      const raw = hex(crypto.getRandomValues(new Uint8Array(32)));
      this.sql.exec("INSERT INTO meta (k, v) VALUES ('hmac', ?)", raw);
      row = { v: raw };
    }
    const bytes = new Uint8Array(row.v.match(/../g).map((h) => parseInt(h, 16)));
    this._key = await crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return this._key;
  }

  async sign(text) {
    return hex(await crypto.subtle.sign('HMAC', await this.key(), new TextEncoder().encode(text))).slice(0, 32);
  }

  limited(kind, ip, max) {
    const now = Date.now(), k = kind + ':' + ip;
    const times = (this.hits.get(k) || []).filter((t) => now - t < WINDOW_MS);
    if (times.length >= max) { this.hits.set(k, times); return true; }
    times.push(now);
    this.hits.set(k, times);
    if (this.hits.size > 20000) for (const [h, v] of this.hits) if (!v.some((t) => now - t < WINDOW_MS)) this.hits.delete(h);
    return false;
  }

  async start(ip, body) {
    if (this.limited('start', ip, START_MAX)) return { status: 429, data: { error: 'slow down' } };
    const iwad = String(body && body.iwad || '');
    if (!GHOST_IWADS[iwad]) return { status: 400, data: { error: 'iwad' } };
    const t = Date.now(), nonce = hex(crypto.getRandomValues(new Uint8Array(9)));
    return { status: 200, data: { token: `${t}.${nonce}.${await this.sign(`${t}.${nonce}.${iwad}`)}` } };
  }

  async death(ip, b) {
    if (this.limited('death', ip, DEATH_MAX)) return { status: 429, data: { error: 'slow down' } };
    if (!b || typeof b !== 'object') return { status: 400, data: { error: 'bad request' } };
    const iwad = String(b.iwad || ''), map = String(b.map || '').toUpperCase(), rando = b.rando === true;
    const name = cleanName(b.name, 15);
    if (!GHOST_IWADS[iwad] || !mapOk(iwad, map)) return { status: 400, data: { error: 'map' } };
    if (!name || String(b.name).length > 40) return { status: 400, data: { error: 'name' } };
    if (!intIn(b.secs, 0, 30 * 24 * 3600)) return { status: 400, data: { error: 'time' } };
    if (!rando && (!intIn(b.x, -32768, 32767) || !intIn(b.y, -32768, 32767) || !intIn(b.angle, 0, 359))) {
      return { status: 400, data: { error: 'position' } };
    }
    // the run's token: ours, once, fresh, and no more time survived than has passed since
    const m = /^(\d{10,16})\.([0-9a-f]{18})\.([0-9a-f]{32})$/.exec(String(b.token || ''));
    if (!m || (await this.sign(`${m[1]}.${m[2]}.${iwad}`)) !== m[3]) return { status: 403, data: { error: 'token' } };
    const now = Date.now(), issued = Number(m[1]);
    if (now - issued > TOKEN_MS || issued > now + 5000) return { status: 403, data: { error: 'token expired' } };
    if (b.secs > (now - issued) / 1000 + SLACK_S) return { status: 400, data: { error: 'time' } };
    if ([...this.sql.exec('SELECT nonce FROM used WHERE nonce = ?', m[2])].length) return { status: 403, data: { error: 'token used' } };
    this.sql.exec('INSERT INTO used (nonce, t) VALUES (?, ?)', m[2], now);
    this.sql.exec('DELETE FROM used WHERE t < ?', now - TOKEN_MS);

    const shown = nameOk(this.env, name);
    const where = `${GHOST_IWADS[iwad]} ${map}`;
    const who = shown ? plain(name) : '(no name)';
    if (rando) {
      discord(this.env, this.ctx, `Ultra Nightmare death (randomizer): ${who}, ${where}, ${clock(b.secs)}`, { silent: true });
      return { status: 200, data: { ok: true, stored: false, shown: false } };
    }
    this.sql.exec('INSERT INTO ghosts (iwad, map, name, x, y, angle, secs, t, shown) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      iwad, map, shown ? name : null, b.x, b.y, b.angle, b.secs, now, shown ? 1 : 0);
    this.sql.exec('DELETE FROM ghosts WHERE t < ?', now - KEEP_MS);
    this.sql.exec(`DELETE FROM ghosts WHERE iwad = ? AND map = ? AND id NOT IN
      (SELECT id FROM ghosts WHERE iwad = ? AND map = ? ORDER BY t DESC, id DESC LIMIT ?)`, iwad, map, iwad, map, PER_MAP);
    discord(this.env, this.ctx, `Ultra Nightmare death: ${who}, ${where}, ${clock(b.secs)}`, { silent: true });
    return { status: 200, data: { ok: true, stored: true, shown } };
  }

  async list(iwad, map) {
    map = String(map || '').toUpperCase();
    if (!GHOST_IWADS[iwad] || !mapOk(iwad, map)) return { status: 400, data: { error: 'map' } };
    const since = Date.now() - KEEP_MS;
    const ghosts = [...this.sql.exec(`SELECT name, x, y, angle, secs, t FROM ghosts WHERE iwad = ? AND map = ? AND t >= ?
      AND shown = 1 ORDER BY t DESC, id DESC LIMIT ?`, iwad, map, since, PER_MAP)].map((r) => ({ ...r }));
    const deaths = [...this.sql.exec('SELECT COUNT(*) AS n FROM ghosts WHERE iwad = ? AND map = ? AND t >= ?', iwad, map, since)][0].n;
    return { status: 200, data: { ghosts, deaths } };
  }
}

export async function handleGhosts(request, env, url) {
  const stub = env.GHOSTS.get(env.GHOSTS.idFromName('global'));
  if (request.method === 'GET' && url.pathname === '/ghosts') {
    const r = await stub.list(url.searchParams.get('iwad') || '', url.searchParams.get('map') || '');
    return json(env, request, r.data, r.status);
  }
  if (request.method !== 'POST') return json(env, request, { error: 'method' }, 405);
  if (!allowedOrigin(env, request.headers.get('Origin'))) return json(env, request, { error: 'origin' }, 403);
  const text = await request.text();
  if (text.length > 2000) return json(env, request, { error: 'too big' }, 413);
  let body;
  try { body = JSON.parse(text); } catch (e) { return json(env, request, { error: 'bad json' }, 400); }
  const ip = ipKey(clientIp(request));
  const r = url.pathname === '/ghosts/start' ? await stub.start(ip, body)
    : url.pathname === '/ghosts' ? await stub.death(ip, body)
    : { status: 404, data: { error: 'not found' } };
  return json(env, request, r.data, r.status);
}
