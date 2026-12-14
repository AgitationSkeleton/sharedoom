"""Friendly fire and barrels, and co-op keys, headless (games run on this page: you and bots).

    "C:/Program Files/Python313/python.exe" tools/verify/coopfixes.py [--verbose]

1. barrels  FreeDM MAP01 co-op with 3 bots (no monsters to get in the way). Friendly fire off: a
            barrel you set off next to a bot does it no harm, nor does a barrel set off by the
            blast of another barrel you set off (the chain keeps you as its source); a barrel
            you set off next to yourself still hurts you. Friendly fire on: the same barrels hurt
            the bots (so they were in reach). Team DM without friendly fire: a barrel you set off
            hurts no teammate and still hurts the other team.
2. keys     Co-op with bots: a key you pick up is every player's; deathmatch as vanilla; single
            player: yours.

The test exports (engine/src/doom/sd_team.c sharedoom_test_barrel / sharedoom_test_key) only
work in a game run on this machine. Static server on SHAREDOOM_TEST_PORT (default 8956). Never
opens a visible window (tools/verify/browser.py).
"""
import argparse, functools, http.server, os, sys, threading, time

os.environ.setdefault('SHAREDOOM_TEST_PORT', '8956')
from playwright.sync_api import sync_playwright  # noqa: E402

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)
    return ok


HELPERS = r"""
window.__t = {
  w: (ms) => new Promise(r => setTimeout(r, ms)),
  gs: () => Array.from(__shell.engine.gameStatus()),
  ts: () => { const p = __shell.engine.mod._sharedoom_team_status() >> 2; return Array.from(__shell.engine.mod.HEAP32.subarray(p, p + 64)); },
  x: (name, ...a) => __shell.engine.mod['_' + name](...a),
  health: (p) => __t.gs()[16 + 8 * p + 2],
  waitFor: async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await __t.w(200); } return false; },
  async start(iwadId, map, rules, skill = 2) {
    const c = await import('/src/shell/catalog.js');
    const R = await import('/src/shell/rules.js');
    const iwad = c.iwadById(iwadId);
    const old = __shell.engine;
    await __shell.startGame(iwad, { ...iwad.episodes[0], map }, skill, rules ? { rules: R.makeRules(rules) } : {});
    // (the new game's engine, not the one it replaces)
    await __t.waitFor(() => __shell.engine && __shell.engine !== old && __shell.engine.running && __t.gs()[0] === 0 && __t.gs()[5] > 5, 30000);
    await __t.w(800);
  },
  deaths: (p) => __shell.engine.scoreboard().players[p].deaths,
  // player src sets off a barrel next to player dst (chain: through a second barrel): the most
  // health dst lost (100 if it died: a co-op bot is back on its feet at once)
  async barrel(src, dst, chain) {
    const before = __t.health(dst), d0 = __t.deaths(dst);
    const lt = __t.gs()[5];
    let low = before;
    const placed = __t.x('sharedoom_test_barrel', src, dst, chain ? 1 : 0);
    // (by game time: 45 tics, both blasts of a chain done; the players are held for 70)
    await __t.waitFor(() => { low = Math.min(low, __t.health(dst)); return __t.gs()[5] >= lt + 45; }, 20000);
    const died = __t.deaths(dst) > d0;
    return { placed, lost: died ? before : before - low, before, died };
  },
};
"""

BARRELS = r"""
async () => {
  const t = __t, r = {};
  await t.start('freedm', 1, { mode: 'coop', bots: 3, friendlyfire: 0 });
  r.netgame = t.gs()[4];
  const hits0 = t.ts().slice(60, 62);
  r.off = await t.barrel(0, 1, false);
  r.offChain = await t.barrel(0, 2, true);
  r.hits = t.ts().slice(60, 62).map((v, i) => v - hits0[i]);
  await t.start('freedm', 1, { mode: 'coop', bots: 3, friendlyfire: 0 });
  r.self = await t.barrel(0, 0, false);
  await t.start('freedm', 1, { mode: 'coop', bots: 3, friendlyfire: 1 });
  r.on = await t.barrel(0, 1, false);
  r.onChain = await t.barrel(0, 2, true);
  // team DM, friendly fire off: red, blue, red, blue
  await t.start('freedm', 1, { mode: 'tdm', bots: 3, botskill: 0, friendlyfire: 0, team: [0, 1, 0, 1] });
  r.mate = await t.barrel(0, 2, false);
  r.foe = await t.barrel(0, 1, false);
  return r;
}
"""

