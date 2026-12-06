"""The README's pictures (docs/media/): the title in the menu font and the screenshots.

    "C:/Program Files/Python313/python.exe" tools/gen_readme_media.py [scene ...]
    "C:/Program Files/Python313/python.exe" tools/gen_readme_media.py --list

Needs dist/engine/ (tools/build_engine.ps1) and Playwright. Everything runs in headless
Chromium through tools/verify/browser.py (nolock.js: no pointer lock, keyboard lock or full
screen ever reaches the machine). Static server on SHAREDOOM_TEST_PORT (default 8836).

Only Freedoom, FreeDM and LIMEWAR are shown: the settings below turn the Doom 1 look off and
use the Freedoom theme and title, so no id Software art from doom1.wad ends up in the public
repository's pictures.

The title (sharedoom-title.png, sharedoom-title@2x.png) is the shell's own logo,
theme.js bigText('ShareDoom'), as the main menu draws it, in the shell's red text ramp (the
colour of Doom's own menu font) on a transparent background, scaled up by whole pixels. It uses
the Freedoom theme's DBIGFONT (freedoom2.wad, BSD license) and not the Doom theme's font, which
is cut from the menu pictures in doom1.wad (id Software's shareware): doom1.wad may only be
passed on unmodified, so pictures made from its art stay out of the repository.

High Scores (high-scores) reads a local master server: `wrangler dev` in server/ (never the real
one), named by SHAREDOOM_SCORES_SERVER (e.g. http://127.0.0.1:8861). An empty one is filled with
made-up rows first: --seed-scores takes a start token per row, waits until the longest time
claimed has passed (the server checks times against the tokens, about 4 minutes), then posts them.
Freedoom and FreeDM rows only (each row shows its game's TITLEPIC).

Each screenshot is kept under about 400 KB: a 256-colour PNG when that is close enough to the
original (game frames are 256 colours anyway), else WebP.
"""
import argparse, base64, functools, http.server, io, json, os, sys, threading, time, urllib.parse, urllib.request
from PIL import Image
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
VERIFY = os.path.join(HERE, 'verify')
sys.path.insert(0, VERIFY)
from browser import launch, new_page  # noqa: E402

PORT = int(os.environ.get('SHAREDOOM_TEST_PORT', '8836'))
SCORES = os.environ.get('SHAREDOOM_SCORES_SERVER', '').rstrip('/')
OUT = os.path.join(ROOT, 'docs', 'media')
LIMIT = 400 * 1024

DESKTOP = dict(viewport={'width': 1280, 'height': 720})
PHONE = dict(viewport={'width': 844, 'height': 390}, device_scale_factor=2, is_mobile=True, has_touch=True)

# The settings every page starts with (validated by src/shell/settings.js; the rest are defaults).
SETTINGS = {
    'version': 3, 'name': 'Ash', 'theme': 'freedoom', 'titleIwad': 'freedoom2',
    'doom1Overlay': False, 'music': 'freedoom', 'uiSounds': False, 'sfxVolume': 0, 'musicVolume': 0,
    'lastGame': {'iwad': 'freedoom2', 'episode': 0, 'skill': 2},
    'local': {'players': 4, 'devices': ['kbd', 'pad0', 'pad1', 'pad2'], 'names': ['Ash', 'Max', 'Sam', 'Kim'],
              'game': 'freedoom2:0', 'map': 1, 'mode': 'coop', 'skill': 2, 'monsters': True,
              'fraglimit': 0, 'timelimit': 0, 'side': False, 'bots': 0, 'botskill': 1},
}

HELPERS = r"""
window.__m = {
  w: (ms) => new Promise((r) => setTimeout(r, ms)),
  kd: (c) => window.dispatchEvent(new KeyboardEvent('keydown', { code: c, key: c, bubbles: true })),
  ku: (c) => window.dispatchEvent(new KeyboardEvent('keyup', { code: c, key: c, bubbles: true })),
  async hold(codes, ms) { codes.forEach(__m.kd); await __m.w(ms); codes.forEach(__m.ku); await __m.w(60); },
  async tap(c) { await __m.hold([c], 70); await __m.w(250); },
  item: (re) => __shell.menu.items.find((i) => re.test(i.label || '')),
  async open(re, ms = 400) { const i = __m.item(re); if (!i) throw new Error('no item ' + re); i.run(); await __m.w(ms); },
  root() { __shell.menu.reset(__shell.menu.stack[0]); },
  async waitFor(fn, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await __m.w(200); } return false; },
  playing: () => !!(__shell.engine?.running && __shell.engine.gameStatus()[0] === 0),
  ps: (i) => Array.from(__shell.engine.playerStatus(i)),
};
"""

