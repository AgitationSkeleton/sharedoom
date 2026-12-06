"""The installable web app (manifest.webmanifest, sw.js, src/offline/): builds
the published site (tools/build_site.py) into work/offline-site/, serves it,
and checks in headless Chromium that

- the browser finds it installable (CDP Page.getInstallabilityErrors) and its
  manifest has no errors;
- every address in the page is stamped, and the service worker keeps all of
  this version's files (code and engine on install, the WADs in the
  background) after the first visit;
- with the network cut off, a reload still boots the title and a game starts
  (on a WAD that was only cached in the background);
- after a version bump (a changed file, the site stamped again) the new worker
  installs and waits, the page says a new version is ready; accepted, it takes
  over and the page reloads into it, the old version's file and an old-named
  cache are let go, and the unchanged WADs stay (tools/verify/updates.py checks
  that nothing happens mid-game);
- Options > App offers installation.

    "C:/Program Files/Python313/python.exe" tools/verify/offline.py [--keep]

Headless only (nolock.js on every page). Port: SHAREDOOM_TEST_PORT (8790).
"""
import argparse
import functools
import http.server
import os
import shutil
import subprocess
import sys
import threading

from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from browser import launch, NOLOCK  # noqa: E402
from smoke import Quiet, ROOT, PORT  # noqa: E402

SITE = os.path.join(ROOT, 'work', 'offline-site')
PY = sys.executable
failures = []


def check(cond, what):
    print(('PASS ' if cond else 'FAIL ') + what, flush=True)
    if not cond:
        failures.append(what)


KEPT = "async () => (await (await caches.open('sharedoom-files')).keys()).map((r) => r.url)"
WANTED = """() => {
  const out = new Set();
  const map = JSON.parse(document.querySelector('script[type="importmap"]').textContent).imports;
  for (const u of Object.values(map)) out.add(new URL(u, document.baseURI).href);
  for (const [p, v] of Object.entries(window.__files)) out.add(new URL(p + '?v=' + v, document.baseURI).href);
  // (src/shell/favicon.js sets the icon links to data: URLs drawn at runtime)
  for (const el of document.querySelectorAll('link[href], script[src]')) { const u = el.getAttribute('href') || el.getAttribute('src'); if (!/^(data|blob):/.test(u)) out.add(new URL(u, document.baseURI).href); }
  return [...out];
}"""
UNSTAMPED = """() => [...document.querySelectorAll('link[href], script[src]')].map((e) => e.getAttribute('href') || e.getAttribute('src')).filter((u) => !u.includes('?v=') && !/^(data|blob):/.test(u))"""
START_GAME = """async (id) => {
  const c = await import('./src/shell/catalog.js');
  const iwad = c.IWADS.find((w) => w.id === id);
  __shell.startGame(iwad, iwad.episodes[0], 2);
  for (let i = 0; i < 100 && !(__shell.engine && __shell.engine.running && __shell.state === 'game'); i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 2500));
  const e = __shell.engine;
  return { state: __shell.state, running: !!(e && e.running), gamestate: e ? e.status()[0] : -1, iwad: e && __shell.current && __shell.current.iwad.id };
}"""


