"""Text pages (credits): they open at the top, and Up/Down scroll them (keyboard and gamepad alike).

    "C:/Program Files/Python313/python.exe" tools/verify/textpage.py

A text page's only selectable item is the Back the menu adds; before, the menu scrolled that Back
into view (the page opened at its bottom) and Up/Down only moved between nothing.
"""
import os, sys, threading, time
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import launch, new_page  # noqa: E402
import smoke  # noqa: E402

PORT = int(os.environ.get('SHAREDOOM_TEST_PORT', '8791'))
smoke.PORT = PORT


def main():
    srv = smoke.serve()
    fails = []

    def check(name, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''))
        if not ok:
            fails.append(name)

    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': 960, 'height': 600})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(f'http://127.0.0.1:{PORT}/index.html')
        for _ in range(240):
            if page.evaluate('!!(window.__shell && window.__shell.S && window.__shell.menu && document.querySelector("#menu .item"))'):
                break
            time.sleep(0.25)
        time.sleep(1)
        page.evaluate("__shell.menu.push(__shell.S.creditsFreedoom('freedoom2', 'Freedoom'))")
        time.sleep(0.5)
        top = lambda: page.evaluate('(document.querySelector("#menu .items") || {}).scrollTop || 0')
        room = page.evaluate('(() => { const l = document.querySelector("#menu .items"); return l ? l.scrollHeight - l.clientHeight : 0; })()')
        check('the credits page is longer than the box (the test means something)', room > 20, room)
        check('it opens at the top', top() == 0, top())
        page.keyboard.press('ArrowDown')
        time.sleep(0.6)
        down = top()
        check('Down scrolls it', down > 0, down)
        page.keyboard.press('ArrowUp')
        time.sleep(0.6)
        check('Up scrolls back', top() < down, top())
        check('no page errors', not errors, '; '.join(errors[:3]))
        b.close()
    srv.shutdown()
    print('ALL PASS' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
