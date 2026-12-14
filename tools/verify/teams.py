"""Team deathmatch, capture the flag and mutators (after Doom 64 Splitscreen), headless.

    "C:/Program Files/Python313/python.exe" tools/verify/teams.py [--only tdm,ctf,bots,mut,split,choco,obit,online] [--verbose]

1. tdm     FreeDM MAP01, you and 3 bots, red/blue/red/blue, friendly fire off: the team colours,
           no damage between teammates (from people or bots), damage between teams; the bots
           fight and the team scores add up their players' frags, with no teamkills; a team
           frag limit ends the map.
2. ctf     FreeDM MAP01, CTF alone (test exports move you): the bases are the starts farthest
           apart, you spawn on your side, take the blue flag (it floats over you, a ghost at its
           base), capture it at your base, take it again, die: it drops, and goes home after
           10 s. A capture limit of 1 ends the map. The status bar's key box shows the flag.
           The flags are their own things (one each at the bases; none in TDM or plain DM),
           and shareware Doom's CTF (no skull keys: keycards) draws.
3. bots    CTF with 3 bots: they go for the other team's flag and carry it.
4. mut     Freedoom: Phase 2 MAP01 co-op with a bot: each mutator against the plain map
           (Rocket arena, Super shotguns, Slappers only, Item and Full randomizer); none of
           them in single player.
5. split   Splitscreen Team DM: player 1 blue, player 2 red, in their colours; the scoreboard
           has team lines.
6. choco   A Chocolate Doom game (-sdchoco) ignores every team, CTF and mutator rule.
7. obit    Obituaries (after D64SS's killfeed): FreeDM MAP01 CTF, you (red) and 2 bots (blue).
           A pickup shows; you kill a bot: the obituary; a pickup doesn't replace it; taking the
           flag (a CTF message) does, and the next obituary doesn't replace that. Splitscreen:
           both views show it. Single player: none.
8. online  Two pages through a local server (wrangler dev on ONLINE_SERVER_PORT, default 8881;
           mock webhook on 8882): CTF with Rocket arena and 2 bots; the lobby shows the teams
           and the joiner switches team; both engines get the same rules and teams, stay in
           step, and a third page dropping in gets the flags in its snapshot.

Static server on SHAREDOOM_TEST_PORT (default 8808). Never opens a visible window.
"""
import argparse, functools, http.server, json, os, sys, threading, time

os.environ.setdefault('SHAREDOOM_TEST_PORT', '8808')
os.environ.setdefault('ONLINE_SERVER_PORT', '8881')
os.environ.setdefault('ONLINE_HOOK_PORT', '8882')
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


# sharedoom_team_status (engine/src/doom/sd_team.c)
HELPERS = r"""
window.__t = {
  w: (ms) => new Promise(r => setTimeout(r, ms)),
  gs: () => Array.from(__shell.engine.gameStatus()),
  ts: () => Array.from(__shell.engine.teamStatus()),
  x: (name, ...a) => __shell.engine.mod['_' + name](...a),
  things: () => { const p = __shell.engine.mod._sharedoom_test_things() >> 2; return Array.from(__shell.engine.mod.HEAP32.subarray(p, p + 12)); },
  flag: (s, f) => ({ state: s[24 + 8 * f], carrier: s[25 + 8 * f], x: s[26 + 8 * f], y: s[27 + 8 * f], hx: s[28 + 8 * f], hy: s[29 + 8 * f], ret: s[30 + 8 * f],
                    athome: s[31 + 8 * f], things: s[62 + f] }),
  hud: () => { const p = __shell.engine.mod._sharedoom_test_teamhud() >> 2; return Array.from(__shell.engine.mod.HEAP32.subarray(p, p + 5)); },
  waitFor: async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await __t.w(200); } return false; },
  async start(iwadId, map, rules, skill = 2) {
    const c = await import('/src/shell/catalog.js');
    const R = await import('/src/shell/rules.js');
    const iwad = c.iwadById(iwadId);
    await __shell.startGame(iwad, { ...iwad.episodes[0], map }, skill, { rules: R.makeRules(rules) });
    await __t.waitFor(() => __shell.engine?.running && __t.gs()[0] === 0 && __t.gs()[5] > 5, 30000);
    await __t.w(800);
  },
};
"""

