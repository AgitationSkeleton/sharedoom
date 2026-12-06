"""The Android app (mobile/) in an emulator or on a phone adb sees: installs a
debug APK (its WebView can be inspected), starts it, reaches the page through
the WebView's debugging socket and checks that the title loads from the app's
own files, the page knows it is the Android app (Options > App), it runs in
landscape, a game starts with touch controls and is drawn. Run by
.github/workflows/android-test.yml in an emulator (none runs locally here).

    python tools/verify/android.py [--apk PATH] [--shots DIR]
    python tools/verify/android.py --cdp PORT --url http://127.0.0.1:8790/
        (drive a page already open in a desktop browser debugging on PORT, to
        try the script itself; open the page with ?test so it takes no locks)

(Playwright cannot attach to a WebView, which serves pages, not a browser: the
page is driven over its own WebSocket with Runtime.evaluate.)
"""
import argparse, base64, json, os, re, subprocess, sys, time, urllib.request

import websocket

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
APP = 'xyz.viosarcade.sharedoom'
ap = argparse.ArgumentParser()
ap.add_argument('--apk', default=os.path.join(ROOT, 'mobile', 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'))
ap.add_argument('--adb', default='adb')
ap.add_argument('--port', type=int, default=9333)
ap.add_argument('--cdp', type=int, default=0, help='a browser already debugging on this port (no adb)')
ap.add_argument('--url', default='https://localhost', help="the page's address starts so")
ap.add_argument('--shots', default=os.path.join(ROOT, 'work'))
args = ap.parse_args()
fails = []


def check(cond, what):
    print(('PASS ' if cond else 'FAIL ') + what, flush=True)
    if not cond:
        fails.append(what)


def adb(*a):
    r = subprocess.run([args.adb, *a], capture_output=True, text=True)
    if r.returncode:
        print(r.stdout, r.stderr)
    return r.stdout


def find_page(port, timeout=90):
    for _ in range(timeout):
        try:
            targets = json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json/list', timeout=10))
            t = next((t for t in targets if t.get('type') == 'page' and t.get('url', '').startswith(args.url) and t.get('webSocketDebuggerUrl')), None)
            if t:
                return t
        except Exception:
            pass
        time.sleep(1)
    return None


class Page:
    """A page over the debugging protocol; reconnects if the app replaces it."""

    def __init__(self, port):
        self.port, self.ws, self.n = port, None, 0
        self.connect()

    def connect(self):
        t = find_page(self.port)
        if not t:
            raise RuntimeError('no page')
        self.ws = websocket.create_connection(t['webSocketDebuggerUrl'], timeout=120, suppress_origin=True)

    def send(self, method, params=None):
        for _ in range(5):
            try:
                self.n += 1
                self.ws.send(json.dumps({'id': self.n, 'method': method, 'params': params or {}}))
                while True:
                    m = json.loads(self.ws.recv())
                    if m.get('id') == self.n:
                        if 'error' in m:
                            raise RuntimeError(m['error'])
                        return m['result']
            except (websocket.WebSocketException, ConnectionError, OSError):
                time.sleep(2)
                self.connect()
        raise RuntimeError("the page's socket keeps closing")

    def evaluate(self, fn):
        r = self.send('Runtime.evaluate', {'expression': '(' + fn + ')()', 'awaitPromise': True, 'returnByValue': True})
        if 'exceptionDetails' in r:
            raise RuntimeError(r['exceptionDetails'].get('exception', {}).get('description') or r['exceptionDetails'])
        return r['result'].get('value')

    def wait(self, fn, timeout):
        end = time.time() + timeout
        while time.time() < end:
            try:
                if self.evaluate(fn):
                    return True
            except RuntimeError:
                pass
            time.sleep(1)
        return False

    def screenshot(self, path):
        open(path, 'wb').write(base64.b64decode(self.send('Page.captureScreenshot', {'format': 'png'})['data']))


def screencap(name):
    if not args.cdp:
        png = subprocess.run([args.adb, 'exec-out', 'screencap', '-p'], capture_output=True).stdout
        open(os.path.join(args.shots, name), 'wb').write(png)


os.makedirs(args.shots, exist_ok=True)
port = args.cdp
if not port:
    adb('install', '-r', args.apk)
    adb('shell', 'am', 'force-stop', APP)
    adb('shell', 'am', 'start', '-n', APP + '/.MainActivity')
    sock = None
    for _ in range(120):
        m = re.search(r'@(webview_devtools_remote_\d+)', adb('shell', 'cat', '/proc/net/unix'))
        if m:
            sock = m.group(1)
            break
        time.sleep(1)
    check(sock is not None, f'the app starts and its page can be inspected: {sock}')
    if not sock:
        sys.exit(1)
    adb('forward', f'tcp:{args.port}', 'localabstract:' + sock)
    port = args.port
target = find_page(port)
check(target is not None, f'the page is the app\'s own: {target and target["url"]}')
if not target:
    sys.exit(1)
page = Page(port)
check(page.wait("() => !!(window.__shell && __shell.engine && __shell.engine.running && __shell.state === 'title')", 300), 'the title loads')
if not args.cdp:
    check(page.evaluate("() => !!(window.Capacitor && Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android')"), 'the page knows it is the Android app')
    check(page.wait('() => innerWidth > innerHeight', 30), 'it runs in landscape')
labels = page.evaluate("() => { __shell.menu.push(__shell.screens.app()); const t = __shell.menu.items.map((i) => i.label || i.text || '').join(' | '); return t; }")
time.sleep(1)
page.screenshot(os.path.join(args.shots, 'android-app-screen.png'))
page.evaluate('() => __shell.menu.pop()')
if not args.cdp:
    check('ShareDoom for Android' in labels, f'Options > App says it is the Android app: {labels[:120]}')
else:
    print('     (Options > App:', labels[:120], ')')
g = page.evaluate("""async () => {
  const c = await import('./src/shell/catalog.js');
  await __shell.startGame(c.IWADS[0], c.IWADS[0].episodes[0], 2);
  await new Promise((r) => setTimeout(r, 4000));
  const e = __shell.engine;
  return { state: __shell.state, running: !!(e && e.running), gs: e ? e.status()[0] : -1, touch: !!__shell.touch.active }; }""")
check(g['running'] and g['state'] == 'game' and g['gs'] == 0, f'a game starts and plays {g}')
if not args.cdp:
    check(g['touch'], 'touch controls are on')
drawn = page.evaluate("""() => { const c = __shell.engine.canvas; const t = document.createElement('canvas');
  t.width = 64; t.height = 64; const g = t.getContext('2d'); g.drawImage(c, 0, 0, 64, 64);
  const d = g.getImageData(0, 0, 64, 64).data; let lit = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 40) lit++;
  return lit / (64 * 64); }""")
check(drawn > 0.2, f'the game is drawn ({round(drawn * 100)}% of the canvas lit)')
screencap('android-game.png')
if not args.cdp:
    adb('forward', '--remove', f'tcp:{args.port}')
    if fails:
        for line in adb('logcat', '-d', '-s', 'Capacitor:*', 'Capacitor/Console:*', 'chromium:*', 'AndroidRuntime:*').splitlines()[-80:]:
            print(line)
print('android:', 'ALL PASS' if not fails else f'{len(fails)} FAILED')
sys.exit(1 if fails else 0)
