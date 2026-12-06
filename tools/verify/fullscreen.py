"""Full screen, keyboard lock, pointer lock and Esc (src/shell/fullscreen.js,
the pause flow in src/shell/main.js). Headless; the locks are pretend
(nolock.js, then fakelock.js, which behaves like Chromium without touching the
real mouse or keyboard).

    "C:/Program Files/Python313/python.exe" tools/verify/fullscreen.py

Checks: Options > Video > Fullscreen goes full screen and takes the keyboard
lock; a game takes the pointer; Ctrl+W during play is kept by the game; leaving
the page during a game asks first (not on the title); Esc with the keyboard
lock reaches the page and pauses (the pointer is let go, full screen and the
keyboard lock stay); Esc in the pause menu resumes and takes the pointer back;
F11 leaves full screen and lets go of the keyboard; without the keyboard lock,
Esc (the browser taking the pointer back) still pauses; F11 on the title goes
full screen again.
"""
import functools, http.server, os, sys, threading
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

FAKE = os.path.join(os.path.dirname(__file__), 'fakelock.js')

JS = r"""
async () => {
  const w = (ms) => new Promise((r) => setTimeout(r, ms));
  const key = (type, code, key = '') => { const e = new KeyboardEvent(type, { code, key, bubbles: true, cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
  const unload = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
  const host = document.getElementById('game');
  const r = {};
  // 1. Options > Video > Fullscreen
  __shell.menu.push(__shell.screens.video());
  const item = __shell.menu.items.find((i) => i.label === 'Fullscreen');
  r.toggleShown = !!item;
  await item.set(true); await w(100);
  r.fsOn = document.fullscreenElement === document.documentElement && item.get();
  r.kbLocked = __kb.locked;
  __shell.menu.reset(__shell.menu.stack[0]);
  r.titleUnload = unload();
  // 2. a game takes the pointer
  const c = await import('/src/shell/catalog.js');
  await __shell.startGame(c.IWADS[0], c.IWADS[0].episodes[0], 2);
  await w(2000);
  r.gameLocked = document.pointerLockElement === host && __shell.state === 'game';
  // 3. Ctrl+W is the game's (fire + forward)
  r.ctrlW = [key('keydown', 'ControlLeft', 'Control'), key('keydown', 'KeyW', 'w')];
  await w(100); key('keyup', 'KeyW', 'w'); key('keyup', 'ControlLeft', 'Control');
  r.gameUnload = unload();
  // 4. Esc with the keyboard lock: the page gets it and pauses
  r.esc1 = __browserEsc(); await w(200);
  r.paused1 = __shell.state;
  r.unlockedOnPause = document.pointerLockElement === null;
  r.fsKept = !!document.fullscreenElement && __kb.locked;
  r.pausedUnload = unload();
  // 5. Esc in the pause menu resumes and takes the pointer back
  key('keydown', 'Escape', 'Escape'); key('keyup', 'Escape', 'Escape'); await w(400);
  r.resumed = __shell.state;
  r.relocked = document.pointerLockElement === host;
  // 6. F11 leaves full screen
  r.f11Prevented = key('keydown', 'F11', 'F11'); key('keyup', 'F11', 'F11'); await w(200);
  r.fsOff = !document.fullscreenElement && !__kb.locked;
  // 7. no keyboard lock: the browser takes the pointer back, and that pauses too
  r.esc2 = __browserEsc(); await w(300);
  r.paused2 = __shell.state;
  // 8. back to the title; F11 there goes full screen again
  __shell.quitToTitle(); await w(1500);
  r.titleUnload2 = unload();
  key('keydown', 'F11', 'F11'); key('keyup', 'F11', 'F11'); await w(200);
  r.titleF11 = !!document.fullscreenElement && __kb.locked;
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
        page.add_init_script(path=FAKE)
        errors = []
        page.on('pageerror', lambda e: errors.append(e.stack or str(e)))
        page.goto(f'http://127.0.0.1:{PORT}/index.html')
        page.wait_for_function('window.__shell !== undefined && __shell.engine && __shell.engine.running', timeout=60000)
        r = page.evaluate(JS)
        b.close()
    srv.shutdown()

    def check(name, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''))
        if not ok:
            fails.append(name)

    check('Video has a Fullscreen toggle', r['toggleShown'])
    check('Fullscreen goes full screen', r['fsOn'])
    check('full screen takes the keyboard lock', r['kbLocked'])
    check('no leave prompt on the title', not r['titleUnload'])
    check('a game takes the pointer', r['gameLocked'])
    check('Ctrl+W during play is the game\'s', r['ctrlW'] == [True, True], r['ctrlW'])
    check('leaving during a game asks first', r['gameUnload'])
    check('Esc with keyboard lock reaches the page', r['esc1'] == 'page', r['esc1'])
    check('... and pauses', r['paused1'] == 'paused', r['paused1'])
    check('... letting go of the pointer', r['unlockedOnPause'])
    check('... keeping full screen and the keyboard lock', r['fsKept'])
    check('leaving while paused asks first', r['pausedUnload'])
    check('Esc in the pause menu resumes', r['resumed'] == 'game', r['resumed'])
    check('... and takes the pointer back', r['relocked'])
    check('F11 is handled by the page', r['f11Prevented'])
    check('F11 leaves full screen and the keyboard lock', r['fsOff'])
    check('without keyboard lock, Esc goes to the browser', r['esc2'] == 'browser', r['esc2'])
    check('... and losing the pointer pauses', r['paused2'] == 'paused', r['paused2'])
    check('no leave prompt after quitting to the title', not r['titleUnload2'])
    check('F11 on the title goes full screen with the keyboard lock', r['titleF11'])
    check('no page errors', not errors, errors[0][:300] if errors else '')
    print('fullscreen:', 'ALL PASS' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
