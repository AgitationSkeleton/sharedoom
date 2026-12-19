"""The Xbox levels (headless): E1M10 "Sewers" and MAP33 "Betray" in their Xbox slots.

    "C:/Program Files/Python313/python.exe" tools/verify/xbox.py [XBOXSPEC FOLDER] [DOOM2 FOLDER]

SEWERS.WAD and BETRAY.WAD (ClassicDOOM.com's xboxspec.zip, unpacked; default the project's
sources\\wiki info\\xboxspec) are put in the library as the catalog's xbox-sewers / xbox-betray, as
a download would. Checks: the shareware's Knee-Deep in the Dead lists E1M10 Sewers; a shareware
game loads ShareDoom's sdxbox.wad (no "cannot -file with the shareware"), E1M1's line 268 is the
Xbox secret exit switch (special 51) and E1M10 plays; with the player's own doom2.wad (default:
Steam's Doom 2\\base; skipped without it), Doom II lists MAP33 Betray, MAP02's line 283 is the
secret exit and MAP33 plays.
"""
import functools, http.server, os, re, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
os.environ.setdefault('SHAREDOOM_TEST_PORT', '8963')
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

SPEC = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, '..', '..', 'sources', 'wiki info', 'xboxspec')
D2DIR = sys.argv[2] if len(sys.argv) > 2 else r'D:\SteamLibrary\steamapps\common\Doom 2\base'
D1DIR = sys.argv[3] if len(sys.argv) > 3 else r'D:\SteamLibrary\steamapps\common\Ultimate Doom\base'
WPORT = PORT + 1
FILES = {'sewers.wad': SPEC, 'betray.wad': SPEC, 'doom2.wad': D2DIR, 'doom.wad': D1DIR}

fails = []
# Sewers' Cacodemon and Lost Soul groups (SEWERS.WAD's E3M1 THINGS 3005 / 3006, one of each group)
SEWERS_MONSTERS = [(-5650, 3367), (-1258, 5596), (536, 4246), (1049, 4627), (-3664, 4264), (-3283, 3199), (-4600, 2179),
                   (-2220, 296), (-1842, 3446), (-1246, -211), (-1513, -525), (-2260, -819), (-1126, -2685), (-3503, -3068)]


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


def doom1_kinds():
    """The thing types (mobjtype numbers) a shareware game can show: those whose first picture is in the
    shareware or in Freedoom: Phase 1 (Sewers brings the sets the shareware lacks). From the engine's
    info.c and the WADs themselves; Doom II's own (the Arch-Vile and the rest) are in neither."""
    import struct
    src = open(os.path.join(ROOT, 'engine', 'src', 'doom', 'info.c'), encoding='latin1').read()
    names = re.findall(r'"([A-Z0-9]{4})"', src[src.index('sprnames'):src.index('state_t')])
    states = {m.group(2): m.group(1) for m in re.finditer(r'\{SPR_(\w+),[^\n]*//\s*(S_\w+)', src)}
    spawn = [re.search(r'\n\s*(S_\w+),\s*// spawnstate', b).group(1)
             for b in re.split(r'\n\s*\{\s*// MT_', src[src.index('mobjinfo_t mobjinfo'):])[1:]]
    have = set()
    for w in ('doom1.wad', 'freedoom1.wad'):
        b = open(os.path.join(ROOT, 'wads', w), 'rb').read()
        n, off = struct.unpack('<ii', b[4:12])
        lumps = [b[off + 16 * i + 8:off + 16 * i + 16].rstrip(b'\0').decode('latin1') for i in range(n)]
        first = next(i for i, x in enumerate(lumps) if x in ('S_START', 'SS_START'))
        last = next(i for i, x in enumerate(lumps) if x in ('S_END', 'SS_END'))
        have |= {x[:4] for x in lumps[first + 1:last]}      # (sprites only: FIRE is no flat's FIREBLU)
    return [t for t, st in enumerate(spawn) if t > 0 and states.get(st) in have and names]


def find(folder, name):
    for f in os.listdir(folder) if os.path.isdir(folder) else []:
        if f.lower() == name:
            return os.path.join(folder, f)
    return None


class Files(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        name = self.path.strip('/').lower()
        p = find(FILES[name], name) if name in FILES else None
        if not p:
            self.send_error(404)
            return
        data = open(p, 'rb').read()
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *a):
        pass


