"""Online fire delay, measured: a host and a member on a local server (wrangler dev), each page's
game packets held back by a made-up network delay (as netlag.py), and the time from a press of
fire (the pistol) to the first drawn frame where

  weapon  the weapon's drawn state left its ready state (the firing animation began),
  flash   the muzzle flash was drawn (the pistol's comes 4 tics into its animation, as in Doom),
  sound   the shot's sound started,
  shot    the shot was fired in the game itself (the ammo in the game state went down; never
          drawn ahead: it waits for the host's tic everywhere),

for the host and the member, with the member's own shots drawn ahead (sharedoom_fireahead 1, the
default) and without (0, as before), at each delay; and moves and turns for comparison.

    "C:/Program Files/Python313/python.exe" tools/verify/firelag.py [--delays 25,50,75]
        [--jitter 15] [--trials 5] [--max-flash MS] [--verbose]

--delays: one-way ms per page, so a member's press waits twice that and more (member -> server ->
host -> server -> member): 25,50,75 are about 50/100/150 ms round trips. Fails when a desync was
seen, when a shot's sound played twice or not at all, or (with --max-flash) when the member's
median flash with fireahead is over that many ms more than the host's.

Ports and wrangler as tools/verify/online.py (its helpers are used); never a visible window.
"""
import argparse, os, statistics, sys, time
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
import online  # noqa: E402
from online import serve, hook, start_wrangler, stop, open_page, wait, NET, ONL, SERVER, PORT  # noqa: E402
from browser import launch  # noqa: E402
from netlag import MEASURE  # noqa: E402

# netlag.py's delay, with the delay read at each send (window.__lag = [ms, jitter ms])
LAG = """(() => { window.__lag = [0, 0]; const send = WebSocket.prototype.send; const q = []; let last = 0, timer = 0;
  const pump = () => { timer = 0; const now = performance.now();
    while (q.length && q[0].at <= now) { const { ws, data } = q.shift(); try { if (ws.readyState === 1) send.call(ws, data); } catch (e) {} }
    if (q.length) timer = setTimeout(pump, Math.max(0, q[0].at - now)); };
  WebSocket.prototype.send = function (data) {
    if (typeof data === 'string') return send.call(this, data);
    const [d, j] = window.__lag;
    last = Math.max(last, performance.now() + d + Math.random() * j);
    q.push({ ws: this, data, at: last });
    if (!timer) timer = setTimeout(pump, Math.max(0, q[0].at - performance.now()));
  }; })()"""

# Wait for the weapon to stand still (the same drawn state, no flash, the game's ammo the same, for
# 400 ms), press fire for 150 ms, and time the first frame of each of weapon, flash, sound, shot.
FIRE = """(async () => {
  const e = __shell.engine, m = e.mod;
  const view = () => { const p = m._sharedoom_view() >> 2; return Array.from(m.HEAP32.subarray(p, p + 10)); };
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  let base = view(), still = performance.now();
  for (const w0 = performance.now(); performance.now() - still < 400 && performance.now() - w0 < 6000; ) {
    await frame();
    const v = view();
    if (v[6] !== base[6] || v[7] !== -1 || v[9] !== base[9]) { base = v; still = performance.now(); }
  }
  base = view();
  const t0 = performance.now();
  e.key(true, 0x9d);
  const got = { weapon: -1, flash: -1, sound: -1, shot: -1 };
  let up = false;
  while (performance.now() - t0 < 3000) {
    await frame();
    const v = view(), t = performance.now() - t0;
    if (!up && t > 150) { e.key(false, 0x9d); up = true; }
    if (got.weapon < 0 && v[6] !== base[6]) got.weapon = t;
    if (got.flash < 0 && v[7] >= 0) got.flash = t;
    if (got.sound < 0 && v[8] !== base[8]) got.sound = t;
    if (got.shot < 0 && v[9] !== base[9]) got.shot = t;
    if (got.weapon >= 0 && got.flash >= 0 && got.sound >= 0 && got.shot >= 0) break;
  }
  if (!up) e.key(false, 0x9d);
  // let the real tic and the weapon's animation finish; then the sounds started for that one shot
  await new Promise((r) => setTimeout(r, 1200));
  got.sounds = view()[8] - base[8];
  return got;
})"""

