"""Deathmatch from Singleplayer asks which episode to start from (headless), and the WADs that are
episodes of a game stay out of Singleplayer's add-on list.

    "C:/Program Files/Python313/python.exe" tools/verify/dmepisodes.py [D2 FOLDER] [ML FOLDER] [DOOM FOLDER]

Needs the player's own retail doom2.wad and nerve.wad (default: the 2024 re-release's folder in
Steam), the 20 Master Levels WADs (Steam's Master Levels of Doom) and doom.wad (Steam's The
Ultimate Doom); skipped (exit 0) without doom2.wad and nerve.wad. The files are served to the page
from those folders on a second local port, never copied. Checks, through the menus themselves:
  - Singleplayer lists neither nerve.wad nor the Master Levels' WADs as add-ons
  - Doom II > Deathmatch asks: Hell on Earth, No Rest for the Living, Master Levels; each starts a
    deathmatch on its own first map (No Rest for the Living as Crispy's pack_nerve)
  - The Ultimate Doom > Deathmatch asks for an episode; episode 3 starts on E3M1
  - Freedoom: Phase 1 > Deathmatch asks too; the shareware (one episode) starts at once
  - an add-on offers its campaign and a Deathmatch (a deathmatch-made one: Deathmatch first);
    identify.js tells a deathmatch WAD by its levels (deathmatch starts, hardly any monsters)
  - the Randomizer offers Doom II's add-on episodes (No Rest for the Living, the Master Levels'
    orders) and the add-ons (campaigns only), each to its skill screen
"""
import functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
os.environ.setdefault('SHAREDOOM_TEST_PORT', '8967')
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

D2 = sys.argv[1] if len(sys.argv) > 1 else r'D:\SteamLibrary\steamapps\common\Ultimate Doom\rerelease'
ML = sys.argv[2] if len(sys.argv) > 2 else r'D:\SteamLibrary\steamapps\common\Master Levels of Doom\master\wads'
D1 = sys.argv[3] if len(sys.argv) > 3 else r'D:\SteamLibrary\steamapps\common\Ultimate Doom\base'
WPORT = PORT + 1
PACK_NERVE = 10                              # (d_mode.h GameMission_t)

fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


def find(folder, name):
    for f in os.listdir(folder) if os.path.isdir(folder) else []:
        if f.lower() == name.lower():
            return os.path.join(folder, f)
    return None


def files():
    out = {'doom2.wad': find(D2, 'doom2.wad'), 'nerve.wad': find(D2, 'nerve.wad'), 'doom.wad': find(D1, 'doom.wad')}
    for f in os.listdir(ML) if os.path.isdir(ML) else []:
        if f.lower().endswith('.wad'):
            out['ml/' + f.lower()] = os.path.join(ML, f)
    return {k: v for k, v in out.items() if v}


FILES = files()


