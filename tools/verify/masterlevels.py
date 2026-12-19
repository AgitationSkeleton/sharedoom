"""The Master Levels for Doom II (src/wads/masterlevels.js, engine/src/doom/sd_ml.c), headless.

    "C:/Program Files/Python313/python.exe" tools/verify/masterlevels.py [--synthetic] [--no-room] [--verbose]

The player's files: by default the real ones, read only from their Steam folders on this machine
(the 20 WADs of "Master Levels of Doom", and the 2024 re-release's masterlevels.wad, doom2.wad
and doom.wad) and handed to the page from memory: never copied anywhere. Without them, or with
--synthetic: made-up stand-ins built here from wads/freedoom2.wad (a "Doom II" IWAD without its
Freedoom marker, and PWADs of the same names and lumps), the page told their SHA-1s.

Singleplayer:
- Doom II offers the Master Levels episode only with a complete set: not with 19 of the 20 WADs,
  yes with all 20, and yes with masterlevels.wad alone; their files leave the add-on list then;
- its menu lists the orderings and the 21 levels; choosing one asks the skill;
- one level by itself: its original slot, Doom II's music and sky for it (the WAD's own sky where
  it has one); after its intermission the game ends with no "Entering" and the shell is back in
  the Master Levels menu; TEETH's secret exit goes to Bad Dream (MAP32), and back after it;
- an ordering goes on to its next map with that map's music and sky (2024: its UMAPINFO's, PS3:
  Doom II's track and the PS3 sky table, alphabetical); TEETH's secret exit goes to Bad Dream
  (MAP21) and Bad Dream on to the map after TEETH; the last map ends in the finale;
- retail: library.shareable() gives none of their bytes.

Rooms (wrangler dev on MASTER_SERVER_PORT, default 8971; Discord webhook to a local catcher on
8973): the host's Episode drop-down has the orderings and the Map drop-down that ordering's maps;
a member without the Master Levels is refused at the door (need.ml) and marked; with them, both
engines play the ordering's map.

Static server on MASTER_TEST_PORT (default 8970). Pages get nolock.js. Only processes this test
started are stopped.
"""
import argparse, functools, hashlib, http.server, json, os, shutil, struct, subprocess, sys, threading, time, urllib.request
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import launch, new_page  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PORT = int(os.environ.get('MASTER_TEST_PORT', '8970'))
SPORT = int(os.environ.get('MASTER_SERVER_PORT', '8971'))
HPORT = SPORT + 2
SERVER = f'http://127.0.0.1:{SPORT}'
ML_DIR = r'D:\SteamLibrary\steamapps\common\Master Levels of Doom\master\wads'
RR_DIR = r'D:\SteamLibrary\steamapps\common\Ultimate Doom\rerelease'
NAMES = ['ATTACK', 'BLACKTWR', 'BLOODSEA', 'CANYON', 'CATWALK', 'COMBINE', 'FISTULA', 'GARRISON', 'GERYON', 'MANOR',
         'MEPHISTO', 'MINOS', 'NESSUS', 'PARADOX', 'SUBSPACE', 'SUBTERRA', 'TEETH', 'TTRAP', 'VESPERAS', 'VIRGIL']
SLOTS = {'ATTACK': [1], 'BLACKTWR': [25], 'BLOODSEA': [7], 'CANYON': [1], 'CATWALK': [1], 'COMBINE': [1], 'FISTULA': [1],
         'GARRISON': [1], 'GERYON': [8], 'MANOR': [1], 'MEPHISTO': [7], 'MINOS': [5], 'NESSUS': [7], 'PARADOX': [1],
         'SUBSPACE': [1], 'SUBTERRA': [1], 'TEETH': [31, 32], 'TTRAP': [1], 'VESPERAS': [9], 'VIRGIL': [3]}
FILES = {}       # served name -> bytes (in memory only)

failures = 0


def ok(cond, what):
    global failures
    failures += not cond
    print(('ok   ' if cond else 'FAIL ') + what, flush=True)
    return cond


