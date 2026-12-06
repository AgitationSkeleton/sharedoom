"""Scoreboard test (headless; nothing touches real input; pads are fakepads.js).

    "C:/Program Files/Python313/python.exe" tools/verify/scoreboard.py [--shots DIR] [--no-online]

1. FreeDM skirmish with 3 bots: F1 opens the board over the running game (4 rows in the
   players' colours with status bar faces, BOT tags, the frag limit and time left); frags change
   while it is open and the rows stay sorted with the leader marked; F1 again closes it; F1 never
   reaches the engine; a pad button bound to it toggles it too.
2. Rebinding "Scoreboard" to K: F1 no longer opens it, K does.
3. Single player: one row with kills / items / secrets.
   Every line fits its box (no text outside it or over other text) at 1806x1295, 1280x720 and
   a phone upright and sideways, also with a long heading (a room code).
4. Splitscreen co-op (2 players): F1 opens the keyboard player's board inside that view only,
   co-op columns, P1 and P2 marked; player 2's pad button opens theirs. 4 players on FreeDM
   (frag and time limits): boards inside their own views, never over another, fitting at
   every size.
5. Online (unless --no-online): two pages and a bot through a local wrangler dev (8861, mock hook
   8862): the joiner's board has 3 rows, the room code and a ping column.

Static server on SHAREDOOM_TEST_PORT (default 8798).
"""
import argparse, functools, http.server, json, os, sys, threading, time

os.environ.setdefault('SHAREDOOM_TEST_PORT', '8798')
os.environ.setdefault('ONLINE_SERVER_PORT', '8861')
os.environ.setdefault('ONLINE_HOOK_PORT', '8862')
from playwright.sync_api import sync_playwright  # noqa: E402

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

FAKEPADS = os.path.join(os.path.dirname(__file__), 'fakepads.js')

HELPERS = r"""
window.__t = {
  w: (ms) => new Promise(r => setTimeout(r, ms)),
  key: (code, down = true) => window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, key: code, bubbles: true })),
  tap: async (code) => { __t.key(code, true); await __t.w(60); __t.key(code, false); await __t.w(400); },
  pad: async (i, state, ms) => { __padSet(i, state); await __t.w(ms); __padSet(i, {}); await __t.w(400); },
  open: () => document.body.classList.contains('scoreboard-open') && !!document.querySelector('#scoreboard .board'),
  rows: () => [...document.querySelectorAll('#scoreboard .brow.player')].map(r => ({
    slot: +r.dataset.slot, frags: +r.dataset.frags, lead: r.classList.contains('lead'), you: r.classList.contains('you'),
    face: !!r.querySelector('.bc.face canvas'), pc: r.style.getPropertyValue('--pc') })),
  data: () => __shell.scoreboard.data,
  heads: () => document.querySelectorAll('#scoreboard .brow.hdr:not(.tot) .bc.num').length,
  level: () => __shell.engine.gameStatus()[5],
  waitFor: async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await __t.w(250); } return false; },
  boards: () => [...document.querySelectorAll('#scoreboard .sbview')].map(v => ({ view: +v.dataset.view, scale: +v.dataset.scale })),
  // everything that does not fit: text outside its box, its cell or the window, text over text
  layout: () => {
    const bad = [];
    const R = (e) => e.getBoundingClientRect();
    const inside = (a, b, k = 0.5) => a.left >= b.left - k && a.right <= b.right + k && a.top >= b.top - k && a.bottom <= b.bottom + k;
    const over = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
    const win = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    for (const v of document.querySelectorAll('#scoreboard .sbview')) {
      const box = v.querySelector('.board');
      if (!box) { bad.push('no box'); continue; }
      const br = R(box), vr = R(v);
      if (!inside(br, vr) || !inside(br, win)) bad.push(`box ${v.dataset.view} outside its space`);
      const inner = { left: br.left + parseFloat(getComputedStyle(box).borderLeftWidth), right: br.right - parseFloat(getComputedStyle(box).borderRightWidth), top: br.top, bottom: br.bottom };
      const cans = [...box.querySelectorAll('canvas')];
      for (const c of cans) {
        const cr = R(c);
        if (!inside(cr, inner)) bad.push('text outside the box: ' + (c.closest('.bc,.bline')?.className || '?'));
        const cell = c.closest('.bc');
        if (cell && !inside(cr, R(cell))) bad.push('text outside its cell: ' + cell.className);
      }
      for (let i = 0; i < cans.length; i++) for (let k = i + 1; k < cans.length; k++) {
        if (cans[i].closest('.face') || cans[k].closest('.face')) continue;
        if (over(R(cans[i]), R(cans[k]))) bad.push('text over text: ' + (cans[i].closest('.bc,.bline')?.className) + ' / ' + (cans[k].closest('.bc,.bline')?.className));
      }
    }
    return bad;
  },
  // the views' rectangles (CSS pixels) from the engine
  viewRects: () => {
    const e = __shell.engine, c = e.canvas.getBoundingClientRect(), n = e.playerStatus(0)[10];
    // (the frame's place in the canvas: SDL's letterbox, sharedoom_frame_rect)
    const fp = e.mod._sharedoom_frame_rect() >> 2, f = e.mod.HEAP32.subarray(fp, fp + 6);
    const sx = c.width / f[4], sy = c.height / f[5];
    return [...Array(n).keys()].map((v) => {
      const p = e.mod._sharedoom_view_geometry(v) >> 2, g = e.mod.HEAP32.subarray(p, p + 16);
      const kx = f[2] * sx / g[13], ky = f[3] * sy / g[14], ox = c.left + f[0] * sx, oy = c.top + f[1] * sy;
      return { left: ox + g[0] * kx, top: oy + g[1] * ky, right: ox + (g[0] + g[2]) * kx, bottom: oy + (g[1] + g[3]) * ky };
    });
  },
  boxRects: () => [...document.querySelectorAll('#scoreboard .sbview')].map(v => { const r = v.querySelector('.board').getBoundingClientRect(); return { view: +v.dataset.view, left: r.left, top: r.top, right: r.right, bottom: r.bottom }; }),
};
"""

