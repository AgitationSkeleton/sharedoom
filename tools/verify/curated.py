"""The curated campaigns (DTWID, D2TWID, Plutonia 2) and SIGIL / SIGIL II, headless.

    "C:/Program Files/Python313/python.exe" tools/verify/curated.py [--verbose] [--mirror DIR]

Checks, in headless Chromium against a local server (wrangler dev, a mock Discord webhook):
- the five catalog entries: in the Curated tab, their IWADs (bases, the levels they need);
- each one subscribed through the local proxy, SHA-1 checked: DTWID, D2TWID and Plutonia 2 from
  idgames (the real mirrors, or --mirror DIR holding dtwid.zip, d2twid.zip and pl2.zip as idgames
  has them), SIGIL and SIGIL II from romero.com (real network, about 5 MB);
- each one's first map starts on its free IWAD: DTWID E1M1 on Freedoom: Phase 1 (and its three
  episodes offered), SIGIL E5M1 and SIGIL II E6M1 on Freedoom: Phase 1, D2TWID MAP01 and Plutonia 2
  MAP01 on Freedoom: Phase 2 (no commercial IWAD is used: Plutonia 2's own IWAD is plutonia.wad);
- SIGIL's music is MIDI (the free version), nothing silent;
- SIGIL needs The Ultimate Doom: a registered-Doom-shaped IWAD (synthetic) is not offered, an
  Ultimate-shaped one is;
- another release of SIGIL (the official bytes plus one byte, named sigil.wad as in the 2024
  re-release) is recognized as SIGIL and stands for the catalog's own in a room;
- a co-op room on Freedoom: Phase 1 with SIGIL: the Map list has E5M1-E5M9, adding SIGIL takes the
  room to E5M1; the member gets SIGIL from the catalog, a second member whose catalog download
  fails gets it from the host; all three play E5M1 together;
- a deathmatch room with D2TWID on Freedoom: Phase 2: both play MAP01 in deathmatch.

Static server on CURATED_TEST_PORT (default 8963), wrangler dev on CURATED_SERVER_PORT (default
8964, inspector +1, its own state folder under work/), mock webhook on CURATED_HOOK_PORT (default
8966; the real webhook is never used). Pages get nolock.js (never a visible window). Only processes
this test started are stopped. No WAD is kept: work/curated-test is deleted at the end.
"""
import argparse, functools, http.server, json, os, shutil, subprocess, sys, threading, time, urllib.request
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import launch, NOLOCK  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PORT = int(os.environ.get('CURATED_TEST_PORT', '8963'))
SPORT = int(os.environ.get('CURATED_SERVER_PORT', '8964'))
HPORT = int(os.environ.get('CURATED_HOOK_PORT', '8966'))
SERVER = f'http://127.0.0.1:{SPORT}'
WORK = os.path.join(ROOT, 'work', 'curated-test')
LIB = "await import('./src/wads/library.js')"
NEW = ['sigil', 'sigil2', 'dtwid', 'd2twid', 'pl2']

failures = 0
HOOKED = []


def ok(cond, what):
    global failures
    failures += not cond
    print(('ok   ' if cond else 'FAIL ') + what, flush=True)
    return cond


class Quiet(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      '.wasm': 'application/wasm', '.js': 'text/javascript', '.mjs': 'text/javascript'}

    def log_message(self, *a):
        pass


class Hook(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get('Content-Length') or 0))
        try:
            HOOKED.append(json.loads(body))
        except Exception:
            pass
        self.send_response(204)
        self.end_headers()

    def log_message(self, *a):
        pass


