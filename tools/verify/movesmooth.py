"""Smooth movement online, measured: where a walking player is drawn on every animation frame.

    "C:/Program Files/Python313/python.exe" tools/verify/movesmooth.py [--lags 0/0,50/15,100/30]
        [--secs 3] [--verbose]

A player walks a steady circle (forward and turn held: the same speed all the way round, and no
wall or other player in the way on Freedoom 2 MAP01, the member having walked ahead of its co-op
start first). For every newly drawn frame the test records
the drawn position, and from it the speed v (map units per second):
  back   frames that went backwards along the way of the walk (a prediction put right, a snap)
  jerk   median |v[i] - v[i-1]| over the median v, and its 95th percentile: drawn at the game's 35
         tics a second on a faster display it shows steps and still frames; interpolated, it
         changes speed only gently
  still  frames that did not move

Cases:
  sp      single player
  own     online, each page walking: its own view (a member draws its own moves ahead of the host,
          sd_online.c SD_PredictBegin)
  seen    online, each page watching the other walk: that player's sprite as drawn
          (sharedoom_player_drawn), for the host watching the member and the member the host
each online case at every --lags entry (one-way delay / jitter in ms on each page's game packets,
as netlag.py). It fails when a view snaps back or is much jerkier than single player.

Static server SHAREDOOM_TEST_PORT, wrangler ONLINE_SERVER_PORT, webhook ONLINE_HOOK_PORT (online.py).
Headless only; keys are the engine's own (sharedoom key events), never the real keyboard.
"""
import argparse, math, os, sys, time
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
import online  # noqa: E402
from online import serve, hook, start_wrangler, stop, open_page, wait, NET, SERVER, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

UP, LEFT, RIGHT = 0xad, 0xac, 0xae

# This page's binary WebSocket messages (the game's packets) held back by window.__lag = [delay,
# jitter] ms, never reordered (a WebSocket is TCP).
LAG = """(() => { if (window.__lagOn) return; window.__lagOn = true; window.__lag = [0, 0];
  const send = WebSocket.prototype.send; const q = []; let last = 0, timer = 0;
  const pump = () => { timer = 0; const now = performance.now();
    while (q.length && q[0].at <= now) { const { ws, data } = q.shift(); try { if (ws.readyState === 1) send.call(ws, data); } catch (e) {} }
    if (q.length) timer = setTimeout(pump, Math.max(0, q[0].at - now)); };
  WebSocket.prototype.send = function (data) {
    const [d, j] = window.__lag;
    if (typeof data === 'string' || (!d && !j && !q.length)) return send.call(this, data);
    last = Math.max(last, performance.now() + d + Math.random() * j);
    q.push({ ws: this, data, at: last });
    if (!timer) timer = setTimeout(pump, Math.max(0, q[0].at - performance.now()));
  }; })()"""

# Record the drawn position of player `who` (-1: this page's own view) on every new frame for
# secs; with walk (a turn key), hold forward and that turn meanwhile. Returns [[ms, x, y], ...] (x, y in map units).
REC = """(async ([who, secs, walk]) => {
  const e = __shell.engine, m = e.mod;
  const at = () => {
    if (who < 0) { const p = m._sharedoom_view() >> 2; return [m.HEAP32[p] / 65536, m.HEAP32[p + 1] / 65536, m.HEAP32[p + 4]]; }
    const p = m._sharedoom_player_drawn(who) >> 2; return [m.HEAP32[p] / 65536, m.HEAP32[p + 1] / 65536, m.HEAP32[p + 2]];
  };
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  if (walk) { e.key(true, %d); e.key(true, walk); }
  const pts = [];
  const t0 = performance.now();
  let lastf = -1;
  while (performance.now() - t0 < secs * 1000) {
    await frame();
    const v = at();
    if (v[2] !== lastf) { pts.push([performance.now() - t0, v[0], v[1]]); lastf = v[2]; }
  }
  if (walk) { e.key(false, %d); e.key(false, walk); }
  await new Promise((r) => setTimeout(r, 800));
  return pts;
})""" % (UP, UP)

