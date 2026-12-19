"""The Xbox levels started from a room's map list (headless): E1M10 Sewers on the shareware and
MAP33 Betray on Doom II, as a host alone in a room on a local server (wrangler dev, as online.py).

    "C:/Program Files/Python313/python.exe" tools/verify/xboxroom.py [XBOXSPEC FOLDER] [DOOM2 FOLDER]

SEWERS.WAD and BETRAY.WAD (xbox.py's defaults) go into the library as the catalog's helpers; the
player's own doom2.wad (Steam's Doom 2\\base) is served from its folder, never copied. Checks: the
room's game starts on the map picked (E1M10, not "E1M0"; MAP33), with its own music (E2M1, READ_M)
and Betray's four Wolfenstein SS.
"""
import os, sys, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
import online  # noqa: E402
from online import serve, hook, start_wrangler, stop, open_page, wait, SERVER, PORT  # noqa: E402
from browser import launch  # noqa: E402
import xbox  # noqa: E402  (its file server and ADD)

fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


HOST = """async ([iwad, sha1, episode, map]) => {
  const ui = __shell.onlineUI;
  const G = await import('/src/shell/lobby/game.js');
  ui.draft.botQuota = 0;
  ui.draft.game = { ...G.makeGame({ iwad, iwadSha1: sha1, episode, mode: 'coop' }), map, monsters: true };
  ui.draft.game.mapName = (G.mapOptions(ui.draft.game).find((o) => o[0] === map) || [0, ''])[1];
  return ui.host({ name: 'Xbox test', access: 'invite', password: '' });
}"""

STATE = """async () => {
  const t0 = Date.now();
  while (Date.now() - t0 < 60000) {
    const e = __shell.engine;
    const s = e && e.running ? Array.from(e.gameStatus()) : null;
    if (s && s[0] === 0 && s[5] > 35) {
      const m = e.mod;
      return { episode: s[1], map: s[2], music: m.UTF8ToString(m._sharedoom_music_playing()),
        things: Object.fromEntries([84, 65].map((t) => [t, m._sharedoom_count_things(t)])) };
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return { timeout: true };
}"""


def room(page, iwad, sha1, episode, map):
    page.evaluate(HOST, [iwad, sha1, episode, map])
    wait(page, '__shell.online.room && __shell.online.isHost')
    page.evaluate('__shell.onlineUI.start()')
    r = page.evaluate(STATE)
    page.evaluate('__shell.online.leave && __shell.online.leave()')
    time.sleep(2)
    return r


def main():
    os.makedirs(os.path.join(online.ROOT, 'work'), exist_ok=True)
    srv = serve()
    import http.server, threading
    files = http.server.ThreadingHTTPServer(('127.0.0.1', xbox.WPORT), xbox.Files)
    threading.Thread(target=files.serve_forever, daemon=True).start()
    hk = hook()
    proc, log = start_wrangler()
    try:
        with sync_playwright() as p:
            b = launch(p)
            url = f'http://127.0.0.1:{PORT}/index.html?test&server={SERVER}'
            page = open_page(b, url, False, 'host')
            page.evaluate(xbox.ADD, [f'http://127.0.0.1:{xbox.WPORT}/sewers.wad', 'SEWERS.WAD', 'xbox-sewers'])
            page.evaluate(xbox.ADD, [f'http://127.0.0.1:{xbox.WPORT}/betray.wad', 'BETRAY.WAD', 'xbox-betray'])
            r = room(page, 'doom1', None, 'doom1.e1', 10)
            check('a shareware room on E1M10: Sewers, with E2M1\'s music', r.get('episode') == 1 and r.get('map') == 10 and r.get('music') == 'e2m1', r)
            if xbox.find(xbox.D2DIR, 'doom2.wad'):
                d2 = page.evaluate(xbox.ADD, [f'http://127.0.0.1:{xbox.WPORT}/doom2.wad', 'doom2.wad', None])
                r = room(page, 'doom2', d2['sha1'], 'doom2', 33)
                check('a Doom II room on MAP33: Betray, READ_M, its four Wolfenstein SS', r.get('map') == 33 and r.get('music') == 'read_m' and (r.get('things') or {}).get('84') == 4, r)
            else:
                print('SKIP Doom II: no doom2.wad in', xbox.D2DIR)
            check('no page errors', not page.errors, page.errors[:2])
            b.close()
    finally:
        stop(proc)
        log.close()
        hk.shutdown()
        files.shutdown()
        srv.shutdown()
    print('xboxroom: ALL PASS' if not fails else f'xboxroom: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
