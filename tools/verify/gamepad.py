"""Single-player gamepad test (headless; the gamepad is faked inside the page
by fakepads.js, never read from real hardware).

    "C:/Program Files/Python313/python.exe" tools/verify/gamepad.py

On Doom Shareware E1M1, with a pad plugged in after the game started
(hot-plug): the left stick walks (analog: half a stick is slower), the right
stick turns, RT fires, LB/RB change weapons, Back toggles the automap, the D-pad picks weapon pairs, L3 toggles always run,
Start pauses and the held Start does not pick Resume, A on the pause menu
resumes, a second pad also drives player 1, and unplugging leaves the
player standing.
"""
import functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

FAKEPADS = os.path.join(os.path.dirname(__file__), 'fakepads.js')

JS = r"""
async () => {
  const w = (ms) => new Promise(r => setTimeout(r, ms));
  const r = {};
  __shell.menu.reset(__shell.menu.stack[0]);
  const c = await import('/src/shell/catalog.js');
  await __shell.startGame(c.IWADS[0], c.IWADS[0].episodes[0], 2);
  await w(2500);
  const e = __shell.engine, st = () => e.status();
  const pos = () => [st()[25], st()[26]];
  const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
  const pad = async (i, state, ms) => { __padSet(i, state); await w(ms); __padSet(i, {}); await w(1000); };
  __padConnect(0);                         // hot-plug during the game
  await w(200);
  let p = pos(); await pad(0, { axes: [0, -1, 0, 0] }, 400); r.full = dist(p, pos());
  p = pos(); await pad(0, { axes: [0, -0.5, 0, 0] }, 400); r.half = dist(p, pos());
  let a = st()[27]; await pad(0, { axes: [0, 0, 1, 0] }, 300);
  r.turn = Math.min((st()[27] - a) & 0xffff, (a - st()[27]) & 0xffff);
  let ammo = st()[16]; await pad(0, { buttons: { 7: true } }, 500); r.fired = ammo - st()[16];
  await pad(0, { buttons: { 4: true } }, 100); await w(800); r.lb = st()[6];
  await pad(0, { buttons: { 5: true } }, 100); await w(800); r.rb = st()[6];
  await pad(0, { buttons: { 8: true } }, 100); r.mapOn = st()[1];
  await pad(0, { buttons: { 8: true } }, 100); r.mapOff = st()[1];
  // D-pad weapon pairs (PsyDoomX / Doom 64): IDKFA first (shareware: shotgun, chaingun, rockets, chainsaw)
  for (const ch of 'idkfa') { const k = ch.charCodeAt(0); e.key(true, k, k, k); await w(40); e.key(false, k, k, k); await w(40); }
  await w(300);
  const wpn = async (b) => { await pad(0, { buttons: { [b]: true } }, 100); await w(700); return st()[6]; };
  r.right1 = await wpn(15); r.right2 = await wpn(15);
  r.down1 = await wpn(13); r.down2 = await wpn(13);
  r.up1 = await wpn(12);
  // L3 toggles the pad's always run; with it off a full stick walks, LT (use + run) runs
  const S = await import('/src/shell/settings.js');
  const before = S.settings.padAutorun;
  await pad(0, { buttons: { 10: true } }, 100); r.autorunToggled = S.settings.padAutorun !== before;
  if (S.settings.padAutorun) await pad(0, { buttons: { 10: true } }, 100);
  p = pos(); await pad(0, { axes: [0, 1, 0, 0] }, 400); r.walkOff = dist(p, pos());
  p = pos(); await pad(0, { axes: [0, -1, 0, 0], buttons: { 6: true } }, 400); r.ltRun = dist(p, pos());
  await pad(0, { buttons: { 10: true } }, 100); r.autorunBack = S.settings.padAutorun === true;
  __padSet(0, { buttons: { 9: true } }); await w(300);
  r.paused = __shell.state;
  await w(300); __padSet(0, {}); await w(300);
  r.stillPaused = __shell.state;           // the held Start did not pick Resume
  __padSet(0, { buttons: { 0: true } }); await w(300); __padSet(0, {}); await w(300);
  r.resumed = __shell.state;
  __padConnect(2); __padSet(2, { axes: [1, 0, 0, 0] }); await w(100);   // a pad whose x axis never centres
  p = pos(); await w(400); r.stuckAxis = dist(p, pos());                 // (Android lists such devices)
  __padUnplug(2); await w(100);
  __padConnect(1); await w(100);           // a second pad drives player 1 too (once seen at rest)
  p = pos(); await pad(1, { axes: [0, 1, 0, 0] }, 400); r.pad2 = dist(p, pos());
  __padSet(0, { axes: [0, -1, 0, 0] }); await w(200);
  __padUnplug(0); await w(2000);
  p = pos(); await w(500); r.afterUnplug = dist(p, pos());
  __padUnplug(1); await w(300);
  return r;
}
"""

