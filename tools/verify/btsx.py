"""Back to Saturn X (headless): the curated, pinned two-WAD episodes through the catalog.

    "C:/Program Files/Python313/python.exe" tools/verify/btsx.py ZIP_FOLDER

ZIP_FOLDER holds btsx_e1.zip and btsx_e2.zip as idgames has them (levels/doom2/megawads/); it is
served as the idgames mirror of a local wrangler dev (IDGAMES_MIRRORS), so nothing is downloaded
from the internet here. Skipped without it. Checks: both episodes are listed first among the
curated WADs; catalog.fetch merges each zip's a and b WADs into the pinned file (SHA-1 match);
Episode 1 starts at MAP01 on Freedoom: Phase 2 (its DEHACKED lump is loaded by Crispy itself).
"""
import functools, http.server, os, shutil, subprocess, sys, threading, time, urllib.request
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
os.environ.setdefault('SHAREDOOM_TEST_PORT', '8964')
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

ZIPS = sys.argv[1] if len(sys.argv) > 1 else None
SPORT, MPORT = PORT + 2, PORT + 4           # wrangler (and its inspector), the mirror
SERVER = f'http://127.0.0.1:{SPORT}'
fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


class Mirror(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        return os.path.join(ZIPS, os.path.basename(path.split('?')[0]))

    def log_message(self, *a):
        pass


def wrangler():
    js = os.path.join(ROOT, 'server', 'node_modules', 'wrangler', 'bin', 'wrangler.js')
    os.makedirs(os.path.join(ROOT, 'work'), exist_ok=True)
    log = open(os.path.join(ROOT, 'work', 'btsx-wrangler.log'), 'w')
    p = subprocess.Popen([shutil.which('node'), js, 'dev', '--port', str(SPORT), '--inspector-port', str(SPORT + 1), '--ip', '127.0.0.1',
                          '--show-interactive-dev-session=false', '--var', f'IDGAMES_MIRRORS:http://127.0.0.1:{MPORT}/'],
                         cwd=os.path.join(ROOT, 'server'), stdout=log, stderr=subprocess.STDOUT)
    for _ in range(120):
        time.sleep(0.5)
        try:
            if urllib.request.urlopen(SERVER + '/health', timeout=2).status == 200:
                return p
        except Exception:
            pass
    stop(p)
    raise SystemExit('wrangler dev did not start (work/btsx-wrangler.log)')


def stop(p):
    if p and p.poll() is None:
        subprocess.run(['taskkill', '/PID', str(p.pid), '/T', '/F'], capture_output=True) if os.name == 'nt' else p.kill()


def main():
    if not ZIPS or not all(os.path.exists(os.path.join(ZIPS, f'btsx_{e}.zip')) for e in ('e1', 'e2')):
        print('SKIP: give the folder with btsx_e1.zip and btsx_e2.zip')
        return
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    mirror = http.server.ThreadingHTTPServer(('127.0.0.1', MPORT), Mirror)
    for s in (web, mirror):
        threading.Thread(target=s.serve_forever, daemon=True).start()
    proc = wrangler()
    try:
        with sync_playwright() as p:
            b = launch(p)
            page = new_page(b, viewport={'width': 960, 'height': 600})
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(f'http://127.0.0.1:{PORT}/index.html?test&server={SERVER}')
            page.wait_for_function('window.__shell !== undefined', timeout=90000)
            time.sleep(2)
            first = page.evaluate("import('/src/wads/library.js').then(async (L) => { await L.library.ready(); for (let i = 0; i < 50 && !L.catalog.list().length; i++) await new Promise((r) => setTimeout(r, 100)); return L.catalog.list().slice(0, 2).map((e) => e.id); })")
            check('Back to Saturn X first among the curated WADs (pinned)', first == ['btsx_e1', 'btsx_e2'], first)
            for e in ('btsx_e1', 'btsx_e2'):
                r = page.evaluate("""async (id) => { const L = await import('/src/wads/library.js'); try {
                    const x = await L.catalog.fetch(id); return { sha1: x.sha1, want: L.catalog.get(id).sha1, maps: x.maps.length, kind: x.kind };
                  } catch (err) { return { error: err.text || err.message }; } }""", e)
                check(f'{e}: fetched, its two WADs merged into the pinned file', r.get('sha1') and r.get('sha1') == r.get('want'), r)
            r = page.evaluate("""async () => {
              const L = await import('/src/wads/library.js'); const C = await import('/src/shell/catalog.js');
              const entry = L.library.find({ catalogId: 'btsx_e1' });
              const iwad = C.iwadById('freedoom2'); const ep = L.pwadEpisode(entry, iwad);
              const old = __shell.engine; await __shell.startGame(iwad, ep, 2);
              const t0 = Date.now();
              while (Date.now() - t0 < 60000) {
                const en = __shell.engine; const s = en && en !== old && en.running ? Array.from(en.gameStatus()) : null;
                if (s && s[0] === 0 && s[5] > 5) return { map: s[2], files: ep.files };
                await new Promise((res) => setTimeout(res, 300));
              }
              return { timeout: true };
            }""")
            check('Episode 1 plays MAP01 on Freedoom: Phase 2', r.get('map') == 1, r)
            check('no page errors', not errors, '; '.join(errors[:3]))
            b.close()
    finally:
        stop(proc)
        web.shutdown()
        mirror.shutdown()
    print('btsx: ALL PASS' if not fails else f'btsx: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
