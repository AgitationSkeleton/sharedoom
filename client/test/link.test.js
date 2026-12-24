// client/link.js: local play for the desktop app (docs/LINK.md).
//
// - LAN: two instances on this machine (on loopback, a port of the test's own, beacons also
//   sent to 127.0.0.1) find each other, connect, send bytes both ways in order, close, and
//   the host is lost when it stops beaconing.
// - Bluetooth: the plumbing to the helper, with test/fake-bthelper.js standing in for it (a
//   pretend radio that connects to itself); a helper that is missing, says no, or crashes.

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { createLink, broadcastAddresses, parseBeacon, frame, frameReader, helperPath, METHODS } = require('../link');

// An event queue: next(pred) waits for the first event matching pred (that has not been taken).
function events() {
  const seen = [];
  const waiting = [];
  return {
    emit(ev) {
      const i = waiting.findIndex((w) => w.pred(ev));
      if (i >= 0) waiting.splice(i, 1)[0].resolve(ev);
      else seen.push(ev);
    },
    next(pred, ms = 15000) {   // (generous: the machine may be busy)
      const i = seen.findIndex(pred);
      if (i >= 0) return Promise.resolve(seen.splice(i, 1)[0]);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve: (ev) => { clearTimeout(t); resolve(ev); } };
        const t = setTimeout(() => {
          waiting.splice(waiting.indexOf(w), 1);
          reject(new Error(`no event in ${ms} ms (have: ${JSON.stringify(seen).slice(0, 400)})`));
        }, ms);
        waiting.push(w);
      });
    },
    seen,
  };
}

const PORT = 41000 + Math.floor(Math.random() * 2000);
const lanOptions = (ev) => ({ emit: ev.emit, udpPort: PORT, bindHost: '127.0.0.1', beaconExtra: ['127.0.0.1'], beaconMs: 100, lostMs: 1500 });

test('beacons and frames parse', () => {
  assert.deepStrictEqual(parseBeacon(Buffer.from('SDLAN1 5000 {"name":"a b"}'), 'SDLAN1'), { port: 5000, advert: '{"name":"a b"}' });
  assert.deepStrictEqual(parseBeacon(Buffer.from('SDLAN1 5000'), 'SDLAN1'), { port: 5000, advert: '{}' });
  assert.strictEqual(parseBeacon(Buffer.from('SQLAN1 5000 {}'), 'SDLAN1'), null);
  assert.strictEqual(parseBeacon(Buffer.from('SDLAN1 99999 {}'), 'SDLAN1'), null);
  assert.deepStrictEqual(broadcastAddresses({
    lo: [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true }],
    eth: [{ family: 'IPv4', address: '192.168.1.20', netmask: '255.255.255.0', internal: false },
      { family: 'IPv6', address: 'fe80::1', netmask: 'ffff::', internal: false }],
    wifi: [{ family: 4, address: '10.1.2.3', netmask: '255.255.0.0', internal: false }],
  }), ['192.168.1.255', '10.1.255.255']);
  const got = [];
  const read = frameReader((type, p) => got.push([type, p.toString()]));
  const both = Buffer.concat([frame(101, { bt: true }), frame(109, 'hi')]);
  read(both.subarray(0, 3));
  read(both.subarray(3, 9));
  read(both.subarray(9));
  assert.deepStrictEqual(got, [[101, '{"bt":true}'], [109, 'hi']]);
  assert.strictEqual(helperPath({ packaged: true, resourcesPath: 'R', dir: 'D', platform: 'win32' }), path.join('R', 'bthelper', 'bt-win.exe'));
  assert.strictEqual(helperPath({ packaged: false, resourcesPath: 'R', dir: 'D', platform: 'linux' }), path.join('D', 'native', 'build', 'bt-linux'));
  assert.deepStrictEqual(METHODS, ['caps', 'hostStart', 'hostAdvert', 'hostStop', 'scanStart', 'scanStop', 'connect', 'send', 'close']);
});

