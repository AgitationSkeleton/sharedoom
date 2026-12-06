// High Scores: finished levels, Ultra Nightmare finishes and deathmatch results, kept by the
// Ghosts Durable Object (ghosts.js) in its SQLite storage, with its tokens and per-address limits.
//
//   POST /scores/start   {iwad}                         -> {token}   a level or match starts
//   POST /scores         {kind: 'level', token, name, iwad, map, skill, time (tics), par (s),
//                         kills, items, secrets (%), un?}
//                        {kind: 'dm', token, name, iwad, map, frags, deaths, win, secs, online?}
//                        -> {ok, id}
//   GET  /scores?table=level|un|dm&period=week|all[&iwad=&map=]
//        level, un: each player's best time per map -> {rows: [{id, name, iwad, map, skill, time,
//                   par, kills, items, secrets, t}]}
//        dm: per player -> {rows: [{name, wins, losses, frags, deaths, kd, games}]}
//   GET  /scores/admin?table=&name=&iwad=&map=          (Authorization: Bearer SCORES_ADMIN)
//   POST /scores/admin/remove {table, id} | {name} | {table, iwad, map} | {table, all: true}
//
// Checks: allowed Origin (POST); per address at most START_MAX starts and SUBMIT_MAX scores in
// WINDOW_MS; a known IWAD and a map name of its kind; the token is ours, used once, at most a day
// old, and no level time or match length may exceed the time since it was made (plus SLACK_S);
// a level takes at least a second, percentages are 0-100, the skill 0-4 (Ultra Nightmare: 4);
// at most one frag per second of a match. The name must fit the name rules (names.js) or the
// score is refused. Randomizer runs, Chocolate games, cheats and demos are refused if flagged
// (the pages never send them). Each accepted score goes to the owner's log (discord.js, silent).
// The admin token is the SCORES_ADMIN secret; without it the admin routes refuse everything.

import { json, clientIp, ipKey, cleanName, allowedOrigin } from './http.js';
import { discord, plain } from './discord.js';
import { nameOk } from './names.js';
import { GHOST_IWADS, mapOk, intIn, clock } from './records.js';

const TOKEN_MS = 24 * 3600 * 1000;
const WEEK_MS = 7 * 24 * 3600 * 1000;
const SLACK_S = 10;
const WINDOW_MS = 10 * 60000;
const START_MAX = 120;
const SUBMIT_MAX = 40;
const KEEP_ROWS = 50000;
export const SCORE_IWADS = { ...GHOST_IWADS, freedm: 'FreeDM' };
const SKILL = ['ITYTD', 'HNTR', 'HMP', 'UV', 'NM'];

