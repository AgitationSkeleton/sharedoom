"""Online play as a member feels it, measured: a host and a member in a deathmatch on a local
server (wrangler dev), each page's game packets held back by a made-up network delay and jitter
(as netlag.py), and for each delay:

  behind   how far the member's picture of the game is behind the host's (ms: the host's game
           tic against the member's, read together), the member's tics in hand and the host's
           cushion of the member's ticcmds;
  smooth   the other player as drawn on each page while he runs left and right: per second, the
           frames where his drawn step jumps (changes by over 2.5 map units from the frame
           before: Doom's acceleration never does that) and the frames where he stands still
           in the middle of a run (a stall: the picture waited for a late tic);
  hits     a super shotgun duel (sharedoom_online_test_duel puts the shooter and, 160 units in
           front of it, the target, in the game itself): the target runs left and right, the
           shooter's page aims at the target as drawn on its own screen (an aimbot on the
           mouse, as a player would), fires once, and the game counts the pellets that hit (of
           20). The member shooting at the host, with unlagged hits on and off, and the host
           shooting at the member (nothing to make up for: the host's picture is the game).

    "C:/Program Files/Python313/python.exe" tools/verify/netplay.py [--delays 30,50,75]
        [--jitter 15] [--trials 6] [--min-hits N] [--max-behind MS] [--verbose]

--delays: one-way ms per page (a member's press waits twice that and more: 30,50,75 are about
60/100/150 ms round trips). Fails when the game states differed (a desync), with --min-hits when
the member's median pellets with unlagged hits on are fewer than that, and with --max-behind when
the member's picture is further behind than that (ms, median) at any delay.

Ports and wrangler as tools/verify/online.py (its helpers are used); never a visible window.
"""
import argparse, os, statistics, sys, time
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
import online  # noqa: E402
from online import serve, hook, start_wrangler, stop, open_page, wait, NET, ONL, SERVER, PORT  # noqa: E402
from browser import launch  # noqa: E402

# firelag.py's delay (window.__lag = [ms, jitter ms]), and now and then a stall of the connection
# (window.__spike = [every ms, ms]): one packet held that much longer and everything behind it
# waiting (a WebSocket is TCP: a lost segment holds up all after it).
LAG = """(() => { window.__lag = [0, 0]; window.__spike = [0, 0]; const send = WebSocket.prototype.send; const q = []; let last = 0, timer = 0, spiked = performance.now();
  const pump = () => { timer = 0; const now = performance.now();
    while (q.length && q[0].at <= now) { const { ws, data } = q.shift(); try { if (ws.readyState === 1) send.call(ws, data); } catch (e) {} }
    if (q.length) timer = setTimeout(pump, Math.max(0, q[0].at - now)); };
  WebSocket.prototype.send = function (data) {
    if (typeof data === 'string') return send.call(this, data);
    const [d, j] = window.__lag, [every, ms] = window.__spike, now = performance.now();
    let extra = 0;
    if (every > 0 && now - spiked > every) { spiked = now; extra = ms; }
    last = Math.max(last, now + d + Math.random() * j + extra);
    q.push({ ws: this, data, at: last });
    if (!timer) timer = setTimeout(pump, Math.max(0, q[0].at - performance.now()));
  }; })()"""

STRAFE_L, STRAFE_R, SPEED, FIRE = 0xbb, 0xbc, 0xb6, 0x9d
SPOT = (0, 96)            # FreeDM MAP07: open floor 230 x 300 units from here east (the shooter's spot)
DIST = 160

# Run left and right (run held) for ms, turning each `leg` ms.
DODGE = """(async ([ms, leg]) => {
  const e = __shell.engine;
  e.key(true, 0xb6);
  const t0 = performance.now();
  let k = 0;
  while (performance.now() - t0 < ms) {
    const key = k++ % 2 ? 0xbc : 0xbb;
    e.key(true, key);
    await new Promise((r) => setTimeout(r, k === 1 ? leg / 2 : leg));   // (from the middle)
    e.key(false, key);
  }
  e.key(false, 0xb6);
  return true;
})"""

