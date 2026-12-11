"""Online input delay, measured: a host and a member on a local server (wrangler dev), each page's
game packets held back by a made-up network delay, and the time from a key press to the first
frame that shows it.

    "C:/Program Files/Python313/python.exe" tools/verify/netlag.py [--delay 40] [--jitter 15]
        [--trials 6] [--max-move MS] [--max-turn MS] [--verbose]

--delay: ms each page's game packets wait before they go out (one way; a member's key press
travels member -> server -> host -> server -> member, so it waits twice). --jitter: up to that
many ms more, at random, order kept (a WebSocket is TCP). For each of host and member: a press of
the forward key, then the time to the first drawn frame whose view moved; the same for a turn.
With --max-move / --max-turn it fails when the member's median is over that.

Ports and wrangler as tools/verify/online.py (its helpers are used); never a visible window.
"""
import argparse, os, statistics, sys, time
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
import online  # noqa: E402
from online import serve, hook, start_wrangler, stop, open_page, wait, NET, ONL, SERVER, PORT  # noqa: E402
from browser import launch  # noqa: E402

# Hold back this page's binary WebSocket messages (the game's packets) by delay + 0..jitter ms,
# never reordering them.
LAG = """(([d, j]) => { const send = WebSocket.prototype.send; const q = []; let last = 0, timer = 0;
  // one queue, sent strictly in order (a WebSocket is TCP: late, never out of order)
  const pump = () => { timer = 0; const now = performance.now();
    while (q.length && q[0].at <= now) { const { ws, data } = q.shift(); try { if (ws.readyState === 1) send.call(ws, data); } catch (e) {} }
    if (q.length) timer = setTimeout(pump, Math.max(0, q[0].at - now)); };
  WebSocket.prototype.send = function (data) {
    if (typeof data === 'string') return send.call(this, data);
    last = Math.max(last, performance.now() + d + Math.random() * j);
    q.push({ ws: this, data, at: last });
    if (!timer) timer = setTimeout(pump, Math.max(0, q[0].at - performance.now()));
  }; })"""

# Press a key, and time the first drawn frame whose view changed (x/y for a move, the angle for a
# turn); then let go and wait for things to settle.
MEASURE = """(async ([key, what]) => {
  const e = __shell.engine, m = e.mod;
  const view = () => { const p = m._sharedoom_view() >> 2; return Array.from(m.HEAP32.subarray(p, p + 5)); };
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  // (still: the view the same for 400 ms; a player slides a while after letting go)
  let base = view(), still = performance.now();
  for (const w0 = performance.now(); performance.now() - still < 400 && performance.now() - w0 < 5000; ) {
    await frame();
    const v = view();
    if (v[0] !== base[0] || v[1] !== base[1] || v[3] !== base[3]) { base = v; still = performance.now(); }
  }
  base = view();
  const t0 = performance.now();
  e.key(true, key);
  let ms = -1;
  while (performance.now() - t0 < 3000) {
    await frame();
    const v = view();
    if (v[4] === base[4]) continue;
    const moved = what === 'turn' ? v[3] !== base[3] : (v[0] !== base[0] || v[1] !== base[1]);
    if (moved) { ms = performance.now() - t0; break; }
  }
  await new Promise((r) => setTimeout(r, 250));
  e.key(false, key);
  await new Promise((r) => setTimeout(r, 900));
  return ms;
})"""

