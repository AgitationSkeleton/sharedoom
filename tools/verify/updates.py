"""Update notices and the favicon, headless (nolock.js on every page, no real
network: GitHub's API is answered by Playwright route interception).

Repository pages (served from the repo root):
- favicon: <link rel=icon> and apple-touch-icon become PNG data URLs of the
  STFST01 face, with pixels drawn; Doomguy (doom1.wad) with the Doom look,
  Freedoom's face without it, and the two differ;
- Android app (a stand-in Capacitor): a newer release -> the notice on the
  main menu, hidden in and over a game, clicking it opens the release's APK
  (only in this repository's downloads); same version, 404, rate limit,
  offline, a foreign APK link -> nothing;
- desktop app (a stand-in window.sharedoomApp): a downloaded update -> "restart
  to update" on the main menu only, never mid-game; a notify-only copy -> its
  release page.

Built site (tools/build_site.py -> work/updates-site):
- the built icons are the face (not the repository's neutral ones), and
  src/version.js carries client/package.json's version (Options > App);
- a new version's service worker waits: the notice says reload, the old
  version keeps running through a game, the worker takes over only when the
  notice is accepted, and the page reloads into the new version.

    "C:/Program Files/Python313/python.exe" tools/verify/updates.py [--keep]

Port: SHAREDOOM_TEST_PORT (8790).
"""
import argparse
import base64
import functools
import http.server
import io
import json
import os
import shutil
import subprocess
import sys
import threading

from PIL import Image
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from browser import launch, NOLOCK  # noqa: E402
from smoke import Quiet, ROOT, PORT  # noqa: E402

SITE = os.path.join(ROOT, 'work', 'updates-site')
PY = sys.executable
API = 'https://api.github.com/repos/AgitationSkeleton/sharedoom/releases/latest'
DL = 'https://github.com/AgitationSkeleton/sharedoom/releases/download/'
failures = []


def check(cond, what):
    print(('PASS ' if cond else 'FAIL ') + what, flush=True)
    if not cond:
        failures.append(what)


def serve(directory):
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=directory))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def png_info(data_url):
    """(width, height, opaque pixel count, distinct colours) of a PNG data URL."""
    raw = base64.b64decode(data_url.split(',', 1)[1])
    im = Image.open(io.BytesIO(raw)).convert('RGBA')
    return im.width, im.height, opaque(im), len(im.getcolors(1 << 20))


def opaque(im):
    return sum(1 for a in im.getchannel('A').tobytes() if a)


BOOTED = 'window.__shell && __shell.engine && __shell.engine.running && __shell.state === "title"'
START_GAME = """async () => {
  const c = await import('./src/shell/catalog.js');
  const w = c.IWADS.find((x) => x.id === 'doom1');
  __shell.startGame(w, w.episodes[0], 2);
  for (let i = 0; i < 100 && !(__shell.engine && __shell.engine.running && __shell.state === 'game'); i++) await new Promise((r) => setTimeout(r, 100));
  return __shell.state;
}"""
NOTICE = """() => { const el = document.getElementById('update-notice');
  return el ? { kind: el.dataset.kind, title: el.title, shown: getComputedStyle(el).display !== 'none' && el.offsetWidth > 0 } : null; }"""
CURRENT = "async () => { const u = (await import('./src/shell/updates.js')).updates.current; return u && { kind: u.kind, version: u.version, text: u.text }; }"


# ---- favicon ---------------------------------------------------------------