# ---------------------------------------------------------------------------- the title

TITLE_JS = r"""
async () => {
  const T = await import('/src/shell/theme.js');
  const t = await T.loadTheme('freedoom');
  const c = t.bigText('ShareDoom', { color: 'red' });
  return { w: c.width, h: c.height, png: c.toDataURL('image/png') };
}
"""


def gen_title(page):
    r = page.evaluate(TITLE_JS)
    img = Image.open(io.BytesIO(base64.b64decode(r['png'].split(',', 1)[1]))).convert('RGBA')
    img = img.crop(img.getbbox())
    for scale, name in ((5, 'sharedoom-title.png'), (10, 'sharedoom-title@2x.png')):
        big = img.resize((img.width * scale, img.height * scale), Image.NEAREST)
        big.save(os.path.join(OUT, name), optimize=True)
        print(f'  {name}: {big.width}x{big.height} (font {r["w"]}x{r["h"]} at {scale}x)')


# ---------------------------------------------------------------------------- scenes
# name: (size, extra init scripts, JS run in the page; returns when the picture is ready)

SCENES = {}


def scene(name, size=DESKTOP, init=(), url='', pick=None):
    """pick(page) -> PNG bytes: chooses the moment itself (else a screenshot once the JS returns)."""
    def deco(js):
        SCENES[name] = (size, init, js, url, pick)
        return js
    return deco


GAME = r"""
window.__g = {
  async iwad(id) { return (await import('/src/shell/catalog.js')).iwadById(id); },
  // a plain game from the shell's own start (Singleplayer > game > skill), at a chosen map
  async start(id, map, skill = 2, ep = 0) {
    const w = await __g.iwad(id);
    __m.root();
    await __shell.startGame(w, { ...w.episodes[ep], map }, skill);
    await __m.waitFor(__m.playing, 30000);
    await __m.w(800);
  },
  // the FreeDM skirmish as Singleplayer > FreeDM starts it (three bots, 25 frags or 10 minutes)
  async skirmish(id = 'freedm', ep = 0, map = 1) {
    const w = await __g.iwad(id);
    __m.root();
    await __shell.startGame(w, { ...w.episodes[ep], map }, 0);
    await __m.waitFor(__m.playing, 30000);
    await __m.w(800);
  },
  async local(setup) {
    const L = await import('/src/shell/screens-local.js');
    const S = await import('/src/shell/settings.js');
    __m.root();
    await __shell.startLocal(L.localStart({ ...S.settings.local, ...setup }));
    await __m.waitFor(__m.playing, 30000);
    await __m.w(800);
  },
  // walk, turn (mouse units) and fire as the player would (keys and mouse go through the shell)
  async turn(dx) { __shell.engine.mouseMove(dx, 0); await __m.w(120); },
  async walk(ms, keys = ['KeyW']) { await __m.hold(keys, ms); },
};
"""

# ---- menus

scene('menu-main')(r"""async () => { await __m.w(3000); }""")

scene('menu-main-phone', PHONE)(r"""async () => { await __m.w(3000); }""")

scene('menu-singleplayer')(r"""async () => { await __m.open(/^Singleplayer$/, 1200); }""")

scene('menu-video-crt')(r"""async () => {
  const S = await import('/src/shell/settings.js');
  S.update({ crtPreset: 'crt', crtScan: 'med', crtCurve: 'light', crtMask: 'aperture', crtGlow: 'low' });
  await __m.open(/^Options$/); await __m.open(/^Video$/, 800);
  const m = __shell.menu, i = m.items.findIndex((x) => x.label === 'CRT filter');
  if (i >= 0) m.select(i, false);
  await __m.w(1500);
}""")

