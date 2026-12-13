"""Randomizer and Ultra Nightmare test (headless; keys and menus are driven inside the page,
never on real hardware; the master server's /ghosts routes are stubbed in the page).

    SHAREDOOM_TEST_PORT=8807 "C:/Program Files/Python313/python.exe" tools/verify/rando.py

Randomizer: the Singleplayer entry sits above Add-ons / WADs and lists the IWADs without FreeDM
and LIMEWAR; a seed rolls the same layout every time, another seed another one; keys and
teleport destinations stay, no new permanent blockers (PsyDoomX's rules); E1M8's Barons and
MAP07's Mancubi stay killable and still trigger their floors; no Save/Load; a Doom 1 game asks
about Doom II's monsters and items (stand-ins: art and sounds from Freedoom 2 here, as the test
library has no Doom II), which then join the pool with registered Doom's (cyberdemon, plasma
rifle, BFG), every pooled type has all its frames, one draws, the megasphere and super shotgun
can be picked up, the super shotgun fires, its sounds are in the IWAD; plain Doom 1 is unchanged
(no stand-ins, no megasphere); a nightmare monster draws with PSX Doom's subtractive blend. Ultra Nightmare: no saves, death goes to the master server and back to
the first map, ghosts are fetched and drawn; a Randomizer run sends no spot and fetches no
ghosts; UN is not offered for a skirmish or multiplayer.
"""
import io, os, sys, time
from PIL import Image, ImageChops
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import serve, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

# types (engine/src/doom/info.h)
MT_VILE, MT_FATSO, MT_BRUISER, MT_BABY, MT_REVENANT = 3, 8, 15, 20, 5
MT_TROOP, MT_SPIDER, MT_CYBORG, MT_MEGA, MT_BFG9000, MT_PLASMAGUN, MT_SSG = 11, 19, 21, 62, 72, 76, 78
WP_SSG = 8
PROTECTED = {41, 47, 48, 49, 50, 51, 52}          # teleport destination, the six keys
MF_SOLID, MF_SHOOTABLE, MF_COUNTKILL = 2, 4, 0x400000

STUB = r"""
(() => {
  const real = window.fetch.bind(window);
  window.__ghostReq = [];
  window.__ghostList = [];
  window.fetch = (url, opts = {}) => {
    const u = String(url);
    if (!/\/ghosts(\/start)?(\?|$)/.test(u)) return real(url, opts);
    const body = opts.body ? JSON.parse(opts.body) : null;
    window.__ghostReq.push({ url: u, method: opts.method || 'GET', body });
    const reply = (j) => Promise.resolve(new Response(JSON.stringify(j), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    if (u.includes('/ghosts/start')) return reply({ token: '1.2.3' });
    if (opts.method === 'POST') return reply({ ok: true, stored: !body.rando, shown: true });
    return reply({ ghosts: window.__ghostList, deaths: window.__ghostList.length });
  };
})();
"""

HELPERS = r"""
window.__t = {
  w: (ms) => new Promise(r => setTimeout(r, ms)),
  kd: (c) => window.dispatchEvent(new KeyboardEvent('keydown', { code: c, bubbles: true })),
  ku: (c) => window.dispatchEvent(new KeyboardEvent('keyup', { code: c, bubbles: true })),
  async tap(c) { __t.kd(c); await __t.w(40); __t.ku(c); await __t.w(80); },
  m: () => __shell.menu,
  title: () => __shell.menu.screen?.title,
  labels: () => __shell.menu.items.map(it => it.label || it.text || it.type),
  async pickAt(i) { const m = __shell.menu; m.sel = i; await __t.tap('Enter'); await __t.w(400); },
  async pick(label) {
    const i = __shell.menu.items.findIndex(it => it.label === label);
    if (i < 0) throw new Error('no row ' + label + ' in ' + __t.title() + ': ' + __t.labels().join(','));
    await __t.pickAt(i);
  },
  async until(f, ms = 10000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (f()) return true; await __t.w(50); } return false; },
  async inLevel() { await __t.until(() => __shell.engine?.running && __shell.engine.status()[0] === 0 && __shell.engine.status()[4], 20000); await __t.w(800); },
  async game(iwadId, map, skill, opts) {
    const c = await import('/src/shell/catalog.js');
    const w = c.IWADS.find(x => x.id === iwadId);
    const ep = { ...w.episodes[0], map };
    __shell.menu.reset(__shell.menu.stack[0]);
    await __shell.startGame(w, ep, skill, opts);
    await __t.inLevel();
  },
  async toMain() { if (__shell.state !== 'title') { __shell.quitToTitle(); await __t.until(() => __shell.state === 'title'); await __t.w(1500); } __shell.menu.reset(__shell.menu.stack[0]); },
  sig: () => __shell.engine.randoDump().map(d => `${d.placed}>${d.type}@${d.x},${d.y}`).join(' '),
  pauseRows() { __shell.pause(); const r = __t.labels().concat(__shell.menu.items.map(it => it.text || '')); __shell.resume(); return r; },
};
"""