export function initScores(sql) {
  sql.exec(`CREATE TABLE IF NOT EXISTS levels (id INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT, iwad TEXT, map TEXT,
    name TEXT, skill INTEGER, time INTEGER, par INTEGER, kills INTEGER, items INTEGER, secrets INTEGER, t INTEGER)`);
  sql.exec('CREATE INDEX IF NOT EXISTS levels_map ON levels (tbl, iwad, map, time)');
  sql.exec(`CREATE TABLE IF NOT EXISTS dm (id INTEGER PRIMARY KEY AUTOINCREMENT, iwad TEXT, map TEXT, name TEXT,
    frags INTEGER, deaths INTEGER, win INTEGER, secs INTEGER, online INTEGER, t INTEGER)`);
  sql.exec('CREATE INDEX IF NOT EXISTS dm_name ON dm (name, t)');
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const bad = (error, status = 400) => ({ status, data: { error } });

export async function scoreStart(g, ip, body) {
  if (g.limited('sstart', ip, START_MAX)) return bad('slow down', 429);
  const iwad = String(body && body.iwad || '');
  if (!SCORE_IWADS[iwad]) return bad('iwad');
  const t = Date.now(), nonce = hex(crypto.getRandomValues(new Uint8Array(9)));
  return { status: 200, data: { token: `${t}.${nonce}.${await g.sign(`s.${t}.${nonce}.${iwad}`)}` } };
}

async function useToken(g, token, iwad) {
  const m = /^(\d{10,16})\.([0-9a-f]{18})\.([0-9a-f]{32})$/.exec(String(token || ''));
  if (!m || (await g.sign(`s.${m[1]}.${m[2]}.${iwad}`)) !== m[3]) return { error: 'token' };
  const now = Date.now(), issued = Number(m[1]);
  if (now - issued > TOKEN_MS || issued > now + 5000) return { error: 'token expired' };
  if ([...g.sql.exec('SELECT nonce FROM used WHERE nonce = ?', 's' + m[2])].length) return { error: 'token used' };
  return { nonce: 's' + m[2], elapsed: (now - issued) / 1000 };
}

export async function scoreSubmit(g, ip, b) {
  if (g.limited('score', ip, SUBMIT_MAX)) return bad('slow down', 429);
  if (!b || typeof b !== 'object') return bad('bad request');
  if (b.rando || b.cheats || b.demo || b.choco) return bad('not recorded');
  const iwad = String(b.iwad || ''), map = String(b.map || '').toUpperCase();
  if (!SCORE_IWADS[iwad] || !mapOk(iwad === 'freedm' ? 'freedoom2' : iwad, map)) return bad('map');
  const name = cleanName(b.name, 15);
  if (!name || String(b.name).length > 40) return bad('name');
  const kind = b.kind === 'dm' ? 'dm' : b.kind === 'level' ? 'level' : null;
  if (!kind) return bad('kind');
  if (kind === 'level') {
    if (iwad === 'freedm') return bad('map');
    if (!intIn(b.time, 35, 24 * 3600 * 35) || !intIn(b.par, 0, 3600) || !intIn(b.skill, 0, 4)
     || !intIn(b.kills, 0, 100) || !intIn(b.items, 0, 100) || !intIn(b.secrets, 0, 100)) return bad('values');
    if (b.un && b.skill !== 4) return bad('values');
  } else {
    if (!intIn(b.frags, 0, 999) || !intIn(b.deaths, 0, 999) || !intIn(b.secs, 1, 24 * 3600) || typeof b.win !== 'boolean') return bad('values');
    if (b.frags > b.secs) return bad('values');
  }
  const tk = await useToken(g, b.token, iwad);
  if (tk.error) return bad(tk.error, 403);
  const secs = kind === 'level' ? b.time / 35 : b.secs;
  if (secs > tk.elapsed + SLACK_S) return bad('time');
  if (!nameOk(g.env, name)) return bad('name');
  const now = Date.now();
  g.sql.exec('INSERT INTO used (nonce, t) VALUES (?, ?)', tk.nonce, now);
  let id, text;
  const where = `${SCORE_IWADS[iwad]} ${map}`;
  if (kind === 'level') {
    const tbl = b.un ? 'un' : 'level';
    g.sql.exec('INSERT INTO levels (tbl, iwad, map, name, skill, time, par, kills, items, secrets, t) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      tbl, iwad, map, name, b.skill, b.time, b.par, b.kills, b.items, b.secrets, now);
    id = [...g.sql.exec('SELECT last_insert_rowid() AS id')][0].id;
    g.sql.exec('DELETE FROM levels WHERE id <= ?', id - KEEP_ROWS);
    text = `${b.un ? 'Ultra Nightmare finish' : 'Level finished'}: ${plain(name)}, ${where} in ${clock(Math.floor(b.time / 35))}`
      + `${b.par ? ` (par ${clock(b.par)})` : ''}, ${b.un ? 'UN' : SKILL[b.skill]}, K ${b.kills}% I ${b.items}% S ${b.secrets}%`;
  } else {
    g.sql.exec('INSERT INTO dm (iwad, map, name, frags, deaths, win, secs, online, t) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      iwad, map, name, b.frags, b.deaths, b.win ? 1 : 0, b.secs, b.online ? 1 : 0, now);
    id = [...g.sql.exec('SELECT last_insert_rowid() AS id')][0].id;
    g.sql.exec('DELETE FROM dm WHERE id <= ?', id - KEEP_ROWS);
    text = `Deathmatch: ${plain(name)} ${b.win ? 'won' : 'lost'} on ${where}, ${b.frags} frags, ${b.deaths} deaths${b.online ? ' (online)' : ' (bots)'}`;
  }
  discord(g.env, g.ctx, text, { silent: true });
  return { status: 200, data: { ok: true, id } };
}

export function scoreList(g, q) {
  const table = ['level', 'un', 'dm'].includes(q.table) ? q.table : 'level';
  const since = q.period === 'week' ? Date.now() - WEEK_MS : 0;
  const iwad = SCORE_IWADS[q.iwad] ? q.iwad : null;
  const map = iwad && /^(E[1-9]M[1-9]|MAP\d\d)$/.test(String(q.map || '').toUpperCase()) ? String(q.map).toUpperCase() : null;
  if (table === 'dm') {
    const rows = [...g.sql.exec(`SELECT name, SUM(win) AS wins, COUNT(*) - SUM(win) AS losses, SUM(frags) AS frags,
      SUM(deaths) AS deaths, COUNT(*) AS games FROM dm WHERE t >= ? ${iwad ? 'AND iwad = ?' : ''} ${map ? 'AND map = ?' : ''}
      GROUP BY name ORDER BY wins DESC, (CAST(SUM(frags) AS REAL) / MAX(1, SUM(deaths))) DESC LIMIT 100`,
      ...[since, iwad, map].filter((v) => v !== null))]
      .map((r) => ({ ...r, kd: Math.round((r.frags / Math.max(1, r.deaths)) * 100) / 100 }));
    return { status: 200, data: { table, period: since ? 'week' : 'all', rows } };
  }
  const rows = [...g.sql.exec(`SELECT id, name, iwad, map, skill, MIN(time) AS time, par, kills, items, secrets, t FROM levels
    WHERE tbl = ? AND t >= ? ${iwad ? 'AND iwad = ?' : ''} ${map ? 'AND map = ?' : ''}
    GROUP BY name, iwad, map ORDER BY iwad, map, time LIMIT 200`, ...[table, since, iwad, map].filter((v) => v !== null))]
    .map((r) => ({ ...r }));
  return { status: 200, data: { table, period: since ? 'week' : 'all', rows } };
}

export function scoreAdmin(g, op, a) {
  const table = a.table === 'dm' ? 'dm' : ['level', 'un'].includes(a.table) ? a.table : null;
  if (op === 'list') {
    const out = {};
    for (const tb of table ? [table] : ['level', 'un', 'dm']) {
      const isDm = tb === 'dm';
      const cond = [isDm ? '1 = 1' : 'tbl = ?'], args = isDm ? [] : [tb];
      if (a.name) { cond.push('name = ?'); args.push(String(a.name)); }
      if (a.iwad) { cond.push('iwad = ?'); args.push(String(a.iwad)); }
      if (a.map) { cond.push('map = ?'); args.push(String(a.map).toUpperCase()); }
      out[tb] = [...g.sql.exec(`SELECT * FROM ${isDm ? 'dm' : 'levels'} WHERE ${cond.join(' AND ')} ORDER BY t DESC LIMIT 500`, ...args)].map((r) => ({ ...r }));
    }
    return { status: 200, data: out };
  }
  // (tests only, with the SCORES_TEST var: move an entry back in time, for the weekly list)
  if (op === 'backdate' && g.env.SCORES_TEST === '1' && table) {
    const ms = Number(a.days) * 24 * 3600 * 1000 || 0;
    g.sql.exec(`UPDATE ${table === 'dm' ? 'dm' : 'levels'} SET t = t - ? WHERE id = ?`, ms, Number(a.id));
    return { status: 200, data: { ok: true } };
  }
  if (op !== 'remove') return bad('op', 404);
  const del = (sqlText, ...args) => g.sql.exec(sqlText, ...args).rowsWritten || 0;
  let removed = 0;
  if (a.id != null && table) {
    removed = table === 'dm' ? del('DELETE FROM dm WHERE id = ?', Number(a.id)) : del('DELETE FROM levels WHERE id = ? AND tbl = ?', Number(a.id), table);
  } else if (a.name) {
    const n = String(a.name);
    removed = del('DELETE FROM levels WHERE name = ?', n) + del('DELETE FROM dm WHERE name = ?', n) + del('UPDATE ghosts SET name = NULL, shown = 0 WHERE name = ?', n);
  } else if (table && a.iwad && a.map) {
    removed = table === 'dm' ? del('DELETE FROM dm WHERE iwad = ? AND map = ?', String(a.iwad), String(a.map).toUpperCase())
      : del('DELETE FROM levels WHERE tbl = ? AND iwad = ? AND map = ?', table, String(a.iwad), String(a.map).toUpperCase());
  } else if (table && a.all === true) {
    removed = table === 'dm' ? del('DELETE FROM dm') : del('DELETE FROM levels WHERE tbl = ?', table);
  } else return bad('what');
  return { status: 200, data: { removed } };
}

async function adminOk(env, request) {
  const want = env.SCORES_ADMIN;
  const got = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!want || !got) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(got)), crypto.subtle.digest('SHA-256', enc.encode(want))]);
  return crypto.subtle.timingSafeEqual(a, b);
}