WHAT = ('weapon', 'flash', 'sound', 'shot')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--delays', default='25,50,75')
    ap.add_argument('--jitter', type=float, default=15)
    ap.add_argument('--trials', type=int, default=5)
    ap.add_argument('--max-flash', type=float)
    ap.add_argument('--verbose', action='store_true')
    a = ap.parse_args()
    delays = [float(x) for x in a.delays.split(',')]
    os.makedirs(os.path.join(online.ROOT, 'work'), exist_ok=True)
    srv = serve()
    hk = hook()
    proc, log = start_wrangler()
    base = f'http://127.0.0.1:{PORT}/index.html?test&server={SERVER}'
    failures = 0
    try:
        with sync_playwright() as p:
            browser = launch(p)
            host = open_page(browser, base, a.verbose, 'host')
            member = open_page(browser, base, a.verbose, 'member')
            for pg in (host, member):
                pg.evaluate(LAG)
            host.evaluate("""(() => { const ui = __shell.onlineUI;
                ui.draft.game = { ...ui.draft.game, iwad: 'freedoom2', iwadSha1: null, commercial: false, episode: 'freedoom2', map: 1, mode: 'coop', skill: 2, monsters: false, wads: [],
                  rules: { ...(ui.draft.game.rules || {}), fraglimit: 0, timelimit: 0 } };
                ui.draft.botQuota = 0;
                return ui.host({ name: 'Fire lag test', access: 'invite', password: '' }); })()""")
            wait(host, '__shell.online.room && __shell.online.isHost')
            code = host.evaluate('__shell.online.room.code')
            member.evaluate(f'__shell.onlineUI.join("{code}", "")')
            wait(host, '__shell.online.room.members.length === 2')
            member.evaluate('__shell.online.ready(true)')
            wait(host, '__shell.online.room.members.every((m) => m.ready)')
            host.evaluate('__shell.onlineUI.start()')
            two = '(() => { const s = ' + NET + '; return s && s[3] === 2 && s[5] === 0 && s[4] > 35; })()'
            if not (wait(host, two, 60000) and wait(member, two, 60000)):
                print('FAIL the game did not start')
                sys.exit(1)
            time.sleep(2)
            print(f'pistol; jitter up to {a.jitter:.0f} ms per page; medians in ms (first frame drawn after the press)')
            print(f'{"one-way":>8} {"node":7} {"ahead":5} ' + ' '.join(f'{w:>6}' for w in WHAT) + f' {"move":>6} {"turn":>6}')
            for d in delays:
                for pg in (host, member):
                    pg.evaluate(f'window.__lag = [{d}, {a.jitter}]')
                time.sleep(4)   # (the cushions and the playback buffer settle to the new delay)
                for name, pg, modes in (('host', host, (1,)), ('member', member, (0, 1))):
                    for ahead in modes:
                        pg.evaluate(f'__shell.engine.mod._sharedoom_fireahead({ahead})')
                        rows = [pg.evaluate(FIRE) for _ in range(a.trials)]
                        med = {}
                        for w in WHAT:
                            good = [r[w] for r in rows if r[w] >= 0]
                            med[w] = statistics.median(good) if good else -1
                        mv = [pg.evaluate(MEASURE, [k, what]) for k, what in ((0xad, 'move'), (0xae, 'turn'))] if ahead else [-1, -1]
                        print(f'{d:8.0f} {name:7} {ahead:5} ' + ' '.join(f'{med[w]:6.0f}' for w in WHAT)
                              + f' {mv[0]:6.0f} {mv[1]:6.0f}')
                        if a.verbose:
                            print('   ', rows)
                        bad = [r['sounds'] for r in rows if r['sounds'] != 1]
                        if bad or any(r[w] < 0 for r in rows for w in WHAT):
                            failures += 1
                            print(f'FAIL {name} (ahead {ahead}): a shot not seen, or its sound played {bad} times')
                        if name == 'host':
                            hostflash = med['flash']
                        elif ahead and a.max_flash is not None and med['flash'] - hostflash > a.max_flash:
                            failures += 1
                            print(f'FAIL member flash {med["flash"]:.0f} ms, host {hostflash:.0f} ms')
                    pg.evaluate('__shell.engine.mod._sharedoom_fireahead(1)')
                hq = []
                for _ in range(10):
                    hq.append(host.evaluate(ONL)[12])
                    time.sleep(0.1)
                st = member.evaluate(ONL)
                print(f'{"":8} (the host\'s cushion of member ticcmds {min(hq)}-{max(hq)} tics; the member\'s tics in hand {st[8]}, playback target {st[15] / 100})')
            st = [pg.evaluate(NET) for pg in (host, member)]
            print('desyncs (host, member):', st[0][7], st[1][7], ' member: tics in hand', member.evaluate(ONL)[8])
            if st[0][7] or st[1][7]:
                failures += 1
                print('FAIL the game states differed')
            browser.close()
    finally:
        stop(proc)
        log.close()
        srv.shutdown()
        hk.shutdown()
    print('all passed' if not failures else f'{failures} failed')
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
