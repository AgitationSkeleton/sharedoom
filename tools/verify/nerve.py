"""No Rest for the Living (headless): nerve.wad from the player's own files as a Doom II episode.

    "C:/Program Files/Python313/python.exe" tools/verify/nerve.py [WAD FOLDER]

Needs the player's own retail doom2.wad and nerve.wad (default: the 2024 re-release's folder in
Steam); skipped (exit 0) when they aren't on this machine. They are served to the page from that
folder on a second local port, never copied anywhere. Checks: nerve.wad is recognized whatever its
name (by its levels), kept as No Rest for the Living and never shareable (retail); Doom II from the
library gets the episode with its nine levels; starting it plays MAP01 as Crispy's own expansion
(gamemission pack_nerve), and the Hell on Earth episode stays plain Doom II.
"""
import functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
os.environ.setdefault('SHAREDOOM_TEST_PORT', '8961')
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

WADS = sys.argv[1] if len(sys.argv) > 1 else r'D:\SteamLibrary\steamapps\common\Ultimate Doom\rerelease'
WPORT = PORT + 1
ALLOWED = {'doom2.wad', 'nerve.wad'}
PACK_NERVE, DOOM2 = 10, 1                  # (d_mode.h GameMission_t)

fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


class Wads(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path.strip('/').lower() not in ALLOWED:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        data = open(os.path.join(WADS, self.path.strip('/')), 'rb').read()
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *a):
        pass


UPLOAD = """async ([url, name]) => {
  const { library } = await import('/src/wads/library.js');
  await library.ready();
  const b = await (await fetch(url)).arrayBuffer();
  const e = await library.addFile(new File([b], name));
  return { sha1: e.sha1, game: e.game, kind: e.kind, title: e.title, alt: e.alt || null };
}"""

START = """async (epId) => {
  const L = await import('/src/wads/library.js');
  const e = L.library.list({ kind: 'iwad' }).find((x) => x.game === 'doom2');
  const g = L.iwadGame(e);
  const ep = g.episodes.find((x) => (epId ? x.id === epId : !x.id || x.id === 'doom2' || x.title === 'Hell on Earth'));
  const old = __shell.engine;
  await __shell.startGame(g, ep, 2);
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    const s = __shell.engine && __shell.engine !== old && __shell.engine.running ? Array.from(__shell.engine.gameStatus()) : null;
    if (s && s[0] === 0 && s[5] > 5) return { state: s[0], map: s[2], mission: s[50] };
    await new Promise((r) => setTimeout(r, 300));
  }
  return null;
}"""


def main():
    if not all(os.path.exists(os.path.join(WADS, f)) for f in ALLOWED):
        print(f'SKIP: doom2.wad and nerve.wad not in {WADS}')
        return
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    wads = http.server.ThreadingHTTPServer(('127.0.0.1', WPORT), Wads)
    for s in (web, wads):
        threading.Thread(target=s.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': 960, 'height': 600})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
        page.wait_for_function('window.__shell !== undefined', timeout=90000)
        time.sleep(2)
        d2 = page.evaluate(UPLOAD, [f'http://127.0.0.1:{WPORT}/doom2.wad', 'doom2.wad'])
        check('Doom II added', d2['kind'] == 'iwad' and d2['game'] == 'doom2', d2)
        nv = page.evaluate(UPLOAD, [f'http://127.0.0.1:{WPORT}/nerve.wad', 'my-copy.wad'])
        check('nerve.wad recognized by its levels (any name): No Rest for the Living', nv['alt'] == 'nerve' and nv['title'] == 'No Rest for the Living', nv)
        share = page.evaluate("s => import('/src/wads/library.js').then(L => L.library.shareable(s)).then(x => x === null)", nv['sha1'])
        check('retail: never shareable in a room', share)
        eps = page.evaluate("""() => import('/src/wads/library.js').then(L => { const e = L.library.list({ kind: 'iwad' }).find((x) => x.game === 'doom2');
            const ep = L.iwadGame(e).episodes.find((x) => x.id === 'doom2.nerve'); return ep ? { title: ep.title, files: ep.files, maps: ep.maps.length } : null; })""")
        check('Doom II has the episode, nine levels, nerve.wad by its own name', eps and eps['title'] == 'No Rest for the Living' and eps['maps'] == 9 and eps['files'] == ['nerve.wad'], eps)
        r = page.evaluate(START, 'doom2.nerve')
        check('the episode plays MAP01 as No Rest for the Living (pack_nerve)', r and r['map'] == 1 and r['mission'] == PACK_NERVE, r)
        r = page.evaluate(START, None)
        check('Hell on Earth stays Doom II', r and r['map'] == 1 and r['mission'] == DOOM2, r)
        check('no page errors', not errors, '; '.join(errors[:3]))
        b.close()
    web.shutdown()
    wads.shutdown()
    print('nerve: ALL PASS' if not fails else f'nerve: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