TDM = r"""
async () => {
  const t = __t, r = {};
  await t.start('freedm', 1, { mode: 'tdm', bots: 3, botskill: 3, friendlyfire: 0, team: [0, 1, 0, 1] });
  r.args = __shell.current.args;
  let s = t.ts();
  r.teams = s.slice(8, 12); r.on = s.slice(0, 2); r.colours = s.slice(56, 60);
  r.flagthings = s.slice(62, 64);
  // telefrag-size damage is not friendly fire (the rule's exception), so a modest hit
  r.mate = [t.x('sharedoom_test_damage', 0, 2, 20), t.x('sharedoom_test_damage', 1, 3, 20), t.x('sharedoom_test_damage', 2, 0, 20)];
  r.foe = [t.x('sharedoom_test_damage', 0, 1, 20), t.x('sharedoom_test_damage', 3, 2, 20)];
  await t.w(45000);
  const b = __shell.engine.scoreboard();
  s = t.ts();
  r.board = { teams: b.teams, scores: b.teamScores, players: b.players.map(p => ({ team: p.team, frags: p.frags, on: p.fragsOn })) };
  r.status = { scores: s.slice(12, 16), player: s.slice(20, 24) };
  r.hits = s.slice(60, 62);   // hits on teammates: let through (telefrags), stopped (barrels too)
  r.teamkills = b.players.reduce((n, p, i) => n + p.fragsOn.reduce((m, f, q) => m + (q !== i && b.players[q].team === p.team ? f : 0), 0), 0);
  r.frags = b.players.reduce((n, p, i) => n + p.fragsOn.reduce((m, f, q) => m + (q !== i ? f : 0), 0), 0);
  return r;
}
"""

TDM_LIMIT = r"""
async () => {
  const t = __t;
  await t.start('freedm', 1, { mode: 'tdm', bots: 3, botskill: 3, fraglimit: 3, team: [0, 1, 0, 1] });
  // (the intermission still has the level's frags)
  const ok = await t.waitFor(() => t.gs()[0] !== 0, 150000);
  const last = __shell.engine.scoreboard();
  return { ok, scores: last && last.teamScores.slice(0, 2), frags: last && last.players.map(p => p.frags), state: t.gs()[0] };
}
"""

CTF = r"""
async () => {
  const t = __t, r = {};
  await t.start('freedm', 1, { mode: 'ctf', bots: 0, capturelimit: 3, team: [0, 1, 0, 1] });
  r.args = __shell.current.args;
  let s = t.ts();
  r.on = s.slice(0, 2);
  const red = t.flag(s, 0), blue = t.flag(s, 1);
  r.home = [red, blue];
  r.flagthings = s.slice(62, 64);
  r.status = __shell.engine.gameStatus();
  const me = () => { const g = t.gs(); return [g[16 + 4], g[16 + 5]]; };
  const d = (a, x, y) => Math.abs(a[0] - x) + Math.abs(a[1] - y);
  r.spawn = { red: d(me(), red.hx, red.hy), blue: d(me(), blue.hx, blue.hy) };
  r.keys0 = t.hud();
  // take the blue flag
  r.warp1 = t.x('sharedoom_test_warp', 0, blue.hx, blue.hy);
  await t.w(300);
  s = t.ts(); r.taken = t.flag(s, 1);
  r.keys1 = t.hud();
  r.things = t.things();
  // capture at the red base
  r.warp2 = t.x('sharedoom_test_warp', 0, red.hx, red.hy);
  await t.w(300);
  s = t.ts(); r.captured = { flag: t.flag(s, 1), caps: s[16], score: s[12] };
  r.keys2 = t.hud();
  const b = __shell.engine.scoreboard();
  r.board = { ctf: b.ctf, scores: b.teamScores.slice(0, 2), caps: b.players[0].captures, flags: b.flags };
  // take it again, die: it drops where you fell, then goes home by itself
  t.x('sharedoom_test_warp', 0, blue.hx, blue.hy);
  await t.w(200);
  r.again = t.flag(t.ts(), 1);
  r.carry = __shell.engine.scoreboard().players[0].carrying;
  r.kill = t.x('sharedoom_test_damage', 0, 0, 1000);
  await t.w(300);
  r.dropped = t.flag(t.ts(), 1);
  await t.w(11000);
  r.returned = t.flag(t.ts(), 1);
  return r;
}
"""

# Shareware Doom has no skull keys: its flags fall back to the keycards and still draw.
# Plain deathmatch has no flag things.
# LIMEWAR: Dwayne Go! swaps its bases (red where the lava is), Too Far's are each other's mirror
# (all 14 starts count, not Doom's first 10); a blue player's face background is translated, and
# the team scores are drawn in their colours.
LIMEWAR_CTF = r"""
async () => {
  const t = __t, r = {};
  const c = await import('/src/shell/catalog.js');
  const R = await import('/src/shell/rules.js');
  const ep = c.PWADS.find((p) => p.id === 'limewar').episodes[0];
  for (const map of [3, 5]) {
    await __shell.startGame(c.iwadById('freedm'), { ...ep, map }, 2, { rules: R.makeRules({ mode: 'ctf', bots: 0, capturelimit: 0, team: [1, 0, 1, 0] }) });
    await t.waitFor(() => __shell.engine?.running && t.gs()[0] === 0 && t.gs()[5] > 5, 30000);
    await t.w(800);
    const s = t.ts();
    r['map' + map] = { red: [t.flag(s, 0).hx, t.flag(s, 0).hy], blue: [t.flag(s, 1).hx, t.flag(s, 1).hy] };
  }
  r.hud = t.hud();
  return r;
}
"""

