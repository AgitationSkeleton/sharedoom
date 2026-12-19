"""Touch splitscreen's Orientation (headless Android phones, upright and on its side; touches through
CDP Input.dispatchTouchEvent, never on real hardware).

    "C:/Program Files/Python313/python.exe" tools/verify/touchorient.py [--shots DIR]

Two touch players, Facing, Doom Shareware E1M1 co-op (screens-local.js orient; sd_split.c's two
views: top and bottom unless side by side):
- the Splitscreen setup has an Orientation row (Auto / Portrait / Landscape) with touch players;
- upright, Auto: one view above the other (the frame a band across the middle of the tall screen),
  player 2's at the top turned; each player's controls run from the middle to their own end of the
  screen; each player's stick moves only them;
- on its side, Auto, Two views side by side: side by side; upright with Landscape: as Two views says
  (side by side); on its side with Portrait (no lock in a browser tab): one above the other.
"""
import argparse, functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, NOLOCK  # noqa: E402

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
        for W, H, cases in ((390, 844, (('auto', False, 'stacked'), ('landscape', True, 'side'))),
                            (844, 390, (('auto', True, 'side'), ('portrait', True, 'stacked')))):
            ctx = b.new_context(viewport={'width': W, 'height': H}, device_scale_factor=2, is_mobile=True, has_touch=True, user_agent=UA)
            ctx.add_init_script(path=NOLOCK)
            page = ctx.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(e.stack or str(e)))
            cdp = ctx.new_cdp_session(page)
            touches = lambda kind, pts: cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [{'x': x, 'y': y, 'id': i} for i, (x, y) in pts]})
            page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
            page.wait_for_function('window.__shell !== undefined', timeout=90000)
            time.sleep(2)
            page.evaluate(HELPERS)
            shape = 'upright' if H > W else 'on its side'
            if H > W:
                row = page.evaluate("""(async () => {
                    const S = await import('/src/shell/settings.js');
                    S.update({ local: { ...S.settings.local, players: 2, devices: ['touch', 'touch', 'pad0', 'pad1'], facing: true } });
                    const m = __shell.menu;
                    m.push(__shell.S.splitscreen());
                    const it = m.items.find((i) => i.id === 'orient');
                    m.pop();
                    return it ? it.options.map(([, l]) => l) : null; })()""")
                check('setup: an Orientation row (Auto / Portrait / Landscape) with touch players', row == ['Auto', 'Portrait', 'Landscape'], row)
            for orient, side, want in cases:
                page.evaluate(f"""(async () => {{ const L = await import('/src/shell/screens-local.js');
                    const S = await import('/src/shell/settings.js');
                    S.update({{ touchScheme: 1, touchLayout: null, touchControls: 'auto', tiltMove: 0, tiltTurn: 0, autoUse: false }});
                    __shell.menu.reset(__shell.menu.stack[0]);
                    await __shell.startLocal(L.localStart({{ ...S.settings.local, players: 2, devices: ['touch', 'touch', 'pad0', 'pad1'],
                      game: 'doom1:0', map: 1, mode: 'coop', monsters: false, bots: 0, side: {str(side).lower()}, facing: true, orient: '{orient}', mutators: 0 }}));
                    await __t.w(2500); }})()""")
                st = page.evaluate("({ seats: __t.seats(), side: __shell.current.local.side, views: __t.ps(0)[10] })")
                s = {x['local']: x for x in st['seats']}
                name = f'{shape}, {orient}'
                if want == 'stacked':
                    ok = (not st['side'] and s[1]['flip'] and abs(s[1]['y']) < 2 and not s[0]['flip']
                          and abs(s[0]['y'] - (s[1]['y'] + s[1]['h'])) < 2 and abs(s[0]['y'] + s[0]['h'] - H) < 2)
                    check(f'{name}: one view above the other, player 2 on top turned; the controls reach each end', ok, st)
                else:
                    ok = st['side'] and abs(s[1]['x'] - s[0]['x']) > W / 3 and s[1]['flip']
                    check(f'{name}: side by side, player 2 turned', ok, st)
                if a.shots:
                    os.makedirs(a.shots, exist_ok=True)
                    page.screenshot(path=os.path.join(a.shots, f'orient-{W}x{H}-{orient}.png'))

                def to_page(seat, vx, vy):
                    lx, ly = vx * seat['w'] / 480, vy * seat['h'] / 320
                    if seat['flip']:
                        lx, ly = seat['w'] - lx, seat['h'] - ly
                    return seat['x'] + lx, seat['y'] + ly
                for who in (0, 1):
                    # (the other player may still be sliding from the last check: wait until both stand still)
                    p0 = page.evaluate('[0, 1].map((i) => __t.pos(i))')
                    for _ in range(30):
                        time.sleep(0.15)
                        q = page.evaluate('[0, 1].map((i) => __t.pos(i))')
                        if q == p0:
                            break
                        p0 = q
                    a0, a1 = to_page(s[who], 64, 212), to_page(s[who], 64, 212 - 80)
                    touches('touchStart', [(1, a0)])
                    for k in range(1, 9):
                        touches('touchMove', [(1, (a0[0] + (a1[0] - a0[0]) * k / 8, a0[1] + (a1[1] - a0[1]) * k / 8))])
                        time.sleep(0.02)
                    time.sleep(1.0)
                    touches('touchEnd', [])
                    time.sleep(1.2)
                    p1 = page.evaluate('[0, 1].map((i) => __t.pos(i))')
                    d = [abs(x[0] - y[0]) + abs(x[1] - y[1]) for x, y in zip(p0, p1)]
                    check(f'{name}: player {who + 1}\'s stick moves player {who + 1} only', d[who] > 40 and d[1 - who] == 0, d)
            check(f'{shape}: no page errors', not errors, errors[:1])
            ctx.close()
        b.close()
    print('ALL PASS' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