SKIRMISH = r"""
async () => {
  const t = __t, r = {};
  const c = await import('/src/shell/catalog.js');
  const R = await import('/src/shell/rules.js');
  const fdm = c.iwadById('freedm');
  const rules = R.makeRules({ mode: 'deathmatch', fraglimit: 50, timelimit: 10, bots: 3, botskill: 3, maploop: 1, mapset: [1] });
  __shell.menu.reset(__shell.menu.stack[0]);
  await __shell.startGame(fdm, fdm.episodes[0], 2, { rules });
  await t.waitFor(() => __shell.engine?.running && __shell.engine.gameStatus()[0] === 0, 20000);
  await t.w(1500);
  r.closedFirst = t.open();
  await t.tap('F1');
  r.opened = t.open();
  r.state = __shell.state;
  r.rows = t.rows();
  r.data = t.data();
  r.heads = t.heads();
  const l0 = t.level();
  // the game runs on underneath; wait for frags
  const f0 = JSON.stringify(r.rows.map(x => x.frags));
  r.fragsChanged = await t.waitFor(() => JSON.stringify(t.rows().map(x => x.frags)) !== f0, 90000);
  await t.w(600);
  r.rows2 = t.rows();
  r.data2 = t.data();
  r.levelRan = t.level() - l0;
  r.stillOpen = t.open();
  r.shot = __shell.engine.canvas ? true : false;
  return r;
}
"""

CLOSE_AND_PAD = r"""
async () => {
  const t = __t, r = {};
  await t.tap('F1');
  r.closed = !t.open();
  r.menuOpen = __shell.engine.status ? __shell.state : '';
  __padConnect(0);
  await t.w(300);
  // (the PsyDoomX pad layout has no free button for it: bind one, as a player would)
  { const S = await import('/src/shell/settings.js'); S.update({ padBindings: { ...S.settings.padBindings, scoreboard: ['Pad16', '', ''] } }); }
  await t.pad(0, { buttons: { 16: true } }, 120);
  r.padOpened = t.open();
  await t.pad(0, { buttons: { 16: true } }, 120);
  r.padClosed = !t.open();
  // rebinding: K instead of F1
  const S = await import('/src/shell/settings.js');
  S.update({ bindings: { ...S.settings.bindings, scoreboard: ['KeyK', '', ''] } });
  await t.w(100);
  await t.tap('F1');
  r.f1Unbound = !t.open();
  await t.tap('KeyK');
  r.kOpens = t.open();
  await t.tap('KeyK');
  r.kCloses = !t.open();
  S.resetBindings();
  await t.w(100);
  r.defaultBack = S.settings.bindings.scoreboard[0];
  return r;
}
"""

SINGLE = r"""
async () => {
  const t = __t, r = {};
  const c = await import('/src/shell/catalog.js');
  const fd2 = c.iwadById('freedoom2');
  __shell.menu.reset(__shell.menu.stack[0]);
  await __shell.startGame(fd2, fd2.episodes[0], 2);
  await t.waitFor(() => __shell.engine?.running && __shell.engine.gameStatus()[0] === 0, 20000);
  await t.w(1200);
  await t.tap('F1');
  r.opened = t.open();
  r.rows = t.rows();
  r.data = t.data();
  r.heads = t.heads();
  await t.tap('F1');
  return r;
}
"""

