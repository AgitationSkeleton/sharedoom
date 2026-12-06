"""Headless engine smoke test: boot each IWAD, let the attract loop run, check
that the canvas draws and nothing errors.

    "C:/Program Files/Python313/python.exe" tools/verify/smoke.py [--shots DIR] [--secs N]

Starts its own static server on 127.0.0.1:8790 (repo root). Headless only:
never opens a visible window or takes focus.
"""
import argparse, functools, http.server, io, os, sys, threading, time
from PIL import Image
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import launch, new_page  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
# Parallel work trees: set SHAREDOOM_TEST_PORT so test servers do not collide.
PORT = int(os.environ.get('SHAREDOOM_TEST_PORT', '8790'))

CASES = [
    ('doom1', 'iwad=doom1.wad'),
    ('freedoom1', 'iwad=freedoom1.wad'),
    ('freedoom2', 'iwad=freedoom2.wad'),
    ('freedm', 'iwad=freedm.wad'),
    ('limewar', 'iwad=freedoom2.wad&file=limewar.wad&args=-warp,01'),
    ('fd1-doom1look', 'iwad=freedoom1.wad&ov=1'),
    ('fd2-doom1look', 'iwad=freedoom2.wad&ov=1'),
    ('freedm-doom1look', 'iwad=freedm.wad&ov=1'),
    ('limewar-doom1look', 'iwad=freedoom2.wad&ov=1&file=limewar.wad&args=-warp,01'),
]


class Quiet(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      '.wasm': 'application/wasm', '.js': 'text/javascript', '.mjs': 'text/javascript'}

    def log_message(self, *a):
        pass


def serve():
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--shots', help='folder for canvas screenshots')
    ap.add_argument('--secs', type=float, default=6)
    ap.add_argument('--only')
    ap.add_argument('--verbose', action='store_true')
    a = ap.parse_args()
    srv = serve()
    failed = 0
    with sync_playwright() as p:
        browser = launch(p)
        for name, query in CASES:
            if a.only and a.only != name:
                continue
            page = new_page(browser, viewport={'width': 960, 'height': 600})
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            if a.verbose:
                page.on('console', lambda m: print('   console:', m.text[:200], flush=True))
            page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?{query}')
            page.wait_for_function('window.__started === true', timeout=30000)
            time.sleep(a.secs)
            # WebGL clears its buffer after each frame, so measure a real screenshot.
            png = page.locator('#canvas').screenshot()
            img = Image.open(io.BytesIO(png)).convert('L')
            lit = [sum(1 for v in img.tobytes() if v > 8), img.width, img.height]
            if a.shots:
                os.makedirs(a.shots, exist_ok=True)
                open(os.path.join(a.shots, f'{name}.png'), 'wb').write(png)
            log = page.evaluate('window.__engineLog')
            bad = [l for l in log if 'Error' in l or 'error' in l.lower() and 'ERR' in l]
            exited = page.evaluate('window.__engineExit || null')
            if exited:
                errors.append(f"engine exit {exited['code']}: {exited['msg']}")
            ok = not errors and lit[0] > 1000
            failed += not ok
            print(f"{'PASS' if ok else 'FAIL'} {name:10} canvas {lit[1]}x{lit[2]} lit={lit[0]} pageerrors={len(errors)}")
            for e in errors[:5]:
                print('   pageerror:', e[:300])
            for l in (bad if not ok else [])[:10]:
                print('   log:', l[:300])
            if not ok:
                for l in log[-15:]:
                    print('   tail:', l[:200])
            page.close()
        browser.close()
    srv.shutdown()
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