MENU = r"""
async () => {
  const t = __t, r = {};
  await t.toMain();
  await t.pick('Singleplayer');
  r.sp = t.labels();
  await t.pick('Randomizer');
  r.rando = t.labels();
  r.title = t.title();
  // Freedoom: Phase 1: its episodes, then the skill screen (with Ultra Nightmare)
  await t.pick('Freedoom: Phase 1');
  r.epTitle = t.title();
  r.eps = t.labels();
  await t.pickAt(0);
  r.skillTitle = t.title();
  r.skills = t.labels();
  await t.pickAt(2);
  // a Doom 1 game: the stand-ins question first
  r.prompt1 = t.title() === 'Randomizer' ? t.labels() : null;
  if (r.prompt1) await t.pick('No');
  await t.inLevel();
  r.args = __shell.current.args;
  r.status = __shell.engine.randoStatus();
  r.pause = t.pauseRows();
  r.saveRefused = !__shell.engine.save(1, 'X');
  return r;
}
"""

LAYOUT = r"""
async () => {
  const t = __t, r = {};
  await t.game('doom1', 3, 2, { rando: { seed: 1234 } });
  r.a = t.sig(); r.statusA = __shell.engine.randoStatus(); r.dumpA = __shell.engine.randoDump();
  r.poolA = __shell.engine.randoPool();
  await t.game('doom1', 3, 2, { rando: { seed: 1234 } });
  r.b = t.sig();
  await t.game('doom1', 3, 2, { rando: { seed: 999 } });
  r.c = t.sig();
  // a plain game is not randomized
  await t.game('doom1', 3, 2, {});
  r.plain = __shell.engine.randoDump(); r.plainStatus = __shell.engine.randoStatus();
  // E1M8: the Barons stay killable and still lower the floor
  await t.game('doom1', 8, 2, { rando: { seed: 77 } });
  r.e1m8 = __shell.engine.randoDump().filter(d => d.placed === 15);
  r.e1m8floor0 = __shell.engine.mod._sharedoom_test_tag666_floor();
  r.e1m8killed = __shell.engine.mod._sharedoom_test_kill_placed(15);
  await t.w(5000);
  r.e1m8floor1 = __shell.engine.mod._sharedoom_test_tag666_floor();
  // MAP07: the Mancubi
  await t.game('freedoom2', 7, 2, { rando: { seed: 77 } });
  r.map07 = __shell.engine.randoDump().filter(d => d.placed === 8 || d.placed === 20);
  r.map07floor0 = __shell.engine.mod._sharedoom_test_tag666_floor();
  r.map07killed = __shell.engine.mod._sharedoom_test_kill_placed(8);
  await t.w(5000);
  r.map07floor1 = __shell.engine.mod._sharedoom_test_tag666_floor();
  return r;
}
"""

FD2 = r"""
async () => {
  const t = __t, r = {};
  await t.toMain();
  await t.pick('Singleplayer');
  await t.pick('Randomizer');
  await t.pick('Doom Shareware');
  r.skillTitle = t.title();
  await t.pickAt(2);
  r.promptTitle = t.title();
  r.prompt = t.labels();
  await t.pick('Yes');
  await t.inLevel();
  // god mode: the Doom II monsters must not end the run before the checks below
  for (const ch of 'iddqd') { const k = ch.charCodeAt(0); __shell.engine.key(true, k, k); await t.w(30); __shell.engine.key(false, k, k); await t.w(30); }
  r.standins = __shell.current.standins;
  r.args = __shell.current.args;
  r.status = __shell.engine.randoStatus();
  r.pool = __shell.engine.randoPool();
  r.dump = __shell.engine.randoDump();
  r.log = __shell.engine.log.filter(l => /error|W_GetNum/i.test(l)).slice(0, 5);
  r.sounds = ['DSDSHTGN', 'DSDBOPN', 'DSDBLOAD', 'DSDBCLS', 'DSVILACT', 'DSSKESWG'].filter(n => !__shell.gameWads.lump(n));
  const names = new Set(__shell.gameWads.wads[0].lumps.map(l => l.name.slice(0, 4)));
  r.sprites = ['SHT2', 'SGN2', 'MEGA', 'SKEL', 'VILE', 'CYBR', 'SPID', 'PLSG', 'BFUG'].filter(n => !names.has(n));
  await t.w(1500);
  return r;
}
"""