FLAGS_IWADS = r"""
async () => {
  const t = __t, r = {};
  await t.start('doom1', 1, { mode: 'ctf', bots: 0, capturelimit: 0 });
  await t.w(1500);
  let s = t.ts();
  r.doom1 = { on: s.slice(0, 2), red: t.flag(s, 0), blue: t.flag(s, 1), running: !!__shell.engine?.running, tic: t.gs()[5] };
  await t.start('freedm', 1, { mode: 'deathmatch', bots: 0 });
  s = t.ts();
  r.dm = { on: s.slice(0, 2), things: s.slice(62, 64), athome: [s[31], s[39]] };
  return r;
}
"""

CTF_LIMIT = r"""
async () => {
  const t = __t;
  await t.start('freedm', 1, { mode: 'ctf', bots: 0, capturelimit: 1 });
  const s = t.ts(), red = t.flag(s, 0), blue = t.flag(s, 1);
  t.x('sharedoom_test_warp', 0, blue.hx, blue.hy);
  await t.w(200);
  t.x('sharedoom_test_warp', 0, red.hx, red.hy);
  const ok = await t.waitFor(() => t.gs()[0] !== 0, 10000);
  return { ok, state: t.gs()[0] };
}
"""

BOTS = r"""
async () => {
  const t = __t, r = { carriers: [], caps: 0, returns: 0 };
  await t.start('freedm', 1, { mode: 'ctf', bots: 3, botskill: 3, capturelimit: 0, team: [0, 1, 0, 1] });
  let prev = [0, 0];
  const t0 = Date.now();
  while (Date.now() - t0 < 120000) {
    await t.w(250);
    const s = t.ts();
    for (const f of [0, 1]) {
      const fl = t.flag(s, f);
      if (fl.state === 1 && !r.carriers.includes(fl.carrier)) r.carriers.push(fl.carrier);
      if (prev[f] === 2 && fl.state === 0 && fl.ret > 0) r.returns++;
      prev[f] = fl.state;
    }
    r.caps = s[16] + s[17] + s[18] + s[19];
    if (r.carriers.length >= 2 && r.caps > 0) break;
  }
  r.secs = Math.round((Date.now() - t0) / 1000);
  r.teams = t.ts().slice(8, 12);
  return r;
}
"""

MUT = r"""
async (bits) => {
  const t = __t;
  await t.start('freedoom2', 1, { mode: 'coop', bots: 1, botskill: 0, mutators: bits, seed: 1234 });
  await t.w(500);
  const s = t.ts();
  const r = { eff: s[2], things: t.things(), p0: s.slice(40, 44), p1: s.slice(44, 48) };
  if (bits === 4) { await t.w(3000); r.later = t.ts().slice(40, 48); }
  return r;
}
"""

SINGLE = r"""
async () => {
  const t = __t;
  await t.start('freedoom2', 1, { mode: 'coop', bots: 0, mutators: 4 });
  const s = t.ts();
  return { eff: s[2], raw: s[7], ready: s[40], net: t.gs()[4] };
}
"""

SPLIT = r"""
async () => {
  const t = __t;
  const L = await import('/src/shell/screens-local.js');
  const S = await import('/src/shell/settings.js');
  __shell.menu.reset(__shell.menu.stack[0]);
  const st = L.localStart({ ...S.settings.local, players: 2, devices: ['kbd', 'pad0'], game: 'freedm:0', map: 1, mode: 'tdm',
    teams: [1, 0, 0, 0], bots: 2, botskill: 0, fraglimit: 0, timelimit: 0, mutators: 0 });
  await __shell.startLocal(st);
  await t.waitFor(() => __shell.engine?.running && t.gs()[0] === 0 && t.gs()[5] > 5, 30000);
  await t.w(1000);
  const s = t.ts();
  __shell.scoreboard.toggle(0, true);
  await t.w(600);
  const rows = [...document.querySelectorAll('#scoreboard .brow.team')].map(e => e.dataset.team);
  __shell.scoreboard.close();
  return { args: st.args, teams: s.slice(8, 12), colours: s.slice(56, 60), rows };
}
"""

