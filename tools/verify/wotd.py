"""The Wad of the Day (Singleplayer > Wad of the Day), headless.

    "C:/Program Files/Python313/python.exe" tools/verify/wotd.py

Today's megawad is fetched once from soulsphere.org (public domain; skipped when offline) and served
to the page in place of the ShareDoom server's /wads/wotd (server/test covers that route). A second
copy with four deathmatch starts added to every level stands for a day whose megawad has them.
Checks:
- Singleplayer lists Wad of the Day; picking it fetches the WAD and offers Play and Randomizer, no
  Deathmatch (SLIGE's megawads have co-op starts only), and says it is single player only;
- it is in the library once, as the Wad of the Day: not in Add-ons, not in the rooms' WADs list;
- Play starts MAP01 on Freedoom: Phase 2 (no Doom II added) with the megawad, and offers no Save Game
  or Load Game; the Randomizer starts it with a seed;
- picking it again with the other copy replaces the first (one Wad of the Day in the library), offers
  Deathmatch, and the rooms' WADs list has it.
Nothing is kept: the browser profile is a fresh one.
"""
import functools, http.server, io, os, struct, sys, threading, time, urllib.request, zipfile
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
os.environ.setdefault('SHAREDOOM_TEST_PORT', '8967')
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

URL = 'https://soulsphere.org/hacks/slige/megawad.zip'
fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


def with_dm_starts(zbytes):
    """The same megawad with four deathmatch starts (type 11) on every level, beside player 1's start."""
    z = zipfile.ZipFile(io.BytesIO(zbytes))
    name = next(n for n in z.namelist() if n.lower().endswith('.wad'))
    w = bytearray(z.read(name))
    n, d = struct.unpack('<ii', w[4:12])
    lumps = [list(struct.unpack('<ii8s', w[d + 16 * i:d + 16 * i + 16])) for i in range(n)]
    data, out = bytearray(), []
    for p, s, nm in lumps:
        b = bytes(w[p:p + s])
        if nm.rstrip(b'\0') == b'THINGS':
            things = [b[k:k + 10] for k in range(0, len(b), 10)]
            p1 = next(t for t in things if struct.unpack('<hhhhh', t)[3] == 1)
            x, y = struct.unpack('<hh', p1[:4])
            b += b''.join(struct.pack('<hhhhh', x + dx, y + dy, 0, 11, 7) for dx, dy in ((32, 0), (-32, 0), (0, 32), (0, -32)))
        out.append((len(data) + 12, len(b), nm))
        data += b
    dirpos = 12 + len(data)
    wad = b'PWAD' + struct.pack('<ii', n, dirpos) + bytes(data) + b''.join(struct.pack('<ii8s', p, s, nm) for p, s, nm in out)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w') as zo:
        zo.writestr('megawad.wad', wad)
        for t in z.namelist():
            if t.lower().endswith('.txt'):
                zo.writestr(t, z.read(t))
    return buf.getvalue()