PICKUPS = r"""
async () => {
  const t = __t, r = {}, eng = __shell.engine, m = eng.mod;
  // (in the level the FD2 run left: the Randomizer with stand-ins)
  r.health0 = eng.status()[28];
  r.mega = m._sharedoom_test_touch(62);
  r.ssg = m._sharedoom_test_touch(78);
  for (let i = 0; i < 3 && eng.status()[6] !== 8; i++) {
    if (await t.until(() => eng.status()[6] === 8, 1500)) break;
    eng.key(true, 0x33); await t.w(100); eng.key(false, 0x33);   // 3: the super shotgun
  }
  r.owned = eng.status()[7 + 8];
  r.ready = eng.status()[6];
  await t.w(600);
  r.shells0 = eng.status()[17];
  eng.key(true, 0x9d); await t.w(120); eng.key(false, 0x9d);
  await t.w(1200);
  r.shells1 = eng.status()[17];
  return r;
}
"""

PLAIN = r"""
async () => {
  const t = __t, r = {};
  await t.game('doom1', 1, 2, {});
  const eng = __shell.engine;
  r.args = __shell.current.args;
  r.status = eng.randoStatus();
  r.mega = eng.mod._sharedoom_test_touch(62);
  r.health = eng.status()[28];
  r.ssgLump = !!__shell.gameWads.lump('SHT2A0');
  return r;
}
"""

NIGHTMARE = r"""
async () => {
  const t = __t, r = {};
  await t.game('doom1', 1, 2, { rando: { seed: 4321 } });
  const eng = __shell.engine;
  await t.w(2500);            // (the starting weapon comes up, the view settles)
  r.spawned = eng.mod._sharedoom_test_spawn(11, 96);
  await t.w(500);
  return r;
}
"""

MUTATORS = r"""
async () => {
  const r = {}, t = __t;
  const L = await import('/src/shell/screens-local.js');
  const S = await import('/src/shell/settings.js');
  const N = await import('/src/online/session.js');
  const c = await import('/src/shell/catalog.js');
  // online: decided from the room's game alone, Freedoom 2's art on every node
  r.online = [N.standinsFor({ iwad: 'doom1', rules: { mutators: 8 } }), N.standinsFor({ iwad: 'doom', rules: { mutators: 2 } }),
    N.standinsFor({ iwad: 'doom1', rules: { mutators: 4 } }), N.standinsFor({ iwad: 'freedoom2', rules: { mutators: 8 } })];
  r.onlineSrc = __shell.standinSources(c.IWADS[0], { online: true }).map(s => s.file);
  r.onlineArgs = N.netArgs({ iwad: 'doom1', episode: 'doom1.e1', map: 1, mode: 'coop', skill: 2, rules: { mutators: 8 } },
    { host: true, slots: [{ kind: 'human' }], me: [0] });
  // splitscreen: Super shotguns on Doom Shareware hands out the super shotgun
  __shell.menu.reset(__shell.menu.stack[0]);
  await __shell.startLocal(L.localStart({ ...S.settings.local, players: 2, devices: ['kbd', 'pad0'], game: 'doom1:0', map: 1, mode: 'coop', skill: 2, monsters: true, side: false, mutators: 8 }));
  await t.until(() => __shell.engine?.running && __shell.engine.status()[0] === 0, 20000);
  await t.w(2000);
  r.localArgs = __shell.current.args;
  r.localReady = __shell.engine.status()[6];
  r.localSsg = __shell.engine.status()[7 + 8];
  __shell.quitToTitle();
  await t.w(1500);
  return r;
}
"""