def serve(handler):
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT if handler is not Hook else HPORT), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def start_wrangler(mirror):
    js = os.path.join(ROOT, 'server', 'node_modules', 'wrangler', 'bin', 'wrangler.js')
    if not os.path.exists(js):
        js = os.environ.get('WRANGLER_JS')
        if not js:
            sys.exit('wrangler not found: npm install in server/, or set WRANGLER_JS')
    extra = ['--var', f'IDGAMES_MIRRORS:http://127.0.0.1:{PORT}/work/curated-test/mirror/'] if mirror else []
    log = open(os.path.join(ROOT, 'work', 'curated-wrangler.log'), 'w')
    proc = subprocess.Popen([shutil.which('node'), js, 'dev', '--port', str(SPORT), '--inspector-port', str(SPORT + 1),
                             '--ip', '127.0.0.1', '--show-interactive-dev-session=false',
                             '--persist-to', os.path.join(WORK, 'state'),
                             '--var', f'DISCORD_WEBHOOK:http://127.0.0.1:{HPORT}/hook', *extra],
                            cwd=os.path.join(ROOT, 'server'), stdout=log, stderr=subprocess.STDOUT)
    for _ in range(120):
        time.sleep(0.5)
        try:
            if urllib.request.urlopen(SERVER + '/health', timeout=2).status == 200:
                return proc, log
        except Exception:
            pass
    stop(proc)
    raise SystemExit('wrangler dev did not start (see work/curated-wrangler.log)')


def stop(proc):
    if proc and proc.poll() is None:
        if os.name == 'nt':
            subprocess.run(['taskkill', '/PID', str(proc.pid), '/T', '/F'], capture_output=True)
        else:
            proc.kill()


def wait(page, js, timeout=30000, arg=None):
    try:
        page.wait_for_function(js, arg=arg, timeout=timeout)
        return True
    except Exception:
        return False


def open_page(ctx, verbose, name, url=None):
    page = ctx.new_page()
    page.set_viewport_size({'width': 900, 'height': 560})
    page.add_init_script(path=NOLOCK)
    page.errors = []
    page.on('pageerror', lambda e: page.errors.append(str(e)))
    if verbose:
        page.on('console', lambda m: print(f'   [{name}]', m.text[:220], flush=True))
    page.goto(url or f'http://127.0.0.1:{PORT}/index.html?test&server={SERVER}')
    try:
        page.wait_for_function('window.__shell && window.__shell.onlineUI && document.body.classList.contains("ready")', timeout=120000)
    except Exception:
        print(f'   [{name}] not ready:', page.errors[:3], page.evaluate('[!!window.__shell, document.body.className]'), flush=True)
        raise
    page.evaluate(f"async () => {{ const L = {LIB}; await L.library.ready(); await L.catalog.ready(); window.__L = L; }}")
    page.evaluate("import('./src/shell/settings.js').then((m) => m.update({ warnCustomWads: false }))")
    return page


# a game from the library on a bundled IWAD; resolves { running, gs: [gamestate, episode, map], net }
START = """async ([sha1, iwadId, pick]) => {
  const L = window.__L; const c = await import('./src/shell/catalog.js');
  const e = L.library.entry(sha1);
  const w = c.IWADS.find((x) => x.id === iwadId);
  const eps = L.pwadEpisodes(e, w);
  __shell.startGame(w, eps[pick || 0], 2);
  for (let i = 0; i < 300 && !(__shell.engine && __shell.engine.running && __shell.state === 'game'); i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 2500));
  const eng = __shell.engine;
  const gs = eng && eng.running ? Array.from(eng.gameStatus().slice(0, 4)) : null;
  return { running: !!(eng && eng.running), gs, eps: eps.map((x) => [x.title, x.episode || 0, x.map]), files: __shell.current && __shell.current.files };
}"""
GS = '(() => { const e = __shell.engine; return e && e.running ? Array.from(e.gameStatus().slice(0, 5)) : null; })()'
NET = '(() => { const e = __shell.engine; const s = e && e.running && e.netStatus(); return s ? Array.from(s.slice(0, 8)) : null; })()'