# a guest in Max's LIMEWAR room: four slots (Max, Sam, this player, a bot),
# chat, the map preview and the room's settings
LOBBY = r"""async () => {
  const ui = __shell.onlineUI; __shell.menu.push(ui.multiplayer());
  __fake.nextGame = { iwad: 'freedm', episode: 'limewar', map: 1, mapName: 'MAP01 Hangway', mode: 'dm',
    wads: [{ sha1: 'aa', name: 'LIMEWAR.WAD', size: 1, title: 'LIMEWAR', source: 'catalog', catalogId: 'limewar' }],
    monsters: false, rules: { fraglimit: 25, timelimit: 10 } };
  await ui.join('K7RQ2M', ''); await __m.w(500);
  __fake.patch((r) => { r.name = "Max's LIMEWAR"; r.botQuota = 1; r.members[0].name = 'Max'; });
  const sam = __fake.addMember('Sam'); await __m.w(200);
  __fake.say('h0', 'limewar time'); await __m.w(150);
  __fake.say(sam, 'hangway again?'); await __m.w(150);
  __fake.say('h0', 'first to 25, bot fills the last slot'); await __m.w(150);
  __fake.say(sam, 'ready'); await __m.w(2500);
}"""
scene('lobby')(LOBBY)
scene('lobby-phone', PHONE)(LOBBY)

# Find game: rooms of the bundled games only (no Doom Shareware art in the pictures)
scene('find-game')(r"""async () => {
  const lw = { sha1: 'aa', name: 'LIMEWAR.WAD', size: 1, title: 'LIMEWAR', source: 'catalog', catalogId: 'limewar' };
  const gw = { sha1: 'cc', name: 'GREENWAR.WAD', size: 1, title: 'Green War', source: 'catalog', catalogId: 'greenwar' };
  const ui = __shell.onlineUI; __shell.menu.push(ui.multiplayer());
  const set = () => { __fake.rooms = [
    { code: 'K7RQ2M', name: "Max's LIMEWAR", hostName: 'Max', country: 'NL', hostRtt: 20, players: 3, maxPlayers: 4, access: 'public',
      inGame: true, customWads: false, game: { iwad: 'freedm', episode: 'limewar', map: 3, mapName: 'MAP03 Dwayne Go!', mode: 'dm', wads: [lw] } },
    { code: 'ZX4H8P', name: 'Co-op night', hostName: 'Sam', country: 'US', hostRtt: 80, players: 2, maxPlayers: 4, access: 'password',
      inGame: true, customWads: false, game: { iwad: 'freedoom2', episode: 'freedoom2', map: 7, mapName: 'MAP07', mode: 'coop', wads: [] } },
    { code: 'M3NBVC', name: 'Green War duel', hostName: 'Lou', country: 'GB', hostRtt: 35, players: 1, maxPlayers: 4, access: 'public',
      inGame: false, customWads: false, game: { iwad: 'freedoom2', episode: 'freedoom2', map: 1, mapName: 'MAP01', mode: 'dm', wads: [gw] } },
    { code: 'Q9WERT', name: 'FreeDM all night', hostName: 'Kim', country: 'DE', hostRtt: 60, players: 4, maxPlayers: 4, access: 'public',
      inGame: true, customWads: false, game: { iwad: 'freedm', episode: 'freedm', map: 12, mapName: 'MAP12', mode: 'dm', wads: [] } },
    { code: 'B2CDFG', name: 'Phase 1 run', hostName: 'Lee', country: 'CA', hostRtt: 110, players: 1, maxPlayers: 4, access: 'invite',
      inGame: false, customWads: false, game: { iwad: 'freedoom1', episode: 'freedoom1.e1', map: 1, mapName: 'E1M1', mode: 'coop', wads: [] } },
  ]; };
  if (window.__fake) set();
  await __m.open(/^Find game$/, 200);
  if (window.__fake) set();
  await __m.w(2500);
}""")