def main():
    try:
        day = urllib.request.urlopen(urllib.request.Request(URL, headers={'User-Agent': 'ShareDoom test'}), timeout=30).read()
    except Exception as e:
        print('SKIP: no Wad of the Day from soulsphere.org:', e)
        return
    dm = with_dm_starts(day)
    served = {'zip': day}
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': 960, 'height': 600})
        errors, log, asked = [], [], []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: log.append(m.text))

        def wotd_route(route):
            asked.append(1)
            route.fulfill(status=200, body=served['zip'], headers={'Content-Type': 'application/zip', 'Access-Control-Allow-Origin': '*'})
        page.route('**/wads/wotd', wotd_route)
        page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
        page.wait_for_function('window.__shell !== undefined', timeout=90000)
        time.sleep(2)

        # Singleplayer > Wad of the Day: picked from the menu as a player would (its row's action)
        PICK = '''async () => {
          const S = (await import('/src/shell/screens.js')).screens(__shell);
          const row = S.newGame().items().find((i) => i.label === 'Wad of the Day');
          if (!row) return null;
          row.run();
          const t0 = Date.now();
          while (Date.now() - t0 < 30000) {
            const s = __shell.menu.screen;
            if (s && s.title === 'Wad of the Day' && !(typeof s.items === 'function' ? s.items() : s.items).some((i) => /Fetching/.test(i.text || ''))) break;
            await new Promise((r) => setTimeout(r, 200));
          }
          const s = __shell.menu.screen, items = typeof s.items === 'function' ? s.items() : s.items;
          const L = await import('/src/wads/library.js');
          const all = L.library.list({ wotd: true }).filter((e) => e.source === 'wotd');
          return { labels: items.filter((i) => i.type === 'action').map((i) => i.label), text: items.map((i) => i.text || '').join(' | '),
            entries: all.map((e) => ({ sha1: e.sha1, title: e.title, multi: e.multi, maps: e.maps.length })),
            listed: L.library.list({}).some((e) => e.source === 'wotd'),
            addons: S.addons().items().map((i) => i.label).filter(Boolean) };
        }'''
        r = page.evaluate(PICK)
        check('Singleplayer lists Wad of the Day; picking it fetches the WAD', r is not None and len(asked) == 1, (r and r.get('text'), len(asked)))
        if r is None:
            return finish(b, web)
        check('it offers Play and the Randomizer, and no Deathmatch (no deathmatch starts)', r['labels'] == ['Play', 'Randomizer'], r['labels'])
        check('it says it is single player only', 'Single player only' in r['text'], r['text'])
        check('one Wad of the Day in the library, 32 levels, not for rooms', len(r['entries']) == 1 and r['entries'][0]['maps'] == 32 and not r['entries'][0]['multi'], r['entries'])
        check('it is not in the library lists or in Add-ons', not r['listed'] and not any(r['entries'][0]['title'][:20] in x for x in r['addons']), r['addons'])
        first = r['entries'][0]['sha1']

        LOBBY = '''async (sha1) => { const W = await import('/src/shell/screens-wads.js');
          const scr = W.wadsTab(__shell.menu, { mode: 'lobby', tab: 'mine' });
          const items = (scr.panels ? scr.panels() : [{ items: typeof scr.items === 'function' ? scr.items() : scr.items }]).flatMap((p) => p.items || []);
          return items.some((i) => String(i.card || '').includes(sha1)); }'''
        check('the rooms\' WADs list leaves it out', not page.evaluate(LOBBY, first))

        # Play: Freedoom: Phase 2 (no Doom II here), MAP01, with no saves
        START = '''async (label) => {
          const old = __shell.engine;
          const s = __shell.menu.screen; (typeof s.items === 'function' ? s.items() : s.items).find((i) => i.label === label).run();
          await new Promise((r) => setTimeout(r, 300));
          const sk = __shell.menu.screen; (typeof sk.items === 'function' ? sk.items() : sk.items).filter((i) => i.type === 'action')[2].run();
          const t0 = Date.now();
          while (Date.now() - t0 < 30000) { const e = __shell.engine; const st = e && e !== old && e.running ? Array.from(e.gameStatus()) : null;
            if (st && st[0] === 0 && st[5] > 35) {
              const c = __shell.current;
              return { map: st[2], iwad: c.iwad.id, files: c.files, wotd: c.wotd, rando: !!c.rando, args: c.args,
                pause: __shell.saves.pauseItems().map((i) => i.label), plain: __shell.saves.plain() };
            }
            await new Promise((r) => setTimeout(r, 300)); }
          return null; }'''
        g = page.evaluate(START, 'Play')
        check('Play starts MAP01 on Freedoom: Phase 2 with the megawad', g and g['map'] == 1 and g['iwad'] == 'freedoom2' and any(first[:6] in str(f) for f in g['files']), g)
        check('no Save Game or Load Game in it', g and g['wotd'] and not g['pause'] and not g['plain'], g and g['pause'])
        bad = [l for l in log if 'not found' in l or 'R_' in l]
        check('the level has every texture and flat', not bad, bad[:3])

        page.evaluate("__shell.restartTitle()"); time.sleep(2)
        r = page.evaluate(PICK)
        g = page.evaluate(START, 'Randomizer')
        check('the Randomizer starts it with a seed', g and g['rando'] and '-sdrando' in g['args'] and g['map'] == 1, g and g['args'])

        # another day, with deathmatch starts: it replaces the first, Deathmatch offered, rooms may use it
        served['zip'] = dm
        page.evaluate("__shell.restartTitle()"); time.sleep(2)
        r = page.evaluate(PICK)
        check('picking it again fetches it again', len(asked) == 3, len(asked))
        check('the new one replaces the old (one in the library)', len(r['entries']) == 1 and r['entries'][0]['sha1'] != first, r['entries'])
        check('with co-op and deathmatch starts: Deathmatch offered, rooms may use it', r['labels'] == ['Play', 'Randomizer', 'Deathmatch'] and r['entries'][0]['multi'], (r['labels'], r['entries']))
        check('the rooms\' WADs list has it', page.evaluate(LOBBY, r['entries'][0]['sha1']))
        check('no page errors', not errors, errors[:3])
        return finish(b, web)


def finish(b, web):
    b.close()
    web.shutdown()
    print('wotd: ALL PASS' if not fails else f'wotd: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