FD2_NO = r"""
async () => {
  const t = __t, r = {};
  await t.toMain();
  await t.pick('Singleplayer');
  await t.pick('Randomizer');
  await t.pick('Doom Shareware');
  await t.pickAt(2);
  await t.pick('No');
  await t.inLevel();
  r.pool = __shell.engine.randoPool();
  r.status = __shell.engine.randoStatus();
  r.args = __shell.current.args;
  return r;
}
"""

UN = r"""
async () => {
  const t = __t, r = {}, c = await import('/src/shell/catalog.js');
  window.__ghostReq.length = 0;
  window.__ghostList = [{ name: 'VIO', x: 0, y: 0, angle: 0, secs: 272 }];
  await t.game('freedoom2', 3, c.UN_SKILL, {});
  r.args = __shell.current.args;
  await t.w(1500);
  const eng = __shell.engine;
  r.un = eng.unStatus();
  r.fetched = window.__ghostReq.filter(q => q.method === 'GET').map(q => q.url.replace(/^.*\/ghosts/, ''));
  r.pause = t.pauseRows();
  r.saveRefused = !eng.save(1, 'X');
  // a ghost right in front of the player: drawn, and its name shown
  const s = eng.status(), a = s[27] / 65536 * 2 * Math.PI;
  eng.ghostsClear();
  eng.ghostAdd(s[25] + Math.cos(a) * 96, s[26] + Math.sin(a) * 96, 'VIO - 4:32');
  const d0 = eng.unStatus();
  await t.w(1000);
  const d1 = eng.unStatus();
  r.drawn = d1[11] - d0[11]; r.names = d1[12] - d0[12];
  // names stay in the 3D view: never over the status bar (screen size 10) or the full-screen HUD (11)
  {
    const st = await import('/src/shell/settings.js'), was = st.settings.screenSize;
    r.nameClip = [];
    for (const size of [10, 11]) {
      st.update({ screenSize: size });
      await t.w(300);
      let low = 0, view = 0;
      for (let d = 20; d <= 160; d += 4) {
        eng.ghostsClear();
        eng.ghostAdd(s[25] + Math.cos(a) * d, s[26] + Math.sin(a) * d, 'VIO - 4:32');
        await t.w(80);
        const u = eng.unStatus();
        low = Math.max(low, u[13]); view = u[14];
      }
      r.nameClip.push([size, low, view]);
    }
    st.update({ screenSize: was });
    eng.ghostsClear();
    eng.ghostAdd(s[25] + Math.cos(a) * 96, s[26] + Math.sin(a) * 96, 'VIO - 4:32');
  }
  // death: reported, then back to MAP01
  await t.w(2500);
  r.killed = eng.mod._sharedoom_test_kill_player();
  await t.until(() => window.__ghostReq.some(q => q.method === 'POST' && q.url.endsWith('/ghosts')), 5000);
  r.post = window.__ghostReq.find(q => q.method === 'POST' && q.url.endsWith('/ghosts'))?.body;
  r.deadPos = [s[25], s[26]];
  await t.w(1500);
  eng.key(true, 32); await t.w(150); eng.key(false, 32);
  await t.until(() => eng.gameStatus()[2] === 1 && eng.status()[5] === 0, 8000);
  await t.w(1000);
  r.mapAfter = eng.gameStatus()[2];
  r.health = eng.status()[28];
  r.weapons = Array.from(eng.status().slice(7, 16));
  r.tokens = window.__ghostReq.filter(q => q.url.includes('/ghosts/start')).length;
  // the Randomizer with Ultra Nightmare: no spot sent, no ghosts fetched
  window.__ghostReq.length = 0;
  await t.game('freedoom2', 3, c.UN_SKILL, { rando: { seed: 5 } });
  await t.w(2000);
  const e2 = __shell.engine;
  r.rArgs = __shell.current.args;
  r.rFetched = window.__ghostReq.filter(q => q.method === 'GET').length;
  r.rPause = t.pauseRows();
  e2.mod._sharedoom_test_kill_player();
  await t.until(() => window.__ghostReq.some(q => q.method === 'POST' && q.url.endsWith('/ghosts')), 5000);
  r.rPost = window.__ghostReq.find(q => q.method === 'POST' && q.url.endsWith('/ghosts'))?.body;
  r.rGhostsHeld = e2.unStatus()[10];
  // not offered: a skirmish starts at once, multiplayer rules never carry -sdun
  const fdm = c.IWADS.find(w => w.id === 'freedm');
  r.skirmishArgs = c.gameArgs(fdm, fdm.episodes[0], c.UN_SKILL);
  r.dmArgs = c.gameArgs(c.IWADS[0], c.IWADS[0].episodes[1], c.UN_SKILL);
  r.rulesArgs = c.gameArgs(c.IWADS[2], c.IWADS[2].episodes[0], c.UN_SKILL, { rules: { mode: 'coop' } });
  r.skills = c.SKILLS.length;
  return r;
}
"""


