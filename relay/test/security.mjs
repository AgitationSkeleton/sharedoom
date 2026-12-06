#!/usr/bin/env node
// Security regression tests for relay/chocolate-relay.mjs (docs/SECURITY-REVIEW-CLIENT.md).
//
//   node relay/test/security.mjs [path/to/chocolate-relay.mjs]
//
// Everything is local: the relay runs on 127.0.0.1:8894 (and on 8895 for the --trust-proxy
// checks), its master is a fake one on a local UDP port, and the "victims" are local UDP
// listeners. Nothing is sent anywhere else. Exit code 0 when every check passes.

import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RELAY = path.resolve(process.argv[2] || path.join(HERE, '..', 'chocolate-relay.mjs'));
const PORT = 8894, PORT2 = 8895;
const ORIGIN = 'http://localhost:8896';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const results = [];
function check(ok, what) {
  results.push([ok, what]);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`);
  if (!ok) failures++;
}
async function waitFor(f, ms = 3000, step = 20) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(step);
  }
}

// ---- local UDP peers ---------------------------------------------------------------------------
function udp(onMessage) {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    s.got = [];
    s.on('message', (m, r) => { s.got.push([m, r]); onMessage?.(m, r, s); });
    s.on('error', () => {});
    s.bind(0, '127.0.0.1', () => { s.port = s.address().port; resolve(s); });
  });
}

function queryResponse(name, version = 'Chocolate Doom 3.1.0') {
  return Buffer.concat([Buffer.from([0, 14]), Buffer.from(version + '\0', 'latin1'),
    Buffer.from([0, 1, 4, 2, 1]), Buffer.from(name + '\0', 'latin1'), Buffer.from([1]), Buffer.from('CHOCOLATE_DOOM_0\0')]);
}

// ---- the relay -----------------------------------------------------------------------------------
const procs = [];
function startRelay(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [RELAY, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    procs.push(p);
    p.out = '';
    p.stdout.on('data', (d) => { p.out += d; if (/chocolate relay on/.test(p.out)) resolve(p); });
    p.stderr.on('data', (d) => { p.out += d; });
    p.on('exit', (code) => { p.exited = code ?? 'signal'; reject(new Error('relay exited: ' + p.out)); });
    setTimeout(() => reject(new Error('relay did not start: ' + p.out)), 5000);
  });
}
const alive = (p) => p.exitCode === null && !p.exited;

async function httpGet(port, pathName, headers = {}, host = '127.0.0.1') {
  const r = await fetch(`http://${host}:${port}${pathName}`, { headers });
  return { status: r.status, headers: r.headers, text: await r.text() };
}

