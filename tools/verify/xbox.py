"""The Xbox levels (headless): E1M10 "Sewers" and MAP33 "Betray" in their Xbox slots.

    "C:/Program Files/Python313/python.exe" tools/verify/xbox.py [XBOXSPEC FOLDER] [DOOM2 FOLDER]

SEWERS.WAD and BETRAY.WAD (ClassicDOOM.com's xboxspec.zip, unpacked; default the project's
sources\\wiki info\\xboxspec) are put in the library as the catalog's xbox-sewers / xbox-betray, as
a download would. Checks: the shareware's Knee-Deep in the Dead lists E1M10 Sewers; a shareware
game loads ShareDoom's sdxbox.wad (no "cannot -file with the shareware"), E1M1's line 268 is the
Xbox secret exit switch (special 51) and E1M10 plays; with the player's own doom2.wad (default:
Steam's Doom 2\\base; skipped without it), Doom II lists MAP33 Betray, MAP02's line 283 is the
secret exit and MAP33 plays.
"""
import functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
os.environ.setdefault('SHAREDOOM_TEST_PORT', '8963')
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

SPEC = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, '..', '..', 'sources', 'wiki info', 'xboxspec')
D2DIR = sys.argv[2] if len(sys.argv) > 2 else r'D:\SteamLibrary\steamapps\common\Doom 2\base'
WPORT = PORT + 1
FILES = {'sewers.wad': SPEC, 'betray.wad': SPEC, 'doom2.wad': D2DIR}

fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


def find(folder, name):
    for f in os.listdir(folder) if os.path.isdir(folder) else []:
        if f.lower() == name:
            return os.path.join(folder, f)
    return None


class Files(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        name = self.path.strip('/').lower()
        p = find(FILES[name], name) if name in FILES else None
        if not p:
            self.send_error(404)
            return
        data = open(p, 'rb').read()
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *a):
        pass


ADD = """async ([url, name, catalogId]) => {
  const { library } = await import('/src/wads/library.js');
  await library.ready();
  const b = await (await fetch(url)).arrayBuffer();
  const e = await library.addFile(new File([b], name), catalogId ? { catalogId } : {});
  return { sha1: e.sha1, game: e.game, kind: e.kind };
}"""

# start a game (iwad from the catalog or the library) at a map; the level's state and lines
START = """async ([which, map, lines]) => {
  const C = await import('/src/shell/catalog.js');
  const L = await import('/src/wads/library.js');
  let iwad, ep;
  if (which === 'doom1') { iwad = C.iwadById('doom1'); ep = iwad.episodes[0]; }
  else { iwad = L.iwadGame(L.library.list({ kind: 'iwad' }).find((x) => x.game === 'doom2')); ep = iwad.episodes[0]; }
  const listed = C.mapsOf(iwad, ep).map((m) => m.label);
  const old = __shell.engine;
  await __shell.startGame(iwad, { ...ep, map }, 2);
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    const e = __shell.engine;
    const s = e && e !== old && e.running ? Array.from(e.gameStatus()) : null;
    if (s && s[0] === 0 && s[5] > 5) {
      return { listed, state: s[0], episode: s[1], map: s[2], mode: s[51], xbox: s[52],
        lines: Object.fromEntries(lines.map((n) => [n, e.mod._sharedoom_line_special(n)])) };
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return { listed, timeout: true };
}"""


def main():
    if not find(SPEC, 'sewers.wad') or not find(SPEC, 'betray.wad'):
        print(f'SKIP: SEWERS.WAD / BETRAY.WAD not in {SPEC}')
        return
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    files = http.server.ThreadingHTTPServer(('127.0.0.1', WPORT), Files)
    for s in (web, files):
        threading.Thread(target=s.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': 960, 'height': 600})
        errors, log = [], []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: log.append(m.text))
        page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
        page.wait_for_function('window.__shell !== undefined', timeout=90000)
        time.sleep(2)
        page.evaluate(ADD, [f'http://127.0.0.1:{WPORT}/sewers.wad', 'SEWERS.WAD', 'xbox-sewers'])
        page.evaluate(ADD, [f'http://127.0.0.1:{WPORT}/betray.wad', 'BETRAY.WAD', 'xbox-betray'])

        r = page.evaluate(START, ['doom1', 1, [272]])          # (the shareware's E1M1: line 272; Ultimate Doom's 268)
        if os.environ.get('VERBOSE'):
            print('    FS', page.evaluate("__shell.engine.mod.FS.readdir('/').filter((n) => /wad/i.test(n))"), page.evaluate("JSON.stringify(__shell.current && __shell.current.args)"))
            print('   ', page.evaluate('''async () => { try {
              const L = await import('/src/wads/library.js'); const X = await import('/src/wad/xbox.js'); const S = await import('/src/storage/wads.js');
              const h = L.library.find({ catalogId: 'xbox-sewers' }); if (!h) return 'no helper';
              const lv = await L.library.get(h.sha1); const iw = await S.wadBytes('doom1.wad'); const fd = (await S.wad('freedoom1.wad')).lump('D_E2M1');
              const out = X.buildXboxWad('doom1', iw, lv, { e2m1: fd }); if (!out) return 'null';
              const { Wad } = await import('/src/wad/wad.js'); return new Wad(out).lumps.map((l) => l.name + ':' + l.size).join(' ');
            } catch (e) { return 'ERR ' + e.message + ' ' + e.stack; } }'''))
        check('shareware: Knee-Deep in the Dead lists E1M10 Sewers', 'E1M10 Sewers' in (r.get('listed') or []), (r.get('listed') or [])[-2:])
        check('shareware E1M1 plays with sdxbox.wad (no "-file with the shareware")', r.get('map') == 1 and not any('shareware' in l and 'cannot' in l.lower() for l in log), r)
        check('shareware E1M1 line 272 (the courtyard wall): the Xbox secret exit switch (51)', (r.get('lines') or {}).get('272') == 51, r.get('lines'))
        r = page.evaluate(START, ['doom1', 10, [268]])
        check('E1M10 Sewers plays', r.get('episode') == 1 and r.get('map') == 10, r)

        d2 = find(D2DIR, 'doom2.wad')
        if d2:
            page.evaluate(ADD, [f'http://127.0.0.1:{WPORT}/doom2.wad', 'doom2.wad', None])
            r = page.evaluate(START, ['doom2', 2, [283]])
            check('Doom II lists MAP33 Betray', 'MAP33 Betray' in (r.get('listed') or []), (r.get('listed') or [])[-2:])
            check('MAP02 line 283: the Xbox secret exit switch (51)', (r.get('lines') or {}).get('283') == 51, r)
            r = page.evaluate(START, ['doom2', 33, [0]])
            check('MAP33 Betray plays', r.get('map') == 33 and r.get('state') == 0, r)
        else:
            print('SKIP Doom II: no doom2.wad in', D2DIR)
        check('no page errors', not errors, '; '.join(errors[:3]))
        b.close()
    web.shutdown()
    files.shutdown()
    print('xbox: ALL PASS' if not fails else f'xbox: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
