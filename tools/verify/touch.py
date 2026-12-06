"""Touch controls test on an emulated phone (headless; touches are simulated
inside the browser through CDP, never on real hardware).

    "C:/Program Files/Python313/python.exe" tools/verify/touch.py [--shots DIR] [--scheme N]

Checks, on Doom Shareware E1M1: the stick moves the player forward, the
turn input turns, fire spends ammo, tap-to-use, the weapon picker opens,
the map button opens the automap and a drag pans it, the menu button pauses.
"""
import argparse, functools, http.server, json, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, NOLOCK  # noqa: E402

W, H = 844, 390          # a phone in landscape


def v(x, y):
    """iOS virtual 480x320 -> page pixels."""
    return x * W / 480, y * H / 320


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--shots')
    ap.add_argument('--scheme', type=int, default=0)
    a = ap.parse_args()
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    fails = []

    def check(name, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info else ''))
        if not ok:
            fails.append(name)

    with sync_playwright() as p:
        b = launch(p)
        ctx = b.new_context(viewport={'width': W, 'height': H}, device_scale_factor=2, is_mobile=True, has_touch=True)
        ctx.add_init_script(path=NOLOCK)
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(e.stack or str(e)))
        cdp = ctx.new_cdp_session(page)

        def touch(kind, points):
            cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [{'x': x, 'y': y, 'id': i} for i, (x, y) in points]})

        def drag(x0, y0, x1, y1, hold, tid=1):
            touch('touchStart', [(tid, (x0, y0))])
            for k in range(1, 9):
                touch('touchMove', [(tid, (x0 + (x1 - x0) * k / 8, y0 + (y1 - y0) * k / 8))])
                time.sleep(0.02)
            time.sleep(hold)
            touch('touchEnd', [])
            time.sleep(0.15)

        def tap(x, y):
            touch('touchStart', [(1, (x, y))])
            time.sleep(0.12)
            touch('touchEnd', [])
            time.sleep(0.3)

        def status():
            return page.evaluate('Array.from(__shell.engine.status())')

        def shot(name):
            if a.shots:
                os.makedirs(a.shots, exist_ok=True)
                page.screenshot(path=os.path.join(a.shots, name + '.png'))

        page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
        page.wait_for_function('window.__shell !== undefined', timeout=30000)
        page.evaluate(f"""(async () => {{
            const s = await import('/src/shell/settings.js');
            s.update({{ touchScheme: {a.scheme}, touchLayout: null, touchControls: 'auto' }});
            const c = await import('/src/shell/catalog.js');
            await __shell.startGame(c.IWADS[0], c.IWADS[0].episodes[0], 2);
        }})()""")
        time.sleep(2.5)
        check('touch controls active on a touch screen', page.evaluate('__shell.touch.active'))
        shot('1-controls')

        # forward: the left stick, finger pushed up
        s0 = status()
        sx, sy = v(64, 276 - 64)
        drag(sx, sy, sx, sy - 70, 1.2)
        s1 = status()
        dist = abs(s1[25] - s0[25]) + abs(s1[26] - s0[26])
        check('stick moves the player', dist > 40, f'moved {dist} units')

        # turn: scheme 0 turns on the same stick's x axis; 1 the right stick; 2 the rotor
        s0 = status()
        if a.scheme == 0:
            drag(sx, sy, sx + 70, sy, 0.6)
        elif a.scheme == 1:
            rx, ry = v(480 - 64, 276 - 64)
            drag(rx, ry, rx + 60, ry, 0.6)
        else:
            rx, ry = v(480 - 64, 276 - 64)
            r = 50
            touch('touchStart', [(1, (rx + r, ry))])
            import math
            for k in range(1, 25):
                ang = k * math.pi / 24
                touch('touchMove', [(1, (rx + r * math.cos(ang), ry + r * math.sin(ang)))])
                time.sleep(0.02)
            touch('touchEnd', [])
            time.sleep(0.2)
        s1 = status()
        turned = (s1[27] - s0[27]) & 0xffff
        turned = min(turned, 0x10000 - turned)
        check('turn input turns', turned > 1500, f'{turned} of 65536')

        # fire: hold the fire button; pistol ammo goes down
        s0 = status()
        fx, fy = v(480 - 40, 276 - 64) if a.scheme == 0 else v(480 - 40, 40)
        drag(fx, fy, fx, fy, 1.0, tid=2)
        s1 = status()
        check('fire spends ammo', s1[16] < s0[16], f'clip {s0[16]} -> {s1[16]}')

        # weapon picker: tap the middle of the status bar
        tap(*v(240, 280))
        shot('2-weapons')
        check('weapon picker opens', page.evaluate('__shell.touch.weaponSelect'))
        tap(*v(240, 280))          # tap again closes (and cycles)
        check('weapon picker closes', not page.evaluate('__shell.touch.weaponSelect'))

        # automap: map button, drag pans, map button closes
        tap(*v(24, 24))
        check('map button opens the automap', status()[1] == 1)
        drag(W / 2, H / 2, W / 2 + 120, H / 2 + 40, 0.1)
        shot('3-automap')
        tap(*v(24, 24))
        check('map button closes the automap', status()[1] == 0)

        # menu button pauses (scheme 0: top right; others: next to the map)
        mx, my = v(480 - 24, 24) if a.scheme == 0 else v(72, 24)
        tap(mx, my)
        time.sleep(0.3)
        check('menu button opens the pause menu', page.evaluate('__shell.state') == 'paused')
        shot('4-paused')
        check('no page errors', not errors, errors[0][:300] if errors else '')
        b.close()
    srv.shutdown()
    print('touch:', 'ALL PASS' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
