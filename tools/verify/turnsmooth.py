"""Smooth turning, measured: the drawn view's angle on every animation frame while turning.

    "C:/Program Files/Python313/python.exe" tools/verify/turnsmooth.py [--only sp,online,saver]
        [--secs 2.5] [--verbose]

Each case records the angle the engine drew (sharedoom_view) at every new frame, then looks at the
per-frame turn d (degrees) and its rate v = d / frame time:
  back   frames that turned against the way of a steady turn (a snap back; should be 0)
  jerk   median |v[i] - v[i-1]| over the median |v|, and its 95th percentile: a view drawn at the
         game's 35 tics a second on a faster display shows steps and still frames (jerk near 1 or
         more); an interpolated one changes rate only gently
  still  frames that did not turn at all during a steady turn

Cases (each a steady turn held for --secs; the first 0.4 s are left out):
  sp      single player (Freedoom 2 MAP01): a mouse turning at a steady speed, then the turn key
  online  a host and a member on a local server (wrangler dev, mock webhook, as online.py): the same
          on each page. It fails when either page's own view snaps back or is much jerkier than
          single player.
  saver   the screensaver following a bot (Doom 1 E1M1, one bot; LIMEWAR MAP01, four): no steady
          turn here, so: the share of still frames while the bot turns and the jerk of the drawn
          angle (sum |d[i] - d[i-1]| / sum |d|; drawn per tic it was 1.56 with 57% still frames, now 0.2-0.35). It fails when the camera steps at the
          tic rate.

Static server SHAREDOOM_TEST_PORT, wrangler ONLINE_SERVER_PORT, webhook ONLINE_HOOK_PORT (online.py).
Headless only; the mouse is the engine's own (sharedoom_mouse_move), never the real one.
"""
import argparse, os, sys, time
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
import online  # noqa: E402
from online import serve, hook, start_wrangler, stop, open_page, wait, NET, SERVER, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

RIGHT = 0xae

# Hold a steady turn (mouse: counts per second fed in small pieces every 4 ms, as a real mouse
# reports; key: the turn key held) and record each newly drawn frame's angle and time.
TURN = """(async ([how, secs, speed]) => {
  const e = __shell.engine, m = e.mod;
  const view = () => { const p = m._sharedoom_view() >> 2; return [m.HEAP32[p + 3] >>> 0, m.HEAP32[p + 4]]; };
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  await new Promise((r) => setTimeout(r, 300));
  const pts = [];
  let timer = 0, carry = 0, last = performance.now();
  if (how === 'mouse') {
    timer = setInterval(() => { const now = performance.now(); carry += (now - last) * speed / 1000; last = now;
      const dx = Math.trunc(carry); if (dx) { carry -= dx; e.mouseMove(dx, 0); } }, 4);
  } else e.key(true, %d);
  const t0 = performance.now();
  let lastf = -1;
  while (performance.now() - t0 < secs * 1000) {
    await frame();
    const v = view();
    if (v[1] !== lastf) { pts.push([performance.now() - t0, v[0]]); lastf = v[1]; }
  }
  if (timer) clearInterval(timer); else e.key(false, %d);
  await new Promise((r) => setTimeout(r, 600));
  return pts;
})""" % (RIGHT, RIGHT)

# The screensaver: record the drawn angle of the followed bot for secs (no input at all).
WATCH = """(async ([secs]) => {
  const e = __shell.engine, m = e.mod;
  const view = () => { const p = m._sharedoom_view() >> 2; return [m.HEAP32[p + 3] >>> 0, m.HEAP32[p + 4]]; };
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const pts = [];
  const t0 = performance.now();
  let lastf = -1;
  while (performance.now() - t0 < secs * 1000) {
    await frame();
    const v = view();
    if (v[1] !== lastf) { pts.push([performance.now() - t0, v[0], e.saverStatus()[2]]); lastf = v[1]; }
  }
  return pts;
})"""


def deltas(pts):
    out = []
    for i in range(1, len(pts)):
        d = (pts[i][1] - pts[i - 1][1] + 2 ** 31) % 2 ** 32 - 2 ** 31
        out.append((d * 360.0 / 2 ** 32, max(pts[i][0] - pts[i - 1][0], 1.0)))
    return out


def median(xs):
    xs = sorted(xs)
    return xs[len(xs) // 2] if xs else 0.0


def pct(xs, q):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(len(xs) * q))] if xs else 0.0


def steady(pts):
    """Stats of a steady turn: back steps, rate jerk (median, p95), still frames."""
    pts = [p for p in pts if p[0] > 400]
    ds = deltas(pts)
    if len(ds) < 20:
        return {'frames': len(ds)}
    way = 1 if sum(d for d, _ in ds) >= 0 else -1
    v = [d / dt * 1000 for d, dt in ds]
    sp = median([abs(x) for x in v]) or 1e-9
    j = [abs(v[i] - v[i - 1]) / sp for i in range(1, len(v))]
    return {'frames': len(ds), 'deg_s': round(sp, 1), 'back': sum(1 for d, _ in ds if d * way < -1e-3),
            'jerk': round(median(j), 3), 'jerk95': round(pct(j, 0.95), 3),
            'still': sum(1 for d, _ in ds if abs(d) < 1e-6),
            'fps': round(1000 * len(ds) / (pts[-1][0] - pts[0][0]), 1)}