# Chocolate Doom servers from a made-up list (the relay's /servers is answered in the page by
# route() below; ?relay= points at a closed local port, so no real relay or server is reached)
CHOCO_SERVERS = {
    'now': 0, 'master': 'master.chocolate-doom.org:2342',
    'servers': [
        {'addr': '203.0.113.10:2342', 'name': 'Doom II coop, all welcome', 'state': 0, 'players': 2, 'max': 4, 'gamemode': 2,
         'gamemission': 1, 'version': 'Crispy Doom 7.1.0', 'protocol': 'CHOCOLATE_DOOM_0', 'firstSeen': -3 * 3600e3},
        {'addr': '198.51.100.7:2342', 'name': 'Midnight deathmatch', 'state': 2, 'players': 4, 'max': 4, 'gamemode': 2,
         'gamemission': 1, 'version': 'Chocolate Doom 3.1.0', 'protocol': 'CHOCOLATE_DOOM_0', 'firstSeen': -26 * 3600e3},
        {'addr': '192.0.2.44:2342', 'name': 'Plutonia pain', 'state': 0, 'players': 1, 'max': 4, 'gamemode': 2,
         'gamemission': 3, 'version': 'Woof 15.0.0', 'protocol': 'CHOCOLATE_DOOM_0', 'firstSeen': -50 * 60e3},
        {'addr': '203.0.113.99:2342', 'name': 'TNT speedruns', 'state': 0, 'players': 0, 'max': 4, 'gamemode': 4,
         'gamemission': 2, 'version': 'Crispy Doom 7.0.0', 'protocol': 'CHOCOLATE_DOOM_0', 'firstSeen': -7 * 24 * 3600e3},
        {'addr': '198.51.100.21:2342', 'name': 'Chocolate Doom server', 'state': 0, 'players': 0, 'max': 4, 'gamemode': 4,
         'gamemission': 1, 'version': 'Chocolate Doom 3.1.0', 'protocol': 'CHOCOLATE_DOOM_0', 'firstSeen': -5 * 3600e3},
    ],
}

scene('chocolate-servers', url='&relay=ws://127.0.0.1:9&chocopin=192.0.2.1:2342')(r"""async () => {
  await __m.open(/^Multiplayer$/, 200);
  await __m.open(/^Chocolate Doom Servers$/, 2500);
  const st = __shell.choco.st;
  const ping = { '203.0.113.10:2342': 38, '198.51.100.7:2342': 74, '192.0.2.44:2342': 121, '203.0.113.99:2342': 56, '198.51.100.21:2342': 92 };
  st.rows = new Map(Object.entries(ping).map(([a, p]) => [a, { ping: p }]));
  st.error = '';
  __shell.menu.render();
  await __m.w(1500);
}""")

scene('wads')(r"""async () => {
  await __m.open(/^Singleplayer$/, 300);
  await __m.open(/wad/i, 2500);
}""")

# Load Game: three saves of a Freedoom: Phase 2 run, made through the pause menu's Save Game
scene('saves')(r"""async () => {
  const pick = async (what) => {
    const m = __shell.menu;
    const i = m.items.findIndex((it) => (typeof what === 'number' ? it.saveSlot === what : it.label === what));
    if (i < 0) throw new Error('no row ' + what);
    m.select(i, false); m.sel = i; await __m.tap('Enter'); await __m.w(400);
  };
  const save = async (slot, name) => {
    __shell.pause(); await __m.w(300);
    await pick('Save Game'); await pick(slot);
    const input = __shell.menu.root.querySelector('.item[data-i="0"] input');
    if (name && input) { input.value = name; input.dispatchEvent(new Event('input')); input.blur(); }
    await pick('Save');
    await __m.waitFor(() => __shell.state === 'game', 8000); await __m.w(400);
  };
  for (const [map, slot, name] of [[1, 0, ''], [4, 1, ''], [11, 2, '']]) {
    await __g.start('freedoom2', map);
    await __m.w(1500);
    await save(slot, name);
  }
  __shell.pause(); await __m.w(300);
  await pick('Load Game'); await __m.w(1200);
}""")

# Main menu > High Scores: the Levels table from the local master server (SCORES, seeded below)
scene('high-scores', url=f'&server={SCORES}' if SCORES else '')(r"""async () => {
  if (!new URLSearchParams(location.search).get('server')) throw new Error('high-scores needs SHAREDOOM_SCORES_SERVER');
  await __m.open(/^High Scores$/, 4000);
  __shell.menu.render(); await __m.w(1500);   // (the rows' title pictures, loaded by now)
}""")

# ---- gameplay

# MAP04 on Ultra-Violence: a monster comes down the hall at the start; fire as it gets close
scene('play-freedoom2')(r"""async () => {
  await __g.start('freedoom2', 4, 3);
  await __m.w(3200);
  __m.kd('ControlLeft'); await __m.w(180);
}""")


