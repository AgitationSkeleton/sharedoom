"""Screensaver test (headless; nothing touches real input).

    "C:/Program Files/Python313/python.exe" tools/verify/screensaver.py [--exit]

Checks:
 1. The main menu lists Screensaver right below Multiplayer.
 2. Rolls (saver.js rollSaver, 20000 seeded rolls): about half Doom 1 E1M1-E1M9,
    the other sources by their weights, FreeDM and LIMEWAR always deathmatch,
    LIMEWAR never MAP32, the player's own IWADs at their low weight; engine args.
 3. Selecting Screensaver starts a level: player 1 is a bot, no human input.
 4. Single player (Doom 1 E1M1): one bot, Ultra-Violence, it moves; keys,
    clicks and a pad do not reach the engine; the caption shows, then goes.
 5. The bot's death and a level exit each roll a new level with no
    intermission (never gamestate 1, no tics outside a level).
 6. Deathmatch (LIMEWAR MAP01): four bots, the view follows a bot and moves to
    another when it dies; a frag/time limit or exit rolls a new level.
 7. Esc pauses (no Save/Load rows, time stops), Resume goes on, pad Start
    pauses, Quit Game returns to the main menu.
 --exit adds: on E1M1 the bot reaches the exit by itself (up to 5 minutes).
"""
import argparse, functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

FAKEPADS = os.path.join(os.path.dirname(__file__), 'fakepads.js')

HELPERS = r"""
window.__t = {
  w: (ms) => new Promise(r => setTimeout(r, ms)),
  kd: (c) => window.dispatchEvent(new KeyboardEvent('keydown', { code: c, key: c, bubbles: true })),
  ku: (c) => window.dispatchEvent(new KeyboardEvent('keyup', { code: c, key: c, bubbles: true })),
  async tap(c) { __t.kd(c); await __t.w(40); __t.ku(c); await __t.w(80); },
  gs: () => Array.from(__shell.engine.gameStatus()),
  ss: () => Array.from(__shell.engine.saverStatus() || []),
  labels: () => __shell.menu.items.map(it => it.label || it.type),
  async pick(label) {
    const m = __shell.menu;
    const i = m.items.findIndex(it => it.label === label);
    if (i < 0) throw new Error('no menu row ' + label + ': ' + __t.labels().join(','));
    m.sel = i;
    await __t.tap('Enter');
    await __t.w(300);
  },
  waitFor: async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (fn()) return true; } catch (e) {} await __t.w(100); } return false; },
  ready: () => __shell.engine?.running && __shell.engine.saverStatus()?.[0] === 1 && __t.gs()[0] === 0 && __t.gs()[5] > 10,
  async roll(source, lump, mode) {
    const S = await import('/src/shell/saver.js');
    const src = S.saverPool().find(s => s.id === source);
    const m = src.maps.find(x => x.lump === lump);
    const roll = { source, iwad: src.iwad, ep: m.ep, lump, name: m.name, mode, game: src.title || src.iwad.title };
    __shell.saver.hold = true;           // this level stays until the test lets it go
    const eng = await __shell.saver.play(roll);
    const cap = document.getElementById('saverinfo');
    __t.caption = cap && cap.classList.contains('show') ? cap.dataset.text : '';
    await __t.waitFor(() => __shell.engine === eng && __t.ready(), 60000);
    return !!eng;          // (never hand the engine object back to Python)
  },
  // Watch the level end and the next one start: every 40 ms, the old engine's state until it is replaced.
  async watchNext(trigger, ms = 30000) {
    const old = __shell.engine;
    const states = new Set();
    let last = null;
    __shell.saver.hold = false;
    __shell.saver.lastDone = null;
    trigger();
    const t0 = Date.now();
    while (Date.now() - t0 < ms && __shell.engine === old) {
      try { if (old.running) { states.add(old.gameStatus()[0]); last = Array.from(old.saverStatus()); } } catch (e) {}
      await __t.w(40);
    }
    const changed = __shell.engine !== old;
    __shell.saver.hold = true;
    const ok = changed && await __t.waitFor(() => __t.ready(), 60000);
    return { changed, ok, states: [...states], last: __shell.saver?.lastDone || last, secs: (Date.now() - t0) / 1000, next: __shell.saver?.last?.lump };
  },
};
"""