// ---- a raw WebSocket client --------------------------------------------------------------------------
class WS {
  static connect({ port = PORT, host = '127.0.0.1', origin = ORIGIN, headers = {} } = {}) {
    return new Promise((resolve) => {
      const ws = new WS();
      const s = net.connect(port, host);
      ws.s = s;
      ws.buf = Buffer.alloc(0);
      ws.msgs = [];
      ws.controls = [];
      ws.pongs = 0;
      ws.bytes = 0;
      ws.closedCode = null;
      ws.ended = false;
      ws.status = 0;
      const key = crypto.randomBytes(16).toString('base64');
      const extra = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('');
      s.on('connect', () => s.write(`GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
        + `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n${origin ? `Origin: ${origin}\r\n` : ''}${extra}\r\n`));
      let head = true;
      s.on('data', (d) => {
        ws.bytes += d.length;
        ws.buf = Buffer.concat([ws.buf, d]);
        if (head) {
          const i = ws.buf.indexOf('\r\n\r\n');
          if (i < 0) return;
          ws.status = Number(/^HTTP\/1\.1 (\d+)/.exec(ws.buf.toString('latin1', 0, i))?.[1] || 0);
          ws.buf = ws.buf.subarray(i + 4);
          head = false;
          resolve(ws);
        }
        ws.parse();
      });
      const done = () => { ws.ended = true; if (head) { head = false; resolve(ws); } };
      s.on('close', done);
      s.on('end', done);
      s.on('error', done);
    });
  }

  parse() {
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const op = b[0] & 15;
      let len = b[1] & 127, p = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); p = 4; }
      if (b.length < p + len) return;
      const pl = b.subarray(p, p + len);
      this.buf = b.subarray(p + len);
      if (op === 8) this.closedCode = pl.length >= 2 ? pl.readUInt16BE(0) : 1005;
      else if (op === 0xA) this.pongs++;
      else if (op === 2) {
        const n = pl[0];
        if (n === 0) { try { this.controls.push(JSON.parse(pl.subarray(1).toString())); } catch { /* */ } }
        else this.msgs.push({ addr: pl.toString('latin1', 1, 1 + n), data: Buffer.from(pl.subarray(1 + n)) });
      }
    }
  }

  static frame(op, payload, { fin = true, mask = true, rsv = 0, len64 = false } = {}) {
    const len = payload.length;
    let head;
    if (len64) { head = Buffer.alloc(10); head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
    else if (len < 126) { head = Buffer.from([0, len]); }
    else { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(len, 2); }
    head[0] = (fin ? 0x80 : 0) | rsv | op;
    if (!mask) return Buffer.concat([head, payload]);
    head[1] |= 0x80;
    const m = crypto.randomBytes(4);
    const body = Buffer.from(payload);
    for (let i = 0; i < body.length; i++) body[i] ^= m[i & 3];
    return Buffer.concat([head, m, body]);
  }

  static packet(addr, payload) {
    const a = Buffer.from(addr, 'latin1');
    return Buffer.concat([Buffer.from([a.length]), a, Buffer.from(payload)]);
  }

  raw(b) { if (!this.ended) this.s.write(b); }
  send(addr, payload, o) { this.raw(WS.frame(2, WS.packet(addr, payload), o)); }
  close() { try { this.s.destroy(); } catch { /* */ } }
}

// ---- the checks --------------------------------------------------------------------------------------
async function main() {
  console.log('relay under test:', RELAY);
  let serverName = 'Good<script>alert(1)</script>\u0007"},{"x":1';
  // a game server the master lists (it answers queries, and echoes anything else)
  const game = await udp((m, r, s) => {
    if (m.length >= 2 && m[0] === 0 && m[1] === 13) s.send(queryResponse(serverName), r.port, r.address);
    else if (m[0] === 0x45) { /* (E: silent) */ } else s.send(Buffer.concat([Buffer.from('echo:'), m]), r.port, r.address);
  });
  // an open-ports game server (answers anything)
  const openGame = await udp((m, r, s) => s.send(Buffer.from('hello'), r.port, r.address));
  const victim = await udp();
  const victim2 = await udp();     // a silent host on an --open-ports port
  const master = await udp((m, r, s) => {
    if (m.length >= 2 && m.readUInt16BE(0) === 2) {
      s.send(Buffer.concat([Buffer.from([0, 3]), Buffer.from(`127.0.0.1:${game.port}\0`)]), r.port, r.address);
    }
  });
  const relay = await startRelay(['--host', '127.0.0.1', '--port', String(PORT), '--master', `127.0.0.1:${master.port}`,
    '--no-pin', '--allow-private', '--poll', '2', '--open-ports', `${victim2.port},${openGame.port}`]);

  // the master's list arrives
  await waitFor(() => master.got.length && game.got.length, 5000);
  check(master.got.length > 0, 'the relay polls the (fake) master');

  // -- destinations ------------------------------------------------------------------------------------
  let ws = await WS.connect();
  check(ws.status === 101, 'WebSocket handshake with an allowed Origin');
  ws.send(`127.0.0.1:${game.port}`, [0, 13]);
  await waitFor(() => ws.msgs.length);
  check(ws.msgs.some((m) => m.addr === `127.0.0.1:${game.port}` && m.data[1] === 14), 'a listed server answers a query through the relay');
  ws.send(`127.0.0.1:${game.port}`, Buffer.from('Pmark'));
  await waitFor(() => game.got.some(([m]) => m.toString() === 'Pmark'));
  const relayUdpPort = game.got.find(([m]) => m.toString() === 'Pmark')?.[1].port;   // this WebSocket's UDP socket

  const forms = [`127.0.0.1:${victim.port}`, `localhost:${victim.port}`, `0x7f.0.0.1:${victim.port}`, `2130706433:${victim.port}`,
    `0177.0.0.1:${victim.port}`, `[::ffff:127.0.0.1]:${victim.port}`, `[::1]:${victim.port}`, `0.0.0.0:${victim.port}`,
    `255.255.255.255:${victim.port}`, `224.0.0.1:${victim.port}`, `127.1:${victim.port}`, `127.0.0.1:${victim.port}0`];
  ws.controls.length = 0;
  for (const f of forms) ws.send(f, Buffer.from('attack'));
  await waitFor(() => ws.controls.length >= forms.length, 3000);
  await sleep(300);
  check(victim.got.length === 0, `no UDP reaches an unlisted host in any address form (${victim.got.length} arrived)`);
  check(ws.controls.length >= forms.length && ws.controls.every((c) => c.error === 'denied' || c.error === 'resolve'),
    'each one is refused (' + ws.controls.map((c) => c.error).join(',') + ')');

  // names the relay has no reason to look up are refused without a DNS lookup
  ws.controls.length = 0;
  ws.send(`nosuch-${crypto.randomBytes(4).toString('hex')}.invalid:2342`, Buffer.from('x'));
  await waitFor(() => ws.controls.length);
  check(ws.controls[0]?.error === 'denied', `an arbitrary host name is refused, not looked up (${ws.controls[0]?.error})`);

  // -- the master: queries yes, ADD no ------------------------------------------------------------
  const before = master.got.length;
  ws.controls.length = 0;
  ws.send(`127.0.0.1:${master.port}`, [0, 0]);                    // NET_MASTER_PACKET_TYPE_ADD
  await waitFor(() => ws.controls.length);
  await sleep(200);
  const fromRelayConn = (list) => list.filter(([, r]) => r.port === relayUdpPort);
  check(fromRelayConn(master.got.slice(before)).length === 0 && ws.controls[0]?.error === 'denied',
    'a browser cannot send ADD to the master (would list the relay as a server)');
  ws.send(`127.0.0.1:${master.port}`, [0, 2]);                    // QUERY
  await waitFor(() => fromRelayConn(master.got.slice(before)).length, 2000);
  check(fromRelayConn(master.got.slice(before)).length === 1, 'a browser can still query the master');

  // -- spoofed replies ---------------------------------------------------------------------------------
  ws.msgs.length = 0;
  victim.send(Buffer.from('spoof'), relayUdpPort, '127.0.0.1');
  const otherPort = await udp();
  otherPort.send(Buffer.from('spoof2'), relayUdpPort, '127.0.0.1');
  await sleep(400);
  check(relayUdpPort && !ws.msgs.some((m) => m.data.toString().startsWith('spoof')), 'packets from addresses the browser never sent to are dropped');
  otherPort.close();

  // -- frames -------------------------------------------------------------------------------------------
  // split into single bytes across TCP writes
  ws.msgs.length = 0;
  const f = WS.frame(2, WS.packet(`127.0.0.1:${game.port}`, [0, 13]));
  for (const byte of f) { ws.raw(Buffer.from([byte])); await sleep(1); }
  await waitFor(() => ws.msgs.length);
  check(ws.msgs.length > 0, 'a frame split into single bytes across TCP chunks works');

  // a text message, fragmented, with the relay's binary layout inside: never sent as a packet
  const gotBefore = game.got.length;
  const inner = WS.packet(`127.0.0.1:${game.port}`, Buffer.from('Etext'));
  ws.raw(WS.frame(1, inner.subarray(0, 5), { fin: false }));
  ws.raw(WS.frame(0, inner.subarray(5)));
  await sleep(300);
  check(game.got.length === gotBefore, 'a fragmented text message is not relayed as a binary one');
  ws.close();

  async function closes(what, bytes, codes = [1002]) {
    const c = await WS.connect();
    c.raw(bytes);
    await waitFor(() => c.ended || c.closedCode, 2000);
    check(codes.includes(c.closedCode) || (c.ended && c.closedCode === null && codes.includes('end')),
      `${what}: closed (${c.closedCode ?? (c.ended ? 'end' : 'open')})`);
    c.close();
  }
  await closes('an unmasked frame', WS.frame(2, WS.packet(`127.0.0.1:${game.port}`, [0, 13]), { mask: false }));
  await closes('a 64-bit length', WS.frame(2, Buffer.alloc(10), { len64: true }), [1009, 1002]);
  await closes('a ping over 125 bytes', WS.frame(9, Buffer.alloc(200)));
  await closes('a fragmented ping', WS.frame(9, Buffer.alloc(4), { fin: false }));
  await closes('a reserved bit', WS.frame(2, WS.packet(`127.0.0.1:${game.port}`, [0, 13]), { rsv: 0x40 }));
  await closes('a continuation with no first frame', WS.frame(0, Buffer.alloc(4)));
  await closes('an unknown opcode', WS.frame(3, Buffer.alloc(4)), [1003, 1002]);
  await closes('a frame over 2048 bytes', WS.frame(2, Buffer.alloc(3000)), [1009]);

  // ping flood: pings count against the packet rate, so pongs stop
  ws = await WS.connect();
  for (let i = 0; i < 80; i++) {          // (50 per write: under the relay's 8 KB input buffer)
    ws.raw(Buffer.concat(Array.from({ length: 50 }, () => WS.frame(9, Buffer.alloc(100)))));
    await sleep(5);
  }
  await sleep(1500);
  check(ws.pongs <= 600, `a ping flood is rate-limited (${ws.pongs} pongs for 4000 pings)`);
  ws.close();

  // packet rate
  ws = await WS.connect();
  for (let i = 0; i < 1000; i++) ws.send(`127.0.0.1:${game.port}`, Buffer.from('E'));
  await waitFor(() => ws.controls.some((c) => c.error === 'rate'));
  check(ws.controls.some((c) => c.error === 'rate'), 'the packet rate limit applies');
  ws.close();

  // a browser that stops reading: the relay does not queue without bound
  ws = await WS.connect();
  ws.s.pause();
  ws.send(`127.0.0.1:${game.port}`, Buffer.from('E'));
  await sleep(200);
  const flood = await udp();
  const big = Buffer.alloc(1400, 0x41);
  await waitFor(() => game.got.at(-1)?.[0].toString() === 'E');
  const connPort = game.got.at(-1)[1].port;
  // (the flood comes from the listed server's own address, as replies would)
  for (let i = 0; i < 40000; i++) { game.send(big, connPort, '127.0.0.1'); if (i % 500 === 0) await sleep(5); }
  flood.close();
  await sleep(1500);
  ws.s.resume();
  await waitFor(() => ws.ended, 4000);
  await sleep(500);
  check(ws.bytes < 16e6, `a browser that does not read gets cut off or dropped, not queued (${(ws.bytes / 1e6).toFixed(1)} MB queued of 56 MB)`);
  check(alive(relay), 'the relay survives it');
  ws.close();

  // -- open ports: a silent host gets a few packets, a game server that answers gets the rest -----
  ws = await WS.connect();
  for (let i = 0; i < 100; i++) { ws.send(`127.0.0.1:${victim2.port}`, Buffer.from('reflect')); await sleep(2); }
  await sleep(400);
  check(victim2.got.length <= 32, `a silent --open-ports host gets at most 32 packets (${victim2.got.length})`);
  ws.close();
  ws = await WS.connect();
  ws.send(`127.0.0.1:${openGame.port}`, Buffer.from('hi'));
  await waitFor(() => ws.msgs.length);
  for (let i = 0; i < 60; i++) { ws.send(`127.0.0.1:${openGame.port}`, Buffer.from('more')); await sleep(2); }
  await waitFor(() => openGame.got.length >= 61, 2000);
  check(openGame.got.length >= 61, `an --open-ports server that answers is not limited (${openGame.got.length})`);
  ws.close();

  // -- hostile UDP: no crash -------------------------------------------------------------------------
  const pollPort = game.got.find(([m]) => m[1] === 13 && m.length === 2)?.[1].port;
  const garbage = [Buffer.alloc(0), Buffer.from([0]), Buffer.from([0, 14]), Buffer.from([0, 14, 0x41]), Buffer.from([0, 14, 0, 1]),
    Buffer.from([0, 3]), Buffer.from([0, 3, 0x41, 0x41]), Buffer.from([0, 3, ...Buffer.from('999.1.1.1:99999\0x:y\0:\0[::1]:1\0')]),
    crypto.randomBytes(1400), Buffer.concat([Buffer.from([0, 14]), Buffer.alloc(1398, 0x41)])];
  for (let i = 0; i < 300; i++) garbage.push(crypto.randomBytes(1 + (i % 1400)));
  for (const g of garbage) {
    if (pollPort) game.send(g, pollPort, '127.0.0.1');
    if (pollPort) master.send(g, pollPort, '127.0.0.1');
  }
  await sleep(2500);       // a poll or two
  const h = await httpGet(PORT, '/health').catch(() => null);
  check(alive(relay) && h?.text === 'ok', 'malformed UDP from servers and the master does not bring the relay down');

  // -- /servers ------------------------------------------------------------------------------------
  const sv = await httpGet(PORT, '/servers', { Origin: 'https://evil.example' });
  let list = null;
  try { list = JSON.parse(sv.text); } catch { /* */ }
  const entry = list?.servers?.find((s) => s.addr === `127.0.0.1:${game.port}`);
  check(!!entry, '/servers is valid JSON and lists the server');
  check(entry && entry.name === 'Good<script>alert(1)</script>"},{"x":1', `a hostile name passes through as plain JSON text, control characters stripped (${JSON.stringify(entry?.name)})`);
  check(!sv.headers.get('access-control-allow-origin'), '/servers: no CORS header for a foreign Origin');
  const sv2 = await httpGet(PORT, '/servers', { Origin: ORIGIN });
  check(sv2.headers.get('access-control-allow-origin') === ORIGIN, '/servers: CORS for an allowed Origin');

  // -- origins ------------------------------------------------------------------------------------------
  for (const o of ['https://evil.example', 'http://localhost:8896.evil.example', 'http://localhost.evil.example', 'null', 'http://localhost:', null]) {
    const c = await WS.connect({ origin: o });
    check(c.status === 403, `Origin ${o === null ? '(none)' : o} refused (${c.status})`);
    c.close();
  }

  // -- per-IP cap ---------------------------------------------------------------------------------------
  await sleep(1500);         // (earlier connections closing)
  const many = [];
  for (let i = 0; i < 10; i++) many.push(await WS.connect());
  check(many.filter((c) => c.status === 101).length === 8, `per-IP cap: 8 of 10 (${many.filter((c) => c.status === 101).length})`);
  many.forEach((c) => c.s.end());           // FIN only, no close frame (a crashed tab, a lost network)
  await sleep(800);
  const again = [];
  for (let i = 0; i < 8; i++) again.push(await WS.connect());
  check(again.every((c) => c.status === 101), `a browser that just goes (TCP FIN, no close frame) frees its slot (${again.filter((c) => c.status === 101).length} of 8)`);
  again.forEach((c) => c.close());
  many.forEach((c) => c.close());

  // -- slowloris: unfinished request headers are cut off ------------------------------------------
  const slow = net.connect(PORT, '127.0.0.1');
  let slowClosed = 0;
  const t0 = Date.now();
  slow.on('connect', () => slow.write('GET / HTTP/1.1\r\nHost: x\r\n'));
  slow.on('close', () => { slowClosed = Date.now() - t0; });
  slow.on('error', () => {});
  const drip = setInterval(() => { try { slow.write('X-a: b\r\n'); } catch { /* */ } }, 1000);
  await waitFor(() => slowClosed, 20000, 200);
  clearInterval(drip);
  check(slowClosed && slowClosed < 20000, `a never-finished request is closed (${slowClosed ? (slowClosed / 1000).toFixed(1) + ' s' : 'still open after 20 s'})`);
  slow.destroy();

  // -- --trust-proxy: the header counts only from loopback (the tunnel) ----------------------------
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
  const relay2 = await startRelay(['--host', '0.0.0.0', '--port', String(PORT2), '--no-master', '--no-pin', '--trust-proxy', '--max-per-ip', '2']);
  if (lan) {
    const spoofed = [];
    for (let i = 0; i < 5; i++) spoofed.push(await WS.connect({ port: PORT2, host: lan, headers: { 'CF-Connecting-IP': `203.0.113.${i + 1}` } }));
    const n = spoofed.filter((c) => c.status === 101).length;
    check(n === 2, `--trust-proxy: CF-Connecting-IP from a non-loopback peer is ignored (${n} of 5 accepted, cap 2)`);
    spoofed.forEach((c) => c.close());
  } else {
    console.log('SKIP  no LAN address for the non-loopback --trust-proxy check');
  }
  const viaTunnel = [];
  for (let i = 0; i < 4; i++) viaTunnel.push(await WS.connect({ port: PORT2, headers: { 'CF-Connecting-IP': `198.51.100.${(i % 2) + 1}` } }));
  check(viaTunnel.filter((c) => c.status === 101).length === 4, '--trust-proxy: from loopback, CF-Connecting-IP is the client (2 + 2 accepted)');
  viaTunnel.forEach((c) => c.close());
  const v6 = [];
  for (let i = 0; i < 4; i++) v6.push(await WS.connect({ port: PORT2, headers: { 'CF-Connecting-IP': `2001:db8:1:2::${i + 1}` } }));
  check(v6.filter((c) => c.status === 101).length === 2, `--trust-proxy: one IPv6 /64 counts as one client (${v6.filter((c) => c.status === 101).length} of 4)`);
  v6.forEach((c) => c.close());
  await sleep(200);
  check(alive(relay2), 'the second relay is still up');

  for (const s of [game, openGame, victim, victim2, master]) s.close();
}

main().catch((e) => { console.error(e); failures++; }).finally(async () => {
  for (const p of procs) { try { p.kill(); } catch { /* */ } }
  await sleep(200);
  console.log(`\n${results.length - failures} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
});
