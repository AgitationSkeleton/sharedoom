"""Headless full-page screenshot of a repo page.

    "C:/Program Files/Python313/python.exe" tools/verify/shot.py dev/fonts.html out.png [--wait JS] [--size WxH] [--secs N]

Serves the repo on 127.0.0.1:8790. Prints page errors and console errors.
"""
import argparse, functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('page')
    ap.add_argument('out')
    ap.add_argument('--wait', default='window.__done === true')
    ap.add_argument('--size', default='1100x900')
    ap.add_argument('--secs', type=float, default=0)
    ap.add_argument('--full', action='store_true')
    a = ap.parse_args()
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    w, h = map(int, a.size.split('x'))
    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': w, 'height': h})
        page.on('pageerror', lambda e: print('pageerror:', str(e)[:400]))
        page.on('console', lambda m: m.type == 'error' and print('console.error:', m.text[:300]))
        page.goto(f'http://127.0.0.1:{PORT}/{a.page}')
        if a.wait:
            page.wait_for_function(a.wait, timeout=30000)
        time.sleep(a.secs)
        page.screenshot(path=a.out, full_page=a.full)
        b.close()
    srv.shutdown()
    print('saved', a.out)


if __name__ == '__main__':
    main()
