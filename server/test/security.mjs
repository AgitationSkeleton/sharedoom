// Security regression tests (docs/SECURITY-REVIEW.md), run by test/run.mjs against the same local
// `wrangler dev`. Each test is named "sec: ..." and fails on the code before its fix.
//
// Addresses: `wrangler dev` takes a request's CF-Connecting-IP as given (on Cloudflare the edge
// writes it), so each test speaks from addresses of its own and per-address limits do not mix.
//
// The WAD proxy never reaches a real idgames mirror or the idgames API here: run.mjs starts the
// fake upstream below (startUpstream) and points IDGAMES_MIRRORS, IDGAMES_API and IDGAMES_INDEX
// at it.

import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';

const BIG = 100 * 1024 * 1024;        // what the fake upstream offers for "huge" files
const CHUNK = Buffer.alloc(64 * 1024, 0x61);

// ---- the fake upstream: an idgames mirror and the idgames API ---------------------------------
export function startUpstream(port) {
  const up = { hits: {}, sent: {}, port };
  const bomb = gzipSync(Buffer.alloc(BIG));       // ~100 KB that unpacks to 100 MB
  const count = (k) => { up.hits[k] = (up.hits[k] || 0) + 1; };
  // A body of BIG bytes with no Content-Length (chunked), counting what really went out.
  const stream = (res, key) => {
    up.sent[key] = 0;
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    let closed = false;
    res.on('close', () => { closed = true; });
    const more = () => {
      while (!closed && up.sent[key] < BIG) {
        up.sent[key] += CHUNK.length;
        if (!res.write(CHUNK)) return res.once('drain', more);
      }
      if (!closed) res.end();
    };
    more();
  };
  up.server = createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/api.php') {
      const id = u.searchParams.get('id'), action = u.searchParams.get('action');
      count('api:' + action + ':' + (id || ''));
      if (action === 'get' && id === '111') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ content: { dir: 'levels/doom2/a-c/', filename: 'nope.zip' } }));
      }
      if (action === 'get' && id === '222') return stream(res, 'api222');
      res.writeHead(500);
      return res.end('no');
    }
    if (u.pathname === '/mirror/levels/doom2/a-c/huge.txt') return stream(res, 'hugetxt');
    if (u.pathname.startsWith('/mirror/themes/')) count('themes:' + u.pathname.slice(15));
    if (u.pathname === '/wotd/megawad.zip') {
      count('wotd');
      // (a stored zip's end record alone: enough for "a zip"; the page unpacks the real one)
      const zip = Buffer.concat([Buffer.from('PK\x05\x06'), Buffer.alloc(18)]);
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(zip.length) });
      return res.end(zip);
    }
    if (u.pathname === '/mirror/ls-laR.gz') {
      count('index');
      res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Length': String(bomb.length) });
      return res.end(bomb);
    }
    res.writeHead(404);
    res.end('not here');
  });
  return new Promise((resolve) => up.server.listen(port, '127.0.0.1', () => resolve(up)));
}

export const upstreamVars = (port) => [
  '--var', `IDGAMES_MIRRORS:http://127.0.0.1:${port}/mirror/`,
  '--var', `IDGAMES_API:http://127.0.0.1:${port}/api.php`,
  '--var', `IDGAMES_INDEX:http://127.0.0.1:${port}/mirror/`,
  '--var', `WOTD_URL:http://127.0.0.1:${port}/wotd/megawad.zip`,
];