KEYS = r"""
async () => {
  const t = __t, r = {};
  await t.start('freedm', 1, { mode: 'coop', bots: 3 });
  r.coopIn = t.gs().filter((_, i) => i >= 16 && i < 48 && (i - 16) % 8 === 0).map((v) => v & 1);
  r.coop = [0, 1, 2, 3, 4, 5].map((card) => t.x('sharedoom_test_key', 0, card));
  r.coopBot = t.x('sharedoom_test_key', 2, 0);       // (a bot's pickup: everyone already has it)
  await t.start('freedm', 1, { mode: 'deathmatch', bots: 3, botskill: 0 });
  r.dmInfo = t.gs()[3];
  r.dm = t.x('sharedoom_test_key', 0, 0);
  r.dmBot = t.x('sharedoom_test_key', 1, 2);
  await t.start('freedoom2', 1, null);
  r.single = t.x('sharedoom_test_key', 0, 1);
  r.singleNet = t.gs()[4];
  return r;
}
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--verbose', action='store_true')
    a = ap.parse_args()
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': 960, 'height': 600})
        errors = []
        page.on('pageerror', lambda e: errors.append(e.stack or str(e)))
        if a.verbose:
            page.on('console', lambda m: print('   [page]', m.text[:200], flush=True))
        page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
        page.wait_for_function('window.__shell !== undefined', timeout=90000)
        time.sleep(2)
        page.evaluate(HELPERS)

        r = page.evaluate(BARRELS)
        check('a co-op game with bots is a netgame', r['netgame'] == 1, r['netgame'])
        check('friendly fire off: a barrel you set off next to a co-op partner does it no harm',
              r['off']['placed'] == 1 and r['off']['lost'] == 0, r['off'])
        check('nor does a barrel set off by another barrel you set off (the chain keeps you as its source)',
              r['offChain']['placed'] == 1 and r['offChain']['lost'] == 0, r['offChain'])
        check('the blasts were stopped as friendly fire', r['hits'][1] >= 2 and r['hits'][0] == 0, r['hits'])
        check('your own barrel still hurts you', r['self']['placed'] == 1 and r['self']['lost'] > 0, r['self'])
        check('friendly fire on: the same barrel hurts the partner (it was in reach)',
              r['on']['placed'] == 1 and r['on']['lost'] > 0, r['on'])
        check('and so does the chained one', r['onChain']['placed'] == 1 and r['onChain']['lost'] > 0, r['onChain'])
        check('team DM, friendly fire off: your barrel spares a teammate', r['mate']['placed'] == 1 and r['mate']['lost'] == 0, r['mate'])
        check('and still hurts the other team', r['foe']['placed'] == 1 and r['foe']['lost'] > 0, r['foe'])

        r = page.evaluate(KEYS)
        allin = sum(1 << i for i, v in enumerate(r['coopIn']) if v)
        check('co-op: a key one player picks up is every player\'s (each of the six)',
              allin == 15 and all(m == allin for m in r['coop']), {'in game': r['coopIn'], 'have': r['coop']})
        check('a bot\'s pickup too', r['coopBot'] == allin, r['coopBot'])
        # (vanilla gives everyone every key in deathmatch: a pickup changes nothing there)
        check('deathmatch: as vanilla (everyone holds every key from the start)', r['dmInfo'] == 1 and r['dm'] == 15 and r['dmBot'] == 15, [r['dm'], r['dmBot'], r['dmInfo']])
        check('single player: yours, as always', r['single'] == 1 and r['singleNet'] == 0, [r['single'], r['singleNet']])
        check('no page errors', not errors, errors[0][:300] if errors else '')
        page.close()
        b.close()
    srv.shutdown()
    print('coopfixes:', 'ALL PASS' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