def watched(pts):
    """Stats of the saver camera: still frames while turning, normalised jerk, direction flips."""
    runs, cur = [], []
    for p in pts:                       # (a new bot followed: a new run)
        if cur and p[2] != cur[-1][2]:
            runs.append(cur)
            cur = []
        cur.append(p)
    runs.append(cur)
    still = turning = flips = 0
    sd = sj = 0.0
    for r in runs:
        ds = [d for d, _ in deltas(r)]
        for i in range(1, len(ds) - 1):
            # a still frame between two turning ones: the camera waited for the next tic
            if abs(ds[i]) < 1e-6 and abs(ds[i - 1]) > 0.05 and abs(ds[i + 1]) > 0.05:
                still += 1
            if abs(ds[i]) > 0.05:
                turning += 1
            if ds[i] * ds[i - 1] < 0 and min(abs(ds[i]), abs(ds[i - 1])) > 0.3:
                flips += 1
        for i in range(1, len(ds)):
            sd += abs(ds[i])
            sj += abs(ds[i] - ds[i - 1])
    return {'frames': len(pts), 'turning': turning, 'still_mid_turn': still,
            'still_share': round(still / max(turning, 1), 3), 'jerk': round(sj / max(sd, 1e-9), 3), 'flips': flips}


def show(name, r):
    print(f'{name:22} ' + '  '.join(f'{k} {v}' for k, v in r.items()), flush=True)


def run_sp(browser, a):
    page = new_page(browser, viewport={'width': 800, 'height': 500})
    page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
    page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=30000)
    page.evaluate("""(async () => { const c = await import('/src/shell/catalog.js');
        const w = c.IWADS.find(x => x.id === 'freedoom2'); __shell.menu.reset(__shell.menu.stack[0]);
        await __shell.startGame(w, w.episodes[0], 2); })()""")
    wait(page, '__shell.engine && __shell.engine.running && __shell.engine.gameStatus()[0] === 0 && __shell.engine.gameStatus()[5] > 35', 60000)
    time.sleep(1.5)
    res = {}
    for how in ('mouse', 'key'):
        res[how] = steady(page.evaluate(TURN, [how, a.secs, a.speed]))
        show(f'sp {how}', res[how])
    page.close()
    return res


def run_online(browser, a, sp):
    failures = 0
    base = f'http://127.0.0.1:{PORT}/index.html?test&server={SERVER}'
    host = open_page(browser, base, a.verbose, 'host')
    member = open_page(browser, base, a.verbose, 'member')
    host.evaluate("""(() => { const ui = __shell.onlineUI;
        ui.draft.game = { ...ui.draft.game, iwad: 'freedoom2', iwadSha1: null, commercial: false, episode: 'freedoom2', map: 1, mode: 'dm', skill: 2, monsters: false, wads: [],
          rules: { ...(ui.draft.game.rules || {}), fraglimit: 0, timelimit: 0 } };
        ui.draft.botQuota = 0;
        return ui.host({ name: 'Turn test', access: 'invite', password: '' }); })()""")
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
    for name, pg in (('host', host), ('member', member)):
        for how in ('mouse', 'key'):
            r = steady(pg.evaluate(TURN, [how, a.secs, a.speed]))
            show(f'online {name} {how}', r)
            base_j = sp.get(how, {}).get('jerk', 0.3) if sp else 0.3
            if r.get('frames', 0) < 20:
                failures += 1
                print(f'FAIL {name} {how}: too few frames')
            elif r['back'] > 0:
                failures += 1
                print(f'FAIL {name} {how}: the view snapped back {r["back"]} times')
            elif r['jerk'] > max(2 * base_j, 0.35):
                failures += 1
                print(f'FAIL {name} {how}: jerky (single player {base_j})')
    host.close()
    member.close()
    return failures


def run_saver(browser, a):
    from screensaver import HELPERS
    failures = 0
    page = new_page(browser, viewport={'width': 800, 'height': 500})
    page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
    page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=30000)
    time.sleep(2)
    page.evaluate(HELPERS)
    page.evaluate("__t.pick('Screensaver')")
    page.evaluate('__t.waitFor(() => __shell.saver && (__shell.saver.hold = true) && __t.ready(), 60000)')
    for src, lump, mode in (('doom1', 'E1M1', 'sp'), ('limewar', 'MAP01', 'dm')):
        page.evaluate(f"__t.roll('{src}', '{lump}', '{mode}')")
        time.sleep(1)
        r = watched(page.evaluate(WATCH, [a.secs * 4]))
        show(f'saver {src} {mode}', r)
        if r['turning'] < 20 or r['still_share'] > 0.05 or r['jerk'] > 0.5:
            failures += 1
            print(f'FAIL saver {src}: the camera steps at the tic rate')
    page.close()
    return failures


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--only', default='sp,online,saver')
    ap.add_argument('--secs', type=float, default=2.5)
    ap.add_argument('--speed', type=float, default=2000, help='mouse counts per second')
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
            if 'saver' in only:
                failures += run_saver(browser, a)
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
