"""Touch controls test on an emulated phone (headless; touches are simulated
inside the browser through CDP, never on real hardware).

    "C:/Program Files/Python313/python.exe" tools/verify/touch.py [--shots DIR] [--scheme N]

Checks, on Doom Shareware E1M1: the stick moves the player forward, the
turn input turns, fire spends ammo, tap-to-use, the weapon picker opens,
the map button opens the automap and a drag pans it, the menu button pauses.
Every slider on the Touch Controls screen sets only its own value.
--scheme 3 (Modern): the floating stick, swipe look (and none while the finger
rests), fire that looks while dragged, a use button (no jump), swipe pitch.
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
    ap.add_argument('--scheme', type=int, default=1)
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

        # Options > Controls > Touch controls: moving any slider leaves every other one alone
        # (Tilt move speed and Tilt turn speed used to zero each other)
        bad = page.evaluate(f"""(async () => {{
            const s = await import('/src/shell/settings.js');
            s.update({{ touchScheme: {a.scheme}, tiltMove: 4, tiltTurn: 6 }});
            const m = __shell.menu;
            m.push(__shell.screens.touch());
            const sliders = () => m.items.filter((i) => i.type === 'slider');
            const vals = () => Object.fromEntries(sliders().map((i) => [i.label, i.get()]));
            const bad = [];
            for (const it of sliders()) {{
              if (it.disabled) continue;
              const before = vals();
              m.adjust(it, it.get() < it.max ? 1 : -1);
              const after = vals();
              if (after[it.label] === before[it.label]) bad.push(it.label + ' did not move');
              for (const k of Object.keys(before)) if (k !== it.label && after[k] !== before[k]) bad.push(it.label + ' changed ' + k);
            }}
            m.pop();
            s.update({{ tiltMove: 0, tiltTurn: 0 }});
            return bad;
        }})()""")
        check('touch sliders: each sets only its own value', not bad, bad)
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

        # a thumb a hair off centre while moving: no turn (the ramp turn curve used to start at 15
        # angle units a tic for the least touch, and the turn stick had no dead band)
        if a.scheme == 0:
            s0 = status()
            drag(sx, sy, sx + 4, sy - 70, 1.0)
            s1 = status()
            check('moving with the thumb a hair off centre does not turn', s1[27] == s0[27], f'{s0[27]} -> {s1[27]}')

        # turn: scheme 0 turns on the same stick's x axis; 1 the right stick; 2 the rotor
        s0 = status()
        if a.scheme == 0:
            drag(sx, sy, sx + 70, sy, 0.6)
        elif a.scheme == 3:
            lx, ly = v(330, 120)
            drag(lx, ly, lx + 100, ly, 0.3)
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

        # Smooth turning: hold the turn input and read the drawn view's angle every frame. A turn
        # that only moves on Doom's 35 tics a second leaves many frames where the view stands still
        # (at 60 frames a second, about 4 in 10); drawn between tics, nearly every frame moves.
        hx, hy, dx = (sx, sy, 70) if a.scheme == 0 else (*v(480 - 64, 276 - 64), 60)
        if a.scheme != 3:   # (the Modern layout turns only while the finger moves: below)
            touch('touchStart', [(1, (hx, hy))])
            for i in range(1, 8):
                touch('touchMove', [(1, (hx + dx * i / 7, hy))])
                time.sleep(0.02)
            time.sleep(0.4)
        still = [0, 0] if a.scheme in (2, 3) else page.evaluate("""(async () => { const m = __shell.engine.mod;
          const view = () => { const p = m._sharedoom_view() >> 2; return Array.from(m.HEAP32.subarray(p, p + 5)); };
          let last = view(), frames = 0, still = 0;
          const t0 = performance.now();
          while (performance.now() - t0 < 1500) {
            await new Promise((r) => requestAnimationFrame(r));
            const v = view();
            if (v[4] === last[4]) continue;
            frames++;
            if (v[3] === last[3]) still++;
            last = v;
          }
          return [frames, still]; })()""")
        if a.scheme != 3:
            touch('touchEnd', [])
            time.sleep(0.4)
        check('turning is drawn smoothly (the view turns on nearly every frame)', a.scheme in (2, 3) or (still[0] > 20 and still[1] <= still[0] * 0.15),
              f'{still[1]} of {still[0]} frames without a turn')

        # fire: hold the fire button; pistol ammo goes down
        s0 = status()
        fx, fy = v(480 - 40, 276 - 64) if a.scheme == 0 else v(480 - 72, 276 - 84) if a.scheme == 3 else v(480 - 40, 40)
        drag(fx, fy, fx, fy, 1.0, tid=2)
        s1 = status()
        check('fire spends ammo', s1[16] < s0[16], f'clip {s0[16]} -> {s1[16]}')

        if a.scheme == 3:
            # swipe look is direct: a finger resting after a swipe turns nothing more (no ramp)
            lx, ly = v(330, 120)
            touch('touchStart', [(1, (lx, ly))])
            for k in range(1, 9):
                touch('touchMove', [(1, (lx + 60 * k / 8, ly))])
                time.sleep(0.02)
            time.sleep(0.3)
            a0 = status()[27]
            time.sleep(0.6)
            a1 = status()[27]
            touch('touchEnd', [])
            time.sleep(0.2)
            check('Modern: a resting finger does not turn', a0 == a1, f'{a0} -> {a1}')
            # the same swipe twice as far turns about twice as much (no acceleration)
            def swipe_turn(dist):
                b0 = status()[27]
                drag(lx, ly, lx + dist, ly, 0.2)
                d = (status()[27] - b0) & 0xffff
                return min(d, 0x10000 - d)
            t1, t2 = swipe_turn(40), swipe_turn(80)
            check('Modern: turning follows the finger 1:1', t1 > 0 and 1.6 < t2 / t1 < 2.4, f'{t1} then {t2}')
            # fire looks while dragged
            s0 = status()
            drag(fx, fy, fx - 90, fy, 0.5, tid=2)
            s1 = status()
            d = (s1[27] - s0[27]) & 0xffff
            check('Modern: dragging fire turns and fires', min(d, 0x10000 - d) > 2000 and s1[16] < s0[16], (min(d, 0x10000 - d), s0[16], s1[16]))
            # use (on press); no jump button (Doom has none)
            page.evaluate("""(() => { const e = __shell.engine; window.__presses = [];
              const real = e.touchPress.bind(e); e.touchPress = (w, a) => { window.__presses.push([w, a]); real(w, a); }; })()""")
            tap(*v(480 - 160, 276 - 36))
            pr = page.evaluate('window.__presses.filter(([w]) => w === 6 || w === 1)')
            check('Modern: use presses; no jump button', pr[:1] == [[1, 0]] and 'jump' not in page.evaluate('Object.keys(__shell.touch?.huds || {})'), pr)
            # with mouse look on, swiping up looks up
            page.evaluate("import('./src/shell/settings.js').then((m) => m.update({ mouseLook: true }))")
            time.sleep(0.4)
            l0 = page.evaluate('__shell.engine.playerStatus(0)[13]')
            drag(lx, ly + 80, lx, ly - 20, 0.3)
            l1 = page.evaluate('__shell.engine.playerStatus(0)[13]')
            page.evaluate("import('./src/shell/settings.js').then((m) => m.update({ mouseLook: false }))")
            time.sleep(0.3)
            check('Modern: swiping up looks up (mouse look on)', l1 > l0, f'{l0} -> {l1}')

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

        # opacity and the optional scoreboard button (off by default; beside the map button)
        page.evaluate("import('./src/shell/settings.js').then((m) => m.update({ touchOpacity: 5, touchScoreboard: true }))")
        time.sleep(0.5)
        op = page.evaluate("getComputedStyle(document.querySelector('.touch-layer')).opacity")
        check('controls opacity 50% draws the controls at half opacity', abs(float(op) - 0.5) < 0.01, op)
        has = page.evaluate('!!__shell.touch.huds.scores')
        bx, by = v(72, 24) if a.scheme == 0 else v(120, 24)
        tap(bx, by)
        time.sleep(0.3)
        opened = page.evaluate('__shell.scoreboard.open')
        tap(bx, by)
        time.sleep(0.3)
        closed = not page.evaluate('__shell.scoreboard.open')
        check('the scoreboard button opens and closes the scoreboard', has and opened and closed, (has, opened, closed))
        page.evaluate("import('./src/shell/settings.js').then((m) => m.update({ touchOpacity: 10, touchScoreboard: false }))")
        time.sleep(0.4)
        check('the scoreboard button is gone when switched off', not page.evaluate('!!__shell.touch.huds.scores'))

        # dying with the weapon picker open, then the respawn button (iOS: 96x96 at y 80)
        tap(*v(240, 280))
        page.evaluate('__shell.engine.mod._sharedoom_test_damage(0, 0, 1000)')
        time.sleep(0.8)
        check('the player dies (test damage)', status()[5] == 1, status()[5])
        check('the weapon picker shuts when you die', not page.evaluate('__shell.touch.weaponSelect'))
        tap(*v(240, 80 + 48))
        ok = False
        for _ in range(30):
            time.sleep(0.2)
            if status()[5] == 0:
                ok = True
                break
        check('the respawn button brings the player back', ok, status()[5])
        time.sleep(1.5)

        # menu button pauses (scheme 0: top right; others: next to the map)
        mx, my = v(480 - 24, 24) if a.scheme == 0 else v(72, 24)
        tap(mx, my)
        time.sleep(0.3)
        check('menu button opens the pause menu', page.evaluate('__shell.state') == 'paused')
        shot('4-paused')
        # Options > Touch > Move the controls (from the pause menu): the menu and its overlays get
        # out of the way, and a finger on the screen reaches the editor's layer, not the menu
        page.evaluate('__shell.editTouchLayout()')
        time.sleep(0.4)
        ed = page.evaluate("""(() => { const hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
          return { editing: !!__shell.touch.editing, menu: getComputedStyle(document.getElementById('menu')).visibility,
                   hit: hit && (hit.className || hit.tagName) }; })()""")
        check('moving the controls: the menu hides and touches reach the controls', ed['editing'] and ed['menu'] == 'hidden' and 'touch-layer' in str(ed['hit']), ed)
        if a.shots:
            page.screenshot(path=os.path.join(a.shots, 'touch-edit.png'))
        page.evaluate('__shell.touch.closeEditor()')
        time.sleep(0.3)
        check('closing the editor brings the menu back', page.evaluate("getComputedStyle(document.getElementById('menu')).visibility") == 'visible')
        # back in the game (the editor was opened from the pause menu): the controls show and work
        page.evaluate('__shell.resume()')
        time.sleep(0.4)
        shown = page.evaluate("__shell.touch.running && __shell.touch.active && document.body.classList.contains('touch-active')")
        p0 = status()
        drag(sx, sy, sx, sy - 70, 1.0)
        p1 = status()
        moved = abs(p1[25] - p0[25]) + abs(p1[26] - p0[26])
        check("after moving the controls, the game's touch controls show and still move the player", shown and moved > 20,
              f'shown {shown}, moved {moved}')
        check('no page errors', not errors, errors[0][:300] if errors else '')
        b.close()
    srv.shutdown()
    print('touch:', 'ALL PASS' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
