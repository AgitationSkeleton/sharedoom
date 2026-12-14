"""Splitscreen touch, keyboard and mouse on Android, and message boxes on a phone
(headless; an emulated Android phone, touches sent through CDP
Input.dispatchTouchEvent, keys and pointers simulated in the page, never on
real hardware).

    "C:/Program Files/Python313/python.exe" tools/verify/touchsplit.py [--shots DIR]

Checks, on Doom Shareware E1M1 co-op:
- the Splitscreen setup on a touch phone offers Touch to every player,
  Keyboard + mouse too (Android user agent), and the Seats choice; touch
  players may share the screen and touch may go with the keyboard;
- 2 touch players, Facing: each has their own controls in their own view; a
  finger in one view moves only that view's player; two fingers at once (two
  touch points in one CDP event, one per view) move both; fire in player 2's
  view fires only player 2's weapon; player 2's view is drawn turned 180
  degrees (its picture matches the Same way picture of the same view, turned);
- Same way: player 2's controls are in the lower view, the right way up;
- 4 touch players: each quadrant moves only its own player, all four at once;
- keyboard + touch: the keyboard moves player 1, touch player 2;
- single player with touch controls up: keys still play; a mouse click hides
  the touch controls (auto mode), asks for pointer lock, and a refused or
  missing lock never stops the game behind "click to play";
- a message line wider than its box wraps inside it on a phone.
"""
import argparse, functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, NOLOCK  # noqa: E402

W, H = 844, 390          # a phone in landscape
UA = ('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) '
      'Chrome/131.0.0.0 Mobile Safari/537.36')

