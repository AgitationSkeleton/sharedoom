// The room protocol against a local server: `npm test` (or `node test/run.mjs`) starts
// `wrangler dev` on a free port with a mock Discord webhook (a local HTTP endpoint: the real
// webhook is never used in tests), then: rooms are made, joined by code, with passwords and
// invite-only; the master server lists the right ones; the host sets the game, kicks, starts;
// the game's binary packets are relayed host <-> member (and host -> everyone) and nowhere else;
// slots, the bot quota and splitscreen members; drop-in during a game and leaving it without the
// room closing; chat; the commercial-IWAD gate (with a dummy sha1); WAD frames host -> member; a
// host leaving hands the room to the next member; and every lobby event reaches the (mock) log. Ultra Nightmare's
// ghosts and the High Scores: submit, list, weekly, name rules (a dummy rule set made here),
// limits, the admin routes (a random admin token made here), and their log lines. Then the
// security regression tests (test/security.mjs), the WAD proxy's against a fake idgames upstream.
//
//   SERVER=http://127.0.0.1:8801 node test/run.mjs     use a server already running instead
//   WRANGLER_JS=path/to/wrangler/bin/wrangler.js       wrangler to use when not in node_modules
//   PORT=8801 HOOK_PORT=8802 UP_PORT=8803              ports for the started server, the hook, the fake upstream

import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { security, startUpstream, upstreamVars } from './security.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PORT = Number(process.env.PORT || 8801);
const HOOK_PORT = Number(process.env.HOOK_PORT || 8802);
const UP_PORT = Number(process.env.UP_PORT || HOOK_PORT + 1);
const ORIGIN = 'http://127.0.0.1:8791';
let SERVER = process.env.SERVER;
let failures = 0;
const ok = (cond, what) => {
  if (!cond) failures++;
  console.log((cond ? 'ok   ' : 'FAIL ') + what);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the mock webhook -------------------------------------------------------------------------
const logged = [];
const silent = [];
const hook = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    try { const j = JSON.parse(body); logged.push(j.content); if (j.flags === 4096) silent.push(j.content); } catch (e) { logged.push('(bad json)'); }
    res.writeHead(204);
    res.end();
  });
});
await new Promise((r) => hook.listen(HOOK_PORT, '127.0.0.1', r));

// A made-up rule set for names (harmless words) and an admin token, for this run only.
const RULES = JSON.stringify({ strong: ['zorp', 'blarg'], weak: ['gnu'], allow: ['zorpington'] });
// wrangler's local storage for this run only (a fresh master server every time)
const STATE = path.join(os.tmpdir(), `sd-wrangler-${process.pid}`);
const ADMIN = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');

// ---- the server -------------------------------------------------------------------------------
let wrangler = null;
// (a fake idgames mirror and API for the WAD proxy: the real ones are never asked in tests)
const upstream = SERVER ? null : await startUpstream(UP_PORT);
// wrangler runs workerd as a child: stop the whole tree (only what this test started)
function stopWrangler() {
  if (!wrangler) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(wrangler.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else wrangler.kill();
  wrangler = null;
}
if (!SERVER) {
  const local = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  const js = existsSync(local) ? local : process.env.WRANGLER_JS;
  if (!js || !existsSync(js)) {
    console.error('wrangler not found: npm install here, or set WRANGLER_JS');
    process.exit(2);
  }
  wrangler = spawn(process.execPath, [js, 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--show-interactive-dev-session=false',
    '--var', `DISCORD_WEBHOOK:http://127.0.0.1:${HOOK_PORT}/hook`, '--var', `NAME_RULES:${RULES}`, '--var', `SCORES_ADMIN:${ADMIN}`,
    '--var', 'SCORES_TEST:1', '--persist-to', STATE, ...upstreamVars(UP_PORT)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = '';
  wrangler.stdout.on('data', (d) => { out += d; });
  wrangler.stderr.on('data', (d) => { out += d; });
  SERVER = `http://127.0.0.1:${PORT}`;
  let up = false;
  for (let i = 0; i < 120 && !up; i++) {
    await sleep(500);
    try { up = (await fetch(SERVER + '/health')).ok; } catch (e) { /* not yet */ }
  }
  if (!up) {
    console.error('wrangler dev did not start:\n' + out.slice(-3000));
    wrangler.kill();
    process.exit(2);
  }
}
const WS = SERVER.replace(/^http/, 'ws');

function person(code, name, extra = {}) {
  const ws = new WebSocket(`${WS}/rooms/${code}/ws`, { headers: { Origin: ORIGIN } });
  ws.binaryType = 'arraybuffer';
  const p = { ws, name, got: [], packets: [], room: null, you: null, peer: null, start: null, closed: null, token: extra.token || 'token-' + name + '-' + Math.random().toString(36).slice(2) };
  p.opened = new Promise((resolve, reject) => {
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify(Object.assign({ type: 'hello', name, token: p.token }, extra)));
      resolve();
    });
    ws.addEventListener('error', reject);
  });
  ws.addEventListener('message', (ev) => {
    if (typeof ev.data !== 'string') { p.packets.push(new Uint8Array(ev.data)); return; }
    const m = JSON.parse(ev.data);
    p.got.push(m);
    if (m.type === 'welcome') { p.you = m.you; p.peer = m.peer; p.room = m.room; }
    if (m.type === 'room') p.room = m.room;
    if (m.type === 'start') p.start = m;
  });
  ws.addEventListener('close', (ev) => { p.closed = ev.code || 1000; });
  p.send = (m) => ws.send(JSON.stringify(m));
  p.until = async (fn, ms = 3000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (fn()) return true;
      await sleep(20);
    }
    return false;
  };
  return p;
}