test('LAN: find, connect, bytes both ways in order, close, lost', async (t) => {
  const ha = events();
  const hb = events();
  const host = createLink(lanOptions(ha));
  const joiner = createLink(lanOptions(hb));
  t.after(() => { host.shutdown(); joiner.shutdown(); });

  assert.deepStrictEqual(await host.hostStart({ kind: 'lan', name: 'Test' }), { ok: true });
  assert.deepStrictEqual(await host.hostAdvert({ kind: 'lan', advert: JSON.stringify({ name: 'Room one', n: 1 }) }), { ok: true });
  assert.deepStrictEqual(await joiner.scanStart({ kind: 'lan' }), { ok: true });

  const found = await hb.next((e) => e.type === 'found' && /"n":1/.test(e.advert));
  assert.strictEqual(found.kind, 'lan');
  assert.strictEqual(found.name, 'Room one');
  assert.match(found.target, /^127\.0\.0\.1:\d+$/);

  // a changed advert is found again
  await host.hostAdvert({ kind: 'lan', advert: JSON.stringify({ name: 'Room one', n: 2 }) });
  const again = await hb.next((e) => e.type === 'found' && /"n":2/.test(e.advert));
  assert.strictEqual(again.target, found.target);

  const c = await joiner.connect({ kind: 'lan', target: found.target });
  assert.strictEqual(c.ok, true);
  const inc = await ha.next((e) => e.type === 'conn');
  assert.strictEqual(inc.kind, 'lan');
  assert.strictEqual(inc.peer, '127.0.0.1');

  // many small writes each way arrive whole and in order
  const N = 200;
  const want = Buffer.concat(Array.from({ length: N }, (_, i) => Buffer.from([i & 255, (i * 7) & 255, 0xAB])));
  for (let i = 0; i < N; i++) {
    joiner.send({ conn: c.conn, data: new Uint8Array([i & 255, (i * 7) & 255, 0xAB]) });
    host.send({ conn: inc.conn, data: new Uint8Array([i & 255, (i * 7) & 255, 0xAB]) });
  }
  const collect = async (q, conn) => {
    const parts = [];
    let n = 0;
    while (n < want.length) {
      const ev = await q.next((e) => e.type === 'data' && e.conn === conn);
      assert.ok(ev.data instanceof Uint8Array);
      parts.push(Buffer.from(ev.data));
      n += ev.data.length;
    }
    return Buffer.concat(parts);
  };
  assert.deepStrictEqual(await collect(ha, inc.conn), want);
  assert.deepStrictEqual(await collect(hb, c.conn), want);

  // closing: the closer's close event, then the other end's
  assert.deepStrictEqual(await joiner.close({ conn: c.conn }), { ok: true });
  await hb.next((e) => e.type === 'close' && e.conn === c.conn);
  await ha.next((e) => e.type === 'close' && e.conn === inc.conn);
  assert.strictEqual((await joiner.send({ conn: c.conn, data: new Uint8Array([1]) })).ok, false);

  // the host stops: lost after the timeout
  await host.hostStop({ kind: 'lan' });
  const lost = await hb.next((e) => e.type === 'lost');
  assert.strictEqual(lost.target, found.target);
  assert.deepStrictEqual(await joiner.scanStop({ kind: 'lan' }), { ok: true });
});

test('LAN: hostStop closes its guests; connect to nothing fails', async (t) => {
  const ha = events();
  const hb = events();
  const host = createLink(lanOptions(ha));
  const joiner = createLink(lanOptions(hb));
  t.after(() => { host.shutdown(); joiner.shutdown(); });
  await host.hostStart({ kind: 'lan' });
  await joiner.scanStart({ kind: 'lan' });
  const found = await hb.next((e) => e.type === 'found');
  const c = await joiner.connect({ kind: 'lan', target: found.target });
  const inc = await ha.next((e) => e.type === 'conn');
  await host.hostStop({ kind: 'lan' });
  await ha.next((e) => e.type === 'close' && e.conn === inc.conn);
  await hb.next((e) => e.type === 'close' && e.conn === c.conn);
  const port = Number(found.target.split(':')[1]);
  const r = await joiner.connect({ kind: 'lan', target: `127.0.0.1:${port}` });
  assert.strictEqual(r.ok, false);
  assert.ok(r.error);
  assert.deepStrictEqual(await joiner.connect({ kind: 'lan', target: 'nonsense' }), { ok: false, error: 'bad target' });
  assert.strictEqual((await joiner.hostAdvert({ kind: 'lan', advert: '{}' })).ok, false);
  assert.strictEqual((await host.hostStart({ kind: 'carrier pigeon' })).ok, false);
});

const FAKE = path.join(__dirname, 'fake-bthelper.js');
const btOptions = (ev, mode) => ({ emit: ev.emit, helperPath: process.execPath, helperArgs: mode ? [FAKE, mode] : [FAKE], udpPort: PORT, capsMs: 30000 });