# Hold forward for a while and record every drawn frame's view: once up to speed, a smooth view
# moves the same way by about the same step each frame. Counts steps against the way of travel
# and jumps over 2.5x the median step (a snap back or forward).
RUN = """(async ([ms, key]) => {
  const e = __shell.engine, m = e.mod;
  const view = () => { const p = m._sharedoom_view() >> 2; return Array.from(m.HEAP32.subarray(p, p + 5)); };
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const pts = [];
  e.key(true, key);
  const t0 = performance.now();
  let last = -1;
  while (performance.now() - t0 < ms) {
    await frame();
    const v = view();
    if (v[4] !== last) { const o = e.onlineStatus(); pts.push([v[0] / 65536, v[1] / 65536, performance.now() - t0, o[11], o[12], o[13], o[4]]); last = v[4]; }
  }
  e.key(false, key);
  await new Promise((r) => setTimeout(r, 1500));
  const run = pts.filter((p) => p[2] > 300);
  if (run.length < 10) return { frames: run.length };
  // a snap: the per-frame velocity changes by more than 2.5 map units in one frame (walls only
  // ever stop the view; speeding up and slowing down take many frames)
  const v = [];
  for (let i = 1; i < run.length; i++) v.push([run[i][0] - run[i - 1][0], run[i][1] - run[i - 1][1]]);
  let snaps = 0, worst = 0;
  for (let i = 1; i < v.length; i++) {
    const d = Math.hypot(v[i][0] - v[i - 1][0], v[i][1] - v[i - 1][1]);
    worst = Math.max(worst, d);
    if (d > 2.5) snaps++;
  }
  const sp = v.map((x) => Math.hypot(x[0], x[1])).sort((a, b) => a - b);
  const trace = snaps && window.__trace ? run.slice(0, 40).map((p) => [Math.round(p[0]), Math.round(p[1]), p[3], p[4], p[5], p[6]]) : undefined;
  return { frames: v.length, speed: +sp[sp.length >> 1].toFixed(2), snaps, worst: +worst.toFixed(2), trace };
})"""

UP, RIGHT = 0xad, 0xae


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--delay', type=float, default=40)
    ap.add_argument('--jitter', type=float, default=15)
    ap.add_argument('--trials', type=int, default=6)
    ap.add_argument('--max-move', type=float)
    ap.add_argument('--max-turn', type=float)
    ap.add_argument('--verbose', action='store_true')
    a = ap.parse_args()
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
            synclog = []
            for pg in (host, member):
                pg.evaluate(LAG + f'([{a.delay}, {a.jitter}])')
                pg.on('console', lambda m: synclog.append(m.text) if 'sync' in m.text else None)
            host.evaluate("""(() => { const ui = __shell.onlineUI;
                ui.draft.game = { ...ui.draft.game, iwad: 'freedoom2', iwadSha1: null, commercial: false, episode: 'freedoom2', map: 1, mode: 'dm', skill: 2, monsters: false, wads: [],
                  rules: { ...(ui.draft.game.rules || {}), fraglimit: 0, timelimit: 0 } };
                ui.draft.botQuota = 0;
                return ui.host({ name: 'Lag test', access: 'invite', password: '' }); })()""")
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
            time.sleep(3)
            print(f'one-way delay {a.delay:.0f} ms + up to {a.jitter:.0f} ms jitter, per page')
            res = {}
            for name, pg in (('host', host), ('member', member)):
                for what, key in (('move', UP), ('turn', RIGHT)):
                    got = [pg.evaluate(MEASURE, [key, what]) for _ in range(a.trials)]
                    good = [g for g in got if g >= 0]
                    med = statistics.median(good) if good else -1
                    res[(name, what)] = med
                    print(f'{name:6} {what}: median {med:6.0f} ms  ({", ".join(f"{g:.0f}" for g in got)})')
            for way, key in (('forward', UP), ('back', 0xaf)):
                for name, pg in (('host', host), ('member', member)):
                    r = pg.evaluate(RUN, [2500, key])
                    res[(name, way)] = r
                    print(f'{name:6} run {way:7}: {r}')
                r, h = res[('member', way)], res[('host', way)]
                if not (r.get('frames', 0) >= 10 and r['worst'] <= max(h.get('worst', 0) * 1.5, 12)):
                    failures += 1
                    print(f"FAIL the member's own view does not move smoothly ({way})")
            hq = []
            for _ in range(20):
                hq.append(host.evaluate(ONL)[12])
                time.sleep(0.1)
            print('host: member ticcmds waiting', hq)
            st = member.evaluate(ONL)
            print('member: tics in hand', st[8], ' playback target', st[15] / 100, ' desyncs', st[6], synclog[:8])
            # frames where a page's own player stood in front of its view (drawn ahead of the game:
            # r_things.c leaves it out; it used to show as a body moving inside you)
            own = [pg.evaluate('(() => { const m = __shell.engine.mod, p = m._sharedoom_view() >> 2; return m.HEAP32[p + 5]; })()') for pg in (host, member)]
            print('own body in front of the view, left out (host, member):', own)
            for what, lim in (('move', a.max_move), ('turn', a.max_turn)):
                if lim is not None and not (0 <= res[('member', what)] <= lim):
                    failures += 1
                    print(f'FAIL member {what} {res[("member", what)]:.0f} ms > {lim:.0f} ms')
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