# Nintendo-style pads: the standard mapping by position (0 bottom = B, 1 right = A, 2 left = Y,
# 3 top = X); their own set by label: A use, B run, Y previous, X next. A standard pad keeps its
# set; Layout (settings.padType) forces either; the bindings screen shows the pad's set and labels.
# The engine calls are recorded (padButtons / padAxes / padPress for player 1).
NINTENDO = r"""
async () => {
  const w = (ms) => new Promise(r => setTimeout(r, ms));
  const r = {};
  const K = await import('/src/shell/keys.js');
  const S = await import('/src/shell/settings.js');
  const G = await import('/src/input/gamepad.js');
  r.detect = ['Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)', '057e-2009-Pro Controller',
    'Pro Controller (Vendor: 057e Product: 2009)', 'Wireless Gamepad (STANDARD GAMEPAD Vendor: 057e Product: 2006)',
    '057e-0337-WUP-028', 'Nintendo Switch Pro Controller', 'PowerA Wired Controller (Vendor: 20d6 Product: a711)',
    'Core (Plus) Wired GameCube Controller'].map(K.nintendoPad);
  r.notDetect = ['Xbox 360 Controller (XInput STANDARD GAMEPAD)', 'DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)',
    '045e-028e-Microsoft X-Box 360 pad', 'PowerA Xbox Series X Controller', 'Test pad 0 (STANDARD GAMEPAD)'].map(K.nintendoPad);
  const e = __shell.engine;
  const log = [];
  const wrap = (name) => { const f = e[name].bind(e); e[name] = (...a) => { if (a[0] === 0) log.push([name, ...a.slice(1)]); return f(...a); }; };
  ['padButtons', 'padAxes', 'padPress'].forEach(wrap);
  S.update({ padAutorun: false });
  // what one button does: held use, forward speed with a full stick, the presses
  const probe = async (i, b) => {
    log.length = 0;
    __padSet(i, { axes: [0, -1, 0, 0], buttons: { [b]: true } }); await w(200);
    __padSet(i, {}); await w(250);
    const use = log.some(([n, h]) => n === 'padButtons' && (h & 2));
    const fwd = Math.max(0, ...log.filter(([n]) => n === 'padAxes').map(([, f]) => f));
    const press = log.filter(([n]) => n === 'padPress').map(([, what]) => what);
    return { use, run: fwd >= 50, fwd, next: press.includes(1), prev: press.includes(2) };
  };
  __padConnect(2, 'Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)');
  await w(300);
  r.kind = G.GamepadInput.kind(__pads[2], S.settings);
  r.nA = await probe(2, 1); r.nB = await probe(2, 0); r.nY = await probe(2, 2); r.nX = await probe(2, 3);
  r.nR3 = await probe(2, 11); r.nLB = await probe(2, 4); r.nRB = await probe(2, 5);
  // the bindings screen shows the Nintendo set with its labels
  const scr = __shell.screens.padBindings();
  const binds = scr.items().filter((x) => x.type === 'bind');
  const use = binds.find((x) => x.label.startsWith('Use /'));
  r.screenKind = use.padKind;
  r.screenUse = use.get().map((c) => K.keyName(c, use.padKind));
  r.screenInfo = scr.items()[0].lines[0];
  __padUnplug(2); await w(300);
  // a standard pad keeps the current layout
  __padConnect(3);
  await w(300);
  r.sA = await probe(3, 0); r.sB = await probe(3, 1); r.sX = await probe(3, 2); r.sY = await probe(3, 3);
  r.stdScreen = __shell.screens.padBindings().items().filter((x) => x.type === 'bind').find((x) => x.label.startsWith('Use /')).get().map((c) => K.keyName(c));
  // Layout forced to Nintendo: the standard pad uses the Nintendo set
  S.update({ padType: 'nintendo' });
  r.forced = await probe(3, 1);
  S.update({ padType: 'auto' });
  // a pad without the standard mapping: its hat switch (axis 9) is the D-pad
  __pads[3].mapping = '';
  log.length = 0;
  __padSet(3, { axes: [0, 0, 0, 0, 0, 0, 0, 0, 0, 3.2857] }); await w(150);
  __padSet(3, { axes: [0, 0, 0, 0, 0, 0, 0, 0, 0, -0.4286] }); await w(200);   // right
  __padSet(3, {}); await w(250);
  r.hat = log.filter(([n, what]) => n === 'padPress' && what === 3).length;
  __padUnplug(3);
  S.update({ padAutorun: true });
  // migration: an older record (no Nintendo set) keeps its own standard set and gets the Nintendo defaults
  const old = { ...S.settings, padBindings: { ...S.settings.padBindings, fire: ['Pad6', '', ''] } };
  delete old.padBindingsN; delete old.padType;
  const v = S.validate(old);
  r.migStd = v.padBindings.fire[0]; r.migN = v.padBindingsN.use; r.migType = v.padType;
  return r;
}
"""


