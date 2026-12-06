"""Security regression checks for the browser client (docs/SECURITY-REVIEW-CLIENT.md), headless.

The page is served from the repository on 127.0.0.1 (SHAREDOOM_TEST_PORT); every request to
any other host is blocked by Playwright and fails the run, so nothing reaches the real server,
GitHub or idgames. Checks run as module calls inside the page:

- no HTML sinks (innerHTML, outerHTML, insertAdjacentHTML, document.write, eval, new Function)
  anywhere in src/ (all untrusted text is drawn to canvas or set as text/attributes);
- a hostile host's WAD names (path traversal, the IWAD's own name, odd characters) become plain
  file names before they reach the engine's file system;
- a hostile host's game fields (map, skill, episode) cannot inject engine arguments;
- a member never serves WADs (only the host does, and only PWADs it chose), and the library
  never hands out an IWAD or a commercial file for sharing;
- ?server= / ?relay= / ?chocopin= are honoured only on a development page (loopback / LAN);
- idgames paths with '..' or other odd segments are refused before any request;
- a zip bomb (1.5 GB of zeros declared as 1000 bytes) is refused quickly, without unpacking it;
- a WAD whose directory claims millions of lumps, or points outside the file, is refused;
- the Android update check refuses an APK link that leaves the repository's downloads.

    "C:/Program Files/Python313/python.exe" tools/verify/security_client.py
"""
import os
import sys
import threading
import time
import functools
import http.server
import zlib
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from browser import launch, new_page  # noqa: E402
from smoke import Quiet, ROOT, PORT  # noqa: E402

failures = []


def check(cond, what):
    print(('PASS ' if cond else 'FAIL ') + what, flush=True)
    if not cond:
        failures.append(what)


def bits_writer():
    out = bytearray()
    state = {'acc': 0, 'n': 0}

    def put(value, count):            # LSB first (deflate's bit order for values)
        for i in range(count):
            state['acc'] |= ((value >> i) & 1) << state['n']
            state['n'] += 1
            if state['n'] == 8:
                out.append(state['acc'])
                state['acc'] = 0
                state['n'] = 0

    def huff(code, count):            # Huffman codes go MSB first
        for i in range(count - 1, -1, -1):
            put((code >> i) & 1, 1)

    def done():
        if state['n']:
            out.append(state['acc'])
        return bytes(out)
    return put, huff, done