def wait_kept(pg, wanted, tries=240):
    kept = set()
    for _ in range(tries):
        kept = set(pg.evaluate(KEPT))
        if all(u in kept for u in wanted):
            return True, kept
        pg.wait_for_timeout(500)
    return False, kept


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--keep', action='store_true', help='keep work/offline-site afterwards')
    a = ap.parse_args()
    subprocess.run([PY, os.path.join(ROOT, 'tools', 'build_site.py'), '--out', SITE], check=True)
    # the General MIDI SoundFont is downloaded on demand and kept in IndexedDB, never precached
    sw = open(os.path.join(SITE, 'sw.js'), encoding='utf-8').read()
    check('.sf2' not in sw and 'TimGM6mb' not in sw and 'src/vendor/spessasynth/spessasynth_processor.min.js' in sw,
          'the service worker keeps the music synth code but no SoundFont')
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=SITE))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{PORT}/'
    try:
        with sync_playwright() as p:
            b = launch(p)
            ctx = b.new_context(viewport={'width': 1200, 'height': 800})
            ctx.add_init_script(path=NOLOCK)
            pg = ctx.new_page()
            errors = []
            pg.on('pageerror', lambda e: errors.append(str(e)))
            pg.goto(base)
            pg.wait_for_function('window.__shell !== undefined', timeout=60000)

            cdp = ctx.new_cdp_session(pg)
            errs = cdp.send('Page.getInstallabilityErrors').get('installabilityErrors', [])
            check(not errs, f'installable (no installability errors) {errs}')
            man = cdp.send('Page.getAppManifest')
            check(not man.get('errors'), f'manifest has no errors {man.get("errors")}')
            check(not pg.evaluate(UNSTAMPED), f'every page address is stamped {pg.evaluate(UNSTAMPED)}')

            pg.wait_for_function('navigator.serviceWorker.controller !== null', timeout=60000)
            check(True, 'the service worker controls the page after the first visit')
            wanted = pg.evaluate(WANTED)
            ok, kept = wait_kept(pg, wanted)
            missing = [u for u in wanted if u not in kept]
            wads = [u for u in wanted if '/wads/' in u]
            check(ok, f'all {len(wanted)} files of this version are kept ({len(wads)} WADs) {missing[:3]}')

            # Options > App
            pg.evaluate("() => __shell.menu.push(__shell.screens.app())")
            labels = pg.evaluate("() => __shell.menu.items.map((i) => i.label || i.text || '').join(' | ')")
            check('install' in labels.lower() and 'Desktop app' in labels, f'Options > App says how to install: {labels[:160]}')
            pg.evaluate("() => __shell.menu.pop()")

            # offline: reload boots the title, a game starts on a background-cached WAD
            ctx.set_offline(True)
            pg.reload()
            try:
                pg.wait_for_function('window.__shell && __shell.engine && __shell.engine.running && __shell.state === "title"', timeout=60000)
                check(True, 'offline, a reload boots the title')
            except Exception as e:
                check(False, f'offline, a reload boots the title: {e}')
            r = pg.evaluate(START_GAME, 'freedoom2')
            check(r['running'] and r['state'] == 'game' and r['gamestate'] == 0, f'offline, a Freedoom: Phase 2 game starts {r}')
            pg.evaluate("() => __shell.quitToTitle()")
            ctx.set_offline(False)

            # a version bump: one file changes, the site is stamped again
            old_sound = next(u for u in kept if '/src/shell/sound.js?v=' in u)
            pg.evaluate("async () => { const c = await caches.open('sharedoom-old-v0'); await c.put('/x', new Response('old')); }")
            with open(os.path.join(SITE, 'src', 'shell', 'sound.js'), 'a', encoding='utf-8') as f:
                f.write('\n// version bump (tools/verify/offline.py)\n')
            subprocess.run([PY, os.path.join(ROOT, 'tools', 'build_site.py'), '--restamp', SITE], check=True)
            pg.evaluate("async () => { window.__offline = (await import('./src/offline/offline.js')).offline; }")
            pg.evaluate("async () => (await navigator.serviceWorker.ready).update()")
            try:
                pg.wait_for_function('window.__offline.updateReady', timeout=60000)
                check(True, 'the new version installs, waits, and the page says so')
            except Exception as e:
                check(False, f'the new version installs, waits, and the page says so: {e}')
            notice = pg.evaluate("() => !!document.getElementById('update-notice')")
            check(notice, 'the "new version ready" notice is shown')
            kept_waiting = set(pg.evaluate(KEPT))
            check(old_sound in kept_waiting, 'while it waits, the running version keeps its files')
            # accepted (as the notice does): the worker takes over, the page reloads
            with pg.expect_navigation(timeout=60000):
                pg.evaluate("() => window.__offline.applyUpdate()")
            pg.wait_for_function('window.__shell && __shell.engine && __shell.engine.running', timeout=60000)
            pg.wait_for_function("navigator.serviceWorker.controller && navigator.serviceWorker.controller.state === 'activated'", timeout=60000)
            kept2 = set(pg.evaluate(KEPT))
            for _ in range(20):
                if old_sound not in kept2:
                    break
                pg.wait_for_timeout(250)
                kept2 = set(pg.evaluate(KEPT))
            check(old_sound not in kept2, "the old version's changed file is let go")
            check(any('/src/shell/sound.js?v=' in u for u in kept2), "the new version's file is kept")
            check(all(u in kept2 for u in wads), 'the unchanged WADs stay kept')
            names = pg.evaluate('async () => caches.keys()')
            check('sharedoom-old-v0' not in names, f'old caches are deleted {names}')
            snd = pg.evaluate("() => new URL(JSON.parse(document.querySelector('script[type=importmap]').textContent).imports['./src/shell/sound.js'], document.baseURI).href")
            check(snd != old_sound and snd in kept2, f'after the reload the new version runs ({snd.rsplit("/", 1)[-1]})')
            check(not errors, f'no page errors {errors[:2]}')
            b.close()
    finally:
        srv.shutdown()
        if not a.keep:
            shutil.rmtree(SITE, ignore_errors=True)
    print('offline:', 'ALL PASS' if not failures else f'{len(failures)} FAILED')
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