# ---- WADs ------------------------------------------------------------------------------------------

def read_wad(b):
    n, off = struct.unpack('<ii', b[4:12])
    out = []
    for i in range(n):
        pos, size, name = struct.unpack('<ii8s', b[off + 16 * i:off + 16 * i + 16])
        out.append((name.rstrip(b'\0').decode('latin1'), b[pos:pos + size]))
    return out


def write_wad(kind, lumps):
    body = b''.join(d for _, d in lumps)
    out = bytearray(kind + struct.pack('<ii', len(lumps), 12 + len(body)) + body)
    pos = 12
    for name, d in lumps:
        out += struct.pack('<ii8s', pos if d else 0, len(d), name.encode('latin1'))
        pos += len(d)
    return bytes(out)


DATA = {'THINGS', 'LINEDEFS', 'SIDEDEFS', 'VERTEXES', 'SEGS', 'SSECTORS', 'NODES', 'SECTORS', 'REJECT', 'BLOCKMAP'}


def map_lumps(lumps, name, as_):
    i = [n for n, _ in lumps].index(name)
    out = [(as_, b'')]
    for n, d in lumps[i + 1:]:
        if n not in DATA:
            break
        out.append((n, d))
    return out


def synthetic():
    """Stand-ins from Freedoom: Phase 2 (free): a 'Doom II' IWAD and PWADs shaped like the real ones."""
    fd = open(os.path.join(ROOT, 'wads', 'freedoom2.wad'), 'rb').read()
    lumps = read_wad(fd)
    get = dict(lumps)
    FILES['DOOM2.WAD'] = write_wad(b'IWAD', [(n, d) for n, d in lumps if n != 'FREEDOOM'])
    m1 = map_lumps(lumps, 'MAP01', 'MAP01')[1:]
    sky = get['RSKY1']
    for w in NAMES:
        ls = []
        for s in SLOTS[w]:
            ls += [('MAP%02d' % s, b'')] + m1
        if w in ('COMBINE', 'GERYON', 'MINOS', 'NESSUS', 'VESPERAS', 'VIRGIL'):
            ls.append(('RSKY1', sky))
        if w in ('MANOR', 'TTRAP'):
            ls.append(('STARS', get['RSKY2']))
        ls.append(('MLTEST', w.encode()))     # (each file its own bytes, as the real ones)
        FILES[w + '.WAD'] = write_wad(b'PWAD', ls)
    kex = [('UMAPINFO', b'map MAP01 { levelname = "Attack" }\n'), ('MSKY1', sky), ('MSKY2', get['RSKY2']), ('MSKY3', get['RSKY3']),
           *[('D_' + t, get['D_RUNNIN']) for t in ('E1M5', 'E1M6', 'E1M7', 'E1M8', 'E2M2', 'E2M6', 'E2M7', 'E3M1', 'E3M3', 'VICTOR')]]
    for i in range(21):
        kex += map_lumps(lumps, 'MAP01', 'MAP%02d' % (i + 1))
    FILES['MASTERLEVELS.WAD'] = write_wad(b'PWAD', kex)


def real():
    """The player's real files, read from the Steam folders (memory only), or False if any is missing."""
    paths = {w + '.WAD': os.path.join(ML_DIR, w + '.WAD') for w in NAMES}
    paths.update({'MASTERLEVELS.WAD': os.path.join(RR_DIR, 'masterlevels.wad'), 'DOOM2.WAD': os.path.join(RR_DIR, 'doom2.wad'),
                  'DOOM.WAD': os.path.join(RR_DIR, 'doom.wad')})
    if not all(os.path.exists(p) for p in paths.values()):
        return False
    for k, p in paths.items():
        with open(p, 'rb') as f:
            FILES[k] = f.read()
    return True


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      '.wasm': 'application/wasm', '.js': 'text/javascript', '.mjs': 'text/javascript'}

    def do_GET(self):
        if self.path.startswith('/__ml/'):
            b = FILES.get(self.path[6:])
            if b is None:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header('Content-Type', 'application/octet-stream')
            self.send_header('Content-Length', str(len(b)))
            self.end_headers()
            self.wfile.write(b)
            return
        super().do_GET()

    def log_message(self, *a):
        pass