# Window sizes for the layout checks: the user's desktop, 720p, a phone upright and sideways
SIZES = [(1806, 1295), (1280, 720), (390, 844), (844, 390)]

# A long heading as online (a room code) on the skirmish board
LONG_HEAD = r"""
() => {
  const sb = __shell.scoreboard;
  if (!sb.__describe) { sb.__describe = sb.describe; sb.describe = (d) => { const x = sb.__describe(d); x.info = [...x.info, 'Room MW4QHC']; return x; }; }
  sb.lastKey = '';
}
"""

SPLIT = r"""
async () => {
  const t = __t, r = {};
  const L = await import('/src/shell/screens-local.js');
  const S = await import('/src/shell/settings.js');
  S.update({ padBindings: { ...S.settings.padBindings, scoreboard: ['Pad16', '', ''] } });
  __padConnect(0);
  __shell.menu.reset(__shell.menu.stack[0]);
  await __shell.startLocal(L.localStart({ ...S.settings.local, players: 2, devices: ['kbd', 'pad0'], game: 'doom1:0', map: 1, mode: 'coop', skill: 2, monsters: true, side: false, bots: 0 }));
  await t.w(2500);
  await t.tap('F1');
  r.opened = t.open();
  r.boards1 = t.boards();
  r.rows = t.rows();
  r.data = t.data();
  r.heads = t.heads();
  r.views = __shell.engine.playerStatus(0)[10];
  await t.pad(0, { buttons: { 16: true } }, 120);
  r.boards2 = t.boards();
  r.inside = t.boxRects().map((b) => { const v = t.viewRects()[b.view]; return b.left >= v.left - 1 && b.right <= v.right + 1 && b.top >= v.top - 1 && b.bottom <= v.bottom + 1; });
  r.layout = t.layout();
  await t.tap('F1');
  r.boards3 = t.boards();
  await t.pad(0, { buttons: { 16: true } }, 120);
  r.closed = !t.open();
  return r;
}
"""

