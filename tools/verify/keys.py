"""Keyboard play test (headless; keys are simulated inside the page, never on
real hardware).

    "C:/Program Files/Python313/python.exe" tools/verify/keys.py

Checks: the attract demo behind the title menu ignores keys; then in a game
(Doom Shareware E1M1): W moves, Shift runs, the arrows turn, 1/2 switch
weapons, Ctrl fires, E and Space both reach the engine as Use, Esc pauses,
and the engine's own menu never opens.
"""
import functools, http.server, json, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

JS = r"""
async () => {
  const w = (ms) => new Promise(r => setTimeout(r, ms));
  const kd = (c, k = '') => window.dispatchEvent(new KeyboardEvent('keydown', { code: c, key: k, bubbles: true }));
  const ku = (c, k = '') => window.dispatchEvent(new KeyboardEvent('keyup', { code: c, key: k, bubbles: true }));
  const hold = async (codes, ms) => { codes.forEach((c) => kd(c)); await w(ms); codes.forEach((c) => ku(c)); };
  const r = {};
  // 1. title: the attract loop gets no input
  const title = __shell.engine;
  for (const c of ['Escape', 'Enter', 'Space', 'KeyY']) { kd(c); await w(60); ku(c); }
  await w(300);
  r.titleMenuClosed = title.getVar('crispy_widescreen') !== null && __shell.menu.stack.length >= 1;
  r.titleDemo = [3, 0].includes(title.status()[0]) && !title.status()[2];   // menuactive stays 0
  // 2. a game
  __shell.menu.reset(__shell.menu.stack[0]);
  const c = await import('/src/shell/catalog.js');
  await __shell.startGame(c.IWADS[0], c.IWADS[0].episodes[0], 2);
  await w(2500);
  const e = __shell.engine, st = () => e.status();
  const pos = () => [st()[25], st()[26]];
  const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
  let p = pos(); await hold(['KeyW'], 400); await w(400); r.walk = dist(p, pos());
  p = pos(); await hold(['ShiftLeft', 'KeyW'], 400); await w(400); r.run = dist(p, pos());
  let a = st()[27]; await hold(['ArrowLeft'], 400); r.turn = (st()[27] - a) & 0xffff;
  await hold(['Digit1'], 150); await w(1800); r.key1 = st()[6];
  await hold(['Digit2'], 150); await w(1800); r.key2 = st()[6];
  let ammo = st()[16]; await hold(['ControlLeft'], 500); await w(300); r.fired = ammo - st()[16];
  // Options > Video > Damage flash (a 0..10 slider, as Zandronum's Bloodied screen brightness):
  // full red at 10, less at 5, none at 0
  {
    const s = await import('/src/shell/settings.js');
    const hurt = async (n) => { e.mod._sharedoom_test_damage(0, 0, n); let pal = 0;
      for (let i = 0; i < 10 && !pal; i++) { await w(30); pal = st()[31]; } return pal; };
    r.flashOn = await hurt(24);
    await w(1500);
    s.update({ damageFlash: 5 }); await w(200);
    r.flashHalf = await hurt(24);
    await w(1500);
    s.update({ damageFlash: 0 }); await w(200);
    r.flashVar = e.getVar('sharedoom_damage_flash');
    r.flashOff = await hurt(12);
    s.update({ damageFlash: 10 }); await w(1500);
  }
  r.keymapUse = [__shell.keymap.get('KeyE'), __shell.keymap.get('Space')];
  r.menuNeverOpened = st()[2] === 0;
  kd('Escape'); await w(100); ku('Escape'); await w(300);
  r.paused = __shell.state;
  return r;
}
"""


def main():
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    fails = []
    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': 1200, 'height': 800})
        errors = []
        page.on('pageerror', lambda e: errors.append(e.stack or str(e)))
        page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
        page.wait_for_function('window.__shell !== undefined', timeout=30000)
        time.sleep(2)
        r = page.evaluate(JS)
        b.close()
    srv.shutdown()

    def check(name, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''))
        if not ok:
            fails.append(name)

    check('title demo ignores keys', r['titleDemo'])
    check('W walks', r['walk'] > 40, r['walk'])
    check('Shift runs', r['run'] > r['walk'] * 1.6, f"{r['run']} vs {r['walk']}")
    check('arrow turns', min(r['turn'], 0x10000 - r['turn']) > 1000, r['turn'])
    check('1 selects the fist', r['key1'] == 0, r['key1'])
    check('2 selects the pistol', r['key2'] == 1, r['key2'])
    check('Ctrl fires', r['fired'] > 0, r['fired'])
    check('damage flashes the screen red', 1 <= r['flashOn'] <= 8, r['flashOn'])
    check('Damage flash at half: less red', 1 <= r['flashHalf'] < r['flashOn'], (r['flashHalf'], r['flashOn']))
    check('Damage flash at 0: no red screen', r['flashVar'] == 0 and r['flashOff'] == 0, (r['flashVar'], r['flashOff']))
    check('E and Space are Use', r['keymapUse'] == [32, 32], r['keymapUse'])
    check("engine's own menu never opens", r['menuNeverOpened'])
    check('Esc pauses', r['paused'] == 'paused', r['paused'])
    check('no page errors', not errors, errors[0][:300] if errors else '')
    print('keys:', 'ALL PASS' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
