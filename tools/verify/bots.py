"""Bots, game rules and skirmish test (headless; nothing touches real input).

    "C:/Program Files/Python313/python.exe" tools/verify/bots.py [--timelimit]

Checks:
 1. LIMEWAR skirmish (Singleplayer path): deathmatch, 4 players (bots in
    slots 2-4), frag limit 25, time limit 10, rotation MAP01-11 + MAP31;
    the bots move and fire, and the navigation graph was built.
 2. Rules and rotation, with a test frag limit of 1 from MAP11: a frag ends
    the map, the rotation goes MAP11 -> MAP31 -> MAP01 (MAP32 never), and
    bots score frags.
 3. FreeDM skirmish starts (rotation MAP01-32, bots move).
 4. A normal Freedoom: Phase 2 game has no bots and vanilla rules; so has the
    title screen's attract loop after quitting.
 --timelimit adds: a 1-minute time limit moves FreeDM on to MAP02.
"""
import argparse, functools, http.server, json, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

# gameStatus() layout (engine/src/doom/sd_game.c sharedoom_game_status)
HELPERS = r"""
window.__t = {
  w: (ms) => new Promise(r => setTimeout(r, ms)),
  gs: () => Array.from(__shell.engine.gameStatus()),
  players: (g) => [0, 1, 2, 3].map(p => {
    const s = g.slice(16 + p * 8, 24 + p * 8);
    return { ingame: !!(s[0] & 1), bot: !!(s[0] & 2), frags: s[1], health: s[2], state: s[3],
             x: s[4], y: s[5], shots: s[6], weapon: s[7] };
  }),
  waitFor: async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await __t.w(250); } return false; },
};
"""

SKIRMISH = r"""
async () => {
  const c = await import('/src/shell/catalog.js');
  const r = {};
  const lw = c.PWADS[0].episodes[0];
  await __shell.startGame(c.iwadById('freedoom2'), lw, 2);
  await __t.waitFor(() => __shell.engine?.running && __t.gs()[0] === 0, 20000);
  await __t.w(1500);
  const g = __t.gs();
  r.start = { state: g[0], map: g[2], dm: g[3], net: g[4], bots: g[6], frag: g[8], time: g[9], loop: g[10],
              mapset0: g[48], nodes: g[12], edges: g[13], players: __t.players(g) };
  r.args = __shell.current.args;
  const p0 = __t.players(g);
  await __t.w(12000);
  const g2 = __t.gs();
  const p1 = __t.players(g2);
  r.moved = [1, 2, 3].map(i => Math.abs(p1[i].x - p0[i].x) + Math.abs(p1[i].y - p0[i].y));
  r.shots = [1, 2, 3].map(i => p1[i].shots);
  r.later = p1;
  return r;
}
"""

ROTATION = r"""
async () => {
  const c = await import('/src/shell/catalog.js');
  const R = await import('/src/shell/rules.js');
  const lw = c.PWADS[0].episodes[0];
  const rules = R.makeRules({ mode: 'deathmatch', fraglimit: 1, bots: 3, botskill: 3, maploop: 1, mapset: lw.mapset });
  await __shell.startGame(c.iwadById('freedoom2'), { ...lw, map: 11 }, 2, { rules });
  await __t.waitFor(() => __shell.engine?.running && __t.gs()[0] === 0, 20000);
  const maps = [__t.gs()[2]];
  const fragged = [];
  const t0 = Date.now();
  // follow the game through two map changes
  while (maps.length < 3 && Date.now() - t0 < 200000) {
    await __t.w(500);
    const g = __t.gs();
    if (g[0] === 0 && g[2] !== maps[maps.length - 1]) maps.push(g[2]);
    if (g[0] === 1 && fragged.length < maps.length) {     // intermission: the frag that ended the map
      fragged.push(__t.players(g).map(p => p.frags));
    }
  }
  return { maps, fragged, secs: Math.round((Date.now() - t0) / 1000) };
}
"""

FREEDM = r"""
async () => {
  const c = await import('/src/shell/catalog.js');
  const fdm = c.iwadById('freedm');
  await __shell.startGame(fdm, fdm.episodes[0], 2);
  await __t.waitFor(() => __shell.engine?.running && __t.gs()[0] === 0, 20000);
  await __t.w(1500);
  const g = __t.gs(), p0 = __t.players(g);
  await __t.w(8000);
  const p1 = __t.players(__t.gs());
  return { map: g[2], dm: g[3], bots: g[6], frag: g[8], time: g[9], loop: g[10], mapset0: g[48],
           args: __shell.current.args, moved: [1, 2, 3].map(i => Math.abs(p1[i].x - p0[i].x) + Math.abs(p1[i].y - p0[i].y)) };
}
"""