def main():
    srv = serve()
    fails = []

    def check(name, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
        if not ok:
            fails.append(name)

    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': 1200, 'height': 800})
        page.add_init_script(STUB)
        page.add_init_script(HELPERS)
        errors = []
        page.on('pageerror', lambda e: errors.append(e.stack or str(e)))
        page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
        page.wait_for_function('window.__shell !== undefined', timeout=30000)
        time.sleep(2)

        r = page.evaluate(MENU)
        sp = r['sp']
        check('Randomizer sits right above Add-ons / WADs', 'Randomizer' in sp and sp.index('Randomizer') + 1 == sp.index('Add-ons / WADs'), sp)
        names = [x for x in r['rando'] if x in ('Doom Shareware', 'Freedoom: Phase 1', 'Freedoom: Phase 2', 'FreeDM', 'LIMEWAR')]
        check('Randomizer lists the IWADs without FreeDM and LIMEWAR', names == ['Doom Shareware', 'Freedoom: Phase 1', 'Freedoom: Phase 2'], r['rando'])
        check('episodes, then the skill screen', r['epTitle'] == 'Which Episode?' and r['skillTitle'] == 'Choose Skill Level', f"{r['epTitle']} / {r['skillTitle']}")
        sk = [x for x in r['skills'] if x not in ('gap', 'Back')]
        check('the skill screen offers Ultra Nightmare last', len(sk) == 6 and sk[5] in ('Ultra Nightmare!', 'Total mayhem!'), r['skills'])
        check("a Doom 1 game asks about Doom II's monsters and items", r['prompt1'] is not None and 'Include Doom II monsters and items?' in r['prompt1'], r['prompt1'])
        check('the game runs with the Randomizer', '-sdrando' in r['args'] and r['status'][0] == 1 and r['status'][4] > 0, (r['args'], r['status'][:7]))
        check('Randomizer: no Save/Load Game', 'Save Game' not in r['pause'] and 'Load Game' not in r['pause'], r['pause'])
        check('Randomizer: the seed shows on the pause menu', any(str(x).startswith('Seed ') for x in r['pause']), r['pause'][-1])
        check('Randomizer: the engine refuses a save', r['saveRefused'])

        r = page.evaluate(LAYOUT)
        check('same seed, same layout', r['a'] == r['b'] and len(r['a']) > 100)
        check('another seed, another layout', r['a'] != r['c'])
        check('a plain game is not randomized', r['plainStatus'][0] == 0 and all(d['placed'] == d['type'] for d in r['plain']))
        changed = [d for d in r['dumpA'] if d['placed'] != d['type']]
        check('the roll changed most things', len(changed) > len(r['dumpA']) // 2, f"{len(changed)}/{len(r['dumpA'])}")
        check('keys and teleport destinations stay', all(d['type'] == d['placed'] for d in r['dumpA'] if d['placed'] in PROTECTED)
              and any(d['placed'] in PROTECTED for d in r['dumpA']))
        blocker = lambda f: (f & MF_SOLID) and not (f & MF_SHOOTABLE)
        placed_flags = {d['placed']: d['flags'] for d in r['plain']}
        new_blockers = [d for d in changed if blocker(d['flags']) and d['placed'] in placed_flags and not blocker(placed_flags[d['placed']])]
        check('no new permanent blockers', not new_blockers, new_blockers[:3])
        check('pooled types have all their frames', r['statusA'][7] == 0 and r['statusA'][2] > 20, r['statusA'][:8])
        check('shareware pool without Doom II types', not ({MT_VILE, MT_FATSO, MT_BABY, MT_REVENANT} & set(r['poolA'])), r['poolA'])
        check('starting weapon granted', r['statusA'][8] > 0, r['statusA'][8])
        check('E1M8: the Barons stay, as monsters', len(r['e1m8']) >= 2 and all(d['flags'] & MF_COUNTKILL for d in r['e1m8']), [(d['type'], hex(d['flags'])) for d in r['e1m8']])
        check('E1M8: killing them lowers the floor', r['e1m8killed'] == len(r['e1m8']) and r['e1m8floor1'] < r['e1m8floor0'], (r['e1m8floor0'], r['e1m8floor1']))
        check('MAP07: the Mancubi and Arachnotrons stay, as monsters', len(r['map07']) >= 2 and all(d['flags'] & MF_COUNTKILL for d in r['map07']))
        check('MAP07: killing the Mancubi lowers the floor', r['map07killed'] > 0 and r['map07floor1'] < r['map07floor0'], (r['map07floor0'], r['map07floor1']))

        r = page.evaluate(FD2)
        check('Doom Shareware asks about Doom II after the skill', r['skillTitle'] == 'Choose Skill Level' and r['promptTitle'] == 'Randomizer'
              and 'Include Doom II monsters and items?' in r['prompt'] and 'Art and sounds from Freedoom: Phase 2' in r['prompt']
              and 'Yes' in r['prompt'] and 'No' in r['prompt'], r['prompt'])
        check('Yes: stand-ins from Freedoom 2, -sdstandins', r['standins'] == ['freedoom2.wad'] and '-sdstandins' in r['args'] and r['status'][14] == 1, (r['standins'], r['status'][14]))
        check('Yes: Doom II types join the pool', {MT_VILE, MT_FATSO, MT_BABY, MT_REVENANT, MT_MEGA, MT_SSG} <= set(r['pool']), r['pool'])
        check('Yes: registered Doom types join the shareware pool', {MT_CYBORG, MT_SPIDER, MT_PLASMAGUN, MT_BFG9000} <= set(r['pool']), r['pool'])
        check('Yes: sprites and sounds are in the IWAD', not r['sprites'] and not r['sounds'], (r['sprites'], r['sounds']))
        check('Yes: no engine errors', not r['log'], r['log'])
        check('Yes: every pooled type has all its frames', r['status'][7] == 0, r['status'][:8])
        extra = [d for d in r['dump'] if d['type'] in (MT_VILE, MT_FATSO, MT_BABY, MT_REVENANT)]
        check('Yes: Doom II monsters are in the level', len(extra) > 0, len(extra))
        before = Image.open(io.BytesIO(page.locator('#game canvas').first.screenshot())).convert('RGB')
        page.evaluate(f'__shell.engine.mod._sharedoom_test_spawn({MT_FATSO}, 96)')
        time.sleep(0.6)
        after = Image.open(io.BytesIO(page.locator('#game canvas').first.screenshot())).convert('RGB')
        diff = ImageChops.difference(before, after).convert('L')
        changed_px = sum(1 for v in diff.tobytes() if v > 24)
        check('Yes: a Mancubus draws', changed_px > 2000 and page.evaluate('__shell.engine.running'), changed_px)
        r = page.evaluate(PICKUPS)
        check('Yes: the megasphere can be picked up', r['mega'] == 200, (r['health0'], r['mega']))
        check('Yes: the super shotgun can be picked up and readied', r['ssg'] > 0 and r['owned'] == 1 and r['ready'] == WP_SSG, (r['ssg'], r['owned'], r['ready']))
        check('Yes: the super shotgun fires (two shells)', r['shells0'] - r['shells1'] == 2, (r['shells0'], r['shells1']))
        r2 = page.evaluate(FD2_NO)
        check('No: only Doom 1 types', not ({MT_VILE, MT_FATSO, MT_BABY, MT_REVENANT, MT_CYBORG} & set(r2['pool'])) and r2['status'][7] == 0)
        check('No: no stand-ins', '-sdstandins' not in r2['args'] and r2['status'][14] == 0, r2['status'][14])
        r = page.evaluate(MUTATORS)
        check('online: stand-ins from the room IWAD and mutators, Freedoom 2 only', r['online'] == [True, True, False, False]
              and r['onlineSrc'] == ['freedoom2.wad'] and '-sdstandins' in r['onlineArgs'], (r['online'], r['onlineSrc']))
        check('splitscreen Super shotguns on Doom 1: the super shotgun', '-sdstandins' in r['localArgs'] and r['localSsg'] == 1 and r['localReady'] == WP_SSG,
              (r['localReady'], r['localSsg']))
        r = page.evaluate(PLAIN)
        check('plain Doom 1: no stand-ins, no megasphere, no SSG art', '-sdstandins' not in r['args'] and r['status'][14] == 0
              and r['mega'] == -2 and r['health'] == 100 and not r['ssgLump'], (r['args'], r['mega'], r['health']))

        # a nightmare monster: PSX Doom's subtractive blend (the scene gets darker where it draws)
        r = page.evaluate(NIGHTMARE)
        shot = lambda: Image.open(io.BytesIO(page.locator('#game canvas').first.screenshot())).convert('RGB')
        base_img = shot()
        n0 = page.evaluate('__shell.engine.randoStatus()[15]')
        page.evaluate('__shell.engine.mod._sharedoom_test_trait(1)')
        time.sleep(0.6)
        night = shot()
        n1 = page.evaluate('__shell.engine.mod._sharedoom_test_trait(0), __shell.engine.randoStatus()[15]')
        time.sleep(0.6)
        n2 = page.evaluate('__shell.engine.randoStatus()[15]')
        diff = ImageChops.difference(base_img, night).convert('L')
        w, h = diff.size
        mask = [i for i, v in enumerate(diff.tobytes()) if v > 24 and 0.35 * w < i % w < 0.65 * w and 0.25 * h < i // w < 0.8 * h]
        lum = lambda im: [v for v in im.convert('L').tobytes()]
        lb, ln = lum(base_img), lum(night)
        darker = sum(1 for i in mask if ln[i] < lb[i])
        check('nightmare: drawn with the subtractive blend', r['spawned'] == 1 and n1 > n0 and n2 == n1, (n0, n1, n2))
        check('nightmare: it looks different, darker than the plain imp', len(mask) > 300 and darker > len(mask) * 0.8, (len(mask), darker))

        r = page.evaluate(UN)
        check('UN: Nightmare with -sdun', '-sdun' in r['args'] and r['args'][r['args'].index('-skill') + 1] == '5' and r['un'][0] == 1, r['args'])
        check('UN: no Save/Load Game, marker on the pause menu', 'Save Game' not in r['pause'] and 'Load Game' not in r['pause']
              and any('Ultra Nightmare' in str(x) for x in r['pause']), r['pause'])
        check('UN: the engine refuses a save', r['saveRefused'])
        check('UN: the map\'s ghosts are fetched at level start', r['fetched'] == ['?iwad=freedoom2&map=MAP03'] and r['un'][10] == 1, (r['fetched'], r['un'][10]))
        check('UN: a ghost in view is drawn, with its name', r['drawn'] > 0 and r['names'] > 0, (r['drawn'], r['names']))
        check('UN: names stay above the status bar and the HUD', all(0 < b <= 168 for _, b, _v in r['nameClip']), r['nameClip'])
        post = r['post'] or {}
        check('UN: death goes to the master server', r['killed'] == 1 and post.get('iwad') == 'freedoom2' and post.get('map') == 'MAP03'
              and abs(post.get('x', 1e9) - r['deadPos'][0]) < 64 and isinstance(post.get('secs'), int) and post.get('token') == '1.2.3' and 'rando' not in post, post)
        check('UN: death restarts at MAP01 with a new game\'s inventory', r['mapAfter'] == 1 and r['health'] == 100 and r['weapons'][2:] == [0] * 7, (r['mapAfter'], r['health'], r['weapons']))
        check('UN: a new run gets a new token', r['tokens'] >= 1, r['tokens'])
        check('UN + Randomizer: allowed together', '-sdun' in r['rArgs'] and '-sdrando' in r['rArgs'] and 'Save Game' not in r['rPause'])
        rp = r['rPost'] or {}
        check('UN + Randomizer: no ghosts fetched, none held', r['rFetched'] == 0 and r['rGhostsHeld'] == 0, (r['rFetched'], r['rGhostsHeld']))
        check('UN + Randomizer: the death is marked rando, with no spot', rp.get('rando') is True and 'x' not in rp and 'y' not in rp, rp)
        check('UN not offered for a skirmish or multiplayer', '-sdun' not in r['skirmishArgs'] and '-sdun' not in r['dmArgs'] and '-sdun' not in r['rulesArgs']
              and r['skills'] == 5, (r['skirmishArgs'], r['rulesArgs']))
        check('no page errors', not errors, errors[0][:300] if errors else '')
        b.close()
    srv.shutdown()
    print('rando:', 'ALL PASS' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