def still(page):
    """A screenshot of a held frame: the engine paused for a moment (no menu), so the picture is
    one whole frame (a capture taken while a frame is being drawn can come out patchy)."""
    playing = page.evaluate("() => !!(__shell.engine?.running && __shell.state === 'game')")
    if not playing:
        return page.screenshot()
    page.evaluate("() => __shell.engine.setPaused(true)")
    time.sleep(0.25)
    shot = page.screenshot()
    page.evaluate("() => __shell.engine.setPaused(false)")
    return shot


def alive(page):
    return page.evaluate("""() => { const b = __shell.engine?.scoreboard(); const p = b && b.players[b.consoleplayer];
        return !!(p && p.alive && p.health > 20); }""")


def tinted(png):
    """A pain or pickup flash (the whole picture red or gold)."""
    from PIL import ImageStat
    r, g, b = ImageStat.Stat(Image.open(io.BytesIO(png)).convert('RGB')).mean
    return r > 1.35 * g + 4 or g > 1.35 * r + 4


def best_motion(page, secs, box=(0.05, 0.08, 0.95, 0.62), after=None):
    """The busiest moment in the view over secs seconds: the player stands still, so what changes
    between two frames 0.15 s apart is what moves in front of it (bots, rockets, plasma). Only
    moments with the player alive count, and no flashes (a change over most of the view is the
    palette, not a bot); a dead player respawns (Use)."""
    from PIL import ImageChops
    best, best_score = None, -1
    t_end = time.time() + secs
    while time.time() < t_end:
        if not alive(page):
            page.evaluate("async () => { await __m.tap('Space'); }")
            time.sleep(0.8)
            continue
        a = page.screenshot()
        time.sleep(0.15)
        b = page.screenshot()
        ia, ib = Image.open(io.BytesIO(a)).convert('L'), Image.open(io.BytesIO(b)).convert('L')
        w, h = ia.size
        r = tuple(int(v) for v in (box[0] * w, box[1] * h, box[2] * w, box[3] * h))
        d = ImageChops.difference(ia.crop(r), ib.crop(r)).point(lambda v: 255 if v > 24 else 0)
        score = d.histogram()[255]
        area = (r[2] - r[0]) * (r[3] - r[1])
        if best_score < score < 0.15 * area and not tinted(b) and alive(page):
            shot = after(page) if after else still(page)
            if not tinted(shot):
                best, best_score = shot, score
        time.sleep(0.3)
    print(f'  busiest frame: {best_score} changed pixels')
    return best


def board_shot(page):
    page.evaluate("async () => { await __m.tap('F1'); await __m.w(700); }")
    shot = page.screenshot()
    page.evaluate("async () => { await __m.tap('F1'); await __m.w(200); }")
    return shot


# FreeDM MAP01, three Hard bots: the busiest of 90 seconds
scene('skirmish-freedm', pick=lambda page: best_motion(page, 90))(r"""async () => {
  const S = await import('/src/shell/settings.js'); S.update({ botSkill: 2 });
  await __g.skirmish('freedm', 0, 1);
  await __m.w(4000);
}""")

scene('splitscreen-4p')(r"""async () => {
  for (const i of [0, 1, 2]) __padConnect(i);
  await __g.local({ players: 4, game: 'freedoom2:0', map: 4, mode: 'coop', skill: 3, monsters: true });
  await __m.w(3000);
}""")

# F1 over a FreeDM skirmish (MAP07) once frags are in: the board on a busy moment. (Not LIMEWAR:
# its RSKY1 sky comes from The Master Levels, id Software's art.)
scene('scoreboard', pick=lambda page: best_motion(page, 25, after=board_shot))(r"""async () => {
  const S = await import('/src/shell/settings.js'); S.update({ botSkill: 2 });
  await __g.skirmish('freedm', 0, 7);
  await __m.w(50000);
}""")

scene('crt')(r"""async () => {
  const S = await import('/src/shell/settings.js');
  S.update({ crtPreset: 'glow', crtScan: 'med', crtCurve: 'light', crtMask: 'aperture', crtGlow: 'low' });
  await __g.start('freedoom2', 11, 3);
  await __m.w(1800);
}""")

scene('play-phone', PHONE)(r"""async () => {
  await __g.start('freedoom2', 9, 3);
  await __m.w(2000);
}""")