def zero_bomb(total):
    """A raw deflate stream of about `total` zero bytes (fixed Huffman: a literal 0, then
    (length 258, distance 1) codes; 8 codes are 104 bits = 13 bytes, so the middle repeats)."""
    put, huff, done = bits_writer()
    put(1, 1)
    put(1, 2)                          # BFINAL, BTYPE=01 (fixed)
    huff(0b00110000, 8)                # literal 0
    for _ in range(8 * 4):
        huff(0b11000101, 8)            # length code 285 (258)
        huff(0, 5)                     # distance code 0 (1)
    huff(0, 7)                         # end of block
    s = done()
    j = 13                             # inside the periodic part
    reps = max(0, (total - 1 - 258 * 32) // (258 * 8))
    data = s[:j] + s[j:j + 13] * reps + s[j:]
    return data, 1 + 258 * 32 + 258 * 8 * reps


def make_zip(name, data, csize, declared):
    import struct
    crc = 0
    n = name.encode()
    local = struct.pack('<IHHHHHIIIHH', 0x04034b50, 20, 0, 8, 0, 0, crc, csize, declared, len(n), 0) + n
    central = struct.pack('<IHHHHHHIIIHHHHHII', 0x02014b50, 20, 20, 0, 8, 0, 0, crc, csize, declared, len(n), 0, 0, 0, 0, 0, 0) + n
    eocd = struct.pack('<IHHHHIIH', 0x06054b50, 0, 0, 1, 1, len(central), len(local) + len(data), 0)
    return local + data + central + eocd


def main():
    # -- static: no HTML sinks in the client code
    import re
    sinks = re.compile(r'\.(innerHTML|outerHTML)\s*[+]?=|insertAdjacentHTML|document\.write|\beval\(|new Function\(|srcdoc')
    hits = []
    for base, _dirs, files in os.walk(os.path.join(ROOT, 'src')):
        if 'vendor' in base:
            continue
        for f in files:
            if f.endswith('.js'):
                p = os.path.join(base, f)
                for i, line in enumerate(open(p, encoding='utf-8', errors='replace'), 1):
                    if sinks.search(line):
                        hits.append(f'{os.path.relpath(p, ROOT)}:{i}')
    check(not hits, 'no HTML sinks in src/ ' + (', '.join(hits[:5]) if hits else ''))

    bomb, real = zero_bomb(1536 * 1024 * 1024)
    d = zlib.decompressobj(-15)
    head = d.decompress(bomb[:4096], 1 << 20)
    assert head and not any(head), 'bomb self-check'
    bomb_zip = make_zip('BOMB.WAD', bomb, len(bomb), 1000)

    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    foreign = []
    with sync_playwright() as p:
        browser = launch(p)
        page = new_page(browser, viewport={'width': 960, 'height': 600})

        def guard(route):
            u = urlparse(route.request.url)
            if u.path == '/__bomb.zip' and u.port == PORT:
                return route.fulfill(status=200, body=bomb_zip, headers={'content-type': 'application/zip'})
            if u.hostname == '127.0.0.1' and u.port == PORT:
                return route.continue_()
            if u.hostname == '127.0.0.1':
                return route.abort()           # (the ?server= of this page: nothing listens there)
            foreign.append(route.request.url)
            if route.request.url.startswith('https://api.github.com/repos/AgitationSkeleton/sharedoom/releases/latest'):
                return route.fulfill(status=200, content_type='application/json', body='{"tag_name":"v99.0.0","html_url":"https://github.com/AgitationSkeleton/sharedoom/releases/tag/v99.0.0","assets":[{"name":"ShareDoom.apk","browser_download_url":"https://github.com/AgitationSkeleton/sharedoom/releases/download/../../../evil/repo/releases/download/v1/x.apk"}]}')
            return route.abort()
        page.route('**/*', guard)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(f'http://127.0.0.1:{PORT}/index.html?test&server=http://127.0.0.1:{PORT + 1}')
        page.wait_for_timeout(1500)

        r = page.evaluate('''async () => {
          const out = {};
          const eng = await import('/src/engine/engine.js');
          out.hasFsName = typeof eng.fsName === 'function';
          if (out.hasFsName) {
            const taken = new Set(['FREEDOOM2.WAD']);
            out.names = ['../../home/web_user/.crispy-doom/crispy-doom.cfg', 'freedoom2.wad', '..\\\\..\\\\x.wad', '@resp', '-iwad', '', 'a b<c>.wad', 'MAP.DEH']
              .map((n) => eng.fsName(n, taken));
          }
          const ses = await import('/src/online/session.js');
          // a hostile host's library WAD names, through the session's own code
          const fakeLib = { ensure: async () => {}, get: async () => new Uint8Array(4) };
          const refs = [{ sha1: 'a'.repeat(40), name: '../../home/web_user/.crispy-doom/default.cfg' }, { sha1: 'b'.repeat(40), name: 'FREEDOOM2.WAD' }, { sha1: 'c'.repeat(40), name: '-config' }];
          try {
            const ents = await ses.NetSession.prototype.libraryWads.call({ app: { wadLibrary: fakeLib }, net: {} }, refs);
            out.sessionNames = ents.map((e) => e.name);
          } catch (e) { out.sessionErr = String(e); }
          // a hostile host's game fields
          const slots = [{ kind: 'human', member: 'me', local: 0 }, { kind: 'empty' }, { kind: 'empty' }, { kind: 'empty' }];
          const games = [
            { iwad: 'freedoom2', map: '@/home/web_user/x', skill: 2, rules: {} },
            { iwad: 'freedoom2', map: '-config', skill: '-playdemo', rules: {} },
            { iwad: 'freedoom1', map: '-file', episode: '-record', skill: 1, rules: { mapset: ['-x', 3] } },
            { iwad: 'freedoom2', map: 7, skill: '9 -nomonsters', rules: { timelimit: '-dup' } },
          ];
          out.args = games.map((g) => ses.netArgs(g, { host: false, slots, me: [0], dropin: false, code: 'ABCDEF' }));
          // a member asked for WADs (by a forged room) never sends them
          const net = await import('/src/online/net.js');
          const sent = [], frames = [];
          const bytes = new TextEncoder().encode('commercial iwad bytes');
          const sha1 = await net.sha1Hex(bytes);
          const fake = Object.create(net.Online.prototype);
          Object.assign(fake, { room: { host: 'someone-else', game: { wads: [{ sha1, source: 'upload' }] } }, you: 'me',
            wadSource: async () => bytes, ws: { readyState: 1, bufferedAmount: 0, send: (f) => frames.push(f) }, send: (m) => sent.push(m) });
          await fake.serveWad({ sha1, member: 'x', peer: 1 });
          out.memberFrames = frames.length;
          // the library's sharing policy: never an IWAD
          const lib = await import('/src/wads/library.js');
          out.hasShareable = typeof lib.library.shareable === 'function';
          if (out.hasShareable) {
            const w = (await import('/src/wad/overlay.js')).writeWad('IWAD', [['PLAYPAL', new Uint8Array(768)], ['MAP01', new Uint8Array(0)], ['THINGS', new Uint8Array(10)]]);
            const e = await lib.library.addBytes(w, 'TEST.WAD');
            out.iwadKind = e.kind;
            out.iwadShared = !!(await lib.library.shareable(e.sha1));
            await lib.library.remove(e.sha1);
            const pw = (await import('/src/wad/overlay.js')).writeWad('PWAD', [['MAP01', new Uint8Array(0)], ['THINGS', new Uint8Array(10)], ['LINEDEFS', new Uint8Array(14)], ['SIDEDEFS', new Uint8Array(30)], ['VERTEXES', new Uint8Array(8)], ['SECTORS', new Uint8Array(26)]]);
            const pe = await lib.library.addBytes(pw, 'TEST.WAD');
            out.pwadShared = !!(await lib.library.shareable(pe.sha1));
            await lib.library.remove(pe.sha1);
          }
          // URL overrides: only on a development page
          const prod = 'doom.viosarcade.xyz';
          out.serverProd = net.serverRoot(new URLSearchParams('server=https://evil.example'), prod);
          out.serverDev = net.serverRoot(new URLSearchParams('server=http://127.0.0.1:9'), '127.0.0.1');
          const choco = await import('/src/online/choco.js');
          out.hasRelayUrl = typeof choco.relayUrl === 'function';
          if (out.hasRelayUrl) {
            out.relayProd = choco.relayUrl(new URLSearchParams('relay=wss://evil.example'), prod);
            out.relayDev = choco.relayUrl(new URLSearchParams('relay=ws://127.0.0.1:9'), 'localhost');
            out.pinProd = choco.pinFor(new URLSearchParams('chocopin=evil.example:2342'), prod).addr;
          }
          // idgames paths
          out.idgames = [];
          for (const p of ['levels/doom2/../../../admin', 'levels/doom2/a/./b.zip', '/etc/passwd', 'levels/doom2/%2e%2e/x.zip']) {
            try { await lib.idgames.fetch(p); out.idgames.push('fetched'); } catch (e) { out.idgames.push(e.reason || String(e)); }
          }
          // zip bomb
          const zip = await import('/src/wads/zip.js');
          const raw = new Uint8Array(await (await fetch('/__bomb.zip')).arrayBuffer());
          const t0 = performance.now();
          try { await zip.unpack(raw); out.bomb = 'unpacked'; } catch (e) { out.bomb = String(e.message || e); }
          out.bombMs = Math.round(performance.now() - t0);
          // WAD directories
          const W = (await import('/src/wad/wad.js')).Wad;
          const wadWith = (count, dir, size) => { const b = new Uint8Array(size); b.set([0x50, 0x57, 0x41, 0x44]); const dv = new DataView(b.buffer); dv.setInt32(4, count, true); dv.setInt32(8, dir, true); return b; };
          const tryWad = (b) => { const t = performance.now(); try { const w = new W(b); return ['ok', w.lumps.length, Math.round(performance.now() - t)]; } catch (e) { return ['refused', 0, Math.round(performance.now() - t)]; } };
          out.wadHuge = tryWad(wadWith(3000000, 12, 12 + 3000000 * 16));
          out.wadNeg = tryWad(wadWith(-5, 12, 64));
          out.wadPast = tryWad(wadWith(1000, 12, 64));
          // Android: an APK link that leaves the repository's downloads
          const nat = await import('/src/offline/native.js');
          const rel = await nat.latestRelease();
          out.apk = rel && rel.apk;
          return out;
        }''')

        check(r.get('hasFsName') and all(n and re.fullmatch(r'[A-Za-z0-9_.-]+', n) and '/' not in n and not n.startswith(('-', '@', '.'))
                                         and n.upper() != 'FREEDOOM2.WAD' for n in r.get('names', [])) and len(set(n.upper() for n in r.get('names', []))) == len(r.get('names', [1])),
              f'engine file names are plain, unique and never the IWAD\'s: {r.get("names")}')
        sn = r.get('sessionNames') or []
        check(sn and all('/' not in n and '\\' not in n and not n.startswith(('-', '@', '.')) for n in sn),
              f'a host\'s WAD names reach the engine as plain names: {sn or r.get("sessionErr")}')
        bad = []
        for a in r['args']:
            for i, x in enumerate(a):
                if x.startswith('@') or (x.startswith('-') and x not in ('-sdnet', '-skill', '-warp', '-deathmatch', '-altdeath', '-nomonsters', '-sdrules', '-sdslots', '-sdme', '-sdjoin')):
                    bad.append(x)
        check(not bad, f'a host\'s game fields cannot inject engine arguments (injected: {bad})')
        check(r['memberFrames'] == 0, f'a member never sends WADs, even if the room says so ({r["memberFrames"]} frames sent)')
        check(r.get('hasShareable') and r.get('iwadKind') == 'iwad' and not r.get('iwadShared') and r.get('pwadShared'),
              f'the library shares PWADs only, never an IWAD (iwad {r.get("iwadShared")}, pwad {r.get("pwadShared")})')
        check(r['serverProd'] == 'https://sharedoomserver.viosarcade.xyz', f'?server= is ignored on the production site ({r["serverProd"]})')
        check(r['serverDev'] == 'http://127.0.0.1:9', '?server= works on a development page')
        check(r.get('hasRelayUrl') and r.get('relayProd') == 'wss://chocorelay.viosarcade.xyz' and r.get('relayDev') == 'ws://127.0.0.1:9'
              and r.get('pinProd') == 'play.viosarcade.xyz:2342', f'?relay= / ?chocopin= only on a development page ({r.get("relayProd")}, {r.get("pinProd")})')
        check(all(x == 'path' for x in r['idgames']), f'odd idgames paths are refused before any request ({r["idgames"]})')
        check(r['bomb'] != 'unpacked' and r['bombMs'] < 500, f'a zip bomb is refused quickly ({r["bomb"]!r} in {r["bombMs"]} ms)')
        check(r['wadHuge'][0] == 'refused', f'a WAD claiming 3 million lumps is refused ({r["wadHuge"]})')
        check(r['wadNeg'][0] == 'refused' and r['wadPast'][0] == 'refused', f'negative counts and directories past the end are refused ({r["wadNeg"]}, {r["wadPast"]})')
        check(not r['apk'], f'an APK link outside the repository\'s downloads is refused ({r["apk"]})')
        stray = [u for u in foreign if not u.startswith('https://api.github.com/')]
        check(not stray, f'no request left 127.0.0.1 ({stray[:3]})')
        check(not errors, f'no page errors ({errors[:2]})')
        browser.close()
    srv.shutdown()
    print(f'\n{"FAILED: " + str(len(failures)) if failures else "all passed"}')
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