def in_map(ep, mp, players):
    return ('(() => { const g = ' + GS + '; const s = ' + NET + '; return !!(g && s && g[0] === 0 && g[1] === ' + str(ep)
            + ' && g[2] === ' + str(mp) + ' && s[0] === 1 && s[3] === ' + str(players) + ' && s[5] === 0); })()')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--verbose', action='store_true')
    ap.add_argument('--mirror', help='a folder with dtwid.zip, d2twid.zip and pl2.zip (else the idgames mirrors)')
    a = ap.parse_args()
    os.makedirs(WORK, exist_ok=True)
    cat = json.load(open(os.path.join(ROOT, 'src', 'wads', 'catalog.json'), encoding='utf-8'))
    if a.mirror:
        for e in cat['entries']:
            if e['id'] in NEW and e.get('idgames'):
                dst = os.path.join(WORK, 'mirror', *e['idgames']['path'].split('/')) + '.zip'
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                shutil.copyfile(os.path.join(a.mirror, e['idgames']['path'].split('/')[-1] + '.zip'), dst)
    srv, hk = serve(functools.partial(Quiet, directory=ROOT)), serve(Hook)
    proc, log = start_wrangler(a.mirror)
    try:
        with sync_playwright() as p:
            browser = launch(p)
            run(browser, a, cat)
            browser.close()
    finally:
        stop(proc)
        log.close()
        srv.shutdown()
        hk.shutdown()
        shutil.rmtree(WORK, ignore_errors=True)
    print(('ALL PASSED' if not failures else f'{failures} FAILED'), flush=True)
    sys.exit(1 if failures else 0)