# Obituaries and the message priority: CTF > obituaries > pickups (engine/src/doom/sd_obit.c)
OBIT = r"""
async () => {
  const t = __t, r = {};
  const msg = (v = -1) => __shell.engine.mod.UTF8ToString(t.x('sharedoom_test_message', v));
  await t.start('freedm', 1, { mode: 'ctf', bots: 2, botskill: 0, capturelimit: 0, team: [0, 1, 1, 0] });
  const blue = t.flag(t.ts(), 1);
  r.pick1 = t.x('sharedoom_test_pickup', 0);
  await t.w(200);
  r.pickmsg = msg();
  r.kill1 = t.x('sharedoom_test_damage', 0, 1, 1000);
  await t.w(200);
  r.obit = msg();
  r.pick2 = t.x('sharedoom_test_pickup', 0);
  await t.w(200);
  r.afterpick = msg();
  r.warp = t.x('sharedoom_test_warp', 0, blue.hx, blue.hy);
  await t.w(200);
  r.ctf = msg();
  r.kill2 = t.x('sharedoom_test_damage', 0, 2, 1000);
  await t.w(200);
  r.afterkill = msg();
  return r;
}
"""

OBIT_SPLIT = r"""
async () => {
  const t = __t;
  const L = await import('/src/shell/screens-local.js');
  const S = await import('/src/shell/settings.js');
  __shell.menu.reset(__shell.menu.stack[0]);
  const st = L.localStart({ ...S.settings.local, players: 2, devices: ['kbd', 'pad0'], game: 'freedm:0', map: 1, mode: 'tdm',
    teams: [1, 0, 0, 0], bots: 2, botskill: 0, fraglimit: 0, timelimit: 0, mutators: 0 });
  await __shell.startLocal(st);
  await t.waitFor(() => __shell.engine?.running && t.gs()[0] === 0 && t.gs()[5] > 5, 30000);
  await t.w(1000);
  const msg = (v) => __shell.engine.mod.UTF8ToString(t.x('sharedoom_test_message', v));
  const teams = t.ts().slice(8, 12);
  const foe = [0, 1, 2, 3].find((q) => q > 1 && teams[q] !== teams[0]);
  const kill = t.x('sharedoom_test_damage', 0, foe, 1000);
  await t.w(200);
  return { foe, kill, views: [msg(0), msg(1)] };
}
"""

OBIT_SINGLE = r"""
async () => {
  const t = __t;
  await t.start('freedoom2', 1, { mode: 'coop', bots: 0 });
  const kill = t.x('sharedoom_test_damage', 0, 0, 1000);
  await t.w(300);
  return { kill, msg: __shell.engine.mod.UTF8ToString(t.x('sharedoom_test_message', -1)), net: t.gs()[4] };
}
"""

CHOCO = r"""
async () => {
  const t = __t;
  const c = await import('/src/shell/catalog.js');
  const ch = await import('/src/online/choco.js');
  const flags = ch.parseFlags('-deathmatch -sdrules teamplay=1,ctf=1,mutators=4');
  const eng = await __shell.startChocoEngine({
    iwad: c.iwadById('freedoom2'), files: [],
    args: ['-sdchoco', '-deathmatch', '-sdrules', 'teamplay=1,ctf=1,capturelimit=3,mutators=4,seed=9,team=1/1/1/1'],
    net: { send() {}, event() {}, exited() {}, quit() {} },
  });
  await t.waitFor(() => eng?.running && eng.teamStatus(), 15000);
  await t.w(500);
  const s = Array.from(eng.teamStatus());
  __shell.quitToTitle();
  await t.w(1500);
  return { flags: flags.args, unknown: flags.unknown, raw: s.slice(0, 8) };
}
"""


def near(a, b):
    # (the bot picks things up and monsters drop clips while the level is counted)
    return abs(a - b) <= 2