ADD = """async ([url, name, catalogId]) => {
  const { library } = await import('/src/wads/library.js');
  await library.ready();
  const b = await (await fetch(url)).arrayBuffer();
  const e = await library.addFile(new File([b], name), catalogId ? { catalogId } : {});
  return { sha1: e.sha1, game: e.game, kind: e.kind };
}"""

# start a game (iwad from the catalog or the library) at a map; the level's state and lines
START = """async ([which, map, lines]) => {
  const C = await import('/src/shell/catalog.js');
  const L = await import('/src/wads/library.js');
  let iwad, ep;
  if (which === 'doom1') { iwad = C.iwadById('doom1'); ep = iwad.episodes[0]; }
  else if (which === 'doom') { iwad = L.iwadGame(L.library.list({ kind: 'iwad' }).find((x) => x.game === 'doom')); ep = iwad.episodes[0]; }
  else { iwad = L.iwadGame(L.library.list({ kind: 'iwad' }).find((x) => x.game === 'doom2')); ep = iwad.episodes[0]; }
  const listed = C.mapsOf(iwad, ep).map((m) => m.label);
  const named = C.mapsOf(iwad, ep, { xbox: true }).map((m) => m.label);
  const old = __shell.engine;
  await __shell.startGame(iwad, { ...ep, map }, 2);
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    const e = __shell.engine;
    const s = e && e !== old && e.running ? Array.from(e.gameStatus()) : null;
    if (s && s[0] === 0 && s[5] > 5) {
      await new Promise((r) => setTimeout(r, 500));
      const m = e.mod;
      return { listed, named, state: s[0], episode: s[1], map: s[2], mode: s[51], xbox: s[52],
        lines: Object.fromEntries(lines.map((n) => [n, m._sharedoom_line_special(n)])),
        music: m.UTF8ToString(m._sharedoom_music_playing()),
        things: Object.fromEntries([84, 65, 3005, 3006].map((t) => [t, m._sharedoom_count_things(t)])) };
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return { listed, named, timeout: true };
}"""