TIMELIMIT = r"""
async () => {
  const c = await import('/src/shell/catalog.js');
  const R = await import('/src/shell/rules.js');
  const fdm = c.iwadById('freedm');
  const rules = R.makeRules({ mode: 'deathmatch', timelimit: 1, bots: 1, maploop: 1, mapset: fdm.episodes[0].mapset });
  await __shell.startGame(fdm, fdm.episodes[0], 2, { rules });
  await __t.waitFor(() => __shell.engine?.running && __t.gs()[0] === 0, 20000);
  const first = __t.gs()[2];
  const ok = await __t.waitFor(() => __t.gs()[0] === 0 && __t.gs()[2] !== first, 110000);
  return { first, next: __t.gs()[2], ok };
}
"""

PLAIN = r"""
async () => {
  const c = await import('/src/shell/catalog.js');
  const fd2 = c.iwadById('freedoom2');
  await __shell.startGame(fd2, fd2.episodes[0], 2);
  await __t.waitFor(() => __shell.engine?.running && __t.gs()[0] === 0, 20000);
  await __t.w(1000);
  const g = __t.gs();
  const r = { args: __shell.current.args, dm: g[3], net: g[4], bots: g[6], frag: g[8], time: g[9], loop: g[10],
              flags: g[15], mapset0: g[48], players: __t.players(g).map(p => p.ingame) };
  __shell.quitToTitle();
  await __t.waitFor(() => __shell.state === 'title' && __shell.engine?.running, 20000);
  await __t.w(2500);
  const t = __t.gs();
  r.title = { dm: t[3], net: t[4], bots: t[6], frag: t[8], time: t[9], flags: t[15], mapset0: t[48] };
  return r;
}
"""

DEFAULT_FLAGS = 3 | (1 << 4) | (1 << 5) | (1 << 6)   # weapon stay both, friendly fire, dm exit, suicide frags


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--timelimit', action='store_true')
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
        page = new_page(b, viewport={'width': 960, 'height': 600})
        errors = []
        page.on('pageerror', lambda e: errors.append(e.stack or str(e)))
        page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
        page.wait_for_function('window.__shell !== undefined', timeout=30000)
        time.sleep(2)
        page.evaluate(HELPERS)

        r = page.evaluate(SKIRMISH)
        s = r['start']
        check('LIMEWAR skirmish starts on MAP01 in deathmatch', s['state'] == 0 and s['map'] == 1 and s['dm'] == 1, s)
        check('skirmish rules: frag limit 25, time limit 10, map loop', (s['frag'], s['time'], s['loop']) == (25, 10, 1))
        check('LIMEWAR rotation passed (MAP01-11, 31; no 32)',
              r['args'][-1].endswith('mapset=1/2/3/4/5/6/7/8/9/10/11/31'), r['args'][-1])
        pl = s['players']
        check('4 players in game, bots in slots 2-4',
              [q['ingame'] for q in pl] == [True] * 4 and [q['bot'] for q in pl] == [False, True, True, True], pl)
        check('navigation graph built', s['nodes'] > 0 and s['edges'] > s['nodes'], f"{s['nodes']} subsectors, {s['edges']} edges")
        check('bots move', sum(1 for d in r['moved'] if d > 200) >= 2, r['moved'])
        check('bots fire', sum(r['shots']) > 0, r['shots'])

        r = page.evaluate(ROTATION)
        check('frag limit ends the map; rotation MAP11 -> MAP31 -> MAP01', r['maps'] == [11, 31, 1], r)
        check('bots score frags', any(any(f >= 1 for f in fr[1:]) for fr in r['fragged']), r['fragged'])

        r = page.evaluate(FREEDM)
        check('FreeDM skirmish starts (deathmatch, 3 bots, 25/10, loop)',
              (r['map'], r['dm'], r['bots'], r['frag'], r['time'], r['loop']) == (1, 1, 3, 25, 10, 1), r)
        check('FreeDM rotation MAP01-32', r['args'][-1].endswith('mapset=' + '/'.join(str(i) for i in range(1, 33))), r['args'][-1])
        check('FreeDM bots move', sum(1 for d in r['moved'] if d > 200) >= 2, r['moved'])

        if a.timelimit:
            r = page.evaluate(TIMELIMIT)
            check('time limit moves on to the next map', r['ok'] and r['next'] == 2, r)

        r = page.evaluate(PLAIN)
        check('Freedoom 2: plain single-player args', not any(x.startswith('-sd') or x in ('-deathmatch', '-altdeath') for x in r['args']), r['args'])
        check('Freedoom 2: no bots, single player, vanilla rules',
              (r['dm'], r['net'], r['bots'], r['frag'], r['time'], r['loop'], r['flags'], r['mapset0']) ==
              (0, 0, 0, 0, 0, 0, DEFAULT_FLAGS, 0) and r['players'] == [True, False, False, False], r)
        t = r['title']
        check('title attract loop: plain demos, vanilla rules',
              (t['dm'], t['net'], t['bots'], t['frag'], t['time'], t['flags'], t['mapset0']) == (0, 0, 0, 0, 0, DEFAULT_FLAGS, 0), t)

        check('no page errors', not errors, errors[0][:300] if errors else '')
        b.close()
    srv.shutdown()
    print('bots:', 'ALL PASS' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