export async function handleScores(request, env, url) {
  const stub = env.GHOSTS.get(env.GHOSTS.idFromName('global'));
  const p = url.pathname;
  if (p === '/scores/admin' || p === '/scores/admin/remove' || p === '/scores/admin/backdate') {
    if (!(await adminOk(env, request))) return json(env, request, { error: 'forbidden' }, 403);
    if (p === '/scores/admin' && request.method === 'GET') {
      const r = await stub.scoreAdmin('list', Object.fromEntries(url.searchParams));
      return json(env, request, r.data, r.status);
    }
    if (request.method !== 'POST') return json(env, request, { error: 'method' }, 405);
    let body;
    try { body = JSON.parse(await request.text()); } catch (e) { return json(env, request, { error: 'bad json' }, 400); }
    const r = await stub.scoreAdmin(p.endsWith('/backdate') ? 'backdate' : 'remove', body || {});
    return json(env, request, r.data, r.status);
  }
  if (request.method === 'GET' && p === '/scores') {
    const r = await stub.scoreList(Object.fromEntries(url.searchParams));
    return json(env, request, r.data, r.status);
  }
  if (request.method !== 'POST') return json(env, request, { error: 'method' }, 405);
  if (!allowedOrigin(env, request.headers.get('Origin'))) return json(env, request, { error: 'origin' }, 403);
  const text = await request.text();
  if (text.length > 2000) return json(env, request, { error: 'too big' }, 413);
  let body;
  try { body = JSON.parse(text); } catch (e) { return json(env, request, { error: 'bad json' }, 400); }
  const ip = ipKey(clientIp(request));
  const r = p === '/scores/start' ? await stub.scoreStart(ip, body) : p === '/scores' ? await stub.scoreSubmit(ip, body) : { status: 404, data: { error: 'not found' } };
  return json(env, request, r.data, r.status);
}