def main():
    if not find(SPEC, 'sewers.wad') or not find(SPEC, 'betray.wad'):
        print(f'SKIP: SEWERS.WAD / BETRAY.WAD not in {SPEC}')
        return
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    files = http.server.ThreadingHTTPServer(('127.0.0.1', WPORT), Files)
    for s in (web, files):
        threading.Thread(target=s.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': 960, 'height': 600})
        errors, log = [], []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: log.append(m.text))
        page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
        page.wait_for_function('window.__shell !== undefined', timeout=90000)
        time.sleep(2)
        page.evaluate(ADD, [f'http://127.0.0.1:{WPORT}/sewers.wad', 'SEWERS.WAD', 'xbox-sewers'])
        page.evaluate(ADD, [f'http://127.0.0.1:{WPORT}/betray.wad', 'BETRAY.WAD', 'xbox-betray'])

        r = page.evaluate(START, ['doom1', 1, [272]])          # (the shareware's E1M1: line 272; Ultimate Doom's 268)
        if os.environ.get('VERBOSE'):
            print('    FS', page.evaluate("__shell.engine.mod.FS.readdir('/').filter((n) => /wad/i.test(n))"), page.evaluate("JSON.stringify(__shell.current && __shell.current.args)"))
            print('   ', page.evaluate('''async () => { try {
              const L = await import('/src/wads/library.js'); const X = await import('/src/wad/xbox.js'); const S = await import('/src/storage/wads.js');
              const h = L.library.find({ catalogId: 'xbox-sewers' }); if (!h) return 'no helper';
              const lv = await L.library.get(h.sha1); const iw = await S.wadBytes('doom1.wad'); const fd = (await S.wad('freedoom1.wad')).lump('D_E2M1');
              const out = X.buildXboxWad('doom1', iw, lv, { e2m1: fd }); if (!out) return 'null';
              const { Wad } = await import('/src/wad/wad.js'); return new Wad(out).lumps.map((l) => l.name + ':' + l.size).join(' ');
            } catch (e) { return 'ERR ' + e.message + ' ' + e.stack; } }'''))
        check('shareware: Knee-Deep in the Dead lists E1M10 Sewers', 'E1M10 Sewers' in (r.get('listed') or []), (r.get('listed') or [])[-2:])
        sp = page.evaluate("async () => (await import('/src/shell/screens.js')).screens(__shell).newGame().items().map((i) => i.label).filter(Boolean)")
        check('Singleplayer does not list the Xbox levels\' WADs as add-ons', not any('Sewers' in x or 'Betray' in x for x in sp), [x for x in sp if 'Sewers' in x or 'Betray' in x])
        check('shareware E1M1 plays with sdxbox.wad (no "-file with the shareware")', r.get('map') == 1 and not any('shareware' in l and 'cannot' in l.lower() for l in log), r)
        check('shareware E1M1 line 272 (the courtyard wall): the Xbox secret exit switch (51)', (r.get('lines') or {}).get('272') == 51, r.get('lines'))
        n = len(log)
        r = page.evaluate(START, ['doom1', 10, [268]])
        check('E1M10 Sewers plays', r.get('episode') == 1 and r.get('map') == 10, r)
        check('Sewers plays E2M1\'s music', r.get('music') == 'e2m1', r.get('music'))
        missing = [l for l in log[n:] if 'not found' in l]
        check('shareware Sewers: every texture and flat there (Freedoom: Phase 1 fills in episode 3\'s)', not missing, missing[:3])
        check('shareware Sewers: its Cacodemons and Lost Souls are there', (r.get('things') or {}).get('3005', 0) > 0 and (r.get('things') or {}).get('3006', 0) > 0, r.get('things'))
        # and drawn: one of each in front of the player, the game running on (no crash, no missing frame)
        n = len(log)
        seen = page.evaluate('''async () => { const e = __shell.engine, m = e.mod, out = [];
          for (const t of [14, 18, 32]) {      // MT_HEAD, MT_SKULL, MT_HEADSHOT (the Cacodemon's fireball: BAL2)
            out.push(m._sharedoom_test_spawn(t, 128));
            await new Promise((r) => setTimeout(r, 4000));
            out.push(!!(e.running && e.gameStatus()[0] === 0));
          }
          return out; }''')
        bad = [l for l in log[n:] if re.search(r'error|abort|R_ProjectSprite|R_DrawSprite|missing|exception', l, re.I)]
        check('shareware Sewers: a Cacodemon, a Lost Soul and a Cacodemon fireball in view, the game runs on', seen[1] and seen[3] and seen[5] and not bad and not errors, (seen, bad[:3], errors[:1]))

        # as a player gets there: E1M1, its secret exit, the intermission, then E1M10 with every
        # Cacodemon and Lost Soul woken in turn (god mode; the player beside each, facing it)
        r = page.evaluate(START, ['doom1', 1, [272]])
        page.evaluate('__shell.engine.mod._sharedoom_test_secret_exit()')
        for _ in range(40):
            s = page.evaluate('Array.from(__shell.engine.gameStatus())')
            if s[0] == 0 and s[2] == 10:
                break
            page.evaluate('(() => { const e = __shell.engine; e.key(true, 32, 32, 32); setTimeout(() => e.key(false, 32, 32, 32), 100); })()')
            time.sleep(1.5)
        check('shareware E1M1 secret exit: E1M10 Sewers', s[0] == 0 and s[1] == 1 and s[2] == 10, s[:3])
        page.evaluate('(() => { const e = __shell.engine; for (const c of [...\'iddqd\'].map((k) => k.charCodeAt(0))) { e.key(true, c, c, c); e.key(false, c, c, c); } })()')
        n = len(log)
        visited, alive = 0, True
        for x, y in SEWERS_MONSTERS:
            if page.evaluate(f'__shell.engine.mod._sharedoom_test_warp(0, {x + 96}, {y})'):
                visited += 1
            page.evaluate(f'__shell.engine.mod._sharedoom_test_face(0, {x}, {y})')
            time.sleep(2)
            alive = page.evaluate('!!(__shell.engine && __shell.engine.running && __shell.engine.gameStatus()[0] === 0)')
            if not alive:
                break
        bad = [l for l in log[n:] if re.search(r'error|abort|R_ProjectSprite|R_DrawSprite|exception', l, re.I)]
        check(f'shareware Sewers by the secret exit: beside each of its Cacodemons and Lost Souls ({visited} of {len(SEWERS_MONSTERS)}), the game runs on',
              alive and visited == len(SEWERS_MONSTERS) and not bad and not errors, (bad[:2], errors[:1]))

        # and every kind of thing there is, in view one after another: each one's picture is in the
        # shareware or comes in with Sewers (Freedoom: Phase 1's sets the shareware lacks, all of them;
        # one missing was "R_ProjectSprite: invalid sprite frame 114:0": the red skull pillar, thing 37)
        n = len(log)
        kinds = doom1_kinds()
        spawned = page.evaluate('''async (kinds) => { const m = __shell.engine.mod; let n = 0;
          for (const t of kinds) {
            if (!m._sharedoom_test_spawn(t, 96)) break;
            n++;
            await new Promise((r) => setTimeout(r, 120));
            if (!(__shell.engine.running && __shell.engine.gameStatus()[0] === 0)) return -t;
          }
          return n; }''', kinds)
        bad = [l for l in log[n:] if re.search(r'error|abort|R_ProjectSprite|R_DrawSprite|exception', l, re.I)]
        check(f'shareware Sewers: every kind of Doom 1 thing drawn in view ({spawned} of {len(kinds)}), the game runs on', spawned == len(kinds) and len(kinds) > 80 and not bad and not errors, (spawned, bad[:2], errors[:1]))

        # the Randomizer on the shareware: the Freedoom Cacodemon and Lost Soul in its pool on E1M10
        # only (elsewhere a seed rolls the same with or without Sewers downloaded)
        RANDO = '''async ([map]) => { const c = await import('/src/shell/catalog.js'); const w = c.IWADS.find((x) => x.id === 'doom1');
          const old = __shell.engine; __shell.menu.reset(__shell.menu.stack[0]);
          await __shell.startGame(w, { ...w.episodes[0], map }, 2, { rando: { seed: 4321, standins: false } });
          const t0 = Date.now();
          while (Date.now() - t0 < 30000 && !(__shell.engine && __shell.engine !== old && __shell.engine.running && __shell.engine.gameStatus()[0] === 0 && __shell.engine.gameStatus()[5] > 5)) await new Promise((r) => setTimeout(r, 300));
          await new Promise((r) => setTimeout(r, 500));
          const pool = __shell.engine.randoPool();
          const dump = __shell.engine.randoDump();
          return { head: pool.includes(14), skull: pool.includes(18), rolled: dump.filter((d) => d.type === 14 || d.type === 18).length }; }'''
        r10 = page.evaluate(RANDO, [10])
        n = len(log)
        alive = page.evaluate('''async () => { await new Promise((r) => setTimeout(r, 6000)); return !!(__shell.engine.running && __shell.engine.gameStatus()[0] === 0); }''')
        r3 = page.evaluate(RANDO, [3])
        check('Randomizer, shareware E1M10: the Cacodemon and Lost Soul in the pool, the level plays on', r10['head'] and r10['skull'] and alive and not errors, (r10, alive))
        check('Randomizer, shareware E1M3: not in the pool there', not r3['head'] and not r3['skull'] and r3['rolled'] == 0, r3)
        pic = page.evaluate('''async () => { const X = await import('/src/wad/xbox.js'); const W = await import('/src/wad/wad.js'); const S = await import('/src/storage/wads.js');
          const w = await S.wad('doom1.wad'); const st = new W.WadStack([w]); const pic = X.namePicture(st, 'Sewers'); const pal = w.lump('PLAYPAL');
          const p = new DataView(pic.buffer); const cols = p.getInt16(0, true); let grey = 0, other = 0;
          for (let x = 0; x < cols; x++) { let o = p.getInt32(8 + 4 * x, true); while (pic[o] !== 255) { const n = pic[o + 1];
            for (let k = 0; k < n; k++) { const c = pic[o + 3 + k]; const [R, G, B] = [pal[3 * c], pal[3 * c + 1], pal[3 * c + 2]]; if (Math.abs(R - G) < 12 && Math.abs(G - B) < 12) grey++; else other++; }
            o += n + 4; } }
          return [grey, other]; }''')
        check('the level-name picture is white and grey, as the intermission\'s', pic[0] > 0 and pic[1] == 0, pic)

        d1 = find(D1DIR, 'doom.wad')
        if d1:
            page.evaluate(ADD, [f'http://127.0.0.1:{WPORT}/doom.wad', 'doom.wad', None])
            n = len(log)
            r = page.evaluate(START, ['doom', 10, [268]])
            check('The Ultimate Doom: E1M10 Sewers plays, with E2M1\'s music', r.get('map') == 10 and r.get('music') == 'e2m1', {k: r.get(k) for k in ('map', 'music', 'things')})
            missing = [l for l in log[n:] if 'not found' in l]
            check('The Ultimate Doom: Sewers has every texture and flat', not missing, missing[:3])
        else:
            print('SKIP The Ultimate Doom: no doom.wad in', D1DIR)

        d2 = find(D2DIR, 'doom2.wad')
        if d2:
            page.evaluate(ADD, [f'http://127.0.0.1:{WPORT}/doom2.wad', 'doom2.wad', None])
            r = page.evaluate(START, ['doom2', 2, [283]])
            check('Doom II lists MAP33 (labelled as its other maps)', (r.get('listed') or [])[-1:] == ['MAP33'], (r.get('listed') or [])[-2:])
            check('MAP02 line 283: the Xbox secret exit switch (51)', (r.get('lines') or {}).get('283') == 51, r)
            r = page.evaluate(START, ['doom2', 33, [0]])
            check('MAP33 Betray plays', r.get('map') == 33 and r.get('state') == 0, r)
            check('Betray plays the text screens\' music (READ_M)', r.get('music') == 'read_m', r.get('music'))
            check('Betray has its four Wolfenstein SS (not chaingunners)', (r.get('things') or {}).get('84') == 4, r.get('things'))
            sky = lambda: page.evaluate("__shell.engine.mod.UTF8ToString(__shell.engine.mod._sharedoom_ml_status())").split()[3]
            b33 = sky()
            page.evaluate(START, ['doom2', 25, [0]])
            check('Betray has the hell sky (SKY3, as MAP21-32)', b33 == sky(), (b33, sky()))
        else:
            print('SKIP Doom II: no doom2.wad in', D2DIR)
        # rooms: the Xbox levels in the map lists, by their own lump (never "E1M0"), with a preview
        LOBBY = '''async ([iwad, episode, map, sha1]) => {
          const G = await import('/src/shell/lobby/game.js'); const A = await import('/src/shell/lobby/assets.js');
          const M = await import('/src/shell/lobby/automap.js'); const N = await import('/src/online/session.js');
          const g = { ...G.makeGame({ iwad, episode, iwadSha1: sha1 }), map };
          const opts = G.mapOptions(g);
          let stack = null; const t0 = Date.now();
          while (!(stack = A.assets.game(g)) && Date.now() - t0 < 15000) await new Promise((r) => setTimeout(r, 200));
          const lump = G.mapLump(g);
          return { last: opts[opts.length - 1], lump, lines: stack && lump ? M.mapLines(stack, lump)?.lines?.length ?? (M.mapLines(stack, lump) || []).length : -1,
            warp: ((a) => a.slice(a.indexOf('-warp'), a.indexOf('-warp') + (g.iwad === 'doom2' ? 2 : 3)).join(' '))(N.netArgs(g, { host: true, slots: ['h', 'b'], me: [0] })) };
        }'''
        r = page.evaluate(LOBBY, ['doom1', 'doom1.e1', 10, None])
        check('a room on the shareware: E1M10 Sewers listed, its lump E1M10, warp 1 10, previewed', r['last'] == [10, 'E1M10 Sewers'] and r['lump'] == 'E1M10' and r['warp'] == '-warp 1 10' and r['lines'] > 0, r)
        if d2:
            sha = page.evaluate("async () => (await import('/src/wads/library.js')).library.list({ kind: 'iwad' }).find((x) => x.game === 'doom2').sha1")
            r = page.evaluate(LOBBY, ['doom2', 'doom2', 33, sha])
            check('a room on Doom II: MAP33 listed as the others are ("MAP33"), previewed', r['last'] == [33, 'MAP33'] and r['lump'] == 'MAP33' and r['lines'] > 0, r)

        # deathmatch never rolls onto them: the secret exit takes a deathmatch on (no map rotation)
        # to E1M2, MAP03 on Doom II
        DM = '''async ([which, map]) => {
          const C = await import('/src/shell/catalog.js'); const L = await import('/src/wads/library.js');
          const iwad = which === 'doom1' ? C.iwadById('doom1') : L.iwadGame(L.library.list({ kind: 'iwad' }).find((x) => x.game === 'doom2'));
          const old = __shell.engine;
          await __shell.startGame(iwad, { ...iwad.episodes[0], map, deathmatch: true, mapset: [] }, 2);
          const t0 = Date.now();
          while (Date.now() - t0 < 30000) { const e = __shell.engine; const s = e && e !== old && e.running ? Array.from(e.gameStatus()) : null;
            if (s && s[0] === 0 && s[5] > 5) return s.slice(0, 3); await new Promise((r) => setTimeout(r, 300)); }
          return null; }'''
        def secret_exit(start):
            page.evaluate('__shell.engine.mod._sharedoom_test_secret_exit()')
            s = None
            for _ in range(40):
                s = page.evaluate('Array.from(__shell.engine.gameStatus())')
                if s[0] == 0 and s[2] != start:
                    break
                page.evaluate('(() => { const e = __shell.engine; e.key(true, 32, 32, 32); setTimeout(() => e.key(false, 32, 32, 32), 100); })()')
                time.sleep(1.5)
            return s[:3]
        # (co-op with a bot is a network game, as online: E1M1's secret exit still leads to Sewers)
        page.evaluate('''async () => { const C = await import('/src/shell/catalog.js'); const R = await import('/src/shell/rules.js');
          const iwad = C.iwadById('doom1'); const old = __shell.engine;
          await __shell.startGame(iwad, { ...iwad.episodes[0], map: 1 }, 2, { rules: R.makeRules({ mode: 'coop', bots: 1 }) });
          const t0 = Date.now();
          while (Date.now() - t0 < 30000) { const e = __shell.engine; const s = e && e !== old && e.running ? Array.from(e.gameStatus()) : null;
            if (s && s[0] === 0 && s[5] > 5) return; await new Promise((r) => setTimeout(r, 300)); } }''')
        s = secret_exit(1)
        check('a network game (co-op with a bot): E1M1\'s secret exit goes to Sewers', s[0] == 0 and s[1] == 1 and s[2] == 10, s)
        page.evaluate(DM, ['doom1', 1])
        s = secret_exit(1)
        check('a deathmatch on the shareware: E1M1\'s secret exit goes to E1M2, not Sewers', s[0] == 0 and s[1] == 1 and s[2] == 2, s)
        if d2:
            page.evaluate(DM, ['doom2', 2])
            s = secret_exit(2)
            check('a deathmatch on Doom II: MAP02\'s secret exit goes to MAP03, not Betray', s[0] == 0 and s[2] == 3, s)

        # Game > Enable Xbox Levels off: no game has them, rooms this player hosts leave them out
        page.evaluate("async () => (await import('/src/shell/settings.js')).update({ xboxLevels: false })")
        sg = page.evaluate("async () => (await import('/src/shell/screens.js')).screens(__shell).game().items().map((i) => i.label).filter(Boolean)")
        check('Game settings: "Enable Xbox Levels"', 'Enable Xbox Levels' in sg, sg[:4])
        r = page.evaluate(START, ['doom1', 1, [272]])
        xfiles = page.evaluate("__shell.engine.mod.FS.readdir('/').filter((n) => /xbox/i.test(n))")
        check('off: E1M1 line 272 stays a plain wall (no Xbox secret exit switch)', (r.get('lines') or {}).get('272') == 0, r.get('lines'))
        s = secret_exit(1)
        check('off: the shareware plays without Sewers, E1M1\'s secret exit goes to E1M9', not xfiles and s[0] == 0 and s[2] == 9, (xfiles, s))
        off = page.evaluate('''async () => { const G = await import('/src/shell/lobby/game.js'); const N = await import('/src/online/session.js');
          const g = G.makeGame({ iwad: 'doom1', episode: 'doom1.e1' }); const opts = G.mapOptions(g);
          const f = await G.finishGame({ ...g, xbox: true, map: 10 });
          return { xbox: g.xbox, last: opts[opts.length - 1], sent: f.xbox, map: f.map }; }''')
        check('off: a room this player hosts lists no Sewers, says so, and a room left on E1M10 goes to E1M1', off['xbox'] is False and off['last'][0] == 9 and off['sent'] is False and off['map'] == 1, off)
        on = page.evaluate('''async () => { const G = await import('/src/shell/lobby/game.js');
          return G.mapOptions(G.makeGame({ iwad: 'doom1', episode: 'doom1.e1', xbox: true })).slice(-1)[0]; }''')
        check('off: another host\'s room with them on still lists Sewers', on == [10, 'E1M10 Sewers'], on)
        page.evaluate("async () => (await import('/src/shell/settings.js')).update({ xboxLevels: true })")
        check('no page errors', not errors, '; '.join(errors[:3]))
        b.close()
    web.shutdown()
    files.shutdown()
    print('xbox: ALL PASS' if not fails else f'xbox: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
