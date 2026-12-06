"""Open a repo page headless, run optional key presses, print state and logs.

    python tools/verify/probe.py index.html [--keys "ArrowDown,Enter"] [--eval JS] [--shot out.png] [--secs N]
"""
import argparse, functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('page')
    ap.add_argument('--keys', default='')
    ap.add_argument('--eval', default='')
    ap.add_argument('--shot')
    ap.add_argument('--secs', type=float, default=3)
    ap.add_argument('--size', default='1280x720')
    ap.add_argument('--wait', default='window.__shell !== undefined')
    ap.add_argument('--dpr', type=float, default=1)
    a = ap.parse_args()
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    w, h = map(int, a.size.split('x'))
    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': w, 'height': h}, device_scale_factor=a.dpr)
        page.on('pageerror', lambda e: print('pageerror:', (e.stack or str(e))[:1500]))
        page.on('console', lambda m: m.type in ('error', 'warning') and print(f'console.{m.type}:', m.text[:300]))
        page.goto(f'http://127.0.0.1:{PORT}/{a.page}')
        page.wait_for_function(a.wait, timeout=30000)
        time.sleep(a.secs)
        for k in filter(None, a.keys.split(',')):
            if k.startswith('wait'):
                time.sleep(float(k[4:] or 1))
            else:
                page.keyboard.press(k)
                time.sleep(0.25)
        if a.eval:
            print(page.evaluate(a.eval))
        if a.shot:
            page.screenshot(path=a.shot)
            print('saved', a.shot)
        b.close()
    srv.shutdown()


if __name__ == '__main__':
    main()