HELPERS = r"""
window.__t = {
  w: (ms) => new Promise(r => setTimeout(r, ms)),
  ps: (i) => Array.from(__shell.engine.playerStatus(i)),
  pos: (i) => { const s = __t.ps(i); return [s[4], s[5]]; },
  async start(patch) {
    const L = await import('/src/shell/screens-local.js');
    const S = await import('/src/shell/settings.js');
    S.update({ touchScheme: 1, touchLayout: null, touchControls: 'auto', tiltMove: 0, tiltTurn: 0, autoUse: false });
    __shell.menu.reset(__shell.menu.stack[0]);
    await __shell.startLocal(L.localStart({ ...S.settings.local, game: 'doom1:0', map: 1, mode: 'coop', monsters: false,
      bots: 0, side: false, mutators: 0, ...patch }));
    await __t.w(2500);
  },
  // the seats' rectangles in page pixels and whether each is turned
  seats: () => __shell.touch.seats.map((s) => ({ local: s.seat.local, x: s.ox, y: s.oy, w: s.w, h: s.h, flip: !!s.seat.flip })),
  // a coarse picture (16 x 8 grid of mean brightness) of a rectangle of the engine canvas, in
  // fractions of the canvas
  grid([x, y, w, h]) {
    const src = __shell.engine.canvas;
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    const g = c.getContext('2d');
    g.drawImage(src, 0, 0);
    const X = Math.round(x * c.width), Y = Math.round(y * c.height), Wd = Math.round(w * c.width), Hd = Math.round(h * c.height);
    const d = g.getImageData(X, Y, Wd, Hd).data;
    const sum = new Array(128).fill(0), cnt = new Array(128).fill(0);
    for (let p = 0, k = 0; p < d.length; p += 4, k++) {
      const gx = Math.min(15, Math.floor((k % Wd) * 16 / Wd)), gy = Math.min(7, Math.floor(Math.floor(k / Wd) * 8 / Hd));
      sum[gy * 16 + gx] += (d[p] + d[p + 1] + d[p + 2]) / 3; cnt[gy * 16 + gx]++;
    }
    return sum.map((v, i) => v / cnt[i]);
  },
};
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--shots')
    a = ap.parse_args()
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    fails = []

    def check(name, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
        if not ok:
            fails.append(name)

    with sync_playwright() as p:
        b = launch(p)
        ctx = b.new_context(viewport={'width': W, 'height': H}, device_scale_factor=2, is_mobile=True, has_touch=True, user_agent=UA)
        ctx.add_init_script(path=NOLOCK)
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(e.stack or str(e)))
        cdp = ctx.new_cdp_session(page)

        def touches(kind, points):
            cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [{'x': x, 'y': y, 'id': i} for i, (x, y) in points]})

        def drags(moves, hold=1.0):
            """Several fingers at once: [(id, (x0, y0), (x1, y1))], all in the same touch events."""
            touches('touchStart', [(i, p0) for i, p0, _ in moves])
            for k in range(1, 9):
                touches('touchMove', [(i, (p0[0] + (p1[0] - p0[0]) * k / 8, p0[1] + (p1[1] - p0[1]) * k / 8)) for i, p0, p1 in moves])
                time.sleep(0.02)
            time.sleep(hold)
            touches('touchEnd', [])
            time.sleep(1.0)          # (the players coast to a stop)

        def shot(name):
            if a.shots:
                os.makedirs(a.shots, exist_ok=True)
                page.screenshot(path=os.path.join(a.shots, name + '.png'))

        def to_page(seat, vx, vy):
            """A seat's virtual 480x320 point (the touch layout's) -> page pixels, turned with a Facing seat."""
            lx, ly = vx * seat['w'] / 480, vy * seat['h'] / 320
            if seat['flip']:
                lx, ly = seat['w'] - lx, seat['h'] - ly
            return seat['x'] + lx, seat['y'] + ly

        def stick_push(seat, fid, amount=0.5):
            """The dual-stick layout's move stick (virtual 64, 212), pushed forward (up in its view;
            a negative amount pulls it back)."""
            p0 = to_page(seat, 64, 212)
            p1 = to_page(seat, 64, 212 - 320 * amount * 0.5)
            return (fid, p0, p1)

        def positions(n):
            """Every player's position once they have all stopped (momentum, a slow headless frame rate)."""
            last = None
            for _ in range(20):
                now = page.evaluate(f'[...Array({n}).keys()].map((i) => __t.pos(i))')
                if now == last:
                    return now
                last = now
                time.sleep(0.3)
            return last

        def moved(a0, a1):
            return [abs(p[0] - q[0]) + abs(p[1] - q[1]) for p, q in zip(a0, a1)]

        page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
        page.wait_for_function('window.__shell !== undefined', timeout=30000)
        time.sleep(2)
        page.evaluate(HELPERS)

        # ---- the setup screen on an Android phone --------------------------------------------
        r = page.evaluate("""(async () => {
            const S = await import('/src/shell/settings.js');
            const L = await import('/src/shell/screens-local.js');
            S.update({ local: { ...S.settings.local, players: 2, devices: ['touch', 'touch', 'pad0', 'pad1'], facing: true } });
            const m = __shell.menu;
            m.push(__shell.S.splitscreen());
            const ctl = m.items.filter((i) => i.label === 'Controller');
            const out = {
              touchFor: ctl.map((i) => i.options.some(([v]) => v === 'touch')),
              kbdFor: ctl.map((i) => i.options.some(([v]) => v === 'kbd')),
              seats: m.items.find((i) => i.id === 'facing')?.options.map(([, l]) => l) || null,
              twoTouch: L.localProblem({ ...S.settings.local, devices: ['touch', 'touch'] }),
              kbdTouch: L.localProblem({ ...S.settings.local, devices: ['kbd', 'touch'] }),
              twoPads: L.localProblem({ ...S.settings.local, devices: ['pad0', 'pad0'] }),
            };
            m.pop();
            return out;
        })()""")
        check('setup: Touch for every player on a touch phone', r['touchFor'] == [True, True], r['touchFor'])
        check('setup: Keyboard + mouse offered on Android', r['kbdFor'] == [True, True], r['kbdFor'])
        check('setup: Seats choice (Facing / Same way) with touch players', r['seats'] == ['Facing', 'Same way'], r['seats'])
        check('setup: two touch players may share the screen', r['twoTouch'] is None, r['twoTouch'])
        check('setup: touch and the keyboard may be used together', r['kbdTouch'] is None, r['kbdTouch'])
        check('setup: two players on one gamepad still refused', bool(r['twoPads']), r['twoPads'])

        # ---- 2 touch players, Facing -----------------------------------------------------------
        page.evaluate("__t.start({ players: 2, devices: ['touch', 'touch', 'pad0', 'pad1'], facing: true })")
        st = page.evaluate("({ views: __t.ps(0)[10], count: __t.ps(0)[9], seats: __t.seats(), active: __shell.touch.active })")
        seats = {s['local']: s for s in st['seats']}
        check('facing: 2 views, 2 touch seats', st['views'] == 2 and len(seats) == 2 and st['active'], st)
        check('facing: player 2\'s seat is the top half, turned; player 1\'s the bottom half',
              seats[1]['flip'] and seats[1]['y'] < 5 and not seats[0]['flip'] and abs(seats[0]['y'] - H / 2) < 5, st['seats'])
        shot('touchsplit-facing')

        p0 = positions(2)
        drags([stick_push(seats[0], 1)])
        p1 = positions(2)
        d = moved(p0, p1)
        check('facing: player 1\'s stick moves player 1', d[0] > 40, d)
        check('facing: ...and not player 2', d[1] == 0, d)

        p0 = positions(2)
        drags([stick_push(seats[1], 1)])
        p1 = positions(2)
        d = moved(p0, p1)
        check('facing: player 2\'s stick (turned) moves player 2', d[1] > 40, d)
        check('facing: ...and not player 1', d[0] == 0, d)

        # (both walked up to a wall: back now)
        p0 = positions(2)
        drags([stick_push(seats[0], 1, -0.5), stick_push(seats[1], 2, -0.5)])
        p1 = positions(2)
        d = moved(p0, p1)
        check('facing: two fingers at once, one per view, move both players', d[0] > 40 and d[1] > 40, d)

        # fire: player 2's fire button (virtual 440, 40 in the dual-stick layout)
        c0 = page.evaluate('[__t.ps(0)[14], __t.ps(1)[14]]')
        fx, fy = to_page(seats[1], 440, 40)
        touches('touchStart', [(1, (fx, fy))])
        time.sleep(0.8)
        touches('touchEnd', [])
        time.sleep(0.4)
        c1 = page.evaluate('[__t.ps(0)[14], __t.ps(1)[14]]')
        check('facing: player 2\'s fire button fires player 2\'s weapon only', c1[1] < c0[1] and c1[0] == c0[0], f'{c0} -> {c1}')

        # the map button (virtual 24, 24) opens player 2's own automap
        mx, my = to_page(seats[1], 24, 24)
        touches('touchStart', [(1, (mx, my))]); time.sleep(0.15); touches('touchEnd', []); time.sleep(0.4)
        am = page.evaluate('[__t.ps(0)[8], __t.ps(1)[8]]')
        check('facing: player 2\'s map button opens player 2\'s automap only', am == [0, 1], am)
        touches('touchStart', [(1, (mx, my))]); time.sleep(0.15); touches('touchEnd', []); time.sleep(0.4)
        am = page.evaluate('[__t.ps(0)[8], __t.ps(1)[8]]')
        check('facing: ...and closes it', am == [0, 0], am)

        # player 2's view turned 180 degrees: its picture now (top half), turned, against the
        # same view drawn the same way (Same way: the bottom half), the engine switched live
        time.sleep(0.5)
        top = page.evaluate('__t.grid([0, 0, 1, 0.5])')
        page.evaluate('__shell.engine.splitFacing(false)')
        time.sleep(0.4)
        bottom = page.evaluate('__t.grid([0, 0.5, 1, 0.5])')
        shot('touchsplit-sameway-engine')
        page.evaluate('__shell.engine.splitFacing(true)')
        turned = top[::-1]
        dt = sum(abs(x - y) for x, y in zip(turned, bottom)) / len(bottom)
        du = sum(abs(x - y) for x, y in zip(top, bottom)) / len(bottom)
        check('facing: player 2\'s view is drawn turned 180 degrees (pixels)', dt < 6 and du > dt * 3, f'turned diff {dt:.1f}, unturned {du:.1f}')

        # ---- Same way --------------------------------------------------------------------------
        page.evaluate("__t.start({ players: 2, devices: ['touch', 'touch', 'pad0', 'pad1'], facing: false })")
        st = page.evaluate('__t.seats()')
        seats = {s['local']: s for s in st}
        check('same way: player 2\'s seat is the lower half, not turned', not seats[1]['flip'] and abs(seats[1]['y'] - H / 2) < 5 and seats[0]['y'] < 5, st)
        p0 = positions(2)
        drags([stick_push(seats[0], 1), stick_push(seats[1], 2)])
        p1 = positions(2)
        d = moved(p0, p1)
        check('same way: two fingers at once move both players', d[0] > 40 and d[1] > 40, d)
        shot('touchsplit-sameway')

        # ---- 4 touch players -------------------------------------------------------------------
        page.evaluate("__t.start({ players: 4, devices: ['touch', 'touch', 'touch', 'touch'] })")
        st = page.evaluate('({ views: __t.ps(0)[10], seats: __t.seats() })')
        seats = {s['local']: s for s in st['seats']}
        check('4 players: 4 views, 4 touch seats', st['views'] == 4 and len(seats) == 4, st['views'])
        alone = []
        for k in range(4):
            p0 = positions(4)
            drags([stick_push(seats[k], 1)], hold=0.8)
            d = moved(p0, positions(4))
            alone.append(d[k] > 30 and all(d[j] == 0 for j in range(4) if j != k))
            if not alone[-1]:
                print('   seat', k, d)
        check('4 players: each quadrant\'s stick moves only its own player', all(alone), alone)
        p0 = positions(4)
        drags([stick_push(seats[k], k + 1, -0.5) for k in range(4)], hold=0.8)
        d = moved(p0, positions(4))
        check('4 players: four fingers at once move all four', all(x > 30 for x in d), d)
        shot('touchsplit-4p')

        # ---- keyboard + touch ------------------------------------------------------------------
        page.evaluate("__t.start({ players: 2, devices: ['kbd', 'touch', 'pad0', 'pad1'], facing: true })")
        st = page.evaluate('__t.seats()')
        seats = {s['local']: s for s in st}
        check('keyboard + touch: one touch seat, player 2\'s', list(seats) == [1], list(seats))
        p0 = positions(2)
        page.evaluate("(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp' })); await __t.w(1000); window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowUp' })); await __t.w(300); })()")
        d = moved(p0, positions(2))
        check('keyboard + touch: the keyboard moves player 1 only', d[0] > 40 and d[1] == 0, d)
        p0 = positions(2)
        drags([stick_push(seats[1], 1)])
        d = moved(p0, positions(2))
        check('keyboard + touch: touch moves player 2 only', d[1] > 40 and d[0] == 0, d)

        # ---- single player on Android: keys with touch controls up --------------------------------
        page.evaluate("""(async () => {
            const c = await import('/src/shell/catalog.js');
            __shell.menu.reset(__shell.menu.stack[0]);
            await __shell.startGame(c.IWADS[0], c.IWADS[0].episodes[0], 2);
            await __t.w(2500);
        })()""")
        r = page.evaluate("""(async () => {
            const st = () => Array.from(__shell.engine.status());
            const active = __shell.touch.active;
            const a = st();
            window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp' }));
            await __t.w(1000);
            window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowUp' }));
            await __t.w(300);
            const b = st();
            return { active, moved: Math.abs(b[25] - a[25]) + Math.abs(b[26] - a[26]) };
        })()""")
        check('single player: touch controls up on the phone', r['active'], r)
        check('single player: keys play while the touch controls are up', r['moved'] > 40, r['moved'])

        # ---- the message box -----------------------------------------------------------------
        r = page.evaluate("""(async () => {
            const m = __shell.menu;
            __shell.pause();
            await __t.w(300);
            const line = 'Touch and the keyboard cannot be used together.';
            m.push(__shell.S.message('Splitscreen', [line, 'A keyboard and mouse can be plugged in.']));
            await __t.w(400);
            // (the line unwrapped, at the menu's pixel scale: wider than the box on this phone)
            const whole = __shell.themeData.smallText(line.toUpperCase()).width * m.scale;
            const boxes = [...document.querySelectorAll('#menu .dbox')].filter((b) => b.offsetParent);
            const box = boxes[boxes.length - 1];
            const br = box.getBoundingClientRect();
            const rows = [...box.querySelectorAll('.para > div')];
            const over = rows.map((r) => r.firstChild ? r.firstChild.getBoundingClientRect() : null)
              .filter((c) => c && (c.right > br.right + 0.5 || c.left < br.left - 0.5)).length;
            return { rows: rows.length, over, box: [Math.round(br.left), Math.round(br.right)], vw: innerWidth, whole: Math.round(whole) };
        })()""")
        check('message: a line too wide for its box wraps inside it', r['whole'] > r['box'][1] - r['box'][0] and r['rows'] > 2 and r['over'] == 0 and r['box'][1] <= r['vw'], r)
        shot('touchsplit-message')
        page.evaluate('__shell.menu.pop()')

        # ---- the mouse on Android (no ?test: pointer lock asked, stubbed by nolock.js) -------------
        page.goto(f'http://127.0.0.1:{PORT}/index.html')
        page.wait_for_function('window.__shell !== undefined', timeout=30000)
        time.sleep(2)
        page.evaluate(HELPERS)
        r = page.evaluate("""(async () => {
            const S = await import('/src/shell/settings.js');
            S.update({ touchControls: 'auto' });
            const c = await import('/src/shell/catalog.js');
            await __shell.startGame(c.IWADS[0], c.IWADS[0].episodes[0], 2);
            await __t.w(2500);
            const before = { active: __shell.touch.active, locks: window.__lockRequests || 0 };
            const host = document.getElementById('game');
            const opt = { bubbles: true, cancelable: true, pointerType: 'mouse', button: 0, buttons: 1, clientX: 400, clientY: 200, isPrimary: true, pointerId: 77 };
            host.dispatchEvent(new PointerEvent('pointerdown', opt));
            host.dispatchEvent(new MouseEvent('mousedown', opt));
            host.dispatchEvent(new PointerEvent('pointerup', { ...opt, buttons: 0 }));
            window.dispatchEvent(new MouseEvent('mouseup', { ...opt, buttons: 0 }));
            await __t.w(800);
            const a = Array.from(__shell.engine.status());
            await __t.w(600);
            const b = Array.from(__shell.engine.status());
            return { before, active: __shell.touch.active, locks: window.__lockRequests || 0,
              needLock: document.body.classList.contains('need-lock'), ticking: b[29] > a[29] };
        })()""")
        check('mouse on Android: a click hides the touch controls shown for the touch screen', r['before']['active'] and not r['active'], r)
        check('mouse on Android: the click asks for pointer lock', r['locks'] > r['before']['locks'], r)
        check('mouse on Android: no lock never stops the game behind "click to play"', not r['needLock'] and r['ticking'], r)
        touches('touchStart', [(1, (420, 120))]); time.sleep(0.1); touches('touchEnd', []); time.sleep(0.4)
        check('mouse on Android: the next touch brings the touch controls back', page.evaluate('__shell.touch.active'))

        check('no page errors', not errors, errors[:3])
        b.close()
    srv.shutdown()
    print('touchsplit: ' + ('ALL PASS' if not fails else f'{len(fails)} FAILED: ' + ', '.join(fails)))
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