def main():
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    fails = []

    def check(name, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''))
        if not ok:
            fails.append(name)

    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': 1200, 'height': 800})
        page.add_init_script(path=FAKEPADS)
        errors = []
        page.on('pageerror', lambda e: errors.append(e.stack or str(e)))
        page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
        page.wait_for_function('window.__shell !== undefined', timeout=30000)
        time.sleep(2)
        r = page.evaluate(JS)
        n = page.evaluate(NINTENDO)
        b.close()
    srv.shutdown()

    check('hot-plugged pad: left stick walks', r['full'] > 60, r['full'])
    check('half a stick is slower (analog)', 0 < r['half'] < r['full'] * 0.75, f"{r['half']} vs {r['full']}")
    check('right stick turns', r['turn'] > 1500, r['turn'])
    check('RT fires', r['fired'] > 0, r['fired'])
    check('LB: previous weapon (fist)', r['lb'] == 0, r['lb'])
    check('RB: next weapon (pistol)', r['rb'] == 1, r['rb'])
    check('Back opens the automap', r['mapOn'] == 1, r['mapOn'])
    check('Back closes it', r['mapOff'] == 0, r['mapOff'])
    check('D-pad right: chaingun, then pistol', r['right1'] == 3 and r['right2'] == 1, f"{r['right1']}, {r['right2']}")
    check('D-pad down: rocket launcher, then chainsaw', r['down1'] == 4 and r['down2'] == 7, f"{r['down1']}, {r['down2']}")
    check('D-pad up: shotgun (no super shotgun in shareware)', r['up1'] == 2, r['up1'])
    check('L3 toggles always run', r['autorunToggled'] and r['autorunBack'])
    check('LT runs: faster than a full stick without always run', r['ltRun'] > r['walkOff'] * 1.4, f"{r['ltRun']} vs {r['walkOff']}")
    check('Start pauses', r['paused'] == 'paused', r['paused'])
    check('held Start does not resume', r['stillPaused'] == 'paused', r['stillPaused'])
    check('A on the pause menu resumes', r['resumed'] == 'game', r['resumed'])
    check('a second pad drives player 1', r['pad2'] > 40, r['pad2'])
    check('an axis never seen at rest moves nothing', r['stuckAxis'] == 0, r['stuckAxis'])
    check('unplugged pad leaves the player standing', r['afterUnplug'] == 0, r['afterUnplug'])
    check('Nintendo pads detected from their ids', all(n['detect']), n['detect'])
    check('Xbox, PlayStation and other pads are not', not any(n['notDetect']), n['notDetect'])
    check('Pro Controller: Nintendo layout', n['kind'] == 'nintendo', n['kind'])
    only = lambda x, k: x[k] and not any(x[o] for o in ('use', 'run', 'next', 'prev') if o != k)
    check('Nintendo A (1): use', only(n['nA'], 'use'), n['nA'])
    check('Nintendo B (0): run', only(n['nB'], 'run'), n['nB'])
    check('Nintendo Y (2): previous weapon', only(n['nY'], 'prev'), n['nY'])
    check('Nintendo X (3): next weapon', only(n['nX'], 'next'), n['nX'])
    check('Nintendo R3 use, L previous, R next', n['nR3']['use'] and n['nLB']['prev'] and n['nRB']['next'], (n['nR3'], n['nLB'], n['nRB']))
    check('bindings screen: Nintendo set, by its labels', n['screenKind'] == 'nintendo' and n['screenUse'][:2] == ['A', 'R3'] and n['screenInfo'] == 'Nintendo layout', (n['screenKind'], n['screenUse'], n['screenInfo']))
    check('standard pad keeps its layout: A use, B next, X use, Y previous',
          only(n['sA'], 'use') and only(n['sB'], 'next') and only(n['sX'], 'use') and only(n['sY'], 'prev'), (n['sA'], n['sB'], n['sX'], n['sY']))
    check('bindings screen: standard set for a standard pad', n['stdScreen'] == ['A', 'X', 'R3'], n['stdScreen'])
    check('Layout: Nintendo forces the Nintendo set', only(n['forced'], 'use'), n['forced'])
    check('a hat switch (no standard mapping) is the D-pad', n['hat'] >= 1, n['hat'])
    check('migration: standard set kept, Nintendo set added', n['migStd'] == 'Pad6' and n['migN'] == ['Pad1', 'Pad11', ''] and n['migType'] == 'auto', (n['migStd'], n['migN'], n['migType']))
    check('no page errors', not errors, errors[0][:300] if errors else '')
    print('gamepad:', 'ALL PASS' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