# The other player's number, seen from this page: in the game, and not where this page's view is.
OTHER = """(() => { const m = __shell.engine.mod; const p = m._sharedoom_view() >> 2;
  const vx = m.HEAP32[p], vy = m.HEAP32[p + 1];
  for (let i = 0; i < 4; i++) { const q = m._sharedoom_player_drawn(i) >> 2;
    if (m.HEAP32[q + 3] && Math.hypot(m.HEAP32[q] - vx, m.HEAP32[q + 1] - vy) > 65536 * 4) return i; }
  return -1; })()"""


def median(xs):
    xs = sorted(xs)
    return xs[len(xs) // 2] if xs else 0.0


def pct(xs, q):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(len(xs) * q))] if xs else 0.0


def stats(pts):
    """Back steps, speed jerk (median, p95) and still frames of a steady walk (its first 0.5 s and
    last 0.3 s left out: starting off and the end of the recording)."""
    end = pts[-1][0] if pts else 0
    pts = [p for p in pts if 500 < p[0] < end - 300]
    if len(pts) < 25:
        return {'frames': len(pts)}
    steps = [(b[1] - a[1], b[2] - a[2], max(b[0] - a[0], 1.0)) for a, b in zip(pts, pts[1:])]
    v = [math.hypot(dx, dy) / dt * 1000 for dx, dy, dt in steps]
    sp = median(v) or 1e-9
    j = [abs(v[i] - v[i - 1]) / sp for i in range(1, len(v))]
    # the way of the walk at each frame: from two frames before to two after (a circle bends
    # slowly); a step against it is a snap back
    back = 0
    for i in range(2, len(pts) - 3):
        wx, wy = pts[i + 3][1] - pts[i - 2][1], pts[i + 3][2] - pts[i - 2][2]
        dx, dy = pts[i + 1][1] - pts[i][1], pts[i + 1][2] - pts[i][2]
        if dx * wx + dy * wy < -0.25 * math.hypot(wx, wy):
            back += 1
            if os.environ.get('MOVE_DEBUG'):
                print('DBG back at', round(pts[i][0]), [(round(q[0]), round(q[1], 2), round(q[2], 2)) for q in pts[i - 3:i + 5]])
    return {'frames': len(steps), 'speed': round(sp, 1), 'back': back, 'jerk': round(median(j), 3),
            'jerk95': round(pct(j, 0.95), 3), 'still': sum(1 for x in v if x < 1e-6),
            'fps': round(1000 * len(steps) / (pts[-1][0] - pts[0][0]), 1)}


def show(name, r):
    print(f'{name:26} ' + '  '.join(f'{k} {v}' for k, v in r.items()), flush=True)


def run_sp(browser, a):
    page = new_page(browser, viewport={'width': 800, 'height': 500})
    page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
    page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=90000)
    page.evaluate("""(async () => { const c = await import('/src/shell/catalog.js');
        const w = c.IWADS.find(x => x.id === 'freedoom2'); __shell.menu.reset(__shell.menu.stack[0]);
        await __shell.startGame(w, w.episodes[0], 2); })()""")
    wait(page, '__shell.engine && __shell.engine.running && __shell.engine.gameStatus()[0] === 0 && __shell.engine.gameStatus()[5] > 35', 60000)
    time.sleep(1.5)
    r = stats(page.evaluate(REC, [-1, a.secs, LEFT]))
    show('sp', r)
    page.close()
    return r


def judge(name, r, base_j):
    if r.get('frames', 0) < 25:
        print(f'FAIL {name}: too few frames')
        return 1
    if r['back'] > 0:
        print(f'FAIL {name}: drawn backwards {r["back"]} times')
        return 1
    if r['jerk'] > max(2 * base_j, 0.35):
        print(f'FAIL {name}: jerky (single player {base_j})')
        return 1
    return 0