def local_tests(page, only):
    if 'tdm' in only:
        r = page.evaluate(TDM)
        check('team DM: -deathmatch with teamplay and teams in the rules',
              '-deathmatch' in r['args'] and 'teamplay=1' in r['args'][-1] and 'team=0/1/0/1' in r['args'][-1], r['args'][-1])
        check('team DM on, not CTF; teams red, blue, red, blue', r['on'] == [1, 0] and r['teams'] == [0, 1, 0, 1], r)
        check('team DM: no flag things', r['flagthings'] == [0, 0], r['flagthings'])
        check('players wear their team colour (red translation, blue table)', r['colours'] == [3, 4, 3, 4], r['colours'])
        check('friendly fire off: no damage between teammates', r['mate'] == [0, 0, 0], r['mate'])
        check('damage between teams', all(x > 0 for x in r['foe']), r['foe'])
        b = r['board']
        check('the bots fight: frags scored', r['frags'] > 0, r['frags'])
        check('teamkills only by telefrags (the exception); other hits on teammates stopped, barrels too',
              r['teamkills'] == 0 or r['hits'][0] > 0, f"teamkills {r['teamkills']}, hits let through / stopped {r['hits']}")
        sums = [sum(p['frags'] for p in b['players'] if p['team'] == tm) for tm in (0, 1)]
        check('team scores are their players\' frags', b['teams'] == 1 and b['scores'][:2] == sums and r['status']['scores'][:2] == sums,
              f"{b['scores'][:2]} vs {sums}")
        r = page.evaluate(TDM_LIMIT)
        check('a team reaching the frag limit (3) ends the map', r['ok'] and r['scores'] and max(r['scores']) >= 3, r)
    if 'ctf' in only:
        r = page.evaluate(CTF)
        check('CTF on', r['on'] == [1, 1] and 'ctf=1' in r['args'][-1] and 'capturelimit=3' in r['args'][-1], r['args'][-1])
        h = r['home']
        check('both flags at home, at two different bases', h[0]['state'] == 0 and h[1]['state'] == 0 and (h[0]['hx'], h[0]['hy']) != (h[1]['hx'], h[1]['hy']), h)
        check('the flags are their own things (red flag, blue flag), one each, standing at the bases',
              r['flagthings'] == [1, 1] and h[0]['athome'] == 1 and h[1]['athome'] == 1, (r['flagthings'], h))
        check('red player spawns on the red side', r['spawn']['red'] < r['spawn']['blue'], r['spawn'])
        check('touching the blue flag: player 1 carries it', r['warp1'] == 1 and r['taken']['state'] == 1 and r['taken']['carrier'] == 0, r['taken'])
        check('the taken flag: a ghost at its base and one over the carrier, none to touch',
              r['taken']['things'] == 2 and r['taken']['athome'] == 0, r['taken'])
        check('a capture at the red base: 1 capture, team score 1, the flag home',
              r['captured']['caps'] == 1 and r['captured']['score'] == 1 and r['captured']['flag']['state'] == 0, r['captured'])
        check('scoreboard: CTF, red 1, both flags home', r['board']['ctf'] and r['board']['scores'] == [1, 0] and r['board']['flags'] == [0, 0], r['board'])
        check('key boxes: every card before a flag is taken (deathmatch gives them all)', r['keys0'][:3] == [0, 1, 2], r['keys0'])
        check('carrying the blue flag: the blue box shows its skull, the others their cards', r['keys1'][:3] == [3, 1, 2], r['keys1'])
        check('after the capture: the cards again', r['keys2'][:3] == [0, 1, 2], r['keys2'])
        check('scoreboard tags the carrier', r['again']['state'] == 1 and r['carry'] == 2, (r['again'], r['carry']))
        check('the carrier dies: the flag drops, back home in 10 s',
              r['dropped']['state'] == 2 and 300 <= r['dropped']['ret'] <= 350, r['dropped'])
        check('a dropped flag goes home by itself', r['returned']['state'] == 0, r['returned'])
        r = page.evaluate(LIMEWAR_CTF)
        check('LIMEWAR Dwayne Go!: the bases swapped (red where the lava is, blue at the blue panels)',
              r['map3'] == {'red': [1288, -1288], 'blue': [-1288, 1288]}, r['map3'])
        check("LIMEWAR Too Far: the bases mirror each other (every start counts)",
              r['map5'] == {'red': [-1024, -832], 'blue': [1024, 832]}, r['map5'])
        check('a blue player: the red face background through the red-to-blue translation', r['hud'][3:] == [3, 1], r['hud'])
        shot = os.path.join(ROOT, 'work', 'teams-hud.png')
        page.locator('canvas').first.screenshot(path=shot)
        from PIL import Image
        im = Image.open(shot).convert('RGB')
        w, h = im.size
        blue = red = 0
        for y in range(0, int(h * 0.08)):
            for x in range(int(w * 0.75), w):
                pr, pg, pb = im.getpixel((x, y))
                if pb > 120 and pb > pr + 50:
                    blue += 1
                elif pr > 120 and pr > pb + 50:
                    red += 1
        os.remove(shot)
        check("the team scores at the top right: BLUE in blue (not the font's red)", blue > 20, {'blue px': blue, 'red px': red})
        r = page.evaluate(FLAGS_IWADS)
        d = r['doom1']
        check('shareware Doom CTF (keycards for skull keys): both flags at their bases and drawn',
              d['on'] == [1, 1] and d['red']['things'] == 1 and d['blue']['things'] == 1 and d['red']['athome'] == 1
              and d['blue']['athome'] == 1 and d['running'] and d['tic'] > 40, d)
        check('plain deathmatch: no flag things', r['dm']['on'] == [0, 0] and r['dm']['things'] == [0, 0] and r['dm']['athome'] == [0, 0], r['dm'])
        r = page.evaluate(CTF_LIMIT)
        check('capture limit 1: the capture ends the map', r['ok'], r)
    if 'bots' in only:
        r = page.evaluate(BOTS)
        bots = [c for c in r['carriers'] if c > 0]
        check('CTF bots take the other team\'s flag', len(bots) >= 1, r)
        print(f"     (in {r['secs']} s: carriers {r['carriers']}, captures {r['caps']}, flags returned by touch {r['returns']})", flush=True)
    if 'mut' in only:
        base = page.evaluate(MUT, 0)
        bt = base['things']
        check('plain map: no mutators, pistol start', base['eff'] == 0 and base['p0'][0] == 1, base)
        r = page.evaluate(MUT, 4)
        t = r['things']
        check('Rocket arena: fist and launcher, full rockets', r['p0'][0] == 4 and r['p0'][1] == (1 | 16) and r['p0'][2] == 50, r['p0'])
        check('Rocket arena: weapons are health bonuses, ammo armor bonuses',
              t[0] == 0 and t[1] == 0 and near(t[8], bt[8] + bt[0]) and near(t[9], bt[9] + bt[1]), (bt, t))
        check('Rocket arena: endless rockets', r['later'][2] == 50 and r['later'][6] == 50, r['later'])
        r = page.evaluate(MUT, 8)
        t = r['things']
        check('Super shotguns: fist and super shotgun, 20 shells', r['p0'][0] == 8 and r['p0'][1] == (1 | 256) and r['p0'][3] == 20, r['p0'])
        check('Super shotguns: weapons and ammo become shells', t[0] == 0 and near(t[10], bt[0] + bt[1]), (bt, t))
        r = page.evaluate(MUT, 16)
        t = r['things']
        check('Slappers only: fists', r['p0'][0] == 0 and r['p0'][1] == 1, r['p0'])
        check('Slappers only: weapons are berserk packs, ammo health bonuses',
              t[0] == 0 and t[1] == 0 and near(t[7], bt[7] + bt[0]) and near(t[8], bt[8] + bt[1]), (bt, t))
        r = page.evaluate(MUT, 1)
        t = r['things']
        check('Item randomizer: the same number of pickups, shuffled; monsters and scenery kept',
              near(sum(t[0:4]), sum(bt[0:4])) and t[0:4] != bt[0:4] and t[4] == bt[4] and t[5] == bt[5], (bt, t))
        r2 = page.evaluate(MUT, 1)
        check('Item randomizer: the same seed rolls the same level', r2['things'] == t, (t, r2['things']))
        r = page.evaluate(MUT, 2)
        t = r['things']
        check('Full randomizer: monsters and scenery change too', t[4] != bt[4] or t[5] != bt[5], (bt, t))
        check('Full randomizer: a random weapon on spawn', (r['p0'][1] & ~3) != 0, r['p0'])
        r = page.evaluate(MUT, 1 | 2 | 4 | 8)
        check('one of each group at a time (Full randomizer, Rocket arena)', r['eff'] == 2 | 4, r['eff'])
        r = page.evaluate(SINGLE)
        check('no mutators in single player', r['eff'] == 0 and r['raw'] == 4 and r['ready'] == 1 and r['net'] == 0, r)
    if 'split' in only:
        r = page.evaluate(SPLIT)
        check('splitscreen Team DM: teams blue, red; bots balance them', r['teams'] == [1, 0, 0, 1], r)
        check('splitscreen: player 1 blue, player 2 red', r['colours'][:2] == [4, 3], r['colours'])
        check('splitscreen scoreboard: a line per team', sorted(r['rows']) == ['0', '1'], r['rows'])
    if 'obit' in only:
        r = page.evaluate(OBIT)
        obit = lambda m: 'BOT 2' in m.upper() and "PEA SHOOTER" in m.upper()
        check('a pickup shows its message', r['pick1'] == 1 and r['pickmsg'] != '' and 'BOT' not in r['pickmsg'].upper(), r)
        check('you kill a bot: its obituary for you', r['kill1'] > 0 and obit(r['obit']), r['obit'])
        check("a pickup doesn't replace the obituary", r['pick2'] == 1 and r['afterpick'] == r['obit'], (r['pick2'], r['afterpick']))
        check('a CTF message replaces the obituary', r['warp'] == 1 and 'HAS THE BLUE FLAG' in r['ctf'].upper(), r['ctf'])
        check("an obituary doesn't replace the CTF message", r['kill2'] > 0 and r['afterkill'] == r['ctf'], (r['kill2'], r['afterkill']))
        r = page.evaluate(OBIT_SPLIT)
        check('splitscreen: both views show the obituary',
              r['kill'] > 0 and all('PEA SHOOTER' in v.upper() for v in r['views']), r)
        r = page.evaluate(OBIT_SINGLE)
        check('no obituaries in single player', r['kill'] > 0 and r['net'] == 0 and 'SUICIDES' not in r['msg'].upper(), r)
    if 'choco' in only:
        r = page.evaluate(CHOCO)
        check('Chocolate game: teams, CTF and mutators stay off in the engine', r['raw'][:8] == [0] * 8, r['raw'])
        check('Chocolate extra flags never pass -sdrules', '-sdrules' not in r['flags'], r)
        src = open(os.path.join(ROOT, 'src', 'shell', 'screens-choco.js'), encoding='utf-8').read()
        check('the Chocolate screens build no ShareDoom rules', 'rulesArgs' not in src and 'rules.js' not in src)