def run(browser, a, cat):
    ctx = browser.new_context()
    page = open_page(ctx, a.verbose, 'one')
    byid = {e['id']: e for e in cat['entries']}

    # -- the Curated tab and the entries' IWADs
    page.evaluate("""async () => { const { wadsTab } = await import('./src/shell/screens-wads.js');
      __shell.menu.reset(__shell.menu.stack[0]); __shell.menu.push(wadsTab(__shell.menu, { mode: 'single', tab: 'curated' })); }""")
    page.wait_for_timeout(500)
    cards = page.evaluate("() => [...document.querySelectorAll('#menu .wcard')].map((e) => e.dataset.key)")
    ok(all(f'c:{i}' in cards for i in NEW), f'the Curated tab has DTWID, D2TWID, Plutonia 2, SIGIL and SIGIL II ({len(cards)} cards)')
    info = page.evaluate("""(ids) => ids.map((id) => { const L = window.__L; const c = L.catalog.get(id);
      return [id, L.basesFor({ catalogId: id }), L.iwadNeeds({ catalogId: id }), c.deathmatch, c.maps.length]; })""", NEW)
    want = {'sigil': (['doom', 'freedoom1'], ['E4M1'], 9), 'sigil2': (['doom', 'freedoom1'], ['E4M1'], 9),
            'dtwid': (['doom', 'freedoom1'], [], 27), 'd2twid': (['doom2', 'freedoom2'], [], 33), 'pl2': (['plutonia', 'freedoom2'], [], 33)}
    for i, bases, needs, dm, n in info:
        ok((bases, needs, n) == want[i] and not dm, f'{i}: plays on {bases}, needs {needs or "nothing more"}, {n} maps, single player')
    page.evaluate("() => __shell.menu.reset(__shell.menu.stack[0])")

    # -- subscribe to each through the proxy, SHA-1 checked
    for i in NEW:
        r = page.evaluate("""async (id) => { const L = window.__L;
          try { const e = await L.library.subscribe({ catalogId: id }); return { sha1: e.sha1, subscribed: e.subscribed, warnings: e.warnings, title: e.title }; }
          catch (err) { return { error: err.text || String(err) }; } }""", i)
        ok(r.get('sha1') == byid[i]['sha1'] and r.get('subscribed'),
           f'{i}: downloaded through the proxy ({"idgames" if byid[i].get("idgames") else "romero.com"}), SHA-1 verified ({r.get("error") or r.get("title")})')
        if i.startswith('sigil'):
            ok(not any('MIDI' in w for w in r.get('warnings', [])), f'{i}: the free MIDI version (no silent music): {r.get("warnings")}')

    # -- first maps on the right (free) IWADs
    plays = [('dtwid', 'freedoom1', 0, (1, 1)), ('sigil', 'freedoom1', 0, (5, 1)), ('sigil2', 'freedoom1', 0, (6, 1)),
             ('d2twid', 'freedoom2', 0, (1, 1)), ('pl2', 'freedoom2', 0, (1, 1))]
    for i, iwad, pick, (ep, mp) in plays:
        g = page.evaluate(START, [byid[i]['sha1'], iwad, pick])
        good = g['running'] and g['gs'] and g['gs'][0] == 0 and g['gs'][1] == ep and g['gs'][2] == mp
        lump = f'E{ep}M{mp}' if iwad == 'freedoom1' else f'MAP{mp:02d}'
        ok(good, f'{i}: {lump} starts on {iwad} (gamestate, episode, map: {g["gs"]})')
        if i == 'dtwid':
            ok([e[1:] for e in g['eps'][:3]] == [[1, 1], [2, 1], [3, 1]] and [e[0] for e in g['eps'][3:]] == ['Deathmatch'],
               f'DTWID offers its three episodes, then a Deathmatch over its levels ({g["eps"]})')
        page.evaluate("() => __shell.quitToTitle()")
        page.wait_for_timeout(400)
    g = page.evaluate(START, [byid['dtwid']['sha1'], 'freedoom1', 2])
    ok(g['running'] and g['gs'] and g['gs'][1:3] == [3, 1], f'DTWID: episode 3 starts at E3M1 ({g["gs"]})')
    page.evaluate("() => __shell.quitToTitle()")

    # -- SIGIL needs The Ultimate Doom: synthetic registered / Ultimate IWAD shapes (never run)
    plays_on = page.evaluate("""async () => {
      const L = window.__L;
      const wad = (eps) => { const names = ['PLAYPAL', 'COLORMAP']; for (const e of eps) for (let m = 1; m <= 9; m++) names.push(`E${e}M${m}`);
        const n = names.length, b = new Uint8Array(12 + 16 * n), dv = new DataView(b.buffer);
        b.set([73, 87, 65, 68]); dv.setInt32(4, n, true); dv.setInt32(8, 12, true);
        names.forEach((nm, i) => { dv.setInt32(12 + 16 * i, 12, true); [...nm].forEach((ch, k) => { b[20 + 16 * i + k] = ch.charCodeAt(0); }); });
        return b; };
      const S = (await import('./src/shell/screens.js')).screens(__shell);
      const sig = L.library.entry(L.catalog.get('sigil').sha1);
      const labels = () => S.libraryBase(sig).items().map((i) => i.label || i.text).filter(Boolean);
      const reg = await L.library.addBytes(wad([1, 2, 3]), 'doom.wad', { source: 'upload' });
      const a = labels();
      await L.library.remove(reg.sha1);
      const ult = await L.library.addBytes(wad([1, 2, 3, 4]), 'doom.wad', { source: 'upload' });
      const b = labels();
      await L.library.remove(ult.sha1);
      return { reg: a, ult: b };
    }""")
    ok(not any(l == 'Doom' for l in plays_on['reg']) and 'Freedoom: Phase 1' in plays_on['reg'] and any('Ultimate' in l for l in plays_on['reg']),
       f'SIGIL: registered Doom is not offered, with a note ({plays_on["reg"]})')
    ok('Doom' in plays_on['ult'] and 'Freedoom: Phase 1' in plays_on['ult'], f'SIGIL: The Ultimate Doom is offered ({plays_on["ult"]})')

    # -- another release of SIGIL (the re-release's sigil.wad): recognized, rooms use the catalog's
    alt = page.evaluate("""async () => {
      const L = window.__L; const c = L.catalog.get('sigil');
      const off = await L.library.get(c.sha1);
      const b = new Uint8Array(off.length + 1); b.set(off);
      const e = await L.library.addBytes(b, 'sigil.wad', { source: 'upload' });
      const ref = L.library.ref(e.sha1);
      const out = { title: e.title, author: e.author, alt: e.alt, bases: L.basesFor(e), ref };
      await L.library.remove(e.sha1);
      return out;
    }""")
    ok(alt['title'] == 'SIGIL' and alt['alt'] == 'sigil' and alt['bases'] == ['doom', 'freedoom1'],
       f'a re-release sigil.wad is recognized as SIGIL by John Romero ({alt["title"]}, {alt["author"]})')
    ok(alt['ref']['sha1'] == byid['sigil']['sha1'] and alt['ref']['catalogId'] == 'sigil' and alt['ref']['source'] == 'catalog',
       'in a room it stands for the catalog SIGIL (every player can fetch that one)')
    ok(not page.errors, f'no page errors ({page.errors[:3]})')
    page.close()

    # -- a co-op room with SIGIL on Freedoom: Phase 1
    hctx = browser.new_context()           # the host keeps its subscriptions (own profile)
    host = open_page(hctx, a.verbose, 'host')
    host.evaluate("async () => { await window.__L.library.subscribe({ catalogId: 'sigil' }); }")
    room = host.evaluate("""async () => {
      const G = await import('./src/shell/lobby/game.js'); const L = window.__L; const ui = __shell.onlineUI;
      let g = G.makeGame({ iwad: 'freedoom1', mode: 'coop', skill: 2 });
      const before = G.mapOptions(g).length;
      g = G.withWad(g, L.library.ref(L.catalog.get('sigil').sha1));
      const opts = G.mapOptions(g).map((o) => o[1]);
      ui.draft.game = g; ui.draft.botQuota = 0;
      await ui.host({ name: 'Sigil coop', access: 'public', password: '' });
      return { before, opts, map: g.map, mapName: g.mapName, lump: G.mapLump(g), args: G.netArgs(g, true, 2).join(' '),
        back: G.withoutWad(g, g.wads[0].sha1).map };
    }""")
    ok(room['before'] == 9 and len(room['opts']) == 18 and room['opts'][9].startswith("E5M1 Baphomet"),
       f'the room\'s Map list gains E5M1-E5M9 with SIGIL ({room["opts"][9:11]})')
    ok(room['map'] == 51 and room['lump'] == 'E5M1' and '-warp 5 1' in room['args'] and room['back'] == 1,
       f'adding SIGIL takes the room to E5M1 ({room["mapName"]}); taking it out goes back to E1M1')
    ok(wait(host, '__shell.online.room && __shell.online.isHost && __shell.onlineUI.inLobby()'), 'the host makes the room')
    code = host.evaluate('__shell.online.room.code')
    rg = host.evaluate('__shell.online.room.game')
    ok(rg['map'] == 51 and rg['wads'][0]['catalogId'] == 'sigil' and not host.evaluate('__shell.online.room.customWads'),
       'the room has SIGIL as a curated WAD and E5M1 as its map')

    mctx = browser.new_context()
    member = open_page(mctx, a.verbose, 'member')
    member.evaluate(f'__shell.onlineUI.join("{code}", "")')
    ok(wait(member, '__shell.online.room && __shell.onlineUI.inLobby()'), 'a member joins')
    sig = byid['sigil']['sha1']
    ok(wait(member, '(h) => window.__L.library.has(h)', 120000, sig), 'the member gets SIGIL from the catalog')
    e = member.evaluate('(h) => window.__L.library.entry(h)', sig)
    ok(e and e['catalogId'] == 'sigil' and not e['temporary'], 'and keeps it (a curated WAD)')

    # a second member whose catalog download fails: SIGIL comes from the host (free to share)
    tctx = browser.new_context()
    third = open_page(tctx, a.verbose, 'third')
    third.route('**/wads/catalog/sigil', lambda r: r.fulfill(status=502, content_type='application/json', body='{"error":"upstream"}'))
    third.evaluate(f'__shell.onlineUI.join("{code}", "")')
    ok(wait(third, '__shell.online.room && __shell.onlineUI.inLobby()'), 'a second member joins (its catalog download blocked)')
    ok(wait(third, '(h) => window.__L.library.has(h)', 120000, sig), 'it gets SIGIL from the host instead, SHA-1 checked')
    e3 = third.evaluate('(h) => window.__L.library.entry(h)', sig)
    ok(e3 and e3['catalogId'] == 'sigil', f'stored as the curated SIGIL ({e3 and e3["source"]})')

    for pg in (member, third):
        pg.evaluate('__shell.online.ready(true)')
    ok(wait(host, '__shell.online.room.members.length === 3 && __shell.online.room.members.every((m) => (m.id === __shell.online.room.host || m.ready) && !(m.missing && m.missing.wads && m.missing.wads.length))', 30000),
       'everyone has the WADs and is ready')
    host.evaluate('__shell.onlineUI.start()')
    together = all(wait(pg, in_map(5, 1, 3), 90000) for pg in (host, member, third))
    ok(together, 'all three play SIGIL E5M1 together (co-op, 3 players)')
    if not together:
        for n, pg in (('host', host), ('member', member), ('third', third)):
            print('   ', n, pg.evaluate(GS), pg.evaluate(NET), pg.evaluate('__shell.onlineUI.status'))
    ok(host.evaluate(GS)[3] == 0, 'co-op (not deathmatch)')
    host.evaluate('__shell.quitToTitle()')
    wait(member, '__shell.state === "title" && __shell.onlineUI.inLobby()', 20000)
    third.evaluate('__shell.onlineUI.leave()')
    third.close()

    # -- deathmatch with D2TWID on Freedoom: Phase 2
    host.evaluate("async () => { await window.__L.library.subscribe({ catalogId: 'd2twid' }); }")
    host.evaluate("""async () => {
      const G = await import('./src/shell/lobby/game.js'); const L = window.__L;
      let g = G.makeGame({ iwad: 'freedoom2', mode: 'dm', skill: 2, monsters: false });
      g = G.withWad(g, L.library.ref(L.catalog.get('d2twid').sha1));
      g = await G.finishGame(g);
      __shell.onlineUI.draft.game = g;
      __shell.online.setGame(g, 0);
    }""")
    d2 = byid['d2twid']['sha1']
    ok(wait(member, '(h) => window.__L.library.has(h)', 120000, d2), 'the member gets D2TWID for the deathmatch room')
    member.evaluate('__shell.online.ready(true)')
    wait(host, '__shell.online.room.members.every((m) => (m.id === __shell.online.room.host || m.ready) && !(m.missing && m.missing.wads && m.missing.wads.length))', 30000)
    host.evaluate('__shell.onlineUI.start()')
    dm = wait(host, in_map(1, 1, 2), 90000) and wait(member, in_map(1, 1, 2), 90000)
    ok(dm and host.evaluate(GS)[3] == 1, f'both play D2TWID MAP01 in deathmatch ({host.evaluate(GS)})')
    host.evaluate('__shell.quitToTitle()')
    ok(any('SIGIL on Freedoom' in json.dumps(h) for h in HOOKED), f'the server logged the SIGIL room to the mock webhook ({len(HOOKED)} posts)')
    for n, pg in (('host', host), ('member', member)):
        ok(not pg.errors, f'no page errors on the {n} ({pg.errors[:3]})')


if __name__ == '__main__':
    main()