def run_online(browser, a, sp):
    failures = 0
    base_j = sp.get('jerk', 0.3) if sp else 0.3
    url = f'http://127.0.0.1:{PORT}/index.html?test&server={SERVER}'
    host = open_page(browser, url, a.verbose, 'host')
    member = open_page(browser, url, a.verbose, 'member')
    for pg in (host, member):
        pg.evaluate(LAG)
    host.evaluate("""(() => { const ui = __shell.onlineUI;
        ui.draft.game = { ...ui.draft.game, iwad: 'freedoom2', iwadSha1: null, commercial: false, episode: 'freedoom2', map: 1, mode: 'coop', skill: 2, monsters: false, wads: [],
          rules: { ...(ui.draft.game.rules || {}), fraglimit: 0, timelimit: 0 } };
        ui.draft.botQuota = 0;
        return ui.host({ name: 'Move test', access: 'invite', password: '' }); })()""")
    wait(host, '__shell.online.room && __shell.online.isHost')
    code = host.evaluate('__shell.online.room.code')
    member.evaluate(f'__shell.onlineUI.join("{code}", "")')
    wait(host, '__shell.online.room.members.length === 2')
    member.evaluate('__shell.online.ready(true)')
    wait(host, '__shell.online.room.members.every((m) => m.ready)')
    host.evaluate('__shell.onlineUI.start()')
    two = '(() => { const s = ' + NET + '; return s && s[3] === 2 && s[5] === 0 && s[4] > 35; })()'
    if not (wait(host, two, 60000) and wait(member, two, 60000)):
        print('FAIL the online game did not start')
        return 1
    time.sleep(2)
    # the co-op starts are side by side, a wall just south of the member's: the member walks ahead
    # into the open first, and both circle left (north), clear of each other and the walls
    member.evaluate(f'(async () => {{ __shell.engine.key(true, {UP}); await new Promise((r) => setTimeout(r, 600)); __shell.engine.key(false, {UP}); await new Promise((r) => setTimeout(r, 800)); }})()')
    for lag in a.lags.split(','):
        d, j = (int(x) for x in lag.split('/'))
        for pg in (host, member):
            pg.evaluate(f'window.__lag = [{d}, {j}]')
        time.sleep(1.5)
        for name, walker, watcher, turn in (('host', host, member, LEFT), ('member', member, host, LEFT)):
            other = watcher.evaluate(OTHER)
            # (not awaited here: the watcher records while the walker walks)
            watcher.evaluate(f'(() => {{ window.__seen = ({REC})([{other}, {a.secs + 0.3}, 0]); return 0; }})()')
            ownp = walker.evaluate(REC, [-1, a.secs, turn])
            seenp = watcher.evaluate('window.__seen')
            if os.environ.get('MOVE_DEBUG'):
                print('DBG other', other, [watcher.evaluate(f'(() => {{ const m = __shell.engine.mod; const q = m._sharedoom_player_drawn({i}) >> 2; return Array.from(m.HEAP32.subarray(q, q + 4)); }})()') for i in range(4)])
                print('DBG own', [(round(p[0]), round(p[1]), round(p[2])) for p in ownp[::12]])
                print('DBG seen', [(round(p[0]), round(p[1]), round(p[2])) for p in seenp[::12]])
            own = stats(ownp)
            seen = stats(seenp) if other >= 0 else {'frames': 0}
            show(f'{lag} {name} own', own)
            show(f'{lag} {name} seen by the other', seen)
            failures += judge(f'{lag} {name} own', own, base_j)
            failures += judge(f'{lag} {name} seen', seen, base_j)
    st = [pg.evaluate(NET) for pg in (host, member)]
    print(f'desyncs (host, member): {st[0][7] if st[0] else "?"} {st[1][7] if st[1] else "?"}; '
          f'the member\'s corrections faded out: {member.evaluate("Array.from(__shell.engine.onlineStatus())[14]")}')
    host.close()
    member.close()
    return failures


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--only', default='sp,online')
    ap.add_argument('--lags', default='0/0,50/15,100/30')
    ap.add_argument('--secs', type=float, default=3.0)
    ap.add_argument('--verbose', action='store_true')
    a = ap.parse_args()
    only = a.only.split(',')
    os.makedirs(os.path.join(online.ROOT, 'work'), exist_ok=True)
    srv = serve()
    hk = proc = log = None
    failures = 0
    try:
        with sync_playwright() as p:
            browser = launch(p)
            sp = run_sp(browser, a) if 'sp' in only else {}
            if 'online' in only:
                hk = hook()
                proc, log = start_wrangler()
                failures += run_online(browser, a, sp)
            browser.close()
    finally:
        if proc:
            stop(proc)
            log.close()
        if hk:
            hk.shutdown()
        srv.shutdown()
    print('all passed' if not failures else f'{failures} failed')
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