class Wads(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        p = FILES.get(self.path.strip('/').lower())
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


UPLOAD = """async ([url, name]) => {
  const { library } = await import('/src/wads/library.js');
  await library.ready();
  const b = await (await fetch(url)).arrayBuffer();
  const e = await library.addFile(new File([b], name));
  return { sha1: e.sha1, game: e.game, kind: e.kind, alt: e.alt || null };
}"""

# Singleplayer > <game> (> its episodes) > Deathmatch: the labels of what comes next, or null if a
# game started at once
OPEN_DM = """async (game) => {
  const m = __shell.menu;
  m.reset(m.stack[0]);
  m.push((await import('/src/shell/screens.js')).screens(__shell).newGame());
  const items = () => m.screen.items ? (typeof m.screen.items === 'function' ? m.screen.items() : m.screen.items) : [];
  const g = items().find((i) => i.label === game);
  if (!g) return { error: 'no ' + game, labels: items().map((i) => i.label) };
  const before = m.screen;
  const old = __shell.engine;
  g.run();
  await new Promise((r) => setTimeout(r, 300));
  const dm = items().find((i) => i.label === 'Deathmatch');
  if (!dm) return { error: 'no Deathmatch', labels: items().map((i) => i.label) };
  const at = m.screen;
  dm.run();
  await new Promise((r) => setTimeout(r, 300));
  if (m.screen === at || __shell.engine !== old) return { started: true };
  return { title: m.screen.title, labels: items().map((i) => i.label).filter(Boolean) };
}"""

# On the episode question: pick one and wait for the game
PICK = """async (label) => {
  const m = __shell.menu;
  const items = typeof m.screen.items === 'function' ? m.screen.items() : m.screen.items;
  const it = items.find((i) => i.label === label);
  if (!it) return { error: 'no ' + label };
  const old = __shell.engine;
  it.run();
  const t0 = Date.now();
  while (Date.now() - t0 < 60000) {
    const e = __shell.engine;
    const s = e && e !== old && e.running ? Array.from(e.gameStatus()) : null;
    if (s && s[0] === 0 && s[5] > 5) {
      const n = Array.from(e.netStatus());
      return { episode: s[1], map: s[2], mission: s[50], deathmatch: n[6] };
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return { timeout: true };
}"""


def main():
    if 'doom2.wad' not in FILES or 'nerve.wad' not in FILES:
        print(f'SKIP: doom2.wad and nerve.wad not in {D2}')
        return
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    wads = http.server.ThreadingHTTPServer(('127.0.0.1', WPORT), Wads)
    for s in (web, wads):
        threading.Thread(target=s.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': 960, 'height': 600})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
        page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=90000)
        time.sleep(1)
        for name in sorted(FILES):
            page.evaluate(UPLOAD, [f'http://127.0.0.1:{WPORT}/{name}', os.path.basename(name)])
        ml = any(k.startswith('ml/') for k in FILES) and page.evaluate("() => import('/src/wads/masterlevels.js').then((m) => m.mlAvailable())")

        sp = page.evaluate("async () => (await import('/src/shell/screens.js')).screens(__shell).newGame().items().map((i) => i.label).filter(Boolean)")
        mlnames = ['Attack', 'Black Tower', 'Bloodsea', 'Canyon', 'Catwalk', 'Combine', 'Fistula', 'Garrison', 'Geryon', 'Manor', 'Mephisto', 'Minos', 'Nessus', 'Paradox', 'Subspace', 'Subterra', 'Teeth', 'Vesperas', 'Virgil', 'MASTERLV']
        clutter = [x for x in sp if 'No Rest' in x or 'NERVE' in x.upper() or (ml and any(n.upper() in x.upper() for n in mlnames))]
        check('Singleplayer lists no episode WADs as add-ons (nerve.wad, the Master Levels)', not clutter, clutter)

        r = page.evaluate(OPEN_DM, 'Doom II')
        want = ['Hell on Earth', 'No Rest for the Living'] + (['Master Levels'] if ml else [])
        check('Doom II > Deathmatch asks which episode', r.get('title') == 'Which Episode?' and r.get('labels') == want, r)
        r = page.evaluate(PICK, 'No Rest for the Living')
        check('No Rest for the Living: a deathmatch on its MAP01 (pack_nerve)', r.get('map') == 1 and r.get('mission') == PACK_NERVE and r.get('deathmatch'), r)
        if ml:
            page.evaluate(OPEN_DM, 'Doom II')
            r = page.evaluate(PICK, 'Master Levels')
            check('Master Levels: a deathmatch on their first map', r.get('map') == 1 and r.get('deathmatch'), r)
        page.evaluate(OPEN_DM, 'Doom II')
        r = page.evaluate(PICK, 'Hell on Earth')
        check('Hell on Earth: a deathmatch on MAP01', r.get('map') == 1 and r.get('mission') == 1 and r.get('deathmatch'), r)

        if 'doom.wad' in FILES:
            r = page.evaluate(OPEN_DM, 'Doom')
            check('The Ultimate Doom > Deathmatch asks which episode', r.get('title') == 'Which Episode?' and len(r.get('labels') or []) == 4, r)
            r = page.evaluate(PICK, (r.get('labels') or ['', '', ''])[2])
            check('its third episode starts on E3M1', r.get('episode') == 3 and r.get('map') == 1 and r.get('deathmatch'), r)
        r = page.evaluate(OPEN_DM, 'Freedoom: Phase 1')
        check('Freedoom: Phase 1 > Deathmatch asks which episode', r.get('title') == 'Which Episode?' and len(r.get('labels') or []) == 4, r)
        r = page.evaluate(OPEN_DM, 'Doom Shareware')
        check('the shareware (one episode) starts its deathmatch at once', r.get('started'), r)
        # identify.js: a deathmatch WAD by its levels
        dmw = page.evaluate('''async () => {
          const { identify } = await import('/src/wads/identify.js'); const { writeWad } = await import('/src/wad/overlay.js');
          const things = (list) => { const b = new Uint8Array(list.length * 10); const dv = new DataView(b.buffer);
            list.forEach((t, i) => dv.setInt16(i * 10 + 6, t, true)); return b; };
          const wad = (list) => writeWad('PWAD', [['MAP01', new Uint8Array(0)], ['THINGS', things(list)], ['VERTEXES', new Uint8Array(8)], ['LINEDEFS', new Uint8Array(14)]]);
          const dm = await identify(wad([1, 2, 11, 11, 11, 11, 2001, 2002]), 'dm.wad');
          const sp = await identify(wad([1, 11, 11, 3004, 3004, 3001, 3001, 3002, 9, 9]), 'sp.wad');
          return [dm.deathmatch, sp.deathmatch]; }''')
        check('identify: a deathmatch WAD by its levels (deathmatch starts, no monsters); a campaign is not one', dmw == [True, False], dmw)

        # an add-on (Freedoom 2's MAP01-03, cut out as a PWAD): its campaign, then Deathmatch
        page.evaluate('''async () => {
          const { Wad } = await import('/src/wad/wad.js'); const { writeWad } = await import('/src/wad/overlay.js');
          const { library } = await import('/src/wads/library.js');
          const w = new Wad(await (await fetch('/wads/freedoom2.wad')).arrayBuffer());
          const out = [];
          for (const m of ['MAP01', 'MAP02', 'MAP03']) { const i = w.lumps.findIndex((l) => l.name === m);
            for (let j = i; j < i + 11; j++) out.push([w.lumps[j].name, w.bytes.subarray(w.lumps[j].pos, w.lumps[j].pos + w.lumps[j].size).slice()]); }
          await library.addFile(new File([writeWad('PWAD', out)], 'testcamp.wad'), { title: 'Test Campaign' });
        }''')
        r = page.evaluate('''async () => {
          const m = __shell.menu; m.reset(m.stack[0]);
          const S = (await import('/src/shell/screens.js')).screens(__shell);
          m.push(S.newGame()); const it = (s) => typeof s.items === 'function' ? s.items() : s.items;
          it(m.screen).find((i) => i.label === 'Add-ons').run(); await new Promise((r) => setTimeout(r, 200));
          const a = it(m.screen).find((i) => String(i.label).startsWith('Test Campaign'));
          if (!a) return { error: 'not in Add-ons', labels: it(m.screen).map((i) => i.label) };
          a.run(); await new Promise((r) => setTimeout(r, 300));
          let labels = it(m.screen).map((i) => i.label).filter(Boolean);
          if (m.screen.title !== 'Which Episode?') { const fd = it(m.screen).find((i) => i.label === 'Freedoom: Phase 2'); if (fd) { fd.run(); await new Promise((r) => setTimeout(r, 300)); labels = it(m.screen).map((i) => i.label).filter(Boolean); } }
          return { title: m.screen.title, labels };
        }''')
        check('an add-on offers its campaign, then Deathmatch', r.get('title') == 'Which Episode?' and (r.get('labels') or [None])[-1] == 'Deathmatch' and len(r['labels']) == 2, r)
        r = page.evaluate(PICK, 'Deathmatch')
        check("its Deathmatch: a skirmish on the add-on's MAP01", r.get('map') == 1 and r.get('deathmatch'), r)

        # the Randomizer: Doom II's add-on episodes, the add-ons (campaigns)
        r = page.evaluate('''async () => {
          const m = __shell.menu; m.reset(m.stack[0]);
          const S = (await import('/src/shell/screens.js')).screens(__shell);
          const it = (s) => typeof s.items === 'function' ? s.items() : s.items;
          m.push(S.rando()); it(m.screen).find((i) => i.label === 'Doom II').run(); await new Promise((r) => setTimeout(r, 300));
          const d2 = it(m.screen).map((i) => i.label).filter(Boolean);
          m.reset(m.stack[0]); m.push(S.rando()); it(m.screen).find((i) => i.label === 'Add-ons').run(); await new Promise((r) => setTimeout(r, 200));
          const adds = it(m.screen).map((i) => i.label).filter(Boolean);
          const a = it(m.screen).find((i) => String(i.label).startsWith('Test Campaign')); if (a) { a.run(); await new Promise((r) => setTimeout(r, 300)); }
          let t = m.screen.title;
          if (t !== 'Choose Skill Level') { const fd = it(m.screen).find((i) => i.label === 'Freedoom: Phase 2'); if (fd) { fd.run(); await new Promise((r) => setTimeout(r, 300)); t = m.screen.title; } }
          return { d2, adds, then: t };
        }''')
        want = ['Hell on Earth', 'No Rest for the Living'] + ([f'Master Levels: {o}' for o in ('2024 Re-release', 'PlayStation 3', 'Alphabetical')] if ml else [])
        check("Randomizer > Doom II: its add-on episodes too (no Deathmatch, no LIMEWAR)", [x for x in r['d2'] if x != 'Back'][:len(want)] == want and 'Deathmatch' not in r['d2'] and not any('LIMEWAR' in x for x in r['d2']), r['d2'])
        check('Randomizer > Add-ons: the add-on, its campaign to the skill screen', any(x.startswith('Test Campaign') for x in r['adds']) and r['then'] == 'Choose Skill Level', r)
        check('no page errors', not errors, '; '.join(errors[:3]))
        b.close()
    web.shutdown()
    wads.shutdown()
    print('dmepisodes: ALL PASS' if not fails else f'dmepisodes: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