# ---------------------------------------------------------------------------- High Scores rows
# (name, iwad, map, skill, time s, par s, kills, items, secrets); un: skill 4
SEED_LEVELS = [
    ('Ash', 'freedoom2', 'MAP01', 3, 41, 30, 100, 86, 50), ('Kim', 'freedoom2', 'MAP01', 4, 29, 30, 92, 71, 0),
    ('Sam', 'freedoom2', 'MAP01', 2, 58, 30, 100, 100, 100), ('Lou', 'freedoom2', 'MAP02', 3, 96, 90, 88, 64, 33),
    ('Max', 'freedoom2', 'MAP02', 3, 132, 90, 100, 92, 66), ('Rin', 'freedoom2', 'MAP03', 4, 118, 120, 76, 40, 0),
    ('Ash', 'freedoom2', 'MAP03', 3, 171, 120, 100, 81, 100), ('Lee', 'freedoom2', 'MAP04', 2, 204, 120, 95, 77, 50),
    ('Theo', 'freedoom1', 'E1M1', 3, 33, 30, 100, 90, 66), ('Nia', 'freedoom1', 'E1M1', 2, 47, 30, 100, 100, 100),
    ('Sam', 'freedoom1', 'E1M2', 3, 88, 75, 91, 70, 33), ('Kim', 'freedoom1', 'E1M3', 4, 109, 120, 84, 52, 0),
    ('Jo', 'freedoom1', 'E1M4', 3, 162, 90, 100, 88, 75), ('Max', 'freedoom1', 'E1M5', 1, 219, 165, 100, 95, 100),
]
SEED_UN = [
    ('Rin', 'freedoom2', 'MAP01', 4, 37, 30, 81, 57, 0), ('Kim', 'freedoom2', 'MAP02', 4, 121, 90, 73, 45, 0),
    ('Theo', 'freedoom1', 'E1M1', 4, 44, 30, 88, 62, 33), ('Ash', 'freedoom1', 'E1M2', 4, 140, 75, 79, 50, 0),
]
# (name, iwad, map, frags, deaths, win, secs)
SEED_DM = [
    ('Kim', 'freedm', 'MAP01', 25, 9, True, 212), ('Ash', 'freedm', 'MAP01', 18, 14, False, 212),
    ('Sam', 'freedm', 'MAP07', 25, 12, True, 236), ('Kim', 'freedm', 'MAP07', 21, 10, False, 236),
    ('Lou', 'freedm', 'MAP03', 25, 17, True, 198), ('Max', 'freedm', 'MAP03', 12, 19, False, 198),
    ('Kim', 'freedm', 'MAP12', 25, 7, True, 174), ('Rin', 'freedm', 'MAP12', 15, 16, False, 174),
    ('Ash', 'freedm', 'MAP05', 25, 11, True, 225), ('Theo', 'freedm', 'MAP05', 9, 22, False, 225),
    ('Lee', 'freedm', 'MAP09', 14, 18, False, 240), ('Sam', 'freedm', 'MAP09', 25, 15, True, 240),
]


def seed_scores(server):
    """Made-up rows into a local master server (never anything but localhost)."""
    host = urllib.parse.urlparse(server).hostname
    if host not in ('127.0.0.1', 'localhost'):
        sys.exit('--seed-scores: local servers only')
    origin = f'http://127.0.0.1:{PORT}'

    def post(path, body):
        req = urllib.request.Request(server + path, data=json.dumps(body).encode(), method='POST',
                                     headers={'Content-Type': 'application/json', 'Origin': origin})
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.loads(r.read() or b'{}')
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b'{}')

    rows = [dict(kind='level', name=n, iwad=w, map=m, skill=sk, time=t * 35, par=p, kills=k, items=i, secrets=sc)
            for n, w, m, sk, t, p, k, i, sc in SEED_LEVELS]
    rows += [dict(kind='level', un=True, name=n, iwad=w, map=m, skill=sk, time=t * 35, par=p, kills=k, items=i, secrets=sc)
             for n, w, m, sk, t, p, k, i, sc in SEED_UN]
    rows += [dict(kind='dm', name=n, iwad=w, map=m, frags=f, deaths=d, win=win, secs=secs)
             for n, w, m, f, d, win, secs in SEED_DM]
    for r in rows:
        st, j = post('/scores/start', {'iwad': r['iwad']})
        if st != 200:
            sys.exit(f'/scores/start: {st} {j}')
        r['token'] = j['token']
    wait = max(r.get('secs') or r['time'] / 35 for r in rows) + 2
    print(f'  {len(rows)} tokens; waiting {wait:.0f} s')
    time.sleep(wait)
    for r in rows:
        st, j = post('/scores', r)
        if st != 200:
            print(f'  refused: {r["name"]} {r["iwad"]} {r["map"]}: {st} {j}')
    print('  seeded')