ROLLS = r"""
async () => {
  const S = await import('/src/shell/saver.js');
  // seeded random numbers (mulberry32)
  const rng = (a) => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const count = (lib, n, seed) => {
    const r = rng(seed), out = { src: {}, sp: 0, other: 0, dmOnlyBad: 0, lw32: 0, doom1Maps: new Set(), repeats: 0, bad: 0 };
    let last = null;
    for (let i = 0; i < n; i++) {
      const x = S.rollSaver(r, { library: lib, last });
      if (last && x.iwad === last.iwad && x.lump === last.lump && x.ep.id === last.ep.id) out.repeats++;
      last = x;
      out.src[x.source] = (out.src[x.source] || 0) + 1;
      if (x.source === 'freedm' || x.source === 'limewar') { if (x.mode !== 'dm') out.dmOnlyBad++; }
      else if (x.source !== 'library') { out.other++; if (x.mode === 'sp') out.sp++; }
      if (x.source === 'limewar' && x.lump === 'MAP32') out.lw32++;
      if (x.source === 'doom1') out.doom1Maps.add(x.lump);
      if (!x.iwad || !x.lump || !(x.mode === 'sp' || x.mode === 'dm')) out.bad++;
    }
    out.doom1Maps = [...out.doom1Maps].sort();
    for (const k of Object.keys(out.src)) out.src[k] /= n;
    out.spShare = out.sp / out.other;
    return out;
  };
  const lib = [{ id: 'lib:test', game: 'doom2', library: true, commercial: true, title: 'Doom II', format: 'MAPxx',
                 file: 'x.wad', episodes: [{ id: 'doom2', title: 'Hell on Earth', map: 1 }] }];
  const fd1 = S.saverPool().find(s => s.id === 'freedoom1');
  const sp = S.saverArgs({ ...S.rollSaver(() => 0.01), mode: 'sp' }, 2);
  const dm = S.saverArgs({ ...S.rollSaver(() => 0.01), mode: 'dm' }, 2);
  return { weights: S.SAVER_WEIGHTS, skirmish: S.SAVER_SKIRMISH, none: count([], 20000, 7), lib: count(lib, 20000, 11),
           fd1Maps: fd1.maps.length, sp, dm };
}
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--exit', action='store_true')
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
        page.add_init_script(path=FAKEPADS)
        errors = []
        page.on('pageerror', lambda e: errors.append(e.stack or str(e)))
        page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
        page.wait_for_function('window.__shell !== undefined', timeout=30000)
        time.sleep(2)
        page.evaluate(HELPERS)

        # 1. menu
        labels = page.evaluate('__t.labels()')
        check('Screensaver is right below Multiplayer',
              'Screensaver' in labels and labels.index('Screensaver') == labels.index('Multiplayer') + 1, labels)

        # 2. rolls
        r = page.evaluate(ROLLS)
        w = r['weights']
        n = r['none']
        tot = sum(v for k, v in w.items() if k != 'library')
        check('about half of all rolls are Doom 1 (no library)', 0.48 <= n['src'].get('doom1', 0) <= 0.60, n['src'])
        check('every source near its weight (no library)',
              all(abs(n['src'].get(k, 0) - v / tot) < 0.015 for k, v in w.items() if k != 'library') and 'library' not in n['src'], n['src'])
        check('doom1 rolls cover E1M1-E1M9', n['doom1Maps'] == [f'E1M{i}' for i in range(1, 10)], n['doom1Maps'])
        check('FreeDM and LIMEWAR always deathmatch', n['dmOnlyBad'] == 0)
        check('LIMEWAR never MAP32', n['lw32'] == 0)
        check('other IWADs: single player vs skirmish split', abs(n['spShare'] - (1 - r['skirmish'])) < 0.02, round(n['spShare'], 3))
        check('no roll repeats the one before', n['repeats'] == 0 and n['bad'] == 0, (n['repeats'], n['bad']))
        L = r['lib']
        check('library IWADs at their low weight; Doom 1 still about half',
              abs(L['src'].get('library', 0) - w['library'] / 100) < 0.01 and 0.45 <= L['src'].get('doom1', 0) <= 0.55, L['src'])
        check('Freedoom: Phase 1 pool has 36 maps', r['fd1Maps'] == 36, r['fd1Maps'])
        sp, dm = r['sp'], r['dm']
        check('single-player args: Ultra-Violence, rules without bots, -sdsaver',
              sp[:2] == ['-skill', '4'] and '-sdsaver' in sp and '-deathmatch' not in sp and any('bots=0' in x for x in sp), sp)
        check('skirmish args: deathmatch, 3 rule bots (+ player 1), no monsters, -sdsaver',
              '-deathmatch' in dm and '-nomonsters' in dm and '-sdsaver' in dm and any('bots=3' in x and 'fraglimit=25' in x for x in dm), dm)

        # 3. start from the menu
        page.evaluate("__t.pick('Screensaver')")
        ok = page.evaluate('__t.waitFor(() => __shell.saver && (__shell.saver.hold = true) && __t.ready(), 60000)')
        s = page.evaluate('__t.ss()') if ok else []
        check('Screensaver starts a level', ok and page.evaluate("__shell.state") == 'game', s)
        check('player 1 is a bot, bots in game', ok and s[8] == 1 and s[9] >= 1, s[:13])
        check('menu start was a single-player or deathmatch roll',
              ok and page.evaluate("['sp','dm'].includes(__shell.saver.last.mode)"), page.evaluate('__shell.saver?.last?.lump'))

        # 4. single player: Doom 1 E1M1
        page.evaluate("__t.roll('doom1', 'E1M1', 'sp')")
        r = page.evaluate(r"""async () => {
          const g0 = __t.gs(), s0 = __t.ss();
          const cap = document.getElementById('saverinfo');
          const caption = __t.caption;
          // nothing a player does reaches the engine
          const eng = __shell.engine, calls = {};
          for (const f of ['key', 'mouseMove', 'mouseButton', 'mouseWheel', 'padAxes', 'padButtons', 'padPress', 'touchAxes', 'touchPress']) {
            const orig = eng[f].bind(eng);
            eng[f] = (...x) => { calls[f] = (calls[f] || 0) + 1; return orig(...x); };
          }
          for (const k of ['ArrowUp', 'KeyW', 'ControlLeft', 'Space', 'KeyE', 'Tab', 'Digit3', 'F1']) __t.kd(k);
          const host = document.getElementById('game');
          host.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
          window.__padConnect(0);
          window.__padSet(0, { axes: [0, -1, 1, 0], buttons: { 0: true, 7: true } });
          await __t.w(1500);
          for (const k of ['ArrowUp', 'KeyW', 'ControlLeft', 'Space', 'KeyE', 'Tab', 'Digit3', 'F1']) __t.ku(k);
          window.__padSet(0, {});
          await __t.waitFor(() => !cap.classList.contains('show'), 15000);
          const g1 = __t.gs();
          const capLater = cap && cap.classList.contains('show');
          return { g0, s0, g1, calls, state: __shell.state, caption, capLater, automap: __shell.engine.status()[1] };
        }""")
        g0, g1, s0 = r['g0'], r['g1'], r['s0']
        p0 = (g0[16 + 4], g0[16 + 5])
        p1 = (g1[16 + 4], g1[16 + 5])
        check('single player: Doom 1 E1M1, no deathmatch, one bot (player 1)',
              (g0[1], g0[2], g0[3], g0[4], s0[9], s0[8], s0[5]) == (1, 1, 0, 0, 1, 1, 0), (g0[:7], s0[:10]))
        check('Ultra-Violence', page.evaluate("__shell.current.args.slice(0, 2).join(' ')") == '-skill 4')
        check('the bot moves', abs(p1[0] - p0[0]) + abs(p1[1] - p0[1]) > 64, (p0, p1))
        check('keys, clicks and pads never reach the engine', not r['calls'] and r['state'] == 'game' and not r['automap'], r['calls'])
        check('caption shows map, game and mode', 'E1M1' in r['caption'] and 'Ultra-Violence' in r['caption'] and 'Doom' in r['caption'], r['caption'])
        check('caption goes after a few seconds', not r['capLater'])
        page.evaluate("window.__padUnplug(0)")

        # 5. death and exit roll a new level, no intermission
        r = page.evaluate("__t.watchNext(() => __shell.engine.saverTest(1))")
        check('single player: the bot\'s death rolls a new level', r['ok'] and r['last'] and r['last'][1] == 2, r)
        check('... with no intermission', set(r['states']) <= {0} and r['last'] and r['last'][6] == 0, (r['states'], r['last'] and r['last'][6]))
        page.evaluate("__t.roll('doom1', 'E1M2', 'sp')")
        r = page.evaluate("__t.watchNext(() => __shell.engine.saverTest(2))")
        check('a level exit rolls a new level', r['ok'] and r['last'] and r['last'][1] == 1, r)
        check('... with no intermission', set(r['states']) <= {0} and r['last'] and r['last'][6] == 0, (r['states'], r['last'] and r['last'][6]))

        # 6. deathmatch: LIMEWAR MAP01
        page.evaluate("__t.roll('limewar', 'MAP01', 'dm')")
        r = page.evaluate(r"""async () => {
          await __t.w(1500);
          const g = __t.gs(), s = __t.ss();
          const bots = [0, 1, 2, 3].map(p => g[16 + p * 8]);
          const view = s[2];
          __shell.engine.saverTest(1);           // the watched bot dies: the view moves on
          const moved = await __t.waitFor(() => __t.ss()[2] !== view, 20000);
          const s2 = __t.ss(), g2 = __t.gs();
          return { g, s, bots, view, moved, s2, alive: g2[16 + s2[2] * 8 + 3] === 0, files: __shell.current.files };
        }""")
        g, s = r['g'], r['s']
        check('deathmatch: LIMEWAR MAP01, four bots, no monsters',
              g[2] == 1 and g[3] == 1 and s[9] == 4 and r['bots'] == [3, 3, 3, 3] and 'limewar.wad' in r['files']
              and '-nomonsters' in page.evaluate('__shell.current.args'), (g[:12], r['bots']))
        check('frag and time limits as skirmish', (g[8], g[9]) == (25, 10), (g[8], g[9]))
        check('the view follows a bot', 0 <= r['view'] <= 3)
        check('the watched bot dies: the view moves to a living bot', r['moved'] and r['alive'] and r['s2'][1] == 0, (r['view'], r['s2'][:8]))
        r = page.evaluate("__t.watchNext(() => __shell.engine.saverTest(2))")
        check('deathmatch: the level end rolls a new level, no intermission',
              r['ok'] and r['last'][1] == 1 and set(r['states']) <= {0} and r['last'][6] == 0, r)

        # time cap (a short cap passed straight to the engine)
        r = page.evaluate(r"""async () => {
          __shell.saver.opts.cap = 4;
          await __t.roll('doom1', 'E1M3', 'sp');
          __shell.saver.opts.cap = undefined;
          return __t.watchNext(() => {}, 60000);
        }""")
        check('the time cap rolls a new level', r['ok'] and r['last'] and r['last'][1] == 3 and r['last'][4] == 4, r)

        # 7. pause, resume, quit
        r = page.evaluate(r"""async () => {
          await __t.waitFor(() => __t.ready(), 60000);
          const out = {};
          __t.kd('Escape'); __t.ku('Escape');
          await __t.w(400);
          out.paused = __shell.state;
          out.title = __shell.menu.screen?.title;
          out.rows = __t.labels();
          const t0 = __t.gs()[5];
          await __t.w(1200);
          out.frozen = __t.gs()[5] === t0;
          await __t.pick('Resume');
          await __t.w(800);
          out.resumed = __shell.state;
          out.saverOn = !!__shell.saver;
          out.runs = __t.gs()[5] > t0;
          // pad Start pauses too
          window.__padConnect(1);
          await __t.w(200);
          window.__padSet(1, { buttons: { 9: true } });
          await __t.w(300);
          out.padPaused = __shell.state;
          window.__padSet(1, {});
          await __t.w(300);
          await __t.pick('Quit Game');
          await __t.waitFor(() => __shell.state === 'title' && __shell.engine?.running, 20000);
          await __t.w(500);
          out.after = __shell.state;
          out.saverOff = __shell.saver === null;
          out.menu = __t.labels();
          out.titleSaver = __shell.engine.saverStatus()?.[0];
          return out;
        }""")
        check('Esc opens the pause menu', r['paused'] == 'paused' and r['title'] == 'Paused', (r['paused'], r['title']))
        check('no Save or Load Game in the pause menu', 'Save Game' not in r['rows'] and 'Load Game' not in r['rows'], r['rows'])
        check('paused: time stops', r['frozen'])
        check('Resume goes on with the screensaver', r['resumed'] == 'game' and r['saverOn'] and r['runs'], r)
        check('pad Start pauses', r['padPaused'] == 'paused', r['padPaused'])
        check('Quit Game returns to the main menu', r['after'] == 'title' and r['saverOff'] and 'Screensaver' in r['menu'] and r['titleSaver'] == 0, r)

        # time cap result (checked after, printed here)
        if a.exit:
            page.evaluate("__t.pick('Screensaver')")
            page.evaluate('__t.waitFor(() => __shell.saver && (__shell.saver.hold = true) && __t.ready(), 60000)')
            page.evaluate("__shell.saver.opts.botSkill = () => 3")     # (Nightmare bot: the route, not the aim, is tested)
            page.evaluate("__t.roll('doom1', 'E1M1', 'sp')")
            r = page.evaluate(r"""async () => {
              __shell.saver.hold = false;
              __shell.saver.lastDone = null;
              const eng = __shell.engine; let last = null;
              const t0 = Date.now();
              while (Date.now() - t0 < 320000 && __shell.engine === eng) { try { last = Array.from(eng.saverStatus()); } catch (e) {} await __t.w(500); }
              const g = __shell.saver?.lastDone || last;
              __shell.quitToTitle();
              return { last: g, secs: (Date.now() - t0) / 1000 };
            }""")
            check('E1M1: the bot reaches the exit by itself', r['last'] and r['last'][1] == 1, r)

        check('no page errors', not errors, errors[0][:300] if errors else '')
        b.close()
    srv.shutdown()
    print('screensaver:', 'ALL PASS' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