def serve():
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Handler, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


class Hook(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        self.rfile.read(int(self.headers.get('Content-Length') or 0))
        self.send_response(204)
        self.end_headers()

    def log_message(self, *a):
        pass


def start_wrangler():
    js = os.path.join(ROOT, 'server', 'node_modules', 'wrangler', 'bin', 'wrangler.js')
    if not os.path.exists(js):
        js = os.environ.get('WRANGLER_JS')
        if not js:
            sys.exit('wrangler not found: npm install in server/, or set WRANGLER_JS')
    log = open(os.path.join(ROOT, 'work', 'masterlevels-wrangler.log'), 'w')
    proc = subprocess.Popen([shutil.which('node'), js, 'dev', '--port', str(SPORT), '--inspector-port', str(SPORT + 1), '--ip', '127.0.0.1',
                             '--show-interactive-dev-session=false', '--var', f'DISCORD_WEBHOOK:http://127.0.0.1:{HPORT}/hook'],
                            cwd=os.path.join(ROOT, 'server'), stdout=log, stderr=subprocess.STDOUT,
                            creationflags=getattr(subprocess, 'IDLE_PRIORITY_CLASS', 0))
    for _ in range(120):
        time.sleep(0.5)
        try:
            if urllib.request.urlopen(SERVER + '/health', timeout=2).status == 200:
                return proc
        except Exception:
            pass
    stop(proc)
    raise SystemExit('wrangler dev did not start (see work/masterlevels-wrangler.log)')


def stop(proc):
    if proc and proc.poll() is None:
        subprocess.run(['taskkill', '/PID', str(proc.pid), '/T', '/F'], capture_output=True)


# ---- the page --------------------------------------------------------------------------------------

HELPERS = r"""
window.__t = {
  w: (ms) => new Promise((r) => setTimeout(r, ms)),
  async until(f, ms = 20000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (f()) return true; } catch (e) {} await __t.w(50); } return false; },
  labels: () => __shell.menu.items.map((it) => it.label || it.text || it.type),
  item: (label) => __shell.menu.items.find((it) => it.label === label),
  async run(label) { const it = __t.item(label); if (!it) throw new Error('no item ' + label + ' in ' + __t.labels().join('|')); await it.run(); await __t.w(100); },
  ml() { const e = __shell.engine; if (!e || !e.running) return null; const s = e.mod.UTF8ToString(e.mod._sharedoom_ml_status()).split(' ');
    return { active: +s[0], gs: +s[1], map: +s[2], sky: +s[3], music: s[4], ending: +s[5], finale: +s[6] }; },
  tex: (name) => __shell.engine.mod.ccall('sharedoom_ml_texnum', 'number', ['string'], [name]),
  async lib() { return (await import('/src/wads/library.js')).library; },
  async add(name, sha = null) {
    const lib = await __t.lib(); await lib.ready();
    const b = new Uint8Array(await (await fetch('/__ml/' + name)).arrayBuffer());
    if (sha) { const d = await import('/src/wads/mldata.js'); if (d.ML_FILES[name]) d.ML_FILES[name] = [sha, b.length]; }
    return lib.addBytes(b, name);
  },
  async inLevel(map) { return __t.until(() => { const s = __t.ml(); return s && s.gs === 0 && (!map || s.map === map) && __shell.engine.status()[4]; }, 30000); },
  // through the intermission: the use and fire keys, now and then, until f()
  async click(f, ms = 30000) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (f()) return true;
      const e = __shell.engine;
      if (e && e.running) for (const k of [32, 13, 0x9d]) { e.key(true, k); await __t.w(60); e.key(false, k); }
      await __t.w(250);
    }
    return false;
  },
  async start(mode, map = null, skill = 2) {
    const m = await import('/src/wads/masterlevels.js'); const { library: lib, iwadGame } = await import('/src/wads/library.js');
    const d2 = lib.list({ kind: 'iwad', game: 'doom2' })[0];
    const ep = m.mlEpisode(mode);
    __shell.menu.reset(__shell.menu.stack[0]);
    await __shell.startGame(iwadGame(d2), map ? { ...ep, map } : ep, skill);
    return __t.inLevel(map || ep.map);
  },
  // Singleplayer > Doom II: the episode list
  async doom2() { __shell.menu.reset(__shell.menu.stack[0]); await __t.run('Singleplayer'); await __t.run('Doom II'); return __t.labels(); },
};
"""

SP = r"""
async ([shas, isReal]) => {
  const t = __t, r = {};
  const lib = await t.lib(); await lib.ready();
  const d = await import('/src/wads/mldata.js');
  await t.add('DOOM2.WAD');
  if (isReal) await t.add('DOOM.WAD');
  r.none = await t.doom2();
  const names = Object.keys(shas).filter((n) => n !== 'MASTERLEVELS.WAD').sort();
  for (const n of names.slice(0, 19)) await t.add(n, shas[n]);
  r.partial = await t.doom2();
  await t.add(names[19], shas[names[19]]);
  r.full = await t.doom2();
  __shell.menu.reset(__shell.menu.stack[0]); await t.run('Singleplayer');
  r.sp = t.labels();
  await t.doom2(); await t.run('Master Levels');
  r.menuId = __shell.menu.screen.id; r.menu = t.labels();
  // one level from the menu: the skill, then the game
  await t.run('Attack');
  r.skillPic = __shell.menu.screen.titlePic;
  await __shell.menu.items[2].run();
  await t.inLevel(1);
  r.attack = { ...t.ml(), sky1: t.tex('SKY1') };
  await t.w(800);
  __shell.engine.mod._sharedoom_test_exit();
  await t.until(() => t.ml()?.gs === 1, 10000);
  r.attackInter = t.ml();
  const maps = new Set();
  r.back = await t.click(() => { const s = t.ml(); if (s && s.active) maps.add(s.gs + ':' + s.map); return __shell.state === 'title' && __shell.menu.screen?.id === 'master-levels'; });
  r.attackMaps = [...maps];
  r.backMenu = __shell.menu.stack.map((s) => s.id || s.title);
  // a level with its own sky
  await t.start('lv-combine'); r.combine = { ...t.ml(), skym1: t.tex('SKYM1') };
  await t.start('lv-nessus'); r.nessus = { ...t.ml(), skym2: t.tex('SKYM2') };
  await t.start('lv-blacktwr'); r.blacktwr = { ...t.ml(), sky3: t.tex('SKY3') };
  // TEETH alone: its secret exit to Bad Dream (MAP32), then back to the menu
  await t.start('lv-teeth'); r.teeth = { ...t.ml(), sky3: t.tex('SKY3') };
  __shell.engine.mod._sharedoom_test_secret_exit();
  r.teethInter = await t.until(() => t.ml()?.gs === 1, 10000) && t.ml();
  r.badDream = await t.click(() => t.ml()?.gs === 0 && t.ml()?.map === 32) && t.ml();
  await t.w(800);
  __shell.engine.mod._sharedoom_test_exit();
  r.badBack = await t.click(() => __shell.state === 'title' && __shell.menu.screen?.id === 'master-levels');
  // the 2024 order from the menu: map 1, then on to map 2
  await t.run('2024 Re-release');
  await __shell.menu.items[2].run();
  await t.inLevel(1);
  r.kex1 = { ...t.ml(), skym1: t.tex('SKYM1') };
  await t.w(800);
  __shell.engine.mod._sharedoom_test_exit();
  await t.until(() => t.ml()?.gs === 1, 10000);
  r.kexInter = t.ml();
  r.kex2 = await t.click(() => t.ml()?.gs === 0 && t.ml()?.map === 2) && t.ml();
  // TEETH (18): the secret exit to Bad Dream (21), then on to Bloodsea Keep (19)
  await t.start('kex', 18); r.kex18 = { ...t.ml(), skym3: t.tex('SKYM3') };
  __shell.engine.mod._sharedoom_test_secret_exit();
  await t.until(() => t.ml()?.gs === 1, 10000);
  r.kex21 = await t.click(() => t.ml()?.gs === 0 && t.ml()?.map === 21) && t.ml();
  await t.w(800);
  __shell.engine.mod._sharedoom_test_exit();
  await t.until(() => t.ml()?.gs === 1, 10000);
  r.kex19 = await t.click(() => t.ml()?.gs === 0 && t.ml()?.map === 19) && t.ml();
  await t.start('kex', 20);
  __shell.engine.mod._sharedoom_test_exit();
  await t.until(() => t.ml()?.gs === 1, 10000);
  r.kexEnd = await t.click(() => t.ml()?.gs === 2) && t.ml();
  // the PS3 order: Bloodsea Keep (14) under SKY1, TEETH (20) ending the game
  await t.start('psn', 14); r.psn14 = { ...t.ml(), sky1: t.tex('SKY1') };
  await t.start('psn', 20); r.psn20 = { ...t.ml(), sky3: t.tex('SKY3') };
  __shell.engine.mod._sharedoom_test_exit();
  await t.until(() => t.ml()?.gs === 1, 10000);
  r.psnEnd = await t.click(() => t.ml()?.gs === 2) && t.ml();
  // alphabetical: TEETH (17) -> Bad Dream (21) -> TTRAP (18)
  await t.start('alpha', 17);
  __shell.engine.mod._sharedoom_test_secret_exit();
  await t.until(() => t.ml()?.gs === 1, 10000);
  r.alpha21 = await t.click(() => t.ml()?.gs === 0 && t.ml()?.map === 21) && t.ml();
  __shell.engine.mod._sharedoom_test_exit();
  await t.until(() => t.ml()?.gs === 1, 10000);
  r.alpha18 = await t.click(() => t.ml()?.gs === 0 && t.ml()?.map === 18) && { ...t.ml(), skym3: t.tex('SKYM3') };
  // retail: nothing of them to share
  const attack = lib.list({ kind: 'pwad' }).find((e) => e.name === 'ATTACK.WAD');
  r.shareable = await lib.shareable(attack.sha1);
  // masterlevels.wad alone
  __shell.quitToTitle(); await t.until(() => __shell.state === 'title');
  for (const e of lib.list({ kind: 'pwad' })) await lib.remove(e.sha1);
  r.gone = await t.doom2();
  await t.add('MASTERLEVELS.WAD');
  r.single = await t.doom2();
  await t.start('kex', 1); r.s1 = t.ml();
  await t.start('kex', 2); r.s2 = t.ml();
  await t.start('lv-teeth'); r.sTeeth = t.ml();
  __shell.quitToTitle(); await t.until(() => __shell.state === 'title');
  return r;
}
"""


def sp_checks(r, real_files):
    print('   ', json.dumps({k: r[k] for k in ('none', 'partial', 'full')}))
    ok('Master Levels' not in r['none'], 'Doom II without the Master Levels: no such episode')
    ok('Master Levels' not in r['partial'], 'with 19 of the 20 WADs: still none')
    ok('Master Levels' in r['full'], 'with all 20: the Master Levels episode')
    ok(not any(n in r['sp'] for n in ('ATTACK', 'TEETH', 'VIRGIL')), "their files left Singleplayer's add-on list")
    ok(r['menuId'] == 'master-levels' and all(x in r['menu'] for x in ('2024 Re-release', 'PlayStation 3', 'Alphabetical')),
       'its menu: the orderings ' + str(r['menu'][:5]))
    ok(sum(1 for x in ('Attack', 'Bad Dream', "Virgil's Lead", 'The Express Elevator to Hell', 'Black Tower') if x in r['menu']) == 5
       and len(r['menu']) >= 3 + 21, 'and the 21 levels')
    ok(r['skillPic'] == 'M_SKILL', 'a level asks the skill')
    a = r['attack']
    ok(a['active'] == 1 and a['map'] == 1 and a['music'] == 'D_RUNNIN' and a['sky'] == a['sky1'], f'Attack alone: MAP01, D_RUNNIN, SKY1 ({a})')
    ok(r['attackInter'] and r['attackInter']['ending'] == 1, 'its intermission ends the game (no "Entering")')
    ok(r['back'] and not any(m.startswith('0:') and m != '0:1' for m in r['attackMaps']),
       'after it: back in the Master Levels menu, no other map loaded ' + str(r['attackMaps']) + ' ' + str(r['backMenu']))
    c, n, b = r['combine'], r['nessus'], r['blacktwr']
    ok(c['sky'] == c['skym1'] and c['sky'] >= 0 and c['map'] == 1, f'The Combine: its own sky ({c})')
    ok(n['map'] == 7 and n['music'] == 'D_SHAWN' and n['sky'] == n['skym2'], f'Nessus: MAP07, D_SHAWN, its own sky ({n})')
    ok(b['map'] == 25 and b['music'] == 'D_ADRIAN' and b['sky'] == b['sky3'], f'Black Tower: MAP25, D_ADRIAN, SKY3 ({b})')
    te = r['teeth']
    ok(te['map'] == 31 and te['music'] == 'D_EVIL' and te['sky'] == te['sky3'], f'TEETH alone: MAP31, D_EVIL, SKY3 ({te})')
    ok(r['teethInter'] and r['teethInter']['ending'] == 0, 'its secret exit leads on')
    ok(r['badDream'] and r['badDream']['music'] == 'D_ULTIMA', f"to Bad Dream, MAP32 ({r['badDream']})")
    ok(r['badBack'], 'and after Bad Dream: back in the menu')
    k1, k2 = r['kex1'], r['kex2']
    ok(k1['map'] == 1 and k1['music'] == 'D_DM2INT' and k1['sky'] == k1['skym1'], f'2024 order from the menu: MAP01 Attack, D_DM2INT, SKYM1 ({k1})')
    ok(r['kexInter']['ending'] == 0, 'its intermission leads on')
    # (the 20 WADs have no Doom 1 tracks: the player's doom.wad has them; the stand-ins have none: Doom II's MAP02 track)
    want = 'D_E2M2' if real_files else 'D_STALKS'
    ok(k2 and k2['music'] == want, f'to MAP02 Canyon with {want} ({k2})')
    want = 'D_E3M1' if real_files else 'D_ROMERO'
    ok(r['kex18']['map'] == 18 and r['kex18']['music'] == want and r['kex18']['sky'] == r['kex18']['skym3'] > 0, f"MAP18 TEETH: {want}, SKYM3 ({r['kex18']})")
    ok(r['kex21'] and r['kex21']['music'] == 'D_OPENIN', f"its secret exit: MAP21 Bad Dream ({r['kex21']})")
    ok(r['kex19'] and r['kex19']['music'] == 'D_TENSE', f"then MAP19 Bloodsea Keep ({r['kex19']})")
    ok(r['kexEnd'] and r['kexEnd']['finale'] == 1, f"MAP20, the last: the finale ({r['kexEnd']})")
    ok(r['psn14']['music'] == 'D_DDTBL2' and r['psn14']['sky'] == r['psn14']['sky1'], f"PS3 order MAP14: D_DDTBL2, SKY1 ({r['psn14']})")
    ok(r['psn20']['music'] == 'D_MESSAG' and r['psn20']['sky'] == r['psn20']['sky3'], f"PS3 order MAP20 TEETH: D_MESSAG, SKY3 ({r['psn20']})")
    ok(r['psnEnd'] and r['psnEnd']['finale'] == 1, 'its normal exit ends the game (finale)')
    ok(r['alpha21'] and r['alpha21']['music'] == 'D_COUNT2', f"alphabetical: TEETH's secret exit to MAP21 ({r['alpha21']})")
    ok(r['alpha18'] and r['alpha18']['music'] == 'D_ROMERO' and r['alpha18']['sky'] == r['alpha18']['skym3'],
       f"then MAP18 Trapped on Titan, its own sky ({r['alpha18']})")
    ok(r['shareable'] is None, 'retail: library.shareable() refuses their bytes')
    ok('Master Levels' not in r['gone'], 'without the files: no episode again')
    ok('Master Levels' in r['single'], 'masterlevels.wad alone: the episode is back')
    ok(r['s1']['map'] == 1 and r['s1']['active'] == 1 and r['s2']['music'] == 'D_E2M2', f"built from it: {r['s1']} / {r['s2']}")
    ok(r['sTeeth']['map'] == 31, f"and one level in its slot ({r['sTeeth']})")


def room_test(browser, base, shas, verbose):
    def page(name):
        pg = new_page(browser, viewport={'width': 800, 'height': 500})
        pg.errors = []
        pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        if verbose:
            pg.on('console', lambda m: print(f'   [{name}]', m.text[:200], flush=True))
        pg.goto(base)
        pg.wait_for_function('window.__shell && window.__shell.onlineUI && document.body.classList.contains("ready")', timeout=30000)
        pg.evaluate(HELPERS)
        pg.evaluate("import('./src/shell/settings.js').then((m) => m.update({ warnCustomWads: false }))")
        return pg

    def wait(pg, js, ms=30000):
        try:
            pg.wait_for_function(js, timeout=ms)
            return True
        except Exception:
            return False

    add_all = """async (shas) => { const d2 = await __t.add('DOOM2.WAD');
        for (const n of Object.keys(shas).filter((n) => n !== 'MASTERLEVELS.WAD')) await __t.add(n, shas[n]); return d2.sha1; }"""
    host = page('host')
    d2 = host.evaluate(add_all, shas)
    opts = host.evaluate("""async (d2) => { const g = await import('/src/shell/lobby/game.js');
        const game = g.makeGame({ iwad: 'doom2', iwadSha1: d2, episode: 'doom2.ml.kex', map: 1, mode: 'coop' });
        return { eps: g.episodeOptions(game).map((o) => o[0]), maps: g.mapOptions(game).map((o) => o[1]), wads: game.wads }; }""", d2)
    ok(all(f'doom2.ml.{o}' in opts['eps'] for o in ('kex', 'psn', 'alpha')), 'room: the Episode drop-down offers the orderings ' + str(opts['eps']))
    ok(len(opts['maps']) == 21 and opts['maps'][17] == 'MAP18 The Express Elevator to Hell', 'and the Map drop-down that order\'s maps')
    ok(len(opts['wads']) == 1 and opts['wads'][0]['retail'] and opts['wads'][0]['source'] == 'catalog', 'the game carries the stand-in ref (retail, never uploaded)')
    host.evaluate("""(d2) => { const ui = __shell.onlineUI; ui.draft.botQuota = 0;
        return import('/src/shell/lobby/game.js').then((g) => { ui.draft.game = g.makeGame({ iwad: 'doom2', iwadSha1: d2, episode: 'doom2.ml.kex', map: 2, mode: 'coop' });
          return ui.host({ name: 'ML test', access: 'public', password: '' }); }); }""", d2)
    ok(wait(host, '__shell.online.room && __shell.online.isHost && __shell.online.room.game && __shell.online.room.game.episode === "doom2.ml.kex"'), 'the host makes a Master Levels room')
    code = host.evaluate('__shell.online.room.code')
    joiner = page('joiner')
    joiner.evaluate("() => __t.add('DOOM2.WAD')")
    joiner.evaluate(f'__shell.onlineUI.join("{code}", "")')
    refused = wait(joiner, '__shell.menu.screen && __shell.menu.screen.id === "missing-iwad"', 15000)
    ok(refused and joiner.evaluate('!!(__shell.online.lastNeed && __shell.online.lastNeed.ml)'),
       'a member without the Master Levels is refused at the door: ' + joiner.evaluate('__shell.menu.screen.title + " / " + JSON.stringify(__shell.online.lastNeed)'))
    ok(joiner.evaluate('__shell.menu.items.some((it) => it.label === "Add WADs...")'), 'with an Add WADs button')
    joiner.evaluate('(shas) => Promise.all(Object.keys(shas).filter((n) => n !== "MASTERLEVELS.WAD").map((n) => __t.add(n, shas[n])))', shas)
    joiner.evaluate('__shell.menu.pop()')
    joiner.evaluate(f'__shell.onlineUI.join("{code}", "")')
    ok(wait(joiner, '__shell.online.room && __shell.online.room.members.length === 2 && __shell.onlineUI.inLobby()'), 'with them it gets in')
    ok(wait(host, '__shell.online.room.members.length === 2 && __shell.online.room.members.every((m) => !(m.missing && m.missing.wads && m.missing.wads.length))', 10000),
       'and the room counts it as having them')
    joiner.evaluate('__shell.online.ready(true)')
    wait(host, '__shell.online.room.members.every((m) => m.ready)')
    host.evaluate('__shell.onlineUI.start()')
    both = 'window.__t && __t.ml() && __t.ml().active === 1 && __t.ml().gs === 0 && __t.ml().map === 2'
    ok(wait(host, both, 90000) and wait(joiner, both, 90000), 'both engines play the 2024 order\'s MAP02: ' + str(host.evaluate('__t.ml()')) + ' / ' + str(joiner.evaluate('__t.ml()')))
    ok(host.evaluate('__t.ml().music') == joiner.evaluate('__t.ml().music'), 'with the same music')
    host.evaluate('__shell.quitToTitle()')
    for pg, n in ((host, 'host'), (joiner, 'joiner')):
        errs = [e for e in pg.errors if 'ResizeObserver' not in e]
        ok(not errs, f'{n}: no page errors' + (': ' + errs[0][:300] if errs else ''))
    joiner.evaluate('__shell.onlineUI.leave && __shell.onlineUI.leave()')
    host.evaluate('__shell.onlineUI.leave && __shell.onlineUI.leave()')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--synthetic', action='store_true')
    ap.add_argument('--no-room', action='store_true')
    ap.add_argument('--verbose', action='store_true')
    a = ap.parse_args()
    os.makedirs(os.path.join(ROOT, 'work'), exist_ok=True)
    real_files = not a.synthetic and real()
    if not real_files:
        FILES.clear()
        synthetic()
    print('files:', 'real (Steam folders, memory only)' if real_files else 'synthetic stand-ins', flush=True)
    # the page is told the stand-ins' SHA-1s (real files match the known ones anyway)
    shas = {n: (None if real_files else hashlib.sha1(b).hexdigest()) for n, b in FILES.items() if n not in ('DOOM2.WAD', 'DOOM.WAD')}
    srv = serve()
    hk = http.server.ThreadingHTTPServer(('127.0.0.1', HPORT), Hook)
    threading.Thread(target=hk.serve_forever, daemon=True).start()
    proc = None if a.no_room else start_wrangler()
    base = f'http://127.0.0.1:{PORT}/index.html?test' + ('' if a.no_room else f'&server={SERVER}')
    try:
        with sync_playwright() as p:
            browser = launch(p)
            pg = new_page(browser, viewport={'width': 800, 'height': 500})
            pg.errors = []
            pg.on('pageerror', lambda e: pg.errors.append(str(e)))
            if a.verbose:
                pg.on('console', lambda m: print('   [sp]', m.text[:200], flush=True))
            pg.goto(base)
            pg.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=30000)
            pg.evaluate(HELPERS)
            r = pg.evaluate(SP, [shas, bool(real_files)])
            sp_checks(r, real_files)
            errs = [e for e in pg.errors if 'ResizeObserver' not in e]
            ok(not errs, 'singleplayer: no page errors' + (': ' + errs[0][:300] if errs else ''))
            pg.close()
            if not a.no_room:
                room_test(browser, base, shas, a.verbose)
            browser.close()
    finally:
        stop(proc)
        srv.shutdown()
        hk.shutdown()
    print('\n' + ('all ok' if not failures else f'{failures} FAILED'))
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