# ---------------------------------------------------------------------------- output

def save(png_bytes, name):
    img = Image.open(io.BytesIO(png_bytes)).convert('RGB')
    base = os.path.join(OUT, name)
    for ext in ('.png', '.webp'):
        if os.path.exists(base + ext):
            os.remove(base + ext)
    buf = io.BytesIO()
    img.save(buf, 'PNG', optimize=True)
    if buf.tell() > LIMIT:
        buf = io.BytesIO()
        img.quantize(256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).save(buf, 'PNG', optimize=True)
    ext = '.png'
    if buf.tell() > LIMIT:
        for q in (90, 85, 80, 75):
            buf = io.BytesIO()
            img.save(buf, 'WEBP', quality=q, method=6)
            if buf.tell() <= LIMIT:
                break
        ext = '.webp'
    with open(base + ext, 'wb') as f:
        f.write(buf.getvalue())
    print(f'  {name}{ext}: {img.width}x{img.height}, {buf.tell() // 1024} KB')


class Quiet(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      '.wasm': 'application/wasm', '.js': 'text/javascript', '.mjs': 'text/javascript'}

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, *a):
        pass


def settings_script(extra=None):
    s = {**SETTINGS, **(extra or {})}
    return f"localStorage.setItem('sharedoom:settings', {json.dumps(json.dumps(s))});"


def route(r):
    """Only the local servers: the fake relay list is answered here, anything else on the network is refused."""
    url = r.request.url
    if url.startswith(f'http://127.0.0.1:{PORT}/') or (SCORES and url.startswith(SCORES + '/scores')):
        return r.continue_()
    if url.startswith('http://127.0.0.1:9/servers'):
        return r.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'},
                         body=json.dumps(fake_servers()))
    return r.abort()


def fake_servers():
    now = time.time() * 1000
    return {**CHOCO_SERVERS, 'now': now, 'servers': [{**s, 'firstSeen': now + s['firstSeen'], 'lastSeen': now}
                                                     for s in CHOCO_SERVERS['servers']]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('scenes', nargs='*')
    ap.add_argument('--list', action='store_true')
    ap.add_argument('--seed-scores', action='store_true', help='fill SHAREDOOM_SCORES_SERVER with the sample rows, then stop')
    a = ap.parse_args()
    if a.seed_scores:
        if not SCORES:
            sys.exit('--seed-scores needs SHAREDOOM_SCORES_SERVER')
        seed_scores(SCORES)
        return
    names = ['title'] + list(SCENES)
    if a.list:
        print('\n'.join(names))
        return
    which = a.scenes or names
    os.makedirs(OUT, exist_ok=True)
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as p:
            b = launch(p)
            for name in which:
                size, init, js, url, pick = SCENES.get(name, (DESKTOP, (), None, '', None))
                ctx = b.new_context(**size)
                ctx.route('**/*', route)
                page = new_page(ctx)
                page.add_init_script(settings_script())
                page.add_init_script(path=os.path.join(VERIFY, 'fakeroom.js'))
                page.add_init_script(path=os.path.join(VERIFY, 'fakepads.js'))
                page.add_init_script(HELPERS)
                page.add_init_script(GAME)
                for s in init:
                    page.add_init_script(s)
                errors = []
                page.on('pageerror', lambda e: errors.append(str(e)))
                page.goto(f'http://127.0.0.1:{PORT}/index.html?test&fakeroom{url}')
                page.wait_for_function('window.__shell !== undefined && !!__shell.themeData', timeout=30000)
                print(name)
                if name == 'title':
                    gen_title(page)
                else:
                    time.sleep(1.5)
                    page.evaluate(js)
                    save(pick(page) if pick else still(page), name)
                if errors:
                    print('  page errors:', errors[:3])
                ctx.close()
            b.close()
    finally:
        srv.shutdown()


if __name__ == '__main__':
    main()