def favicon(b, base):
    ctx = b.new_context(viewport={'width': 1100, 'height': 700})
    ctx.add_init_script(path=NOLOCK)
    pg = ctx.new_page()
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(base + '?test')
    pg.wait_for_function(BOOTED, timeout=60000)
    pg.wait_for_function("document.querySelector('link[rel=icon]').dataset.face", timeout=20000)
    icon = pg.evaluate("() => { const l = document.querySelector('link[rel=icon]'); return { href: l.href, face: l.dataset.face }; }")
    touch = pg.evaluate("() => document.querySelector('link[rel=apple-touch-icon]').href")
    check(icon['href'].startswith('data:image/png') and touch.startswith('data:image/png'), 'favicon and apple-touch-icon are PNG data URLs')
    w, h, solid, colours = png_info(icon['href'])
    check(icon['face'] == 'doom1.wad', f'with the Doom look the face is Doomguy from doom1.wad ({icon["face"]})')
    check((w, h) == (64, 64) and solid > 600 and colours > 10, f'the favicon has the face drawn ({w}x{h}, {solid} pixels, {colours} colours)')
    tw, th, tsolid, _ = png_info(touch)
    check((tw, th) == (180, 180) and tsolid == 180 * 180, f'the apple-touch-icon is 180x180 and opaque ({tw}x{th})')
    pg.evaluate("async () => { const s = await import('./src/shell/settings.js'); s.update({ doom1Overlay: false, theme: 'freedoom' }); }")
    pg.wait_for_function("document.querySelector('link[rel=icon]').dataset.face === 'freedoom2.wad'", timeout=20000)
    fd = pg.evaluate("() => document.querySelector('link[rel=icon]').href")
    _, _, fsolid, fcolours = png_info(fd)
    check(fd != icon['href'] and fsolid > 600 and fcolours > 10, f'without the Doom look it is Freedoom\'s face, and it differs ({fsolid} pixels)')
    pg.evaluate("async () => { const s = await import('./src/shell/settings.js'); s.update({ doom1Overlay: true }); }")
    pg.wait_for_function("document.querySelector('link[rel=icon]').dataset.face === 'doom1.wad'", timeout=20000)
    check(pg.evaluate("() => document.querySelector('link[rel=icon]').href") == icon['href'], 'turning the Doom look back on brings Doomguy back')
    check(not errors, f'favicon: no page errors {errors[:2]}')
    ctx.close()


# ---- Android ---------------------------------------------------------------

FAKE_ANDROID = """
window.__opened = [];
window.Capacitor = {
  isNativePlatform: () => true, getPlatform: () => 'android',
  Plugins: { App: { getInfo: async () => ({ version: '0.1.0' }), addListener: () => {}, minimizeApp: () => {} } },
};
"""


def release(tag, apk_url=None):
    assets = [{'name': f'ShareDoom-{tag.lstrip("v")}-win-x64.exe', 'browser_download_url': DL + f'{tag}/ShareDoom.exe'}]
    if apk_url is not False:
        assets.append({'name': f'ShareDoom-{tag.lstrip("v")}-android.apk',
                       'browser_download_url': apk_url or DL + f'{tag}/ShareDoom-{tag.lstrip("v")}-android.apk'})
    return {'tag_name': tag, 'draft': False, 'prerelease': False,
            'html_url': f'https://github.com/AgitationSkeleton/sharedoom/releases/tag/{tag}', 'assets': assets}


def android_case(b, base, answer, label, expect):
    """answer: ('json', obj) | ('status', code) | ('offline',)"""
    ctx = b.new_context(viewport={'width': 1100, 'height': 700})
    ctx.add_init_script(path=NOLOCK)
    ctx.add_init_script(FAKE_ANDROID)
    asked = []
    opened = []

    def api(route):
        asked.append(route.request.url)
        cors = {'Access-Control-Allow-Origin': '*'}
        if answer[0] == 'json':
            route.fulfill(status=200, headers=cors, content_type='application/json', body=json.dumps(answer[1]))
        elif answer[0] == 'status':
            route.fulfill(status=answer[1], headers=cors, content_type='application/json', body='{"message":"no"}')
        else:
            route.abort('internetdisconnected')

    def download(route):
        opened.append(route.request.url)
        route.abort()

    # (the route added last is asked first)
    ctx.route('https://**', lambda r: (opened.append(r.request.url), r.abort()))   # nothing else leaves
    ctx.route('https://github.com/**', download)
    ctx.route(API, api)
    pg = ctx.new_page()
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(base + '?test')
    pg.wait_for_function(BOOTED, timeout=60000)
    pg.wait_for_timeout(1500)
    cur = pg.evaluate(CURRENT)
    n = pg.evaluate(NOTICE)
    check(bool(asked), f'Android, {label}: the latest release is asked for')
    if not expect:
        check(cur is None and n is None, f'Android, {label}: no notice ({cur})')
    else:
        check(cur and cur['kind'] == 'android' and cur['version'] == expect and n and n['shown'],
              f'Android, {label}: notice on the main menu ({cur and cur["text"]})')
        pg.evaluate(START_GAME)
        n2 = pg.evaluate(NOTICE)
        check(n2 is not None and not n2['shown'], 'Android: the notice is hidden during a game')
        pg.evaluate("() => document.getElementById('update-notice').click()")
        pg.wait_for_timeout(300)
        check(not opened, 'Android: a click during a game opens nothing')
        pg.evaluate("() => __shell.pause()")
        check(not pg.evaluate(NOTICE)['shown'], 'Android: hidden over a paused game too')
        pg.evaluate("() => __shell.quitToTitle()")
        pg.wait_for_function("__shell.state === 'title'")
        check(pg.evaluate(NOTICE)['shown'], 'Android: back on the main menu it shows again')
        pg.evaluate("() => document.getElementById('update-notice').click()")
        pg.wait_for_timeout(800)
        want = DL + f'v{expect}/ShareDoom-{expect}-android.apk'
        check(opened == [want], f'Android: clicking it opens the release\'s APK ({opened})')
    check(not errors, f'Android, {label}: no page errors {errors[:2]}')
    ctx.close()