def face_colour(page, name):
    """The status bar face background's main colour (the face itself left out): the pixels of
    the box behind the face that are not the face's skin tones."""
    from PIL import Image
    from collections import Counter
    shot = os.path.join(ROOT, 'work', f'teams-face-{name}.png')
    page.locator('canvas').first.screenshot(path=shot)
    im = Image.open(shot).convert('RGB')
    os.remove(shot)
    w, h = im.size
    x0, x1, y0 = int(w * 0.455), int(w * 0.545), int(h * 0.85)
    c = Counter()
    for y in range(y0, h):
        for x in list(range(x0, x0 + max(2, (x1 - x0) // 8))) + list(range(x1 - max(2, (x1 - x0) // 8), x1)):
            p = im.getpixel((x, y))
            if max(p) > 30:
                c[p] += 1
    return c.most_common(1)[0][0] if c else None

# ---- online ---------------------------------------------------------------------------------------
def online_test(browser, verbose):
    import online as O    # (wrangler and the mock webhook; its ports come from the environment above)
    os.makedirs(os.path.join(ROOT, 'work'), exist_ok=True)
    hk = O.hook()
    proc, log = O.start_wrangler()
    base = f'http://127.0.0.1:{PORT}/index.html?test&server={O.SERVER}'
    TS = '(() => { const e = __shell.engine; const s = e && e.running && e.teamStatus(); return s ? Array.from(s) : null; })()'
    try:
        host = O.open_page(browser, base, verbose, 'host')
        host.evaluate("""(() => { const ui = __shell.onlineUI;
            ui.draft.game = { ...ui.draft.game, iwad: 'freedm', iwadSha1: null, commercial: false, episode: 'freedm', map: 1, mode: 'ctf', skill: 2, monsters: false, wads: [],
              rules: { ...(ui.draft.game.rules || {}), fraglimit: 0, timelimit: 0, capturelimit: 0, mutators: 4 } };
            ui.draft.botQuota = 2;
            return ui.host({ name: 'Test CTF', access: 'public', password: '' }); })()""")
        check('online: the host makes a CTF room', O.wait(host, '__shell.online.room && __shell.online.isHost && __shell.online.room.game.mode === "ctf"'))
        code = host.evaluate('__shell.online.room.code')
        joiner = O.open_page(browser, base, verbose, 'join')
        joiner.evaluate(f'__shell.onlineUI.join("{code.lower()}", "")')
        check('online: the joiner is in the lobby', O.wait(joiner, '__shell.online.room && __shell.online.room.members.length === 2 && __shell.onlineUI.inLobby()'))
        O.wait(joiner, '__shell.online.room.slots.map((s) => s.kind[0]).join("") === "hhbb"')
        teams_js = '[...document.querySelectorAll(".pslot")].map((e) => e.dataset.team ?? "-").join("")'
        O.wait(joiner, f'{teams_js} === "0101"', 5000)
        check('online lobby: the slots show their teams (red, blue; bots balance)', joiner.evaluate(teams_js) == '0101', joiner.evaluate(teams_js))
        row = joiner.evaluate('(() => { const it = __shell.menu.screen.panels().find((p) => p.id === "players").items.find((i) => i.id === "team-0"); return it ? [it.label, it.options.map((o) => o[1]).join(","), it.get()] : null; })()')
        check('online lobby: a Team choice for the joiner (Red, Blue in CTF)', row == ['Team', 'Red,Blue', 1], row)
        joiner.evaluate('__shell.menu.screen.panels().find((p) => p.id === "players").items.find((i) => i.id === "team-0").set(0)')
        check('online lobby: the joiner switches to red, the bots fill blue',
              O.wait(host, f'{teams_js} === "0011"', 8000) and O.wait(joiner, f'{teams_js} === "0011"', 8000), host.evaluate(teams_js))
        mut = host.evaluate('[...document.querySelectorAll("[data-panel=settings] .item")].map((e) => e.textContent).join("|")')
        check("online lobby: the Mutators dropdowns", host.evaluate("!!__shell.menu.screen.panels().find((p) => p.id === 'settings').items.find((i) => i.id === 'mut-loadout' && i.type === 'dropdown')"), mut[:200])
        joiner.evaluate('__shell.online.ready(true)')
        O.wait(host, '__shell.online.room.members.every((m) => m.ready)')
        host.evaluate('__shell.onlineUI.start()')
        started = O.wait(host, O.players_in(4), 60000) and O.wait(joiner, O.players_in(4), 60000)
        check('online: CTF with 2 people and 2 bots on both nodes', started)
        time.sleep(2)
        hs, js_ = host.evaluate(TS), joiner.evaluate(TS)
        check('online: the host\'s engine: CTF, Rocket arena, teams red, red, blue, blue',
              hs and hs[0:3] == [1, 1, 4] and hs[8:12] == [0, 0, 1, 1], hs and hs[:12])
        check('online: the joiner\'s engine has the same rules and teams', hs and js_ and js_[:12] == hs[:12], js_ and js_[:12])
        check('online: both see the flags at the same bases', hs and js_ and hs[24:40] == js_[24:40], (hs and hs[24:40], js_ and js_[24:40]))
        check('online: the flag things on both nodes', hs and js_ and hs[62:64] == js_[62:64] and min(hs[62:64]) >= 1, (hs and hs[62:64], js_ and js_[62:64]))
        check('online: both nodes spawn with the rocket launcher', hs and js_ and hs[40] == 4 and js_[44] == 4, (hs and hs[40:48], js_ and js_[40:48]))
        link = host.evaluate('__shell.onlineUI.inviteLink()')
        third = O.open_page(browser, link + '&test', verbose, 'link')
        ok3 = O.wait(third, '(() => { const o = ' + O.ONL + '; return o && o[2] === 1 && o[3] === 0; })()', 60000) and O.wait(third, O.players_in(4), 30000)
        check('online: a third page drops in (snapshot)', ok3)
        time.sleep(1)
        # a carried flag (state 1) moves with its carrier: compare its state and carrier, not where it is
        flag_same = lambda a, b: a[:2] == b[:2] and (a[0] == 1 or a[2:4] == b[2:4])
        same_snap = lambda a, b: bool(a and b) and a[:24] == b[:24] and flag_same(a[24:28], b[24:28]) \
            and a[62:64] == b[62:64] and a[31] == b[31] and a[39] == b[39]
        # (the drop-in page runs a few tics behind the host: a bot can take a flag between the two
        # reads, so read again until both pages show the same moment; the state hash checks sync)
        for _ in range(20):
            ts3, hs = third.evaluate(TS), host.evaluate(TS)
            if same_snap(ts3, hs):
                break
            time.sleep(0.25)
        hf, tf = face_colour(host, 'host'), face_colour(third, 'third')
        check('online: the face background in the team colour (host red; the blue dropper-in blue, not indigo)',
              hf and tf and hf[0] > 1.6 * max(hf[1], hf[2]) and tf[2] > 1.6 * max(tf[0], tf[1]), {'host': hf, 'third': tf})
        check('online: the snapshot carries the rules, teams and flags', bool(ts3 and hs) and ts3[:24] == hs[:24] and flag_same(ts3[24:28], hs[24:28]),
              (ts3 and ts3[:28], hs and hs[:28]))
        check('online: the snapshot carries the flag things', ts3 and hs and ts3[62:64] == hs[62:64] and ts3[31] == hs[31] and ts3[39] == hs[39],
              (ts3 and [ts3[31], ts3[39]] + ts3[62:64], hs and [hs[31], hs[39]] + hs[62:64]))
        for pg in (host, joiner, third):
            pg.evaluate(O.RECORD)
        time.sleep(4)
        same, why = O.compare([host, joiner, third], ['host', 'joiner', 'third'])
        check('online: all three nodes agree at the same game tics', same, why)
        ds = [pg.evaluate(O.NET)[7] for pg in (host, joiner, third)]
        check('online: no state-hash mismatch', all(d == 0 for d in ds), ds)
        errs = host.errors + joiner.errors + third.errors
        check('online: no page errors', not errs, errs[:1])
        host.evaluate('__shell.quitToTitle()')
        time.sleep(1)
    finally:
        O.stop(proc)
        log.close()
        hk.shutdown()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--only', default='tdm,ctf,bots,mut,split,choco,obit,online')
    ap.add_argument('--verbose', action='store_true')
    a = ap.parse_args()
    only = set(a.only.split(','))
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        b = launch(p)
        if only - {'online'}:
            page = new_page(b, viewport={'width': 960, 'height': 600})
            errors = []
            page.on('pageerror', lambda e: errors.append(e.stack or str(e)))
            if a.verbose:
                page.on('console', lambda m: print('   [page]', m.text[:200], flush=True))
            page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
            page.wait_for_function('window.__shell !== undefined', timeout=30000)
            time.sleep(2)
            page.evaluate(HELPERS)
            local_tests(page, only)
            check('no page errors', not errors, errors[0][:300] if errors else '')
            page.close()
        if 'online' in only:
            online_test(b, a.verbose)
        b.close()
    srv.shutdown()
    print('teams:', 'ALL PASS' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