# Every drawn frame for ms: where player `who` was drawn, and when. His drawn speed (map units a
# tic, from frame to frame by the frames' times, so a late frame is not a jump): jumps are frames
# where it changed by over 5 units a tic (twice what a running player's thrust and friction can
# do in a tic) while he moved; stalls, holds: one or more frames where he stood still between
# frames where he moved (the picture waited for a late tic).
WATCH = """(([who, ms]) => { window.__watch = (async () => {
  const e = __shell.engine, m = e.mod;
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const pts = [];
  const t0 = performance.now();
  let last = -1;
  while (performance.now() - t0 < ms) {
    await frame();
    const p = m._sharedoom_view() >> 2, f = m.HEAP32[p + 4];
    if (f === last) continue;
    last = f;
    const d = m._sharedoom_drawn_mobj(who) >> 2;
    pts.push([m.HEAP32[d] / 65536, m.HEAP32[d + 1] / 65536, performance.now() - t0]);
  }
  const run = pts.filter((p) => p[2] > 300);
  const v = [];
  for (let i = 1; i < run.length; i++) {
    const dt = Math.max(1, run[i][2] - run[i - 1][2]) * 35 / 1000;
    v.push([(run[i][0] - run[i - 1][0]) / dt, (run[i][1] - run[i - 1][1]) / dt]);
  }
  let jumps = 0, stalls = 0, worst = 0;
  const still = (x) => Math.hypot(...x) < 0.01;
  for (let i = 1; i < v.length; i++) {
    // (a hold's start and end are counted once as a stall, not as jumps)
    if (still(v[i]) || still(v[i - 1])) continue;
    const d = Math.hypot(v[i][0] - v[i - 1][0], v[i][1] - v[i - 1][1]);
    worst = Math.max(worst, d);
    if (d > 5) jumps++;
  }
  // stalls: runs of still frames between frames where he moved (over 2 units a tic)
  for (let i = 1; i < v.length; i++) {
    if (!still(v[i]) || Math.hypot(...v[i - 1]) <= 2) continue;
    let k = i;
    while (k < v.length && still(v[k])) k++;
    if (k < v.length && Math.hypot(...v[k]) > 2) stalls++;
  }
  const secs = (run.length ? run[run.length - 1][2] - run[0][2] : 1) / 1000;
  const top = Math.max(0, ...v.map((x) => Math.hypot(...x)));
  return { frames: v.length, fps: +(v.length / secs).toFixed(1), jumps: +(jumps / secs).toFixed(2), stalls: +(stalls / secs).toFixed(2), worst: +worst.toFixed(1), top: +top.toFixed(1) };
})(); return true; })"""

# The shooter's page: aim at player `who` as drawn on this screen, with the mouse, for `track` ms;
# press fire (100 ms); keep aiming a moment; the aim's error (degrees) when the shot left.
AIM = """(async ([who, track]) => {
  const e = __shell.engine, m = e.mod;
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const err = () => {
    const p = m._sharedoom_view() >> 2, d = m._sharedoom_drawn_mobj(who) >> 2;
    const vx = m.HEAP32[p], vy = m.HEAP32[p + 1], va = (m.HEAP32[p + 3] >>> 0) / 4294967296 * 2 * Math.PI;
    let x = Math.atan2(m.HEAP32[d + 1] - vy, m.HEAP32[d] - vx) - va;
    while (x > Math.PI) x -= 2 * Math.PI;
    while (x < -Math.PI) x += 2 * Math.PI;
    return x;
  };
  const t0 = performance.now();
  let fired = 0, flash = null, up = false;
  while (performance.now() - t0 < track + 500) {
    await frame();
    const x = err();
    // a mouse step of 1 turns 2*pi/8192 at the default sensitivity; past 10 it counts double
    let want = x / (2 * Math.PI / 8192) * 0.6;
    want = Math.sign(want) * Math.min(Math.abs(want), 600);
    const dx = Math.abs(want) <= 10 ? want : Math.sign(want) * ((Math.abs(want) - 10) / 2 + 10);
    e.mouseMove(-Math.round(dx), 0);
    const t = performance.now() - t0;
    if (!fired && t > track) { e.key(true, 0x9d); fired = t; }
    if (fired && !up && t - fired > 100) { e.key(false, 0x9d); up = true; }
    const v = m._sharedoom_view() >> 2;
    if (fired && flash === null && m.HEAP32[v + 7] >= 0) flash = x * 180 / Math.PI;
  }
  if (!up) e.key(false, 0x9d);
  return flash;
})"""