// ---- the tests ----------------------------------------------------------------------------------
export async function security({ SERVER, ORIGIN, ok, sleep, everyone, upstream, ADMIN = "" }) {
  const WS = SERVER.replace(/^http/, 'ws');
  let n = 0;
  const ip = (tag) => `10.${tag}.${(n >> 8) & 255}.${n++ & 255}`;

  // A WebSocket to a room from an address; hello unless {hello: false}.
  function sock(code, { name = 'Tester', addr = ip(200), hello = true, ...extra } = {}) {
    const ws = new WebSocket(`${WS}/rooms/${code}/ws`, { headers: { Origin: ORIGIN, 'CF-Connecting-IP': addr } });
    ws.binaryType = 'arraybuffer';
    const p = { ws, got: [], room: null, you: null, closed: null, token: extra.token || 'tok-' + Math.random().toString(36).slice(2) + '-' + n };
    p.opened = new Promise((resolve) => {
      ws.addEventListener('open', () => {
        if (hello) ws.send(JSON.stringify({ type: 'hello', name, ...extra, token: p.token }));
        resolve();
      });
      ws.addEventListener('error', () => resolve());
    });
    ws.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string') return;
      const m = JSON.parse(ev.data);
      p.got.push(m);
      if (m.type === 'welcome') { p.you = m.you; p.room = m.room; }
      if (m.type === 'room') p.room = m.room;
    });
    ws.addEventListener('close', (ev) => { p.closed = ev.code || 1000; });
    p.send = (m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
    p.until = async (fn, ms = 3000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        if (fn()) return true;
        await sleep(20);
      }
      return !!fn();
    };
    everyone.push(p);
    return p;
  }
  const make = async (body, addr = ip(201)) => (await fetch(`${SERVER}/rooms`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'CF-Connecting-IP': addr }, body: JSON.stringify(body),
  })).json();
  const GAME = { iwad: 'freedoom2', mode: 'dm', map: 1 };
  const joined = async (p) => { await p.opened; return p.until(() => p.you); };

  // ---- units: pure functions, imported as they are -------------------------------------------
  const http = await import('../src/http.js');
  const discord = await import('../src/discord.js');
  const names = await import('../src/names.js');
  const net = await import('../../src/online/net.js');

  const env = { ALLOWED_ORIGINS: 'https://doom.viosarcade.xyz,http://localhost:*,http://127.0.0.1:*' };
  ok(http.allowedOrigin(env, 'http://localhost:5173') && http.allowedOrigin(env, 'http://localhost')
    && !http.allowedOrigin(env, 'http://localhost:1@evil.example') && !http.allowedOrigin(env, 'http://localhost:80.evil.example')
    && !http.allowedOrigin(env, 'http://localhost.evil.example') && !http.allowedOrigin(env, 'null') && !http.allowedOrigin(env, 'https://doom.viosarcade.xyz.evil.example'),
  'sec: CORS ":*" entries take a port number only (no userinfo or host tricks), no null origin');
  ok(http.clientIp(new Request('http://x/', { headers: { 'X-Forwarded-For': '1.2.3.4' } })) === '0.0.0.0'
    && http.clientIp(new Request('http://x/', { headers: { 'CF-Connecting-IP': '5.6.7.8', 'X-Forwarded-For': '1.2.3.4' } })) === '5.6.7.8',
  'sec: X-Forwarded-For is never taken as the client address');
  ok(typeof http.ipKey === 'function' && http.ipKey('2001:db8:1:2::5') === http.ipKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')
    && http.ipKey('2001:db8:1:2::5') !== http.ipKey('2001:db8:1:3::5') && http.ipKey('1.2.3.4') === '1.2.3.4' && http.ipKey('::ffff:1.2.3.4') === '1.2.3.4',
  'sec: limits count an IPv6 /64 as one address');
  const cleaned = http.cleanName('Ev\u202Eil\u200B\u2066');
  ok(cleaned === 'Evil' && !/\p{M}{3}/u.test(http.cleanName('Z\u0301\u0302\u0303\u0304\u0305a')),
    'sec: names lose bidi overrides, zero-width characters and towers of combining marks: ' + JSON.stringify(cleaned));
  const pl = discord.plain('a\u202Eb\u0085c\u2028d @everyone [x](https://e.example)');
  ok(!/[\u202E\u0085\u2028\n]/.test(pl) && pl.includes('\\@everyone') && pl.includes('\\[x\\]\\(https\\://e.example\\)'),
    'sec: the Discord log gets one plain line: no bidi or control characters, mentions and links escaped');
  // (a dummy rule set, as run.mjs uses: no real word lists in the repository)
  const rules = { NAME_RULES: JSON.stringify({ strong: ['zorp'], weak: ['gnu'], allow: [] }) };
  const C = String.fromCharCode;
  ok(!names.nameOk(rules, 'z' + C(0x43e) + 'rp') && !names.nameOk(rules, 'z' + C(0x3bf) + 'rp')
    && names.nameOk(rules, 'Vio') && names.nameOk(rules, C(0x41f, 0x430, 0x448, 0x430)),
  'sec: name rules read Cyrillic and Greek lookalikes as Latin');
  ok(net.serverRoot(new URLSearchParams('server=https://evil.example'), 'doom.viosarcade.xyz') === net.DEFAULT_SERVER
    && net.serverRoot(new URLSearchParams('server=http://127.0.0.1:8893/'), 'doom.viosarcade.xyz') === net.DEFAULT_SERVER
    && net.serverRoot(new URLSearchParams('server=http://127.0.0.1:8893/'), '127.0.0.1') === 'http://127.0.0.1:8893',
  'sec: ?server= (which invite links carry) is ignored on the real site (regression: fixed on main by the client review)');

  // ---- rooms ----------------------------------------------------------------------------------
  // room creation from one IPv6 /64, a new address each time
  let statuses = [];
  for (let i = 1; i <= 13; i++) {
    statuses.push((await fetch(`${SERVER}/rooms`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'CF-Connecting-IP': `2001:db8:77:1::${i.toString(16)}` }, body: '{}' })).status);
  }
  ok(statuses.slice(0, 12).every((s) => s === 200) && statuses[12] === 429, 'sec: rooms made from one IPv6 /64 count as one address: ' + statuses.join(','));

  // passwords: guessed slowly
  const locked = await make({ access: 'password', password: 'opensesame', name: 'Vault', game: GAME });
  const owner = sock(locked.code, { name: 'Owner' });
  await joined(owner);
  const guesser = ip(202);
  const tries = [];
  for (let i = 0; i < 7; i++) {
    const g = sock(locked.code, { name: 'Guess', addr: guesser, password: 'guess' + i });
    await g.opened;
    await g.until(() => g.closed);
    tries.push(g.closed);
  }
  const late = sock(locked.code, { name: 'Late', addr: guesser, password: 'opensesame' });
  await late.opened;
  await late.until(() => late.closed || late.you);
  const other = sock(locked.code, { name: 'Other', password: 'opensesame' });
  ok(tries.slice(0, 5).every((c) => c === 4001) && tries.slice(5).every((c) => c === 4007) && late.closed === 4007 && !late.you && (await joined(other)),
    'sec: wrong passwords are limited per address (5 a minute), even the right one waits; others get in: ' + tries.join(','));

  // one socket, two hellos while the password is checked: one member
  await owner.until(() => owner.room.members.length === 2);
  const dbl = sock(locked.code, { name: 'Dbl', hello: false });
  await dbl.opened;
  const before = owner.room.members.length;
  dbl.send({ type: 'hello', name: 'Dbl1', token: 'double-token-one', password: 'opensesame' });
  dbl.send({ type: 'hello', name: 'Dbl2', token: 'double-token-two', password: 'opensesame' });
  await sleep(600);
  ok(owner.room.members.length === before + 1, 'sec: a second hello on one socket adds no second member: ' + (owner.room.members.length - before));

  // pings before hello echo numbers only
  dbl.send({ type: 'ping', t: 'x'.repeat(200) });
  ok(await dbl.until(() => dbl.got.some((m) => m.type === 'pong' && m.t === 0)), 'sec: a ping echoes only a number');

  // kicks: by token and address
  const pub = await make({ name: 'Kicks', game: GAME });
  const hostAddr = ip(203);
  const boss = sock(pub.code, { name: 'Boss', addr: hostAddr });
  await joined(boss);
  const pestAddr = ip(203);
  const pest = sock(pub.code, { name: 'Pest', addr: pestAddr });
  await joined(pest);
  const lan = sock(pub.code, { name: 'Lan', addr: hostAddr });
  await joined(lan);
  boss.send({ type: 'kick', member: pest.you });
  await pest.until(() => pest.closed);
  boss.send({ type: 'kick', member: lan.you });
  await lan.until(() => lan.closed);
  const pest2 = sock(pub.code, { name: 'Pest', addr: pestAddr });
  await pest2.opened;
  await pest2.until(() => pest2.closed || pest2.you);
  const lan2 = sock(pub.code, { name: 'Lan2', addr: hostAddr });
  const fresh = sock(pub.code, { name: 'Fresh' });
  ok(pest2.closed === 4003 && !pest2.you && (await joined(lan2)) && (await joined(fresh)),
    'sec: a kicked player cannot come back with a new token from the same address (the host\'s own address excepted)');
  lan2.send({ type: 'leave' });
  await boss.until(() => !boss.room.members.some((m) => m.id === lan2.you));

  // non-hosts cannot run the room; nothing secret in what others see
  fresh.send({ type: 'kick', member: boss.you });
  fresh.send({ type: 'access', access: 'invite' });
  fresh.send({ type: 'settings', name: 'Hijacked', botQuota: 3 });
  fresh.send({ type: 'start' });
  await sleep(400);
  const seen = JSON.stringify(fresh.room) + JSON.stringify(await (await fetch(`${SERVER}/lobbies`)).json()) + JSON.stringify(await (await fetch(`${SERVER}/rooms/${pub.code}`)).json());
  ok(boss.room.members.some((m) => m.id === boss.you) && boss.room.access === 'public' && boss.room.name === 'Kicks' && !boss.room.inGame,
    'sec: a member cannot kick, change access or settings, or start (regression)');
  ok(![boss.token, fresh.token, hostAddr, pestAddr, 'opensesame'].some((s) => seen.includes(s)) && !/"ip"|passHash|banned/.test(seen),
    'sec: room views, the list and room info carry no tokens, addresses or passwords (regression)');

  // chat budget carries over a reconnection
  const talk = sock(pub.code, { name: 'Talk' });
  await joined(talk);
  for (let i = 0; i < 5; i++) talk.send({ type: 'chat', text: 'one ' + i });
  await sleep(150);
  talk.ws.close();
  await sleep(150);
  const talk2 = sock(pub.code, { name: 'Talk', token: talk.token });
  await joined(talk2);
  for (let i = 0; i < 5; i++) talk2.send({ type: 'chat', text: 'two ' + i });
  await sleep(500);
  const chats = boss.got.filter((m) => m.type === 'chat' && m.from === talk.you).length;
  ok(chats === 5, 'sec: the chat limit (5 in 5 s) carries over a reconnection: ' + chats + ' of 10 relayed');

  // invisible characters in names and chat
  const bidi = sock(pub.code, { name: 'Ev\u202Eil\u200B' });
  await joined(bidi);
  bidi.send({ type: 'chat', text: 'hi\u202E there\u2066' });
  ok(await boss.until(() => boss.got.some((m) => m.type === 'chat' && m.from === bidi.you && m.text === 'hi there' && m.name === 'Evil')),
    'sec: bidi overrides and zero-width characters are taken out of names and chat');

  // games: known IWADs, WAD names without paths
  const odd = await make({ name: 'Odd', game: { iwad: 'constructor', mode: 'coop' } });
  const oddInfo = await (await fetch(`${SERVER}/rooms/${odd.code}`)).json();
  ok(oddInfo.exists && oddInfo.game === null, 'sec: a game on an IWAD the pages do not know is refused');
  boss.send({ type: 'settings', game: { ...GAME, wads: [
    { sha1: 'ab'.repeat(20), name: '../sub/doom2 x.wad', source: 'upload', size: 10, bundled: '../limewar.wad', idgames: 'levels/doom2/../../etc/x' },
    { sha1: 'cd'.repeat(20), name: 'GOOD.WAD', source: 'catalog', size: 10, idgames: { path: 'levels/doom2/deathmatch/d-f/dwango8' } },
  ] } });
  ok(await fresh.until(() => fresh.room.game.wads?.length === 2), 'sec: (the host sets a game with an uploaded WAD)');
  const [w1, w2] = fresh.room.game.wads;
  ok(w1.name === 'subdoom2x.wad' && w1.bundled === 'limewar.wad' && w1.idgames === undefined && w2.name === 'GOOD.WAD' && w2.idgames?.path === 'levels/doom2/deathmatch/d-f/dwango8',
    'sec: a WAD\'s name in a room is a plain file name and its idgames path a level path, never ".." or a path: ' + JSON.stringify([w1.name, w1.bundled, w1.idgames]));

  // sockets that never say hello
  const quiet = await make({ name: 'Quiet', game: GAME });
  const qhost = sock(quiet.code, { name: 'Q' });
  await joined(qhost);
  const silentOnes = [];
  for (let i = 0; i < 20; i++) silentOnes.push(sock(quiet.code, { hello: false }));
  await Promise.all(silentOnes.map((s) => s.opened));
  await sleep(500);
  const busy = silentOnes.filter((s) => s.closed === 4008).length;
  ok(busy >= 4, 'sec: a room keeps at most 16 sockets waiting for their hello: ' + busy + ' of 20 turned away');
  await sleep(10500);
  ok(silentOnes.every((s) => s.closed), 'sec: a socket that never says hello is closed after 10 s');
  ok(qhost.closed === null && qhost.room.members.length === 1, 'sec: (and the room and its host are fine)');

  // ---- High Scores and ghosts ------------------------------------------------------------------
  const post = async (p, body, addr, headers = {}) => (await fetch(SERVER + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'CF-Connecting-IP': addr, ...headers }, body: JSON.stringify(body),
  })).status;
  statuses = [];
  for (let i = 1; i <= 41; i++) statuses.push(await post('/scores', { kind: 'level' }, `2001:db8:88:2::${i.toString(16)}`));
  ok(statuses.slice(0, 40).every((s) => s === 400) && statuses[40] === 429, 'sec: score submissions from one IPv6 /64 count as one address: ' + statuses.slice(38).join(','));
  statuses = [];
  for (let i = 1; i <= 21; i++) statuses.push(await post('/ghosts', { name: 'x' }, `2001:db8:88:3::${i.toString(16)}`));
  ok(statuses[20] === 429, 'sec: ghost deaths from one IPv6 /64 count as one address: ' + statuses.slice(19).join(','));
  const admin = async (auth, origin = ORIGIN) => (await fetch(`${SERVER}/scores/admin?table=level`, { headers: { Origin: origin, 'CF-Connecting-IP': ip(220), ...(auth ? { Authorization: auth } : {}) } })).status;
  ok((await admin(null)) === 403 && (await admin('Bearer wrong')) === 403 && (await admin('Bearer ' + ADMIN.slice(0, -1))) === 403
    && (await admin('Basic ' + ADMIN)) === 403 && (await admin('Bearer ' + ADMIN)) === 200,
  'sec: the scores admin routes take only the exact bearer token (regression)');
  ok((await post('/scores/admin/remove', { table: 'level', all: true }, ip(220))) === 403 && (await post('/scores/admin/backdate', { table: 'level', id: 1, days: 9 }, ip(220))) === 403,
    'sec: admin remove and backdate refuse without the token (regression)');
  const pre = await fetch(`${SERVER}/scores/admin`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Headers': 'authorization' } });
  ok(!pre.headers.get('access-control-allow-origin') && !/authorization/i.test(pre.headers.get('access-control-allow-headers') || ''),
    'sec: no other page may send the admin token cross-origin (regression)');

  // ---- the WAD proxy ---------------------------------------------------------------------------
  const bad = await fetch(`${SERVER}/wads/idgames/%E0%A4%A`);
  const badText = await bad.text();
  ok(bad.status === 400 && !/URI|malformed|stack/i.test(badText), 'sec: a broken escape is a 400 with no internals: ' + bad.status + ' ' + badText);
  if (!upstream) {
    ok(true, 'sec: (WAD proxy tests skipped: no fake upstream with an outside SERVER)');
    return;
  }
  const dlAddr = ip(210);
  for (let i = 0; i < 25; i++) await fetch(`${SERVER}/wads/idgames/111`, { headers: { 'CF-Connecting-IP': dlAddr } });
  ok((upstream.hits['api:get:111'] || 0) <= 20, 'sec: idgames ids are rate-limited before the idgames API is asked: ' + upstream.hits['api:get:111'] + ' of 25 asked');

  const txt = await fetch(`${SERVER}/wads/idgames/levels/doom2/a-c/huge?txt=1`, { headers: { 'CF-Connecting-IP': ip(211) } });
  const body = await txt.text();
  await sleep(300);
  ok(txt.status === 200 && body.length <= 200000 && upstream.sent.hugetxt < 16 * 1024 * 1024,
    'sec: an idgames text file is read only up to its cap, not whole: ' + Math.round(upstream.sent.hugetxt / 1048576) + ' MB of 100 sent');

  const api = await fetch(`${SERVER}/wads/idgames/222`, { headers: { 'CF-Connecting-IP': ip(212) } });
  await api.text();
  await sleep(300);
  ok(api.status === 404 && upstream.sent.api222 < 16 * 1024 * 1024, 'sec: an idgames API reply is read only up to its cap: ' + Math.round(upstream.sent.api222 / 1048576) + ' MB of 100 sent');

  const bomb = await fetch(`${SERVER}/wads/search?q=zzzz`, { headers: { 'CF-Connecting-IP': ip(213) } });
  const bombJ = await bomb.json().catch(() => ({}));
  ok(upstream.hits.index === 1 && bomb.status === 502 && bombJ.error === 'upstream', 'sec: the mirror\'s file list is unpacked with a cap (a gzip bomb is refused): ' + bomb.status);
  // themes folders (H2H-Xmas: themes/xmas) go to the mirrors like levels; other top folders never
  await (await fetch(`${SERVER}/wads/idgames/themes/xmas/h2h-xmas`, { headers: { 'CF-Connecting-IP': ip(214) } })).text();
  const port = await fetch(`${SERVER}/wads/idgames/source/zdoom/zdoom`, { headers: { 'CF-Connecting-IP': ip(214) } });
  await port.text();
  ok((upstream.hits['themes:xmas/h2h-xmas.zip'] || 0) >= 1 && port.status === 400, 'idgames themes paths are fetched, other folders refused: ' + port.status);
  // the Wad of the Day: a zip passes, kept a while (one upstream fetch for two asks); not an open proxy
  const wd1 = await fetch(`${SERVER}/wads/wotd`, { headers: { Origin: ORIGIN, 'CF-Connecting-IP': ip(215) } });
  const wb1 = new Uint8Array(await wd1.arrayBuffer());
  const wd2 = await fetch(`${SERVER}/wads/wotd`, { headers: { Origin: ORIGIN, 'CF-Connecting-IP': ip(215) } });
  await wd2.arrayBuffer();
  ok(wd1.status === 200 && wb1[0] === 0x50 && wb1[1] === 0x4b && wd2.status === 200 && wd1.headers.get('access-control-allow-origin') === ORIGIN,
    'the Wad of the Day comes through as a zip: ' + wd1.status + ' ' + wb1.length + ' bytes, upstream asked ' + upstream.hits.wotd + 'x');
  const q = await fetch(`${SERVER}/wads/wotd?url=https://evil.example/x.zip`, { headers: { 'CF-Connecting-IP': ip(216) } });
  await q.arrayBuffer();
  ok(q.status === 200 && Object.keys(upstream.hits).every((k) => !/evil/.test(k)), 'the Wad of the Day route takes no address from the request');
  ok((await fetch(`${SERVER}/health`)).ok, 'sec: (the server is still up)');
}