# ---- desktop ---------------------------------------------------------------

FAKE_DESKTOP = """
window.__restarts = 0;
window.__dt = { ready: [], out: [] };
window.sharedoomApp = {
  version: '0.1.0',
  isFullScreen: () => false, setFullScreen: () => {}, onFullScreenChange: () => {},
  onUpdateReady: (f) => window.__dt.ready.push(f),
  onUpdateAvailable: (f) => window.__dt.out.push(f),
  restartToUpdate: () => { window.__restarts++; },
};
"""


def desktop(b, base):
    ctx = b.new_context(viewport={'width': 1100, 'height': 700})
    ctx.add_init_script(path=NOLOCK)
    ctx.add_init_script(FAKE_DESKTOP)
    asked = []
    ctx.route('https://**', lambda r: (asked.append(r.request.url), r.abort()))
    pg = ctx.new_page()
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(base + '?test')
    pg.wait_for_function(BOOTED, timeout=60000)
    check(pg.evaluate(NOTICE) is None, 'desktop: nothing before an update is downloaded')
    check(not asked, f'desktop: the page itself asks no server (electron-updater does) {asked}')
    # a notify-only copy (unsigned macOS, .deb, the zip)
    pg.evaluate("() => window.__dt.out.forEach((f) => f({ version: '0.2.0', url: 'https://github.com/AgitationSkeleton/sharedoom/releases/tag/v0.2.0' }))")
    cur = pg.evaluate(CURRENT)
    check(cur and cur['kind'] == 'desktop-notify' and pg.evaluate(NOTICE)['shown'], f'desktop, notify-only copy: "version out" notice ({cur and cur["text"]})')
    # downloaded: restart to update, only from the main menu
    pg.evaluate("() => window.__dt.ready.forEach((f) => f('0.2.0'))")
    cur = pg.evaluate(CURRENT)
    check(cur and cur['kind'] == 'desktop' and 'RESTART' in cur['text'], f'desktop: downloaded -> "restart to update" ({cur and cur["text"]})')
    pg.evaluate(START_GAME)
    check(not pg.evaluate(NOTICE)['shown'], 'desktop: hidden during a game')
    pg.evaluate("() => document.getElementById('update-notice').click()")
    check(pg.evaluate('window.__restarts') == 0, 'desktop: never restarts mid-game')
    pg.evaluate("() => __shell.quitToTitle()")
    pg.wait_for_function("__shell.state === 'title'")
    labels = pg.evaluate("() => { __shell.menu.push(__shell.screens.app()); const t = __shell.menu.items.map((i) => i.label || i.text || '').join(' | '); __shell.menu.pop(); return t; }")
    check('Restart to update' in labels, f'desktop: Options > App offers it too ({labels[:120]})')
    pg.evaluate("() => document.getElementById('update-notice').click()")
    check(pg.evaluate('window.__restarts') == 1, 'desktop: on the main menu, the click restarts to update')
    check(not errors, f'desktop: no page errors {errors[:2]}')
    ctx.close()


# ---- the built site: icons, version, the waiting service worker ---------------