UNLAG = '(() => { const m = __shell.engine.mod, p = m._sharedoom_unlag_status() >> 2; return Array.from(m.HEAP32.subarray(p, p + 25)); })()'


def behind(host, member, n=25):
    """ms the member's game is behind the host's (game tics read back to back), median."""
    got, hand, cush = [], [], []
    for _ in range(n):
        h = host.evaluate(NET)[4]
        mb = member.evaluate(NET)[4]
        h2 = host.evaluate(NET)[4]
        got.append(((h + h2) / 2 - mb) * 1000 / 35)
        o = member.evaluate(ONL)
        hand.append(o[8])
        cush.append(host.evaluate(ONL)[12])
        time.sleep(0.1)
    return statistics.median(got), statistics.median(hand), statistics.median(cush)


def duel(host, member, shooter, target, trials):
    """pellets that hit per shot (shooter, target: 0 host, 1 member), and the aim errors."""
    spage = host if shooter == 0 else member
    tpage = host if target == 0 else member
    hits, errs = [], []
    for _ in range(trials):
        host.evaluate(f'__shell.engine.mod._sharedoom_online_test_duel({shooter}, {target}, {SPOT[0]}, {SPOT[1]}, {DIST})')
        time.sleep(1.0)
        before = host.evaluate(UNLAG)[4 + shooter * 4 + target]
        tpage.evaluate(f'(() => {{ window.__dodge = ({DODGE})([2600, 520]); return 1; }})()')
        err = spage.evaluate(AIM, [target, 1500])
        time.sleep(1.6)
        after = host.evaluate(UNLAG)[4 + shooter * 4 + target]
        hits.append(after - before)
        errs.append(round(err, 1) if err is not None else None)
    return hits, errs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--delays', default='30,50,75')
    ap.add_argument('--jitter', type=float, default=15)
    ap.add_argument('--trials', type=int, default=6)
    ap.add_argument('--min-hits', type=float)
    ap.add_argument('--max-behind', type=float)
    ap.add_argument('--no-unlag-off', action='store_true', help='skip the unlagged-off duel')
    ap.add_argument('--no-tick', action='store_true', help='no between-frame tick (as before it)')
    ap.add_argument('--spike', default='0,0', help='EVERY,MS: a connection stall that often (each page)')
    ap.add_argument('--verbose', action='store_true')
    a = ap.parse_args()
    delays = [float(x) for x in a.delays.split(',')]
    os.makedirs(os.path.join(online.ROOT, 'work'), exist_ok=True)
    srv = serve()
    hk = hook()
    proc, log = start_wrangler()
    base = f'http://127.0.0.1:{PORT}/index.html?test&server={SERVER}'
    failures = 0
    rows = []
    try:
        with sync_playwright() as p:
            browser = launch(p)
            host = open_page(browser, base, a.verbose, 'host')
            member = open_page(browser, base, a.verbose, 'member')
            for pg in (host, member):
                pg.evaluate(LAG)
            host.evaluate("""(() => { const ui = __shell.onlineUI;
                ui.draft.game = { ...ui.draft.game, iwad: 'freedm', iwadSha1: null, commercial: false, episode: 'freedm', map: 7, mode: 'dm', skill: 2, monsters: false, wads: [],
                  rules: { ...(ui.draft.game.rules || {}), fraglimit: 0, timelimit: 0, lagcomp: 0 } };
                ui.draft.botQuota = 0;
                return ui.host({ name: 'Net play test', access: 'invite', password: '' }); })()""")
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
            # the room's Lag compensation rule (made Off above) reaches the host's engine and the member
            lc = [host.evaluate('__shell.engine.mod._sharedoom_unlagged(-1)'),
                  member.evaluate('(__shell.online.room.game.rules || {}).lagcomp'),
                  member.evaluate("import('/src/shell/screens-rules.js').then((m) => m.rulesItems(() => ({ mode: 'deathmatch', lagcomp: 0 }), () => {}, { online: true }).some((i) => i.label === 'Lag compensation'))")]
            print('Lag compensation Off in the room: host engine, member room rules, lobby item:', lc)
            if lc != [0, 0, True]:
                failures += 1
                print('FAIL the room rule Lag compensation did not reach the game')
            host.evaluate('__shell.engine.mod._sharedoom_unlagged(1)')
            if a.no_tick:
                for pg in (host, member):
                    pg.evaluate('__shell.engine.mod._sharedoom_online_tick = null')
            time.sleep(2)
            print(f'jitter up to {a.jitter:.0f} ms per page' + (' (no between-frame tick)' if a.no_tick else '')
                  + (f', a {a.spike.split(",")[1]} ms stall every {a.spike.split(",")[0]} ms' if a.spike != '0,0' else ''))
            for d in delays:
                every, ms = (float(x) for x in a.spike.split(','))
                for pg in (host, member):
                    pg.evaluate(f'window.__lag = [{d}, {a.jitter}]; window.__spike = [{every}, {ms}]')
                time.sleep(15 if every else 5)   # (the cushions and the playback buffer settle to the new delay)
                row = {'delay': d}
                row['behind'], row['hand'], row['cushion'] = behind(host, member)
                # smoothness: each page watches the other run left and right
                for watcher, runner, who, key in ((member, host, 0, 'smooth_member'), (host, member, 1, 'smooth_host')):
                    host.evaluate(f'__shell.engine.mod._sharedoom_online_test_duel(0, 1, {SPOT[0]}, {SPOT[1]}, {DIST})')
                    time.sleep(1.0)
                    watcher.evaluate(WATCH, [who, 3800])
                    runner.evaluate(DODGE, [3500, 600])
                    time.sleep(0.4)
                    row[key] = watcher.evaluate('window.__watch')
                host.evaluate('__shell.engine.mod._sharedoom_unlagged(1)')
                row['hits_on'], row['err_on'] = duel(host, member, 1, 0, a.trials)
                row['lag'] = host.evaluate(UNLAG)[21] / 256 * 1000 / 35      # (the last shot's rewind, ms)
                if not a.no_unlag_off:
                    host.evaluate('__shell.engine.mod._sharedoom_unlagged(0)')
                    row['hits_off'], row['err_off'] = duel(host, member, 1, 0, a.trials)
                    host.evaluate('__shell.engine.mod._sharedoom_unlagged(1)')
                row['hits_host'], row['err_host'] = duel(host, member, 0, 1, a.trials)
                rows.append(row)
                print(f"one-way {d:.0f} ms: member behind the host {row['behind']:.0f} ms (tics in hand {row['hand']}, host cushion {row['cushion']}); "
                      f"the last unlagged shot rewound {row['lag']:.0f} ms")
                print(f"   drawn other player: on the member {row['smooth_member']}  on the host {row['smooth_host']}")
                for k in ('hits_on', 'hits_off', 'hits_host'):
                    if k in row:
                        print(f"   pellets hit /20 {k[5:]:5}: median {statistics.median(row[k]):4.1f}  {row[k]}  aim error at the flash (deg) {row['err' + k[4:]]}")
                if a.min_hits is not None and statistics.median(row['hits_on']) < a.min_hits:
                    failures += 1
                    print(f"FAIL member's pellets with unlagged hits: median {statistics.median(row['hits_on'])} < {a.min_hits}")
                if a.max_behind is not None and row['behind'] > a.max_behind:
                    failures += 1
                    print(f"FAIL the member's picture is {row['behind']:.0f} ms behind (> {a.max_behind:.0f})")
            st = [pg.evaluate(NET) for pg in (host, member)]
            print('desyncs (host, member):', st[0][7], st[1][7])
            if st[0][7] or st[1][7]:
                failures += 1
                print('FAIL the game states differed')
            for pg, name in ((host, 'host'), (member, 'member')):
                if pg.errors:
                    failures += 1
                    print(f'FAIL page errors on the {name}:', pg.errors[:3])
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