# 4 players on FreeDM (the user's game): keyboard player 1's F1 and player 3's pad button each
# open a board inside their own view, clear of the other views
SPLIT4 = r"""
async () => {
  const t = __t, r = {};
  const L = await import('/src/shell/screens-local.js');
  const S = await import('/src/shell/settings.js');
  for (const i of [0, 1, 2]) __padConnect(i);
  __shell.menu.reset(__shell.menu.stack[0]);
  await __shell.startLocal(L.localStart({ ...S.settings.local, players: 4, devices: ['kbd', 'pad0', 'pad1', 'pad2'], game: 'freedm:0', map: 1, mode: 'dm', skill: 2, monsters: false, bots: 0, fraglimit: 15, timelimit: 10 }));
  await t.w(2500);
  await t.tap('F1');
  await t.pad(1, { buttons: { 16: true } }, 120);
  r.boards = t.boards();
  const views = t.viewRects(), boxes = t.boxRects();
  r.inside = boxes.map((b) => { const v = views[b.view]; return b.left >= v.left - 1 && b.right <= v.right + 1 && b.top >= v.top - 1 && b.bottom <= v.bottom + 1; });
  const over = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
  r.clear = boxes.every((b) => views.every((v, i) => i === b.view || !over(b, v)));
  r.layout = t.layout();
  r.data = t.data();
  return r;
}
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--shots')
    ap.add_argument('--no-online', action='store_true')
    a = ap.parse_args()
    failures = []

    def check(name, cond, detail=''):
        print(('PASS ' if cond else 'FAIL ') + name + (f'  ({detail})' if detail != '' else ''), flush=True)
        if not cond:
            failures.append(name)

    def shot(page, name):
        if a.shots:
            os.makedirs(a.shots, exist_ok=True)
            page.screenshot(path=os.path.join(a.shots, name))

    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as p:
            b = launch(p)
            page = new_page(b, viewport={'width': 1100, 'height': 700})
            page.add_init_script(path=FAKEPADS)
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
            page.wait_for_function('window.__shell !== undefined && document.body.classList.contains("ready")', timeout=30000)
            time.sleep(1.5)
            page.evaluate(HELPERS)

            # ---- 1. FreeDM skirmish ------------------------------------------------------------
            r = page.evaluate(SKIRMISH)
            rows, d = r['rows'], r['data'] or {}
            check('F1 opens the board in a FreeDM skirmish', not r['closedFirst'] and r['opened'] and r['state'] == 'game', r['state'])
            check('4 rows, one per player', len(rows) == 4, len(rows))
            check('each with its status bar face and colour', all(x['face'] and x['pc'] for x in rows), [x['pc'] for x in rows])
            check('deathmatch columns: frags, deaths', d.get('dm') and r['heads'] == 2 and d.get('mode') == 'Deathmatch', (d.get('mode'), r['heads']))
            check('3 bots tagged, the player marked', sum(1 for x in d.get('rows', []) if x['bot']) == 3 and sum(1 for x in rows if x['you']) == 1)
            info = ' | '.join(d.get('info', [])).upper()
            check('header: map, frag limit, time left', 'FRAGS 50' in info and ' LEFT' in info and d.get('map'), (d.get('map'), info))
            check('frags change while it is open', r['fragsChanged'], [x['frags'] for x in r['rows2']])
            fr = [x['frags'] for x in r['rows2']]
            check('rows sorted by frags', fr == sorted(fr, reverse=True), fr)
            lead = [x for x in r['rows2'] if x['lead']]
            top_unique = len(fr) > 1 and fr[0] > fr[1]
            check('the leader is marked', (len(lead) == 1 and lead[0] == r['rows2'][0]) if top_unique else len(lead) == 0, (fr, [x['slot'] for x in lead]))
            check('the game runs on underneath (not paused)', r['levelRan'] > 35 and r['stillOpen'], r['levelRan'])
            shot(page, 'scoreboard-dm.png')
            check('one board in single player', len(page.evaluate('__t.boards()')) == 1)
            # every line fits at every size, also with a long heading (a room code)
            page.evaluate(LONG_HEAD)
            for w, h in SIZES:
                page.set_viewport_size({'width': w, 'height': h})
                time.sleep(1.2)
                bad = page.evaluate('__t.layout()')
                sc = page.evaluate('__t.boards()')
                check(f'skirmish board fits at {w}x{h}', not bad, f"scale {sc[0]['scale'] if sc else '?'}; " + '; '.join(bad[:4]))
                shot(page, f'scoreboard-dm-{w}x{h}.png')
            page.set_viewport_size({'width': 1100, 'height': 700})
            time.sleep(0.8)

            r = page.evaluate(CLOSE_AND_PAD)
            check('F1 again closes it (no help screen, still in the game)', r['closed'] and r['menuOpen'] == 'game', r['menuOpen'])
            check("a bound pad button opens it", r['padOpened'])
            check('and closes it', r['padClosed'])
            check('rebound to K: F1 no longer opens it', r['f1Unbound'])
            check('K opens and closes it', r['kOpens'] and r['kCloses'])
            check('the default is F1 again after a reset', r['defaultBack'] == 'F1', r['defaultBack'])

            # ---- 3. single player ----------------------------------------------------------------
            r = page.evaluate(SINGLE)
            d = r['data'] or {}
            check('single player: one row with kills, items, secrets', r['opened'] and len(r['rows']) == 1 and r['heads'] == 4 and not d.get('dm'), (len(r['rows']), r['heads'], d.get('mode')))
            check('with the level totals', isinstance(d.get('totals'), list) and d['totals'][0] > 0, d.get('totals'))

            # ---- 4. splitscreen co-op --------------------------------------------------------------
            r = page.evaluate(SPLIT)
            d = r['data'] or {}
            check('splitscreen: F1 opens the keyboard player\'s board only', r['opened'] and r['views'] == 2 and [x['view'] for x in r['boards1']] == [0], (r['views'], r['boards1']))
            check('with both players', len(r['rows']) == 2, len(r['rows']))
            check('co-op columns', d.get('mode') == 'Co-op' and r['heads'] == 4, (d.get('mode'), r['heads']))
            check('P1 and P2 marked', sorted(x['you'] for x in d.get('rows', [])) == ['P1', 'P2'], [x['you'] for x in d.get('rows', [])])
            check("player 2's pad button opens player 2's board", [x['view'] for x in r['boards2']] == [0, 1], r['boards2'])
            check('each board inside its own view', all(r['inside']) and len(r['inside']) == 2, r['inside'])
            check('2P boards fit', not r['layout'], '; '.join(r['layout'][:4]))
            check("F1 closes player 1's only, the pad player 2's", [x['view'] for x in r['boards3']] == [1] and r['closed'], (r['boards3'], r['closed']))

            r = page.evaluate(SPLIT4)
            check('4P: F1 and player 3\'s pad open boards in views 1 and 3', [x['view'] for x in r['boards']] == [0, 2], r['boards'])
            check('4P: each board inside its view', all(r['inside']) and len(r['inside']) == 2, r['inside'])
            check('4P: no board over another view', r['clear'])
            check('4P: boards fit', not r['layout'], '; '.join(r['layout'][:4]))
            page.evaluate(LONG_HEAD)
            for w, h in SIZES:
                page.set_viewport_size({'width': w, 'height': h})
                time.sleep(2.5)             # (the engine takes the new size, the boards follow)
                bad = page.evaluate('__t.layout()')
                sc = page.evaluate('__t.boards()')
                ins = page.evaluate("""(() => { const v = __t.viewRects(); return __t.boxRects().every((b) => b.left >= v[b.view].left - 1 && b.right <= v[b.view].right + 1 && b.top >= v[b.view].top - 1 && b.bottom <= v[b.view].bottom + 1); })()""")
                check(f'4P boards fit their views at {w}x{h}', not bad and ins, f"scales {[x['scale'] for x in sc]}; inside {ins}; " + '; '.join(bad[:4]))
                shot(page, f'scoreboard-split4-{w}x{h}.png')
            page.set_viewport_size({'width': 1100, 'height': 700})
            time.sleep(0.5)
            page.evaluate('__shell.scoreboard.close()')
            page.evaluate('(() => { const sb = __shell.scoreboard; if (sb.__describe) { sb.describe = sb.__describe; delete sb.__describe; } })()')
            check('no page errors', not errors, '; '.join(errors[:3]))

            # ---- 5. online ---------------------------------------------------------------------------
            if not a.no_online:
                import online as O
                os.makedirs(os.path.join(ROOT, 'work'), exist_ok=True)
                hk = O.hook()
                proc, log = O.start_wrangler()
                try:
                    base = f'http://127.0.0.1:{PORT}/index.html?test&server={O.SERVER}'
                    host = O.open_page(b, base, False, 'host')
                    host.evaluate("""__shell.onlineUI.host({ game: 'freedm', map: '0:1', mode: 'dm', skill: 2, monsters: false,
                        fraglimit: 0, timelimit: 0, name: 'Board test', access: 'public', password: '' })""")
                    O.wait(host, '__shell.online.room && __shell.online.isHost')
                    code = host.evaluate('__shell.online.room.code')
                    host.evaluate('__shell.online.setBotQuota(1)')
                    joiner = O.open_page(b, base, False, 'join')
                    joiner.evaluate(f'__shell.onlineUI.join("{code}", "")')
                    O.wait(joiner, '__shell.online.room && __shell.online.room.members.length === 2')
                    joiner.evaluate('__shell.online.ready(true)')
                    O.wait(host, '__shell.online.room.members.every((m) => m.ready)')
                    host.evaluate('__shell.onlineUI.start()')
                    ok = O.wait(joiner, O.players_in(3), 60000)
                    check('online: a game with 2 humans and a bot', ok)
                    joiner.evaluate(HELPERS)
                    time.sleep(2.5)                 # (a ping or two)
                    joiner.evaluate('__t.tap("F1")')
                    time.sleep(0.6)
                    r = joiner.evaluate('({ open: __t.open(), rows: __t.rows(), data: __t.data(), heads: __t.heads() })')
                    d = r['data'] or {}
                    check("online: the joiner's board has 3 rows", r['open'] and len(r['rows']) == 3, len(r['rows']))
                    check('with the room code and a ping column', f'ROOM {code}' in ' | '.join(d.get('info', [])).upper() and r['heads'] == (3 if d.get('dm') else 5), (d.get('info'), d.get('mode'), r['heads']))
                    lay = joiner.evaluate('__t.layout()')
                    check('online board fits', not lay, '; '.join(lay[:4]))
                    names = [x['name'] for x in d.get('rows', [])]
                    check('names from the room, the bot tagged', 'Player' in names and sum(1 for x in d.get('rows', []) if x['bot']) == 1, names)
                    check('pings for the humans', sum(1 for x in d.get('rows', []) if x['ping'] is not None) >= 1, [x['ping'] for x in d.get('rows', [])])
                    shot(joiner, 'scoreboard-online.png')
                    check('online: no page errors', not host.errors and not joiner.errors, (host.errors + joiner.errors)[:3])
                    host.evaluate('__shell.onlineUI.leave()')
                finally:
                    O.stop(proc)
                    log.close()
                    hk.shutdown()
            b.close()
    finally:
        srv.shutdown()
    print('scoreboard: ' + ('ALL PASS' if not failures else f'{len(failures)} FAILED: ' + ', '.join(failures)))
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
