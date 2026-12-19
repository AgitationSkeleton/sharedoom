"""Phone screens (headless): a game fills the view at a phone's pixel ratio, in Full and Light.

    "C:/Program Files/Python313/python.exe" tools/verify/phonedpr.py [--shots DIR]

Phones draw at pixel ratios of 2.6 to 3.5, above the 2 the shell caps its canvas size at; 1.0.12
held the canvas to the shell's size there and the picture came out zoomed into a corner. Here, as a
Pixel 7 (2.625) and an iPhone (3), landscape, the shareware's E1M1 in Video > Quality Full and Light:
the status bar must sit in the middle of the bottom of the screen, whole.
"""
import argparse, functools, http.server, io, os, sys, threading, time
from playwright.sync_api import sync_playwright
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..', '..'))
sys.path.insert(0, HERE)
from browser import launch, NOLOCK  # noqa: E402

PORT = int(os.environ.get('SHAREDOOM_TEST_PORT', '8966'))
fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def bar_span(img):
    """Where the grey status bar runs along a row just above the bottom: (first, last) column."""
    w, h = img.size
    px = img.load()
    y = h - max(4, h // 60)
    grey = [x for x in range(w) if (lambda p: abs(p[0] - p[1]) < 24 and abs(p[1] - p[2]) < 24 and p[0] > 70)(px[x, y])]
    return (grey[0], grey[-1]) if grey else (0, 0)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--shots')
    a = ap.parse_args()
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        b = launch(p)
        for dev in ['Pixel 7 landscape', 'iPhone 13 landscape']:
            for q in ['high', 'low']:
                ctx = b.new_context(**p.devices[dev])
                ctx.add_init_script(path=NOLOCK)
                ctx.add_init_script("localStorage.setItem('sharedoom:settings', JSON.stringify({ videoQuality: '%s' }))" % q)
                pg = ctx.new_page()
                errors = []
                pg.on('pageerror', lambda e: errors.append(str(e)))
                pg.goto(f'http://127.0.0.1:{PORT}/index.html?test')
                pg.wait_for_function('window.__shell !== undefined', timeout=90000)
                time.sleep(2)
                pg.evaluate("""async () => { const C = await import('/src/shell/catalog.js'); const w = C.iwadById('doom1');
                  await __shell.startGame(w, { ...w.episodes[0], map: 1 }, 2); }""")
                pg.wait_for_function('__shell.engine && __shell.engine.running && __shell.engine.gameStatus()[0] === 0', timeout=60000)
                time.sleep(3)
                info = pg.evaluate("""(() => { const c = __shell.engine.canvas, r = c.getBoundingClientRect();
                  return [devicePixelRatio, c.width, c.height, Math.round(r.width), Math.round(r.height)]; })()""")
                img = Image.open(io.BytesIO(pg.screenshot())).convert('RGB')
                if a.shots:
                    os.makedirs(a.shots, exist_ok=True)
                    img.save(os.path.join(a.shots, f'phonedpr-{dev.split()[0]}-{q}.png'))
                l, r = bar_span(img)
                w = img.size[0]
                mid = (l + r) / 2
                check(f'{dev}, {"Full" if q == "high" else "Light"}: the status bar in the middle, whole',
                      abs(mid - w / 2) < w * 0.03 and l > w * 0.05 and r < w * 0.95 and not errors,
                      f'bar {l}..{r} of {w}; canvas {info}; {errors[:1]}')
                ctx.close()
        b.close()
    print('phonedpr: ALL PASS' if not fails else f'phonedpr: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
