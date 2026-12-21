"""H2H-Xmas (the curated themes/xmas/h2h-xmas), headless: every level plays in ShareDoom's engine.

    "C:/Program Files/Python313/python.exe" tools/verify/h2hxmas.py [DOOM2 FOLDER]

The zip comes from an idgames mirror (skipped when offline); its WAD must be the catalog's (SHA-1 and
size). Then all 32 levels start on Freedoom: Phase 2, and on the player's own Doom II when there is
one (default: Steam's Doom 2\\base): each must reach the level and keep running with no missing
texture, flat or sprite and no engine error. H2H-Xmas brings its own sprites and flats in the
DeuSF style (SS_START / FF_START), which vanilla Doom needed merged; Crispy reads them as they are.
"""
import functools, hashlib, http.server, io, json, os, re, sys, threading, time, urllib.request, zipfile
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
os.environ.setdefault('SHAREDOOM_TEST_PORT', '8968')
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

MIRRORS = ['https://www.gamers.org/pub/idgames/', 'https://youfailit.net/pub/idgames/']
D2DIR = sys.argv[1] if len(sys.argv) > 1 else r'D:\SteamLibrary\steamapps\common\Doom 2\base'
fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


def main():
    cat = next(e for e in json.load(open(os.path.join(ROOT, 'src', 'wads', 'catalog.json'), encoding='utf-8'))['entries'] if e['id'] == 'h2h-xmas')
    z = None
    for m in MIRRORS:
        try:
            z = urllib.request.urlopen(urllib.request.Request(m + cat['idgames']['path'] + '.zip', headers={'User-Agent': 'ShareDoom test'}), timeout=60).read()
            break
        except Exception as e:
            print('   ', m, e)
    if not z:
        print('SKIP: no idgames mirror answered')
        return
    wad = zipfile.ZipFile(io.BytesIO(z)).read(cat['idgames']['member'])
    check('the idgames file is the catalog\'s (SHA-1, size)', hashlib.sha1(wad).hexdigest() == cat['sha1'] and len(wad) == cat['size'])
    d2 = next((os.path.join(D2DIR, f) for f in (os.listdir(D2DIR) if os.path.isdir(D2DIR) else []) if f.lower() == 'doom2.wad'), None)
    files = {'/h2h.wad': wad, '/doom2.wad': open(d2, 'rb').read() if d2 else None}

    class F(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            d = files.get(self.path)
            if d is None:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Content-Length', str(len(d)))
            self.end_headers()
            self.wfile.write(d)

        def log_message(self, *a):
            pass
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    fs = http.server.ThreadingHTTPServer(('127.0.0.1', PORT + 1), F)
    for s in (web, fs):
        threading.Thread(target=s.serve_forever, daemon=True).start()
    ADD = """async ([url, name, catalogId]) => { const { library } = await import('/src/wads/library.js'); await library.ready();
      const b = await (await fetch(url)).arrayBuffer();
      const e = await library.addFile(new File([b], name), catalogId ? { catalogId } : {}); return { sha1: e.sha1, game: e.game, maps: e.maps.length }; }"""
    PLAY = """async ([sha1, which, map]) => { const C = await import('/src/shell/catalog.js'); const L = await import('/src/wads/library.js');
      const e = L.library.list({}).find((x) => x.sha1 === sha1);
      const iwad = which === 'freedoom2' ? C.iwadById('freedoom2') : L.iwadGame(L.library.list({ kind: 'iwad' }).find((x) => x.game === 'doom2'));
      const old = __shell.engine; await __shell.startGame(iwad, { ...L.pwadEpisode(e, iwad), map }, 2);
      const t0 = Date.now();
      while (Date.now() - t0 < 30000) { const g = __shell.engine; const s = g && g !== old && g.running ? Array.from(g.gameStatus()) : null;
        if (s && s[0] === 0 && s[5] > 35) return s.slice(0, 3); await new Promise((r) => setTimeout(r, 300)); }
      return null; }"""
    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': 960, 'height': 600})
        log, errors = [], []
        page.on('console', lambda m: log.append(m.text))
        page.on('pageerror', lambda e: errors.append(str(e)))
        # the WADs screen's idgames list: the server's own index (server/data/idgames-meta.bin)
        index = open(os.path.join(ROOT, 'server', 'data', 'idgames-meta.bin'), 'rb').read()
        page.route('**/wads/idgames/index', lambda r: r.fulfill(body=index, headers={'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/gzip'}))
        page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
        page.wait_for_function('window.__shell !== undefined', timeout=90000)
        time.sleep(2)
        e = page.evaluate(ADD, [f'http://127.0.0.1:{PORT + 1}/h2h.wad', 'H2H-XMAS.WAD', 'h2h-xmas'])
        check('H2H-Xmas: a Doom II PWAD with 32 levels', e['game'] == 'doom2' and e['maps'] == 32, e)
        iwads = ['freedoom2']
        if d2:
            page.evaluate(ADD, [f'http://127.0.0.1:{PORT + 1}/doom2.wad', 'doom2.wad', None])
            iwads.append('doom2')
        else:
            print('SKIP Doom II: no doom2.wad in', D2DIR)
        for which in iwads:
            bad = []
            for m in range(1, 33):
                n = len(log)
                s = page.evaluate(PLAY, [e['sha1'], which, m])
                time.sleep(1)
                alive = page.evaluate('!!(__shell.engine && __shell.engine.running && __shell.engine.gameStatus()[0] === 0)')
                msgs = [l for l in log[n:] if re.search(r'not found|error|abort|R_[A-Z]\w+:|W_GetNumForName|invalid|exception', l, re.I)]
                if not s or s[2] != m or not alive or msgs:
                    bad.append((m, s, alive, msgs[:2]))
            check(f'H2H-Xmas on {which}: all 32 levels play, nothing missing', not bad, bad[:3])
        found = page.evaluate('''async () => { const L = await import('/src/wads/library.js');
          const out = {};
          for (const q of ['h2h', 'h2h-xmas']) out[q] = (await L.idgames.query({ q, limit: 200 })).results.filter((c) => /xmas/.test(c.path)).map((c) => [c.path, c.game]);
          return out; }''')
        check('the idgames search finds it (themes/xmas), as a Doom II WAD', all(['themes/xmas/h2h-xmas', 'doom2'] in v for v in found.values()), found)
        check('no page errors', not errors, errors[:3])
        b.close()
    web.shutdown()
    fs.shutdown()
    print('h2hxmas: ALL PASS' if not fails else f'h2hxmas: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