const make = async (body) => (await fetch(`${SERVER}/rooms`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify(body) })).json();
const listed = async () => (await (await fetch(`${SERVER}/lobbies`)).json()).rooms;
const GAME = { iwad: 'freedoom2', mode: 'dm', map: 1, mapName: 'MAP01', skill: 2, fraglimit: 10, timelimit: 0 };
const everyone = [];

try {
  // ---- rooms ------------------------------------------------------------------------------------
  const cors = await fetch(`${SERVER}/lobbies`, { headers: { Origin: 'http://localhost:5173' } });
  ok(cors.headers.get('access-control-allow-origin') === 'http://localhost:5173', 'CORS allows localhost on any port');
  const bad = await fetch(`${SERVER}/lobbies`, { headers: { Origin: 'https://evil.example' } });
  ok(!bad.headers.get('access-control-allow-origin'), 'and not other pages');

  const made = await make({ access: 'public', name: "Ann's game", game: GAME });
  ok(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/.test(made.code), 'a room is made: ' + made.code);
  const ann = person(made.code, 'Ann');
  everyone.push(ann);
  await ann.opened;
  ok(await ann.until(() => ann.room && ann.room.host === ann.you), 'the first in is the host');
  ok(ann.peer === 0, 'and is peer 0');
  ok(ann.room.game && ann.room.game.iwad === 'freedoom2' && ann.room.game.mode === 'dm', 'the room has the game it was made with');
  const bob = person(made.code, 'Bob');
  everyone.push(bob);
  await bob.opened;
  ok(await bob.until(() => bob.you && bob.peer > 0), 'the second gets a peer of their own: ' + bob.peer);
  ok(await ann.until(() => ann.room.members.length === 2 && ann.got.some((m) => m.type === 'joined' && m.name === 'Bob' && m.member === bob.you)), 'the host sees them join');

  ann.send({ type: 'settings', name: 'Ann DM', game: { ...GAME, map: 7, mapName: 'MAP07' } });
  ok(await bob.until(() => bob.room.name === 'Ann DM' && bob.room.game.map === 7), 'the host changes the game; everyone sees');
  bob.send({ type: 'settings', game: { ...GAME, map: 3 } });
  await sleep(200);
  ok(ann.room.game.map === 7, 'only the host changes it');
  ann.send({ type: 'settings', game: { iwad: 'freedoom2', mode: 'dm', map: 1, junk: 'x'.repeat(50), evil: '<script>' } });
  ok(await bob.until(() => bob.room.game.map === 1), 'settings are accepted');
  ok(bob.room.game.junk === undefined && bob.room.game.evil === undefined, 'with unknown fields dropped');

  await sleep(1300);
  let rooms = await listed();
  let entry = rooms.find((r) => r.code === made.code);
  ok(entry && entry.hostName === 'Ann' && entry.players === 2 && entry.maxPlayers === 4 && entry.game.iwad === 'freedoom2' && entry.inGame === false && entry.customWads === false && 'hostRtt' in entry && 'country' in entry,
    'the master server lists it: ' + JSON.stringify(entry));
  ok((await (await fetch(`${SERVER}/lobbies?q=ann%20freedoom2`)).json()).rooms.some((r) => r.code === made.code), 'a search finds it by host and game');
  ok(!(await (await fetch(`${SERVER}/lobbies?q=nothinglikethis`)).json()).rooms.some((r) => r.code === made.code), 'and not by other words');
  const info = await (await fetch(`${SERVER}/rooms/${made.code}`)).json();
  ok(info.exists && info.players === 2 && info.maxPlayers === 4 && info.customWads === false, 'a room answers for itself');
  ok(ann.room.slots.length === 4 && ann.room.slots[0].kind === 'human' && ann.room.slots[0].member === ann.you && ann.room.slots[1].member === bob.you && ann.room.slots[2].kind === 'empty',
    'slots: the host first, then the joiner, the rest empty');
  ann.send({ type: 'settings', botQuota: 2 });
  ok(await bob.until(() => bob.room.botQuota === 2 && bob.room.slots[2].kind === 'bot' && bob.room.slots[3].kind === 'bot'), 'a bot quota fills the free slots with bots');
  ann.send({ type: 'settings', botQuota: 1 });
  ok(await bob.until(() => bob.room.slots[2].kind === 'bot' && bob.room.slots[3].kind === 'empty'), 'and a lower one takes them away');
  const UP = { sha1: 'ab'.repeat(20), name: 'MINE.WAD', size: 1234, title: 'Mine', author: 'Me', source: 'upload', catalogId: null };
  ann.send({ type: 'settings', game: { ...GAME, wads: [UP] } });
  ok(await bob.until(() => bob.room.customWads === true && bob.room.members.find((m) => m.id === bob.you).missing.wads[0] === UP.sha1), 'an uploaded WAD: customWads, and who lacks it');
  await sleep(1300);
  ok((await listed()).find((r) => r.code === made.code).customWads === true, 'the list marks it too');
  bob.send({ type: 'wadreq', sha1: UP.sha1 });
  ok(await ann.until(() => ann.got.some((m) => m.type === 'wadreq' && m.sha1 === UP.sha1 && m.member === bob.you && m.peer === bob.peer)), 'a WAD request goes to the host');
  ann.ws.send(new Uint8Array([253, bob.peer, 1, 2, 3]));
  ok(await bob.until(() => bob.packets.some((p) => p[0] === 253 && p[1] === 0 && p[4] === 3)), 'a WAD frame from the host reaches the member, in the lobby');
  bob.packets.length = 0;
  bob.ws.send(new Uint8Array([253, 0, 9, 9]));
  await sleep(200);
  ok(!ann.packets.length, 'members cannot send WAD frames');
  bob.send({ type: 'wadreq', sha1: 'cd'.repeat(20) });
  ok(await bob.until(() => bob.got.some((m) => m.type === 'wadfail')), 'a WAD that is not the game\'s is refused');
  bob.send({ type: 'have', iwads: [], wads: [UP.sha1] });
  ok(await ann.until(() => !ann.room.members.find((m) => m.id === bob.you).missing.wads.length), 'a member says it has the WAD now');
  ann.send({ type: 'settings', botQuota: 0, game: GAME });
  await bob.until(() => bob.room.botQuota === 0 && !bob.room.customWads);
  bob.send({ type: 'chat', text: 'hello\u0007 there' });
  ok(await ann.until(() => ann.got.some((m) => m.type === 'chat' && m.from === bob.you && m.name === 'Bob' && m.text === 'hello there' && m.slot === 1)), 'chat reaches everyone, with the slot');
  bob.send({ type: 'chat', text: 'x'.repeat(500) });
  ok(await ann.until(() => ann.got.some((m) => m.type === 'chat' && m.text.length === 120)), 'long chat is cut');

  // ---- privacy ----------------------------------------------------------------------------------
  const locked = await make({ access: 'password', password: 'sesame', name: 'Locked', game: GAME });
  const kim = person(locked.code, 'Kim');
  everyone.push(kim);
  await kim.opened;
  ok(await kim.until(() => kim.you), 'the maker of a password room is let in');
  const eve = person(locked.code, 'Eve', { password: 'wrong' });
  everyone.push(eve);
  await eve.opened;
  ok(await eve.until(() => eve.got.some((m) => m.type === 'error' && m.reason === 'password') && eve.closed === 4001), 'a wrong password is turned away');
  const lee = person(locked.code, 'Lee', { password: 'sesame' });
  everyone.push(lee);
  await lee.opened;
  ok(await lee.until(() => lee.you), 'the right password gets in');

  const secret = await make({ access: 'invite', name: 'Secret', game: GAME });
  const sid = person(secret.code, 'Sid');
  everyone.push(sid);
  await sid.opened;
  await sid.until(() => sid.you);
  const sue = person(secret.code, 'Sue');
  everyone.push(sue);
  await sue.opened;
  ok(await sue.until(() => sue.you), 'an invite-only room is joined by its code');
  await sleep(1300);
  rooms = await listed();
  ok(!rooms.some((r) => r.code === secret.code), 'and is never listed');
  ok(rooms.some((r) => r.code === locked.code && r.access === 'password'), 'a password room is listed, as one');
  kim.send({ type: 'access', access: 'invite' });
  await sleep(1300);
  rooms = await listed();
  ok(!rooms.some((r) => r.code === locked.code), 'a room made invite-only leaves the list');

  // ---- full -------------------------------------------------------------------------------------
  const cat = person(made.code, 'Cat');
  const dan = person(made.code, 'Dan');
  everyone.push(cat, dan);
  await Promise.all([cat.opened, dan.opened]);
  await cat.until(() => cat.you);
  await dan.until(() => dan.you);
  const fay = person(made.code, 'Fay');
  everyone.push(fay);
  await fay.opened;
  ok(await fay.until(() => fay.got.some((m) => m.type === 'error' && m.reason === 'full')), 'a fifth player is turned away (4 players)');
  ann.send({ type: 'kick', member: dan.you });
  ok(await dan.until(() => dan.got.some((m) => m.type === 'kicked')), 'the host kicks');
  const dan2 = person(made.code, 'Dan', { token: dan.token });
  everyone.push(dan2);
  await dan2.opened;
  ok(await dan2.until(() => dan2.got.some((m) => m.type === 'kicked')), 'and the kicked do not come back');
  cat.send({ type: 'leave' });
  ok(await ann.until(() => ann.room.members.length === 2 && ann.got.some((m) => m.type === 'left' && m.name === 'Cat')), 'a player leaves');
  const two = person(made.code, 'Duo', { players: 3 });
  everyone.push(two);
  await two.opened;
  ok(await two.until(() => two.got.some((m) => m.type === 'error' && m.reason === 'full') && two.closed === 4002), 'a member with 3 local players does not fit beside 2');

  // ---- bots never fill a room ------------------------------------------------------------------
  // (only people count toward the limit: a player who comes takes a bot's slot, in the lobby or
  // in a game under way, and the bot comes back when they leave)
  const kinds = (p) => (p.room?.slots || []).map((s) => s.kind[0]).join('');
  const botRoom = await make({ access: 'public', name: 'Bot room', game: GAME, botQuota: 3 });
  const bea = person(botRoom.code, 'Bea');
  everyone.push(bea);
  await bea.opened;
  ok(await bea.until(() => bea.you && kinds(bea) === 'hbbb'), 'a room with 3 bots: the host and three bots (' + kinds(bea) + ')');
  await sleep(1300);
  const bEntry = (await listed()).find((r) => r.code === botRoom.code);
  ok(bEntry && bEntry.players === 1 && bEntry.humans === 1 && bEntry.bots === 3 && bEntry.maxPlayers === 4,
    'the list counts only people toward the limit, the bots beside them: ' + JSON.stringify(bEntry && { players: bEntry.players, bots: bEntry.bots }));
  const bInfo = await (await fetch(`${SERVER}/rooms/${botRoom.code}`)).json();
  ok(bInfo.players === 1 && bInfo.bots === 3, 'and so does the room itself');
  const ben = person(botRoom.code, 'Ben', { players: 2 });
  everyone.push(ben);
  await ben.opened;
  ok(await ben.until(() => ben.you && kinds(ben) === 'hhhb'), 'a splitscreen pair joins a lobby full of bots: two bots make way (' + kinds(ben) + ')');
  ben.send({ type: 'ready', ready: true });
  await bea.until(() => bea.room.members.length === 2 && bea.room.members.every((m) => m.ready));
  bea.send({ type: 'start' });
  ok(await ben.until(() => ben.start && ben.room?.inGame), 'the game starts');
  const bo = person(botRoom.code, 'Bo');
  everyone.push(bo);
  await bo.opened;
  ok(await bo.until(() => bo.start && bo.start.dropin && bo.start.slots.filter((s) => s.kind === 'human').length === 4 && !bo.start.slots.some((s) => s.kind === 'bot')),
    'a player joining the game under way is not refused as full: it takes the last bot\'s slot');
  bo.send({ type: 'leave' });
  ok(await bea.until(() => bea.room.inGame && kinds(bea) === 'hhhb'), 'and the bot comes back when they leave (' + kinds(bea) + ')');
  ben.send({ type: 'leave' });
  ok(await bea.until(() => bea.room.inGame && kinds(bea) === 'hbbb'), 'up to the quota (' + kinds(bea) + ')');
  bea.send({ type: 'leave' });

  // ---- the game ---------------------------------------------------------------------------------
  ann.send({ type: 'start' });
  ok(await ann.until(() => ann.got.some((m) => m.type === 'error' && m.reason === 'not ready')), 'the host cannot start before everyone is ready');
  ok(ann.room.readyUp === true, 'a new room: Start: Everyone ready');
  bob.send({ type: 'settings', readyUp: false });
  await sleep(200);
  ok(ann.room.readyUp === true, "only the host changes Start");
  ann.send({ type: 'settings', readyUp: false });
  ok(await bob.until(() => bob.room.readyUp === false), "the host makes Start the host's call: everyone sees it");
  ann.send({ type: 'settings', readyUp: true });
  ok(await bob.until(() => bob.room.readyUp === true), 'and back to Everyone ready');
  bob.send({ type: 'start' });
  bob.send({ type: 'ready', ready: true });
  ok(await ann.until(() => ann.room.members.find((m) => m.id === bob.you).ready), 'a player says they are ready');
  await sleep(100);
  ok(!bob.start, 'only the host starts');
  // packets before the game are not relayed
  ann.ws.send(new Uint8Array([bob.peer, 9, 9, 9]));
  await sleep(200);
  ok(bob.packets.length === 0, 'no packets go before the game starts');
  ann.send({ type: 'start' });
  ok(await bob.until(() => bob.start && bob.start.players.length === 2 && bob.start.game.iwad === 'freedoom2'), 'the game starts, with its players and game');
  ok(bob.start.players.find((p) => p.id === ann.you).peer === 0, 'the host is peer 0 in it');
  ok(await bob.until(() => bob.room.phase === 'playing'), 'the room is playing');
  // host -> member
  ann.ws.send(new Uint8Array([bob.peer, 1, 2, 3, 4]));
  ok(await bob.until(() => bob.packets.length === 1), 'a packet from the host reaches the member');
  ok(bob.packets[0][0] === 0 && bob.packets[0].length === 5 && bob.packets[0][4] === 4, 'marked as from the host (peer 0), intact');
  // member -> host
  bob.ws.send(new Uint8Array([0, 7, 7]));
  ok(await ann.until(() => ann.packets.length === 1), "a member's packet reaches the host");
  ok(ann.packets[0][0] === bob.peer && ann.packets[0][1] === 7, "marked with the member's peer");
  // member -> member: never
  bob.ws.send(new Uint8Array([5, 1]));
  await sleep(200);
  ok(ann.packets.length === 1, 'a member cannot address anyone but the host');
  // a burst over the limit is cut, not relayed whole
  for (let i = 0; i < 400; i++) bob.ws.send(new Uint8Array([0, i & 255]));
  await sleep(500);
  ok(ann.packets.length > 100 && ann.packets.length <= 202, 'a flood is cut at the rate limit: ' + (ann.packets.length - 1) + ' of 400 relayed');
  // the host to everyone in the game
  ann.ws.send(new Uint8Array([255, 5, 6]));
  ok(await bob.until(() => bob.packets.some((p) => p[0] === 0 && p[1] === 5)), 'a packet from the host to everyone (255) reaches the member');
  // drop-in: a splitscreen member with two players joins the game under way
  const gil = person(made.code, 'Gil', { players: 2 });
  everyone.push(gil);
  await gil.opened;
  ok(await gil.until(() => gil.start && gil.start.dropin && gil.start.slots[2].member === gil.you && gil.start.slots[3].member === gil.you && gil.start.slots[3].local === 1),
    'a member joins the game under way: its two players take slots 3 and 4');
  ok(await ann.until(() => ann.room.members.find((m) => m.id === gil.you)?.playing), 'and is in the game');
  ann.ws.send(new Uint8Array([gil.peer, 77]));
  ok(await gil.until(() => gil.packets.some((p) => p[1] === 77)), 'and gets its packets');
  await sleep(1300);
  entry = (await listed()).find((r) => r.code === made.code);
  ok(entry && entry.inGame && entry.players === 4, 'the list shows it playing and full, still listed');
  gil.send({ type: 'leave' });
  ok(await ann.until(() => !ann.room.members.some((m) => m.id === gil.you) && ann.room.inGame && ann.room.slots[2].kind === 'empty'), 'a member leaves the game under way: the room stays, its slots free up');
  ann.send({ type: 'settings', botQuota: 1 });
  ok(await bob.until(() => bob.room.slots[2].kind === 'bot' && bob.room.slots[3].kind === 'empty'), 'a bot quota in a game fills a free slot');
  const hal = person(made.code, 'Hal');
  everyone.push(hal);
  await hal.opened;
  ok(await hal.until(() => hal.start && hal.start.slots[3].member === hal.you && hal.start.slots[2].kind === 'bot'), 'a joiner takes an empty slot before a bot\'s');
  const ivy = person(made.code, 'Ivy');
  everyone.push(ivy);
  await ivy.opened;
  ok(await ivy.until(() => ivy.start && ivy.start.slots[2].member === ivy.you), 'and a bot\'s when nothing else is free');
  ivy.send({ type: 'leavegame' });
  ok(await ann.until(() => ann.room.slots[2].kind === 'bot' && ann.room.members.some((m) => m.id === ivy.you && !m.playing)), 'a member leaves just the game: a bot takes the slot back');
  ivy.send({ type: 'joingame' });
  ok(await ivy.until(() => ivy.got.filter((m) => m.type === 'start').length === 2 && ivy.room.slots[2].member === ivy.you), 'and comes back into it');
  hal.send({ type: 'leave' });
  ivy.send({ type: 'leave' });
  await ann.until(() => ann.room.members.length === 2);
  // reconnect by token keeps the place
  bob.ws.close();
  await sleep(300);
  const bob2 = person(made.code, 'Bob', { token: bob.token });
  everyone.push(bob2);
  await bob2.opened;
  ok(await bob2.until(() => bob2.you === bob.you && bob2.peer === bob.peer), 'a dropped player comes back as themselves');
  ann.ws.send(new Uint8Array([bob.peer, 42]));
  ok(await bob2.until(() => bob2.packets.length === 1 && bob2.packets[0][1] === 42), 'and gets the game again');
  ann.send({ type: 'ended' });
  ok(await bob2.until(() => bob2.room.phase === 'lobby' && !bob2.room.inGame && !bob2.room.members.find((m) => m.id === bob.you).ready), 'the host ends the game: back to the lobby, not ready');

  // ---- commercial IWADs: never sent, so without one, no way in ------------------------------
  const IW = 'ef'.repeat(20);
  const comm = await make({ access: 'public', name: 'Doom 2 game', game: { iwad: 'doom2', iwadSha1: IW, commercial: true, mode: 'coop', map: 1 } });
  const cam = person(comm.code, 'Cam', { have: { iwads: [IW], wads: [] } });
  everyone.push(cam);
  await cam.opened;
  await cam.until(() => cam.you);
  const nia = person(comm.code, 'Nia', { have: { iwads: [], wads: [] } });
  everyone.push(nia);
  await nia.opened;
  ok(await nia.until(() => nia.got.some((m) => m.type === 'error' && m.reason === 'iwad' && m.need && m.need.sha1 === IW && m.need.iwad === 'doom2') && nia.closed === 4006),
    'a member without the commercial IWAD is refused (error iwad, then close 4006)');
  const ola = person(comm.code, 'Ola', { have: { iwads: [IW], wads: [] } });
  everyone.push(ola);
  await ola.opened;
  ok(await ola.until(() => ola.you), 'one with it gets in');
  cam.send({ type: 'settings', game: GAME });
  await ola.until(() => ola.room.game.iwad === 'freedoom2');
  const pat = person(comm.code, 'Pat', { have: { iwads: [], wads: [] } });
  everyone.push(pat);
  await pat.opened;
  await pat.until(() => pat.you);
  cam.send({ type: 'settings', game: { iwad: 'doom2', iwadSha1: IW, commercial: true, mode: 'coop', map: 1 } });
  ok(await cam.until(() => cam.room.members.find((m) => m.id === pat.you)?.missing.iwad === true), 'the host switches to a commercial IWAD: who lacks it is shown missing');
  ola.send({ type: 'ready', ready: true });
  pat.send({ type: 'ready', ready: true });
  await cam.until(() => cam.room.members.every((m) => m.ready));
  cam.send({ type: 'start' });
  ok(await cam.until(() => cam.got.some((m) => m.type === 'error' && m.reason === 'iwad mismatch')) && !cam.room.inGame, 'and the start is refused: iwad mismatch');
  cam.send({ type: 'leave' });

  // ---- the host leaves: the next member is the host ----------------------------------------
  ann.send({ type: 'leave' });
  ok(await bob2.until(() => bob2.got.some((m) => m.type === 'host' && m.member === bob2.you) && bob2.room.host === bob2.you
    && bob2.room.members.find((m) => m.id === bob2.you)?.peer === 0), 'the host leaves: the next member is the host (peer 0), the room stays');
  await sleep(1300);
  entry = (await listed()).find((r) => r.code === made.code);
  ok(entry && entry.hostName === 'Bob', 'and the list shows the new host');
  const kip = person(made.code, 'Kip');
  everyone.push(kip);
  await kip.opened;
  await kip.until(() => kip.you);
  kip.send({ type: 'ready', ready: true });
  await bob2.until(() => bob2.room.members.length === 2 && bob2.room.members.every((m) => m.ready));
  bob2.send({ type: 'start' });
  ok(await kip.until(() => kip.start), 'a new game');
  bob2.ws.close();    // (the connection lost, no goodbye)
  ok(await kip.until(() => kip.room.host === kip.you && kip.room.inGame && kip.got.some((m) => m.type === 'host'), 8000),
    'the host of a game drops without a word: within seconds the next one playing is the host, the game goes on');
  kip.send({ type: 'leave' });
  await sleep(1300);
  ok(!(await listed()).some((r) => r.code === made.code), 'the last one leaves: the room leaves the list');
  const gone = await (await fetch(`${SERVER}/rooms/${made.code}`)).json();
  ok(gone.exists === false, 'and is gone');

  // ---- Ultra Nightmare's death ghosts -----------------------------------------------------------
  const gpost = async (path, body, origin = ORIGIN) => {
    const r = await fetch(SERVER + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify(body) });
    return { status: r.status, j: await r.json().catch(() => ({})) };
  };
  const token = async (iwad = 'doom1') => (await gpost('/ghosts/start', { iwad })).j.token;
  const death = async (extra = {}) => gpost('/ghosts', { token: await token(extra.iwad), name: 'Vio', iwad: 'doom1', map: 'E1M3', x: 1056, y: -3616, angle: 90, secs: 2, ...extra });
  const ghostsOf = async (iwad, map) => (await (await fetch(`${SERVER}/ghosts?iwad=${iwad}&map=${map}`)).json());
  const g1 = await death();
  ok(g1.status === 200 && g1.j.stored && g1.j.shown, 'ghosts: a death is stored');
  const list1 = await ghostsOf('doom1', 'E1M3');
  ok(list1.ghosts.length === 1 && list1.ghosts[0].name === 'Vio' && list1.ghosts[0].x === 1056 && list1.ghosts[0].secs === 2, 'ghosts: GET gives it back');
  ok((await ghostsOf('doom1', 'E1M4')).ghosts.length === 0, 'ghosts: other maps keep their own');
  const t1 = await token();
  ok((await gpost('/ghosts', { token: t1, name: 'Vio', iwad: 'doom1', map: 'E1M3', x: 0, y: 0, angle: 0, secs: 1 })).status === 200
    && (await gpost('/ghosts', { token: t1, name: 'Vio', iwad: 'doom1', map: 'E1M3', x: 0, y: 0, angle: 0, secs: 1 })).status === 403, 'ghosts: a token works once');
  ok((await death({ secs: 3600 })).status === 400, 'ghosts: more time survived than has passed is refused');
  ok((await death({ x: 40000 })).status === 400 && (await death({ map: 'MAP01' })).status === 400 && (await death({ iwad: 'freedm', map: 'MAP01' })).status === 400,
    'ghosts: coordinates out of range, a map of the wrong kind and FreeDM are refused');
  ok((await gpost('/ghosts', { token: 'x', name: 'Vio', iwad: 'doom1', map: 'E1M3', x: 0, y: 0, angle: 0, secs: 1 }, 'https://evil.example')).status === 403, 'ghosts: other pages are refused');
  ok((await gpost('/ghosts', { token: '1.2.3', name: 'Vio', iwad: 'doom1', map: 'E1M3', x: 0, y: 0, angle: 0, secs: 1 })).status === 403, 'ghosts: a made-up token is refused');
  const r1 = await death({ name: 'Z0rp L0rd', map: 'E1M5' });
  const r2 = await death({ name: 'b_l_a_r_g', map: 'E1M5' });
  const r3 = await death({ name: 'g n u', map: 'E1M5' });
  const a1 = await death({ name: 'Zorpington', map: 'E1M5' });
  const a2 = await death({ name: 'Gnus Gnome', map: 'E1M5' });
  const list5 = await ghostsOf('doom1', 'E1M5');
  ok(r1.status === 200 && r1.j.stored && !r1.j.shown && !r2.j.shown && !r3.j.shown, 'names: outside the rules (with digits, separators, spaces), counted without the name');
  ok(a1.j.shown && a2.j.shown, 'names: words that merely contain a rule word pass');
  ok(list5.deaths === 5 && list5.ghosts.length === 2 && list5.ghosts.every((g) => ['Zorpington', 'Gnus Gnome'].includes(g.name)), 'names: GET has only the named ghosts, and every death counted');
  const rnd = await death({ rando: true, map: 'E1M6', x: undefined, y: undefined, angle: undefined });
  const rnd2 = await death({ rando: true, map: 'E1M6' });
  ok(rnd.status === 200 && !rnd.j.stored && rnd2.status === 200 && !rnd2.j.stored && (await ghostsOf('doom1', 'E1M6')).deaths === 0, 'ghosts: a Randomizer run\'s death is never stored');
  let limited = false;
  for (let i = 0; i < 25 && !limited; i++) limited = (await gpost('/ghosts', { name: 'Vio' })).status === 429;
  ok(limited, 'ghosts: deaths are rate-limited per address');

  // ---- High Scores ------------------------------------------------------------------------------
  const stoken = async (iwad = 'doom1') => (await gpost('/scores/start', { iwad })).j.token;
  const level = async (extra = {}) => gpost('/scores', { kind: 'level', token: await stoken(extra.iwad), name: 'Vio', iwad: 'doom1', map: 'E1M1',
    skill: 2, time: 35 * 3, par: 30, kills: 100, items: 80, secrets: 50, ...extra });
  const match = async (extra = {}) => gpost('/scores', { kind: 'dm', token: await stoken(extra.iwad || 'freedm'), name: 'Vio', iwad: 'freedm', map: 'MAP01',
    frags: 3, deaths: 1, win: true, secs: 4, ...extra });
  const scores = async (q) => (await (await fetch(`${SERVER}/scores?${q}`)).json());
  const admin = (path, body) => fetch(SERVER + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  await sleep(4000);    // (the matches below claim a few seconds)
  const s1 = await level();
  const s2 = await level({ name: 'Ann', time: 35 * 2, map: 'E1M1' });
  const s3 = await level({ name: 'Vio', time: 35 * 2 + 10 });          // Vio's better time
  ok(s1.status === 200 && s1.j.ok && s2.j.ok && s3.j.ok, 'scores: finished levels are taken');
  const lv = await scores('table=level&period=all&iwad=doom1&map=E1M1');
  ok(lv.rows.length === 2 && lv.rows[0].name === 'Ann' && lv.rows[1].name === 'Vio' && lv.rows[1].time === 80 && lv.rows[1].kills === 100 && lv.rows[1].par === 30,
    'scores: the list has each player\'s best time, fastest first');
  const u1 = await level({ un: true, skill: 4, map: 'E1M2' });
  ok(u1.j.ok && (await scores('table=un')).rows.some((r) => r.map === 'E1M2') && !(await scores('table=level')).rows.some((r) => r.map === 'E1M2'), 'scores: Ultra Nightmare finishes have their own table');
  ok((await level({ un: true, skill: 2 })).status === 400, 'scores: Ultra Nightmare means skill 5');
  const m1 = await match();
  const m2 = await match({ win: false, frags: 1, deaths: 3 });
  const m3 = await match({ name: 'Ann', win: true, frags: 4, deaths: 0 });
  const dm = await scores('table=dm&period=all');
  const vio = dm.rows.find((r) => r.name === 'Vio');
  ok(m1.j.ok && m2.j.ok && m3.j.ok && vio && vio.wins === 1 && vio.losses === 1 && vio.frags === 4 && vio.deaths === 4 && vio.kd === 1, 'scores: deathmatch wins, losses and K:D');
  ok((await admin('/scores/admin/backdate', { table: 'level', id: s2.j.id, days: 8 })).ok, 'scores: (test) an entry moved back 8 days');
  const wk = await scores('table=level&period=week&iwad=doom1&map=E1M1'), all = await scores('table=level&period=all&iwad=doom1&map=E1M1');
  ok(wk.period === 'week' && !wk.rows.some((r) => r.name === 'Ann') && all.rows.some((r) => r.name === 'Ann'), 'scores: Weekly leaves out older entries, All Time keeps them');
  ok((await level({ time: 35 * 3600 })).status === 400, 'scores: a level time longer than the run is refused');
  ok((await level({ kills: 101 })).status === 400 && (await level({ secrets: -1 })).status === 400, 'scores: percentages outside 0-100 are refused');
  ok((await level({ time: 10 })).status === 400 && (await level({ map: 'MAP01' })).status === 400 && (await level({ skill: 7 })).status === 400, 'scores: impossible values are refused');
  ok((await match({ frags: 50, secs: 4 })).status === 400, 'scores: more frags than seconds is refused');
  ok((await level({ rando: true })).status === 400 && (await level({ cheats: true })).status === 400 && (await level({ demo: true })).status === 400 && (await level({ choco: true })).status === 400,
    'scores: randomizer, cheat, demo and Chocolate games are refused');
  const t2 = await stoken();
  const once = { kind: 'level', token: t2, name: 'Vio', iwad: 'doom1', map: 'E1M3', skill: 2, time: 35, par: 0, kills: 0, items: 0, secrets: 0 };
  ok((await gpost('/scores', once)).status === 200 && (await gpost('/scores', once)).status === 403, 'scores: a token works once');
  ok((await gpost('/scores', { ...once, token: '123.456.789' })).status === 403, 'scores: a made-up token is refused');
  ok((await gpost('/scores', once, 'https://evil.example')).status === 403, 'scores: other pages are refused');
  const n1 = await level({ name: 'ZoRp', map: 'E1M4' }), n2 = await level({ name: 'B.L.A.R.G', map: 'E1M4' }), n3 = await level({ name: 'Zorpington', map: 'E1M4' });
  const e14 = await scores('table=level&iwad=doom1&map=E1M4');
  ok(n1.status === 400 && n1.j.error === 'name' && n2.status === 400 && n3.j.ok && e14.rows.length === 1 && e14.rows[0].name === 'Zorpington', 'scores: names outside the rules are refused and never stored');
  ok((await admin('/scores/admin', null)).ok && (await fetch(`${SERVER}/scores/admin`, { headers: { Authorization: 'Bearer nope' } })).status === 403
    && (await fetch(`${SERVER}/scores/admin`)).status === 403, 'admin: needs the token');
  ok((await fetch(`${SERVER}/scores/admin/remove`, { method: 'POST', headers: { Authorization: 'Bearer ' + ADMIN.slice(0, -1) + 'x' }, body: '{"name":"Vio"}' })).status === 403, 'admin: a wrong token removes nothing');
  const listed1 = await (await admin('/scores/admin?table=level&name=Vio', null)).json();
  ok(listed1.level.length >= 2 && listed1.level.every((r) => r.name === 'Vio' && r.id), 'admin: lists entries with their ids');
  const byId = await (await admin('/scores/admin/remove', { table: 'level', id: s3.j.id })).json();
  ok(byId.removed === 1 && (await scores('table=level&iwad=doom1&map=E1M1')).rows.find((r) => r.name === 'Vio').time === 105, 'admin: removes one entry by id');
  const byMap = await (await admin('/scores/admin/remove', { table: 'un', iwad: 'doom1', map: 'E1M2' })).json();
  ok(byMap.removed === 1 && !(await scores('table=un')).rows.length, 'admin: wipes a map of a table');
  const byName = await (await admin('/scores/admin/remove', { name: 'Ann' })).json();
  ok(byName.removed >= 2 && !(await scores('table=dm')).rows.some((r) => r.name === 'Ann') && !(await scores('table=level')).rows.some((r) => r.name === 'Ann'), 'admin: removes a player by name, everywhere');
  // the admin tool (tools/scores-admin.mjs) against this server, with this run's token in a temp file
  const tokFile = path.join(os.tmpdir(), `sd-admin-${process.pid}.txt`);
  writeFileSync(tokFile, ADMIN);
  const cli = (...args) => spawnSync(process.execPath, [path.join(ROOT, '..', 'tools', 'scores-admin.mjs'), '--server', SERVER, ...args],
    { env: { ...process.env, SCORES_ADMIN_FILE: tokFile }, encoding: 'utf8', windowsHide: true });
  const cl = cli('list', '--table', 'dm');
  const cr = cli('remove', '--table', 'dm', '--all');
  rmSync(tokFile, { force: true });
  ok(cl.status === 0 && /dm: 2/.test(cl.stdout) && /Vio\tfreedm MAP01/.test(cl.stdout) && cr.status === 0 && /Removed 2\./.test(cr.stdout)
    && !(cl.stdout + cl.stderr + cr.stdout + cr.stderr).includes(ADMIN) && !(await scores('table=dm')).rows.length, 'admin tool: lists and removes, never prints the token');
  let slimited = false;
  for (let i = 0; i < 45 && !slimited; i++) slimited = (await gpost('/scores', { kind: 'level' })).status === 429;
  ok(slimited, 'scores: submissions are rate-limited per address');

  // ---- the owner's log --------------------------------------------------------------------------
  await sleep(9000);   // (settings changes are logged once they settle)
  ok(logged.some((t) => /Ultra Nightmare death: Vio, Doom Shareware E1M3, 0:02/.test(t)), 'log: a death (name, IWAD and map, time)');
  ok(logged.some((t) => /death \(randomizer\)/.test(t)) && logged.some((t) => /\(no name\)/.test(t)), 'log: randomizer deaths marked, names outside the rules left out');
  ok(!logged.some((t) => /z0rp|blarg|b\\_l/i.test(t)) && silent.some((t) => /Ultra Nightmare death/.test(t)), 'log: no such name, deaths are silent');
  ok(logged.some((t) => /Level finished: Vio, Doom Shareware E1M1 in 0:03 \(par 0:30\), HMP, K 100% I 80% S 50%/.test(t))
    && logged.some((t) => /Ultra Nightmare finish: Vio, Doom Shareware E1M2/.test(t)) && logged.some((t) => /Deathmatch: Vio won on FreeDM MAP01, 3 frags, 1 deaths/.test(t)),
    'log: every accepted score');
  ok(!logged.some((t) => /ZoRp|B\.L\.A/.test(t)) && silent.some((t) => /Level finished/.test(t)), 'log: refused scores are not logged; scores are silent');
  const has = (re) => logged.some((t) => re.test(t));
  ok(has(/Room created:.*Ann/), 'log: room created');
  ok(has(/Settings updated/), 'log: settings updated');
  ok(has(/Game started.*2 players.*Ann.*Bob/), 'log: game started');
  ok(has(/Room closed:.*the host left/), 'log: room closed');
  ok(has(/Gil joined the game in/), 'log: a drop-in');
  ok(has(/Gil left in/), 'log: leaving a game under way');
  ok(silent.some((t) => /Gil joined/.test(t)) && !silent.some((t) => /Room created/.test(t)), 'log: joins and leaves are silent messages');
  ok(!logged.some((t) => /sesame/.test(t)), 'log: no passwords');

  // ---- security regressions (test/security.mjs) ------------------------------------------------
  await security({ SERVER, ORIGIN, ok, sleep, everyone, upstream, ADMIN });
} catch (e) {
  failures++;
  console.log('FAIL ' + (e && e.stack || e));
} finally {
  for (const p of everyone) {
    try { p.ws.close(); } catch (e) { /* closed */ }
  }
  hook.close();
  upstream?.server.close();
  upstream?.server.closeAllConnections?.();
  stopWrangler();
  rmSync(STATE, { recursive: true, force: true });
}
console.log(failures ? failures + ' failed' : 'all passed');
process.exit(failures ? 1 : 0);