def built_site(b, base):
    version = json.load(open(os.path.join(ROOT, 'client', 'package.json'), encoding='utf-8'))['version']
    built = open(os.path.join(SITE, 'icons', 'icon-512.png'), 'rb').read()
    repo = open(os.path.join(ROOT, 'icons', 'icon-512.png'), 'rb').read()
    check(built != repo, 'the built site\'s icons are drawn at build time (not the repository\'s neutral ones)')
    im = Image.open(os.path.join(SITE, 'icons', 'favicon.png')).convert('RGBA')
    check(im.size == (64, 64) and opaque(im) > 600, 'the built favicon.png is the face')

    ctx = b.new_context(viewport={'width': 1100, 'height': 700})
    ctx.add_init_script(path=NOLOCK)
    ctx.route('https://**', lambda r: r.abort())
    pg = ctx.new_page()
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(base)
    pg.wait_for_function(BOOTED, timeout=60000)
    pg.wait_for_function('navigator.serviceWorker.controller !== null', timeout=60000)
    v = pg.evaluate("async () => (await import('./src/version.js')).VERSION")
    check(v == version, f'the built site\'s version is client/package.json\'s ({v})')
    labels = pg.evaluate("() => { __shell.menu.push(__shell.screens.app()); const t = __shell.menu.items.map((i) => i.label || i.text || '').join(' | '); __shell.menu.pop(); return t; }")
    check(f'version {version}' in labels, f'Options > App shows it ({labels[:80]})')
    check(pg.evaluate(NOTICE) is None, 'no notice on the first visit')
    old_sound = pg.evaluate("() => JSON.parse(document.querySelector('script[type=importmap]').textContent).imports['./src/shell/sound.js']")

    # a new version is published
    with open(os.path.join(SITE, 'src', 'shell', 'sound.js'), 'a', encoding='utf-8') as f:
        f.write('\n// version bump (tools/verify/updates.py)\n')
    subprocess.run([PY, os.path.join(ROOT, 'tools', 'build_site.py'), '--restamp', SITE], check=True)
    pg.evaluate("async () => (await navigator.serviceWorker.ready).update()")
    try:
        pg.wait_for_function("navigator.serviceWorker.getRegistration().then((r) => !!(r && r.waiting))", timeout=60000)
        pg.wait_for_function("document.getElementById('update-notice')", timeout=10000)
        check(True, 'the new worker installs and waits')
    except Exception as e:
        check(False, f'the new worker installs and waits: {e}')
    n = pg.evaluate(NOTICE)
    check(n and n['kind'] == 'web' and n['shown'], f'the page says a new version is ready ({n})')
    pg.evaluate(START_GAME)
    check(not pg.evaluate(NOTICE)['shown'], 'web: the notice is hidden during a game')
    pg.evaluate("() => document.getElementById('update-notice').click()")
    pg.wait_for_timeout(1500)
    still = pg.evaluate("async () => ({ state: __shell.state, waiting: !!(await navigator.serviceWorker.getRegistration()).waiting, origin: performance.timeOrigin })")
    check(still['state'] == 'game' and still['waiting'], f'web: mid-game nothing takes over, nothing reloads ({still})')
    pg.evaluate("() => __shell.quitToTitle()")
    pg.wait_for_function("__shell.state === 'title'")
    with pg.expect_navigation(timeout=60000):
        pg.evaluate("() => document.getElementById('update-notice').click()")
    pg.wait_for_function(BOOTED, timeout=60000)
    new_sound = pg.evaluate("() => JSON.parse(document.querySelector('script[type=importmap]').textContent).imports['./src/shell/sound.js']")
    check(new_sound != old_sound, f'accepted: the worker takes over and the page reloads into the new version ({new_sound.rsplit("?", 1)[-1]})')
    pg.wait_for_timeout(500)
    check(pg.evaluate(NOTICE) is None, 'after the reload there is no notice')
    check(not errors, f'built site: no page errors {errors[:2]}')
    ctx.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--keep', action='store_true', help='keep work/updates-site afterwards')
    ap.add_argument('--skip-site', action='store_true', help='only the repository pages')
    a = ap.parse_args()
    base = f'http://127.0.0.1:{PORT}/'
    with sync_playwright() as p:
        b = launch(p)
        srv = serve(ROOT)
        try:
            favicon(b, base)
            android_case(b, base, ('json', release('v0.2.0')), 'newer release', '0.2.0')
            android_case(b, base, ('json', release('v0.1.0')), 'same version', None)
            android_case(b, base, ('status', 404), 'no repository yet (404)', None)
            android_case(b, base, ('status', 403), 'rate-limited (403)', None)
            android_case(b, base, ('offline',), 'offline', None)
            android_case(b, base, ('json', release('v0.3.0', 'https://evil.example/ShareDoom.apk')), 'APK link outside the repository', None)
            android_case(b, base, ('json', release('v0.3.0', False)), 'release without an APK', None)
            desktop(b, base)
        finally:
            srv.shutdown()
            srv.server_close()
        if not a.skip_site:
            subprocess.run([PY, os.path.join(ROOT, 'tools', 'build_site.py'), '--out', SITE], check=True)
            srv = serve(SITE)
            try:
                built_site(b, base)
            finally:
                srv.shutdown()
                srv.server_close()
                if not a.keep:
                    shutil.rmtree(SITE, ignore_errors=True)
        b.close()
    print('updates:', 'ALL PASS' if not failures else f'{len(failures)} FAILED')
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