test('Bluetooth: the helper protocol', async (t) => {
  const q = events();
  const logs = [];
  const link = createLink({ ...btOptions(q), log: (s) => logs.push(s) });
  t.after(() => link.shutdown());

  assert.deepStrictEqual(await link.caps(), { lan: true, bt: true });
  assert.deepStrictEqual(await link.scanStart({ kind: 'bt' }), { ok: true });
  assert.deepStrictEqual(await q.next((e) => e.type === 'found'), { type: 'found', kind: 'bt', target: 'AA:BB:CC:DD:EE:FF', name: 'Fake Phone' });
  assert.deepStrictEqual(await q.next((e) => e.type === 'lost'), { type: 'lost', kind: 'bt', target: 'AA:BB:CC:DD:EE:FF' });
  await link.scanStop({ kind: 'bt' });

  // not hosting: the fake has no service to connect to
  const no = await link.connect({ kind: 'bt', target: 'aa:bb:cc:dd:ee:ff' });
  assert.deepStrictEqual(no, { ok: false, error: 'no service' });
  assert.deepStrictEqual(await link.connect({ kind: 'bt', target: 'nope' }), { ok: false, error: 'bad target' });

  assert.deepStrictEqual(await link.hostStart({ kind: 'bt', name: 'Room' }), { ok: true });
  assert.deepStrictEqual(await link.hostAdvert({ kind: 'bt', advert: '{"name":"Room"}' }), { ok: true });
  const c = await link.connect({ kind: 'bt', target: 'aa:bb:cc:dd:ee:ff' });
  assert.strictEqual(c.ok, true);
  const inc = await q.next((e) => e.type === 'conn');
  assert.strictEqual(inc.kind, 'bt');
  assert.strictEqual(inc.peer, 'AA:BB:CC:DD:EE:FF');
  assert.notStrictEqual(inc.conn, c.conn);
  assert.ok(logs.some((s) => s.includes('5a1e0c0e-7e1a-4c31-9b3a-51a4ec0de002')), 'the helper got the service UUID');

  for (let i = 0; i < 50; i++) link.send({ conn: c.conn, data: new Uint8Array([i, 255 - i]) });
  link.send({ conn: inc.conn, data: new Uint8Array([9, 8, 7]) });
  const got = [];
  while (got.length < 100) got.push(...(await q.next((e) => e.type === 'data' && e.conn === inc.conn)).data);
  assert.deepStrictEqual(got, Array.from({ length: 50 }, (_, i) => [i, 255 - i]).flat());
  assert.deepStrictEqual([...(await q.next((e) => e.type === 'data' && e.conn === c.conn)).data], [9, 8, 7]);

  await link.close({ conn: c.conn });
  assert.deepStrictEqual(await q.next((e) => e.type === 'close' && e.conn === c.conn), { type: 'close', conn: c.conn });
  assert.deepStrictEqual(await q.next((e) => e.type === 'close' && e.conn === inc.conn), { type: 'close', conn: inc.conn });

  // hostStop closes the host's guests
  const c2 = await link.connect({ kind: 'bt', target: 'AA:BB:CC:DD:EE:FF' });
  const inc2 = await q.next((e) => e.type === 'conn');
  assert.ok(c2.conn > c.conn && inc2.conn > inc.conn);
  await link.hostStop({ kind: 'bt' });
  await q.next((e) => e.type === 'close' && e.conn === inc2.conn);
  await q.next((e) => e.type === 'close' && e.conn === c2.conn);
});

test('Bluetooth: missing, unavailable or crashing helper', async (t) => {
  const missing = createLink({ emit: () => {}, helperPath: path.join(__dirname, 'no-such-helper.exe') });
  const c1 = await missing.caps();
  assert.strictEqual(c1.lan, true);
  assert.strictEqual(c1.bt, false);
  assert.match(c1.btWhy, /not available/);
  assert.strictEqual((await missing.hostStart({ kind: 'bt' })).ok, false);

  const off = createLink(btOptions(events(), 'off'));
  t.after(() => off.shutdown());
  assert.deepStrictEqual(await off.caps(), { lan: true, bt: false, btWhy: 'No Bluetooth adapter was found.' });
  assert.deepStrictEqual(await off.scanStart({ kind: 'bt' }), { ok: false, error: 'No Bluetooth adapter was found.' });

  const q = events();
  const crash = createLink(btOptions(q, 'crash'));
  t.after(() => crash.shutdown());
  assert.deepStrictEqual(await crash.scanStart({ kind: 'bt' }), { ok: true });
  const err = await q.next((e) => e.type === 'error');
  assert.strictEqual(err.kind, 'bt');
  assert.match(err.error, /stopped working/);
  // started again on the next use
  assert.strictEqual((await crash.caps()).bt, true);
});
