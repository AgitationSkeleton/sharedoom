"""The WAD library (src/wads/), the WADs tab and the server's WAD proxy, headless.

    "C:/Program Files/Python313/python.exe" tools/verify/wads.py [--verbose] [--no-network]

Checks, in headless Chromium against a local server (wrangler dev):
- IndexedDB: a file stored, read back byte for byte, still there after a reload, deleted;
- IWAD identification on synthetic WADs built here (fake lump directories shaped like
  Doom, The Ultimate Doom, Doom II, Plutonia, TNT, Chex Quest, Freedoom); Chex Quest 3,
  Heretic and Hexen IWADs refused; no real commercial WAD is used or fetched;
- PWAD checks: UDMF, Hexen-format, ZDoom-only and compressed-node PWADs refused with a
  reason; a plain PWAD and a .deh patch accepted;
- the WADs tab: curated cards in a grid (the pinned ones first: Back to Saturn X, then DWANGO 5); Upload WAD under My WADs with the bundled
  LIMEWAR PWAD (an upload, with Delete, not a subscription);
- the idgames grid on a mocked index (route interception): every sort order, game and type filters,
  search, infinite scroll, arrow keys across the grid, the detail page with the full text file;
- Subscribe / Unsubscribe on an idgames card (mocked zip) and a curated card: library state, the
  Singleplayer add-on appearing and going; a WAD Crispy cannot run refused with a plain reason; a
  lobby's temporary WAD kept once subscribed; the phone portrait layout (one or two columns);
- pickFile({expect}) refusing a different IWAD and taking the right one;
- the lobby rule: temporary WADs from a lobby kept out of the lists, dropped by
  dropTemporary() and at start-up, never for files the player already had;
- one curated download through the local proxy (DWANGO 5 from Sentinel's Playground: real network, SHA-1 checked,
  shown with its free-distribution note), then MAP01 started with it on Freedoom: Phase 2;
- idgames search through the proxy against a synthetic file list (no network);
- Singleplayer: a copy of wads/freedoom2.wad imported as an upload is listed and a game
  starts on it (library -> engine file system).

Static server on SHAREDOOM_TEST_PORT (default 8793); wrangler dev on WADS_SERVER_PORT
(default 8831, inspector 8832). Wrangler: server/node_modules, or WRANGLER_JS. Pages get
nolock.js (never a visible window). Only processes this test started are stopped.
"""
import argparse, functools, gzip, http.server, io, json, os, shutil, struct, subprocess, sys, threading, time, urllib.request, zipfile
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import launch, NOLOCK  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PORT = int(os.environ.get('SHAREDOOM_TEST_PORT', '8793'))
SPORT = int(os.environ.get('WADS_SERVER_PORT', '8831'))
SERVER = f'http://127.0.0.1:{SPORT}'
WORK = os.path.join(ROOT, 'work', 'wads-test')

failures = 0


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


def serve():
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def start_wrangler():
    js = os.path.join(ROOT, 'server', 'node_modules', 'wrangler', 'bin', 'wrangler.js')
    if not os.path.exists(js):
        js = os.environ.get('WRANGLER_JS')
        if not js:
            sys.exit('wrangler not found: npm install in server/, or set WRANGLER_JS')
    fake = f'http://127.0.0.1:{PORT}/work/wads-test/idgames/'
    log = open(os.path.join(ROOT, 'work', 'wads-wrangler.log'), 'w')
    proc = subprocess.Popen([shutil.which('node'), js, 'dev', '--port', str(SPORT), '--inspector-port', str(SPORT + 1),
                             '--ip', '127.0.0.1', '--show-interactive-dev-session=false',
                             # search goes to a synthetic file list here, never to idgames
                             '--var', f'IDGAMES_API:{fake}api.php', '--var', f'IDGAMES_INDEX:{fake}'],
                            cwd=os.path.join(ROOT, 'server'), stdout=log, stderr=subprocess.STDOUT)
    for _ in range(120):
        time.sleep(0.5)
        try:
            if urllib.request.urlopen(SERVER + '/health', timeout=2).status == 200:
                return proc, log
        except Exception:
            pass
    stop(proc)
    raise SystemExit('wrangler dev did not start (see work/wads-wrangler.log)')


def stop(proc):
    if proc and proc.poll() is None:
        if os.name == 'nt':
            subprocess.run(['taskkill', '/PID', str(proc.pid), '/T', '/F'], capture_output=True)
        else:
            proc.kill()


# ---- synthetic WADs ------------------------------------------------------------------

MAP_LUMPS = ['THINGS', 'LINEDEFS', 'SIDEDEFS', 'VERTEXES', 'SEGS', 'SSECTORS', 'NODES', 'SECTORS', 'REJECT', 'BLOCKMAP']


def wad(kind, lumps):
    """lumps: [(name, bytes)] -> WAD bytes."""
    data, dirs, pos = b'', b'', 12
    for name, body in lumps:
        dirs += struct.pack('<ii8s', pos, len(body), name.encode('latin1'))
        data += body
        pos += len(body)
    return kind.encode() + struct.pack('<ii', len(lumps), 12 + len(data)) + data + dirs


def maps(names, extra=None, nodes=b''):
    out = []
    for m in names:
        out.append((m, b''))
        for l in MAP_LUMPS:
            out.append((l, nodes if l == 'NODES' else b''))
        for e in (extra or []):
            out.append((e, b'x'))
    return out


def endoom(text):
    return b''.join(bytes([ord(c), 7]) for c in text.ljust(2000)[:2000])


BASE = [('PLAYPAL', bytes(768)), ('COLORMAP', bytes(256)), ('TITLEPIC', b'p')]
E = lambda eps, n=9: [f'E{e}M{m}' for e in eps for m in range(1, n + 1)]
M = [f'MAP{i:02d}' for i in range(1, 33)]

SYNTH = {
    # name: (file name, bytes, expected game or refusal reason)
    'doom': ('doom.wad', wad('IWAD', BASE + maps(E([1, 2, 3]))), 'doom'),
    'ultimate': ('doomu.wad', wad('IWAD', BASE + maps(E([1, 2, 3, 4]))), 'doom'),
    'doom2': ('doom2.wad', wad('IWAD', BASE + maps(M)), 'doom2'),
    'plutonia': ('plutonia.wad', wad('IWAD', BASE + maps(M) + [('ENDOOM', endoom('THE PLUTONIA EXPERIMENT'))]), 'plutonia'),
    'tnt': ('evil.wad', wad('IWAD', BASE + maps(M) + [('ENDOOM', endoom('TNT: EVILUTION'))]), 'tnt'),
    'chex': ('chex.wad', wad('IWAD', BASE + maps(E([1], 5))), 'chex'),
    'freedoom2': ('fd2.wad', wad('IWAD', BASE + [('FREEDOOM', b'1')] + maps(M)), 'freedoom2'),
    'chex3': ('chex3.wad', wad('IWAD', BASE + maps(E([1, 2, 3], 5)) + [('DECORATE', b'actor x {}'), ('MAPINFO', b'map E1M1 "x"')]), '!chex3'),
    'heretic': ('heretic.wad', wad('IWAD', BASE[:2] + [('TITLE', b't'), ('M_HTIC', b'h')] + maps(E([1, 2, 3]))), '!not doom'),
    'hexen': ('hexen.wad', wad('IWAD', BASE + maps(M[:4], ['BEHAVIOR'])), '!not doom'),
    'p_plain': ('mymaps.wad', wad('PWAD', maps(M[:3])), 'doom2'),
    'p_exmy': ('e1.wad', wad('PWAD', maps(E([1], 3))), 'doom'),
    'p_udmf': ('udmf.wad', wad('PWAD', [('MAP01', b''), ('TEXTMAP', b'namespace="zdoom";'), ('ENDMAP', b'')]), '!udmf'),
    'p_hexen': ('hexfmt.wad', wad('PWAD', maps(M[:2], ['BEHAVIOR'])), '!hexen'),
    'p_zdoom': ('zd.wad', wad('PWAD', maps(M[:1]) + [('DECORATE', b'actor y {}')]), '!zdoom'),
    'p_znod': ('znod.wad', wad('PWAD', maps(M[:1], nodes=b'ZNOD\x78\x9c')), '!znodes'),
}


def write_fixtures():
    if os.path.isdir(WORK):
        shutil.rmtree(WORK)
    os.makedirs(os.path.join(WORK, 'idgames'))
    for key, (fname, data, _) in SYNTH.items():
        open(os.path.join(WORK, key + '.wad'), 'wb').write(data)
    open(os.path.join(WORK, 'patch.deh'), 'w').write('Patch File for DeHackEd v3.0\n\nThing 1 (Player)\nHit points = 200\n')
    # a synthetic idgames file list: two vanilla level folders and one Ports folder (left out)
    listing = '\n'.join([
        './levels/doom2/deathmatch/a-c:', 'total 2',
        '-rw-rw-r-- 1 idgmaint idgames  12345 Jan  1  1999 bloodtest.zip',
        '-rw-rw-r-- 1 idgmaint idgames   2222 Jan  1  1999 bloodtest.txt', '',
        './levels/doom/a-c:', 'total 1',
        '-rw-rw-r-- 1 idgmaint idgames  54321 Feb  2  1996 bloodtest2.zip', '',
        './levels/doom2/Ports/a-c:', 'total 1',
        '-rw-rw-r-- 1 idgmaint idgames  99999 Mar  3  2010 bloodtest3.zip', ''])
    with gzip.open(os.path.join(WORK, 'idgames', 'ls-laR.gz'), 'wt', newline='\n') as f:
        f.write(listing)


# ---- mocked idgames (route interception): an index with ratings, text files, zips ---------

def mock_rows():
    rows = []
    for i in range(60):
        game = 'doom2' if i % 2 == 0 else 'doom'
        folder = 'deathmatch/a-c' if i % 3 == 0 else 'a-c'
        rows.append([f'levels/{game}/{folder}/mock{i:02d}', f'Mock Pack {(i * 37) % 60:02d}', f'Author {(i * 11) % 60:02d}',
                     f'Mock description {i}.', f'{1994 + i % 30}-{1 + i % 12:02d}-{1 + i % 28:02d}', 10000 + ((i * 53) % 60) * 1000, '',
                     None if i % 10 == 9 else round(((i * 17) % 50) / 10 + 0.01 * i / 60, 3), None if i % 10 == 9 else 5 + (i * 29) % 60])
    rows.append(['levels/doom2/a-c/udmfmaps', 'UDMF Maps', 'Someone', 'Needs a newer port.', '2020-01-01', 5000, '', 4.0, 2])
    return rows


def zip_of(name, data, txt='Title : Mock\nAuthor : Test\n'):
    b = io.BytesIO()
    with zipfile.ZipFile(b, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr(name, data)
        z.writestr(name.rsplit('.', 1)[0] + '.txt', txt)
    return b.getvalue()


MOCK_INDEX = gzip.compress(json.dumps({'v': 1, 'generated': '2026-12-05', 'fields': ['path', 'title', 'author', 'description', 'date', 'size', 'engine', 'rating', 'votes'],
                                       'files': mock_rows()}).encode())


def mock_idgames(page):
    cors = {'Access-Control-Allow-Origin': '*'}
    good = zip_of('MOCKMAPS.WAD', SYNTH['p_plain'][1])
    bad = zip_of('UDMF.WAD', SYNTH['p_udmf'][1])

    def files(route):
        u = route.request.url
        if 'txt=1' in u:
            route.fulfill(body='Title : Mock\nAuthor : Test\n\nDescription : the full text file of ' + u.split('/')[-1].split('?')[0] + '\n', headers=cors)
        else:
            route.fulfill(body=bad if 'udmfmaps' in u else good, headers={**cors, 'Content-Type': 'application/zip'})
    page.route('**/wads/idgames/index', lambda r: r.fulfill(body=MOCK_INDEX, headers={**cors, 'Content-Type': 'application/gzip'}))
    page.route('**/wads/idgames/levels/**', files)


def expected_order(sort, rows, game='all', kind='all', q=''):
    cards = []
    for r in rows:
        path, title, author, desc, date, size, engine, rating, votes = r
        g = 'doom2' if path.startswith('levels/doom2/') else 'doom'
        dm = '/deathmatch' in path
        hay = f"{path.split('/')[-1]} {title} {author} {desc}".lower()
        if (game == 'all' or g == game) and (kind == 'all' or (kind == 'dm') == dm) and all(w in hay for w in q.lower().split()):
            cards.append(dict(path=path, title=title, author=author, date=date, size=size, rating=rating, votes=votes))
    nl = lambda v: (v is None, -(v or 0))
    key = {
        'rating': lambda c: (nl(c['rating']), nl(c['votes'])),
        'votes': lambda c: (nl(c['votes']), nl(c['rating'])),
        'new': lambda c: tuple(-ord(ch) for ch in c['date']),
        'old': lambda c: c['date'],
        'title': lambda c: c['title'].lower(),
        'author': lambda c: (c['author'].lower(), c['title'].lower()),
        'size': lambda c: -c['size'],
    }[sort]
    return ['i:' + c['path'] for c in sorted(cards, key=key)]


CARDS = "() => [...document.querySelectorAll('#menu .wcard')].map((e) => e.dataset.key)"
WAIT_IDLE = "() => __shell.menu.screen.state && !__shell.menu.screen.state.loading"


def set_control(page, label, value):
    page.evaluate("([l, v]) => __shell.menu.items.find((i) => i.label === l).set(v)", [label, value])
    page.wait_for_timeout(350)
    page.wait_for_function(WAIT_IDLE, timeout=15000)
    page.wait_for_timeout(100)


def sp_labels(page):
    return page.evaluate("""async () => {
      const S = (await import('./src/shell/screens.js')).screens(__shell);
      // (the root and its Add-ons folder: IWADs at the root, every add-on in the folder)
      return [...S.newGame().items(), ...S.addons().items()].map((i) => i.label).filter(Boolean);
    }""")


def open_tab(page, mode='single', tab='curated', fresh=True):
    page.evaluate("""async ([mode, tab, fresh]) => {
      const { wadsTab } = await import('./src/shell/screens-wads.js');
      if (fresh) __shell.menu.reset(__shell.menu.stack[0]);
      __shell.menu.push(wadsTab(__shell.menu, { mode, tab }));
    }""", [mode, tab, fresh])
    page.wait_for_timeout(400)
    if tab == 'idgames':
        page.wait_for_function(WAIT_IDLE, timeout=15000)


def click_card_button(page, key):
    page.click(f'#menu .wcard[data-key="{key}"] .wsub')


def columns(page):
    return page.evaluate("""() => {
      const xs = [...document.querySelectorAll('#menu .wcard')].map((e) => Math.round(e.getBoundingClientRect().left));
      return new Set(xs).size;
    }""")


# ---- page helpers ---------------------------------------------------------------------

LIB = "await import('./src/wads/library.js')"
IDENT = """async (keys) => {
  const { identify } = await import('./src/wads/identify.js');
  const out = {};
  for (const [key, fname] of keys) {
    const bytes = new Uint8Array(await (await fetch('./work/wads-test/' + key + '.wad')).arrayBuffer());
    try { const i = await identify(bytes, fname); out[key] = { kind: i.kind, game: i.game, warnings: i.warnings }; }
    catch (e) { out[key] = { reason: e.reason || 'error', text: e.text || String(e) }; }
  }
  return out;
}"""


def open_page(ctx, verbose, name='page', init=None, viewport=None):
    page = ctx.new_page()
    page.set_viewport_size(viewport or {'width': 900, 'height': 560})
    page.add_init_script(path=NOLOCK)
    if init:
        page.add_init_script(init)
    page.errors = []
    page.on('pageerror', lambda e: page.errors.append(str(e)))
    if verbose:
        page.on('console', lambda m: print(f'   [{name}]', m.text[:220], flush=True))
    page.goto(f'http://127.0.0.1:{PORT}/index.html?test&server={SERVER}')
    page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=90000)
    page.evaluate(f"async () => {{ const L = {LIB}; await L.library.ready(); await L.catalog.ready(); window.__L = L; }}")
    return page


def click_to_pick(page, js_call):
    """Run a library call that opens the file browser from a real click (browsers want a user gesture)."""
    page.evaluate("""(call) => {
      const b = document.createElement('button');
      b.id = 'pickbtn'; b.textContent = 'pick';
      b.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;width:60px;height:30px';
      b.onclick = async () => {
        const L = await import('./src/wads/library.js');
        window.__pick = null;
        try { const e = await (new Function('L', 'return ' + call))(L); window.__pick = { ok: true, entry: e }; }
        catch (err) { window.__pick = { ok: false, reason: err.reason, text: err.text || String(err) }; }
        b.remove();
      };
      document.body.append(b);
    }""", js_call)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--verbose', action='store_true')
    ap.add_argument('--no-network', action='store_true', help='skip the curated download (the only network fetch)')
    a = ap.parse_args()
    os.makedirs(os.path.join(ROOT, 'work'), exist_ok=True)
    write_fixtures()
    srv = serve()
    proc, log = start_wrangler()
    try:
        with sync_playwright() as p:
            browser = launch(p)
            ctx = browser.new_context()           # one profile: every page shares IndexedDB, like tabs
            run(ctx, a)
            browser.close()
    finally:
        stop(proc)
        log.close()
        srv.shutdown()
        shutil.rmtree(WORK, ignore_errors=True)
    print(('ALL PASSED' if not failures else f'{failures} FAILED'), flush=True)
    sys.exit(1 if failures else 0)


def run(browser, a):
    page = open_page(browser, a.verbose)
    mock_idgames(page)

    # -- identification on synthetic WADs
    res = page.evaluate(IDENT, [[k, v[0]] for k, v in SYNTH.items()])
    for key, (fname, _, want) in SYNTH.items():
        r = res[key]
        if want.startswith('!'):
            ok(r.get('reason') == want[1:], f'{key}: refused ({want[1:]}): {r.get("text", r)}')
        else:
            ok(r.get('game') == want and 'reason' not in r, f'{key}: identified as {want} ({r})')

    # -- IndexedDB: store, read back, survive a reload, delete
    st = page.evaluate(f"""async () => {{
      const L = {LIB};
      const bytes = new Uint8Array(await (await fetch('./work/wads-test/doom2.wad')).arrayBuffer());
      const e = await L.library.addBytes(bytes, 'doom2.wad', {{ source: 'upload' }});
      const back = await L.library.get(e.sha1);
      const same = back.length === bytes.length && back.every((b, i) => b === bytes[i]);
      return {{ sha1: e.sha1, kind: e.kind, game: e.game, commercial: e.commercial, same,
        listed: L.library.list({{ kind: 'iwad' }}).some((x) => x.sha1 === e.sha1) }};
    }}""")
    ok(st['same'] and st['kind'] == 'iwad' and st['game'] == 'doom2' and st['commercial'] and st['listed'],
       f'IndexedDB: stored a Doom II-shaped IWAD and read it back byte for byte ({st["sha1"][:10]})')
    page.reload()
    page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=90000)
    kept = page.evaluate(f"async (h) => {{ const L = {LIB}; await L.library.ready(); return L.library.has(h); }}", st['sha1'])
    ok(kept, 'IndexedDB: the file is still there after a reload')
    menu = page.evaluate(f"""async () => {{
      const L = {LIB}; await L.catalog.ready();
      __shell.menu.push((await import('./src/shell/screens.js')).screens(__shell).newGame());
      return __shell.menu.items.filter((i) => i.label).map((i) => i.label);
    }}""")
    ok('Doom II' in menu and 'Add-ons' in menu and 'Add-ons / WADs' not in menu, f'Singleplayer lists the stored IWAD and the Add-ons folder ({menu})')
    page.evaluate("() => { __shell.menu.reset(__shell.menu.stack[0]); }")
    gone = page.evaluate(f"async (h) => {{ const L = {LIB}; await L.library.remove(h); return L.library.has(h); }}", st['sha1'])
    ok(not gone, 'IndexedDB: deleted')

    # -- .deh patch becomes a one-lump PWAD
    deh = page.evaluate(f"""async () => {{
      const L = {LIB};
      const bytes = new Uint8Array(await (await fetch('./work/wads-test/patch.deh')).arrayBuffer());
      const e = await L.library.addBytes(bytes, 'patch.deh');
      const w = await L.library.get(e.sha1);
      const r = {{ kind: e.kind, deh: e.deh, head: String.fromCharCode(...w.subarray(0, 4)) }};
      await L.library.remove(e.sha1);
      return r;
    }}""")
    ok(deh['kind'] == 'pwad' and deh['deh'] and deh['head'] == 'PWAD', f'.deh accepted as a DEHACKED PWAD ({deh})')

    # -- the WADs tab: curated cards in a grid (pinned first, then DWANGO 5), Upload WAD under My WADs
    open_tab(page)
    keys = page.evaluate(CARDS)
    listed = [e for e in json.load(open(os.path.join(ROOT, 'src', 'wads', 'catalog.json'), encoding='utf-8'))['entries'] if not e.get('helper')]
    n = len(listed)
    want = ['c:' + e['id'] for e in listed if e.get('pinned')] + ['c:dwango5']
    ok(keys[:len(want)] == want and len(keys) == n and all(k.startswith('c:') for k in keys), f'WADs tab: {n} curated cards, pinned then DWANGO 5 first ({keys[:3]}...)')
    ok(columns(page) >= 2, f'WADs tab: the cards form a grid ({columns(page)} columns at 900px)')
    page.click('#menu .wtab[data-tab="mine"]')
    page.wait_for_timeout(300)
    idx = page.evaluate("() => __shell.menu.items.findIndex((i) => i.label === 'Upload WAD')")
    with page.expect_file_chooser() as fc:
        page.click(f'#menu .item[data-i="{idx}"]')
    fc.value.set_files(os.path.join(ROOT, 'wads', 'limewar.wad'))
    page.wait_for_function("() => __shell.menu.screen.title === 'Added'", timeout=15000)
    up = page.evaluate(f"async () => {{ const L = {LIB}; return L.library.list({{ kind: 'pwad' }}).find((e) => e.name === 'LIMEWAR.WAD'); }}")
    ok(bool(up) and up['game'] == 'doom2' and up['source'] == 'upload' and 'MAP01' in up['maps'] and not up['subscribed'],
       f'Upload WAD: LIMEWAR.WAD stored as a Doom II PWAD, an upload, not a subscription ({up and {k: up[k] for k in ("game", "source", "subscribed")}})')
    page.evaluate("() => __shell.menu.pop()")
    page.wait_for_timeout(200)
    mine = page.evaluate(CARDS)
    btn = page.evaluate(f"() => document.querySelector('#menu .wcard[data-key=\"s:{up['sha1']}\"] .wsub')?.getAttribute('aria-label')") if up else None
    ok(up and f"s:{up['sha1']}" in mine and btn == 'Delete', f'My WADs lists the upload with Delete ({btn})')
    page.evaluate("() => __shell.menu.reset(__shell.menu.stack[0])")

    # -- pickFile with an expected IWAD
    click_to_pick(page, "L.library.pickFile({ accept: 'iwad', expect: 'tnt' })")
    with page.expect_file_chooser() as fc:
        page.click('#pickbtn')
    fc.value.set_files(os.path.join(WORK, 'doom2.wad'))
    page.wait_for_function('window.__pick', timeout=15000)
    pk = page.evaluate('window.__pick')
    ok(not pk['ok'] and pk['reason'] == 'expect', f'pickFile(expect tnt) refuses a Doom II IWAD: "{pk.get("text")}"')
    click_to_pick(page, "L.library.pickFile({ accept: 'iwad', expect: 'tnt' })")
    with page.expect_file_chooser() as fc:
        page.click('#pickbtn')
    fc.value.set_files(os.path.join(WORK, 'tnt.wad'))
    page.wait_for_function('window.__pick', timeout=15000)
    pk = page.evaluate('window.__pick')
    ok(pk['ok'] and pk['entry']['game'] == 'tnt', 'pickFile(expect tnt) takes a TNT IWAD')
    click_to_pick(page, "L.library.pickFile({ accept: 'pwad' })")
    with page.expect_file_chooser() as fc:
        page.click('#pickbtn')
    fc.value.set_files(os.path.join(WORK, 'p_udmf.wad'))
    page.wait_for_function('window.__pick', timeout=15000)
    pk = page.evaluate('window.__pick')
    ok(not pk['ok'] and pk['reason'] == 'udmf', f'pickFile refuses a UDMF PWAD: "{pk.get("text")}"')

    # -- the lobby rule: temporary WADs
    tmp = page.evaluate(f"""async () => {{
      const L = {LIB}, lib = L.library;
      const get = async (k) => new Uint8Array(await (await fetch('./work/wads-test/' + k + '.wad')).arrayBuffer());
      const {{ sha1 }} = await import('./src/wads/sha1.js');
      const plain = await get('p_plain'), exmy = await get('p_exmy');
      const mine = await lib.addBytes(exmy, 'E1.WAD', {{ source: 'upload' }});     // the player's own file
      const refs = [
        {{ sha1: await sha1(plain), name: 'MYMAPS.WAD', size: plain.length, title: 'Lobby maps', author: 'Host', source: 'upload', catalogId: null }},
        {{ sha1: mine.sha1, name: 'E1.WAD', size: exmy.length, title: 'E1', author: '', source: 'upload', catalogId: null }},
      ];
      const asked = [];
      await lib.ensure(refs, {{ temporary: true, fromPeer: async (h) => {{ asked.push(h); return h === refs[0].sha1 ? plain : exmy; }} }});
      const out = {{
        asked: asked.length,
        tempFlag: lib.entry(refs[0].sha1)?.temporary,
        hiddenFromList: !lib.list().some((e) => e.sha1 === refs[0].sha1),
        inTempList: lib.list({{ temporary: true }}).some((e) => e.sha1 === refs[0].sha1),
        mineKept: lib.entry(mine.sha1)?.temporary === false,
      }};
      // a bad copy from the host is refused
      try {{ await lib.ensure([{{ ...refs[0], sha1: 'f'.repeat(40) }}], {{ temporary: true, fromPeer: async () => plain }}); out.badRefused = false; }}
      catch (e) {{ out.badRefused = e.reason === 'checksum'; }}
      await lib.dropTemporary();
      out.droppedTemp = !lib.has(refs[0].sha1);
      out.keptMine = lib.has(mine.sha1);
      // one more temporary file, left behind as if the tab crashed
      await lib.ensure([refs[0]], {{ temporary: true, fromPeer: async () => plain }});
      out.leftover = refs[0].sha1;
      return out;
    }}""")
    ok(tmp['asked'] == 1, 'ensure asks the host only for the missing WAD')
    ok(tmp['tempFlag'] is True and tmp['hiddenFromList'] and tmp['inTempList'], 'ensure(temporary): a lobby-only WAD is flagged temporary and left out of the lists')
    ok(tmp['mineKept'], 'ensure(temporary) never marks a file the player already had')
    ok(tmp['badRefused'], 'ensure refuses a host copy that fails its SHA-1 check')
    ok(tmp['droppedTemp'] and tmp['keptMine'], 'dropTemporary deletes lobby-only WADs and keeps the player\'s own')
    page.close()
    # a new page after the old tab is gone (its heartbeat cleared): the leftover goes at start-up
    page = open_page(browser, a.verbose, 'page2', init="""(() => { try { for (const k of Object.keys(localStorage)) if (k.startsWith('sharedoom-wads-tab-')) localStorage.removeItem(k); } catch (e) {} })()""")
    mock_idgames(page)
    left = page.evaluate(f"async (h) => {{ const L = {LIB}; await L.library.ready(); return L.library.has(h); }}", tmp['leftover'])
    ok(not left, 'start-up deletes temporary WADs left by a closed or crashed tab')

    # -- the proxy refuses what is not allowed
    # (straight to the server: the page's idgames mock would answer these)
    def status(u):
        try:
            return urllib.request.urlopen(SERVER + u, timeout=10).status
        except urllib.error.HTTPError as e:
            return e.code
    refusals = [status('/wads/catalog/not-a-wad'), status('/wads/idgames/utils/serial/dwango'), status('/wads/idgames/levels/doom2/..%2F..%2Fx')]
    idx_ok = status('/wads/idgames/index') == 200
    ok(idx_ok, 'proxy: GET /wads/idgames/index serves the metadata index')
    ok(refusals[0] == 404 and refusals[1] == 400 and refusals[2] == 400, f'proxy: unknown catalog id 404, non-level idgames paths 400 ({refusals})')

    # -- idgames search through the proxy (synthetic file list, no network)
    sr = page.evaluate(f"async () => {{ const L = {LIB}; return await L.idgames.search('bloodtest'); }}")
    paths = sorted(r['path'] for r in sr)
    ok(paths == ['levels/doom/a-c/bloodtest2', 'levels/doom2/deathmatch/a-c/bloodtest'],
       f'idgames search: vanilla level folders only, Ports left out ({paths})')

    # -- map titles and automap thumbnails without the WAD
    pv = page.evaluate(f"""async () => {{
      const L = {LIB};
      const sum = (p) => p && {{ n: p.lines.length, kinds: [0, 1, 2].map((k) => p.lines.filter((l) => l[4] === k).length), w: p.bounds.maxX - p.bounds.minX }};
      const titles = await L.catalog.maps('dwango8');
      return {{
        title1: titles[0], titles20: (await L.catalog.maps('dwango20')).length,
        d8: sum(await L.catalog.mapPreview('dwango8', 'MAP01')),
        gwFile: sum(await L.catalog.mapPreview('dwango5', 1)),
        fd2: sum(await L.catalog.mapPreview('freedoom2', 1)),
        d1: sum(await L.catalog.mapPreview('doom1', 11)),
        lime: sum(await L.catalog.mapPreview('limewar', 'MAP31')),
        none: await L.catalog.mapPreview('dwango8', 'MAP30'),
        stored: L.library.has(L.catalog.get('dwango8').sha1),
      }};
    }}""")
    ok(pv['title1'] == [1, 'Crypt'] and pv['titles20'] == 32, f'catalog map titles (dwango8 MAP01 {pv["title1"]})')
    ok(not pv['stored'] and pv['d8'] and 50 < pv['d8']['n'] < 2000 and pv['d8']['w'] > 500 and pv['none'] is None,
       f'mapPreview from the pre-made file, no WAD needed (dwango8 MAP01: {pv["d8"]})')
    ok(all(pv[k] and pv[k]['n'] > 50 and pv[k]['kinds'][0] > 0 for k in ('fd2', 'd1', 'lime')),
       f'mapPreview of bundled games from their WADs (freedoom2 {pv["fd2"]}, doom1 E1M1 {pv["d1"]}, LIMEWAR MAP31 {pv["lime"]})')

    # -- idgames grid (mocked index): render, every sort order, filters, search, more on scroll
    rows = mock_rows()
    open_tab(page, tab='idgames')
    keys = page.evaluate(CARDS)
    total = page.evaluate("() => __shell.menu.screen.state.total")
    ok(len(keys) == 24 and total == len(rows) and keys == expected_order('new', rows)[:24], f'idgames grid: first page of 24 cards, newest first ({total} files)')
    card = page.evaluate("""() => { const e = document.querySelector('#menu .wcard'); return { stars: !!document.querySelector('#menu .wcard canvas.stars'), btn: e.querySelector('.wsub').getAttribute('aria-label') }; }""")
    ok(card['stars'] and card['btn'] == 'Subscribe', f'a card shows its rating stars and Subscribe ({card})')
    for srt in ['rating', 'votes', 'new', 'old', 'title', 'author', 'size']:
        set_control(page, 'Sort', srt)
        got = page.evaluate(CARDS)
        want = expected_order(srt, rows)[:24]
        ok(got == want, f'sort by {srt}: {got[:3]}')
    set_control(page, 'Sort', 'title')
    set_control(page, 'Game', 'doom2')
    got = page.evaluate(CARDS)
    ok(got == expected_order('title', rows, game='doom2')[:24], f'filter Doom II: {len(got)} cards, all levels/doom2')
    set_control(page, 'Type', 'dm')
    got = page.evaluate(CARDS)
    ok(got == expected_order('title', rows, game='doom2', kind='dm') and all('/deathmatch/' in k for k in got), f'filter Doom II deathmatch: {len(got)} cards')
    set_control(page, 'Type', 'sp')
    got = page.evaluate(CARDS)
    ok(got == expected_order('title', rows, game='doom2', kind='sp')[:24] and not any('/deathmatch/' in k for k in got), f'filter Doom II single player: {len(got)} cards')
    set_control(page, 'Game', 'all')
    set_control(page, 'Type', 'all')
    set_control(page, 'Search', 'author 22')
    got = page.evaluate(CARDS)
    ok(got == expected_order('title', rows, q='author 22'), f'search "author 22": {got}')
    set_control(page, 'Search', '')
    n0 = len(page.evaluate(CARDS))
    page.evaluate("() => { const l = document.querySelector('#menu [data-panel=cards] .items'); l.scrollTop = l.scrollHeight; }")
    page.wait_for_function(f"() => document.querySelectorAll('#menu .wcard').length > {n0}", timeout=10000)
    n1 = len(page.evaluate(CARDS))
    ok(n1 > n0 and page.evaluate(CARDS) == expected_order('title', rows)[:n1], f'infinite scroll: {n0} -> {n1} cards')
    # keyboard: Down from the first card goes to the card under it, Right to its neighbour
    page.evaluate("() => { const m = __shell.menu; m.select(m.items.findIndex((i) => i.cls === 'wad-card')); }")
    page.wait_for_timeout(100)
    k0 = page.evaluate("() => __shell.menu.items[__shell.menu.sel].card")
    page.keyboard.press('ArrowRight'); page.wait_for_timeout(80)
    k1 = page.evaluate("() => __shell.menu.items[__shell.menu.sel].card")
    page.keyboard.press('ArrowDown'); page.wait_for_timeout(80)
    k2 = page.evaluate("() => __shell.menu.items[__shell.menu.sel].card")
    order = page.evaluate(CARDS)
    cols = columns(page)
    ok(order.index(k1) == order.index(k0) + 1 and order.index(k2) == order.index(k1) + cols, f'arrows move across the grid ({cols} columns)')
    page.keyboard.press('Enter'); page.wait_for_timeout(600)
    det = page.evaluate("() => ({ title: __shell.menu.screen.title, text: __shell.menu.items.some((i) => i.type === 'info' && i.lines.join(' ').includes('full text file')) })")
    ok(det['text'], f'Enter opens the card: its detail page shows the full text file ({det["title"]})')
    page.evaluate("() => __shell.menu.pop()")

    # -- subscribe to an idgames card (mocked zip): kept, in Singleplayer; unsubscribe removes it
    key = 'i:levels/doom2/a-c/mock02'
    set_control(page, 'Search', 'mock02')
    click_card_button(page, key)
    page.wait_for_function(f"() => {{ const L = window.__L; return !!L.library.find({{ idgames: 'levels/doom2/a-c/mock02' }}); }}", timeout=15000)
    sub = page.evaluate(f"async () => {{ const L = {LIB}; return L.library.find({{ idgames: 'levels/doom2/a-c/mock02' }}); }}")
    page.wait_for_timeout(300)
    btn = page.evaluate(f"() => document.querySelector('#menu .wcard[data-key=\"{key}\"] .wsub').getAttribute('aria-label')")
    ok(sub['subscribed'] and not sub['temporary'] and sub['source'] == 'idgames' and btn == 'Unsubscribe', f'Subscribe: downloaded, checked and kept (button now {btn})')
    labels = sp_labels(page)
    ok(any(l.startswith(sub['title'][:20]) for l in labels), f'the subscription is a Singleplayer add-on ({sub["title"]})')
    page.click('#menu .wtab[data-tab="subscribed"]')
    page.wait_for_timeout(300)
    subs = page.evaluate(CARDS)
    ok(f"s:{sub['sha1']}" in subs or key in subs, f'the Subscribed tab lists it ({subs})')
    page.click('#menu .wtab[data-tab="idgames"]')
    page.wait_for_timeout(300)
    click_card_button(page, key)
    page.wait_for_function("() => __shell.menu.screen.title === 'Unsubscribe?'", timeout=5000)
    page.evaluate("() => __shell.menu.items.find((i) => i.label === 'Unsubscribe').run()")
    page.wait_for_function(f"() => {{ const L = window.__L; return !L.library.find({{ idgames: 'levels/doom2/a-c/mock02' }}); }}", timeout=15000)
    labels = sp_labels(page)
    ok(not any(l.startswith(sub['title'][:20]) for l in labels), 'Unsubscribe removes it from the device and from Singleplayer')
    # a WAD Crispy cannot run: refused before the subscription completes
    set_control(page, 'Search', 'udmf')
    click_card_button(page, 'i:levels/doom2/a-c/udmfmaps')
    page.wait_for_function("() => __shell.menu.screen.title === \"Can't subscribe\"", timeout=15000)
    why = page.evaluate("() => __shell.menu.items.map((i) => i.text || '').join(' ')")
    gone = page.evaluate(f"async () => {{ const L = {LIB}; return !L.library.find({{ idgames: 'levels/doom2/a-c/udmfmaps' }}); }}")
    ok('UDMF' in why and gone, f'a WAD Crispy cannot run is refused with a plain reason: "{why.strip()[:90]}"')
    page.evaluate("() => __shell.menu.reset(__shell.menu.stack[0])")

    # -- a lobby's temporary WAD stays temporary until the player subscribes to it
    tmpsub = page.evaluate(f"""async () => {{
      const L = {LIB}, lib = L.library;
      const bytes = new Uint8Array(await (await fetch('./work/wads-test/p_plain.wad')).arrayBuffer());
      const {{ sha1 }} = await import('./src/wads/sha1.js');
      const h = await sha1(bytes);
      await lib.ensure([{{ sha1: h, name: 'HOSTMAPS.WAD', size: bytes.length, title: 'Host maps', author: 'Host', source: 'upload', catalogId: null }}], {{ temporary: true, fromPeer: async () => bytes }});
      return h;
    }}""")
    open_tab(page, mode='lobby', tab='subscribed')
    lob = page.evaluate(CARDS)
    before = page.evaluate(f"async (h) => {{ const L = {LIB}; return L.library.entry(h); }}", tmpsub)
    click_card_button(page, f's:{tmpsub}')
    page.wait_for_function(f"(h) => {{ const L = window.__L; return L.library.entry(h)?.subscribed; }}", arg=tmpsub, timeout=10000)
    after = page.evaluate(f"async (h) => {{ const L = {LIB}; await L.library.dropTemporary(); return L.library.entry(h); }}", tmpsub)
    ok(f's:{tmpsub}' in lob and before['temporary'] and after and after['subscribed'] and not after['temporary'],
       'a lobby WAD shows under "From this lobby"; subscribing keeps it past dropTemporary')
    page.evaluate(f"async (h) => {{ const L = {LIB}; await L.library.unsubscribe(h); }}", tmpsub)
    page.evaluate("() => __shell.menu.reset(__shell.menu.stack[0])")

    # -- phone portrait: the grid collapses to one or two columns that fit the screen
    phone = open_page(browser, a.verbose, 'phone', viewport={'width': 390, 'height': 800})
    mock_idgames(phone)
    open_tab(phone, tab='idgames')
    lay = phone.evaluate("""() => {
      const box = document.querySelector('#menu .panels');
      const cards = [...document.querySelectorAll('#menu .wcard')].map((e) => e.getBoundingClientRect());
      return { cls: box.className, fit: cards.every((r) => r.left >= 0 && r.right <= innerWidth + 1), n: cards.length };
    }""")
    cols = columns(phone)
    ok('wads1' in lay['cls'] and lay['fit'] and 1 <= cols <= 2 and lay['n'] > 0, f'phone portrait: {cols} column(s), cards fit the width ({lay["cls"]})')
    ok(not phone.errors, f'no page errors on the phone ({phone.errors[:2]})')
    phone.close()

    # -- one curated subscription through the proxy (real network: DWANGO 5), SHA-1 checked
    if not a.no_network:
        open_tab(page)
        click_card_button(page, 'c:dwango5')
        page.wait_for_function(f"() => {{ const L = window.__L; const e = L.library.find({{ catalogId: 'dwango5' }}); return !!e || !!document.querySelector('#menu .mtitle') && __shell.menu.screen.title === \"Can't subscribe\"; }}", timeout=180000)
        dl = page.evaluate(f"""async () => {{
          const L = {LIB}; const e = L.library.find({{ catalogId: 'dwango5' }}); const c = L.catalog.get('dwango5');
          return e ? {{ ok: true, sha1: e.sha1, want: c.sha1, state: L.catalog.state('dwango5'), subscribed: e.subscribed, temporary: e.temporary }}
                   : {{ ok: false, text: __shell.menu.items.map((i) => i.text || '').join(' ') }};
        }}""")
        ok(dl['ok'] and dl['sha1'] == dl['want'] and dl['state'] == 'stored' and dl['subscribed'],
           f'curated Subscribe: DWANGO 5 (Sentinel Playground) through the proxy, SHA-1 verified ({dl})')
        page.wait_for_timeout(300)
        mark = page.evaluate("() => document.querySelector('#menu .wcard[data-key=\"c:dwango5\"]').classList.contains('subscribed')")
        ok(mark, 'the DWANGO 5 card shows it is subscribed')
        lic = page.evaluate(f"async () => {{ const L = {LIB}; return L.catalog.get('dwango5').licence; }}")
        ok('DWANGO' in lic and 'No license text' in lic, f'DWANGO 5 states its free-distribution basis honestly ({lic[:60]}...)')
        ok(any(l.startswith('DWANGO 5') for l in sp_labels(page)), 'DWANGO 5 is a Singleplayer add-on')
        ens = page.evaluate(f"""async () => {{
          const L = {LIB}; const c = L.catalog.get('dwango5');
          await L.library.ensure([{{ sha1: c.sha1, name: c.file, size: c.size, title: c.title, author: '', source: 'catalog', catalogId: 'dwango5' }}], {{ temporary: true }});
          return L.library.entry(c.sha1).temporary;
        }}""")
        ok(ens is False, 'a catalog WAD from a lobby is kept for good')
        gw = page.evaluate(f"""async () => {{
          const L = {LIB};
          const p = await (await import('./src/wads/preview.js')).previewFromWad(
            new (await import('./src/wad/wad.js')).Wad(await L.library.get(L.catalog.get('dwango5').sha1)), 'MAP01');
          return p.lines.length;
        }}""")
        ok(gw == pv['gwFile']['n'], f'the pre-made preview matches one computed from the WAD (DWANGO 5 MAP01: {gw} vs {pv["gwFile"]["n"]} lines)')
        page.evaluate("() => __shell.menu.reset(__shell.menu.stack[0])")
        # play it: MAP01 on Freedoom: Phase 2, as a skirmish
        g = page.evaluate(f"""async () => {{
          const L = {LIB}; const c = await import('./src/shell/catalog.js');
          const e = L.library.entry(L.catalog.get('dwango5').sha1);
          const fd2 = c.IWADS.find((w) => w.id === 'freedoom2');
          __shell.startGame(fd2, L.pwadEpisode(e, fd2), 2);
          for (let i = 0; i < 150 && !(__shell.engine && __shell.engine.running && __shell.state === 'game'); i++) await new Promise((r) => setTimeout(r, 100));
          await new Promise((r) => setTimeout(r, 2500));
          const eng = __shell.engine;
          return {{ running: !!(eng && eng.running), gamestate: eng ? eng.status()[0] : -1, files: __shell.current && __shell.current.files }};
        }}""")
        ok(g['running'] and g['gamestate'] == 0, f'DWANGO 5 MAP01 starts on Freedoom: Phase 2 ({g})')
        page.evaluate("() => __shell.quitToTitle()")
        page.wait_for_timeout(500)
        # unsubscribe from the card
        open_tab(page)
        click_card_button(page, 'c:dwango5')
        page.wait_for_function("() => __shell.menu.screen.title === 'Unsubscribe?'", timeout=5000)
        page.evaluate("() => __shell.menu.items.find((i) => i.label === 'Unsubscribe').run()")
        page.wait_for_function(f"() => {{ const L = window.__L; return !L.library.find({{ catalogId: 'dwango5' }}); }}", timeout=15000)
        ok(not any(l.startswith('DWANGO 5') for l in sp_labels(page)) and page.evaluate(f"async () => {{ const L = {LIB}; return L.catalog.state('dwango5'); }}") == 'none',
           'Unsubscribe from DWANGO 5: off the device and out of Singleplayer')
        page.evaluate("() => __shell.menu.reset(__shell.menu.stack[0])")

    # -- Singleplayer on a library IWAD: wads/freedoom2.wad imported as an upload
    sp = page.evaluate(f"""async () => {{
      const L = {LIB};
      const bytes = new Uint8Array(await (await fetch('./wads/freedoom2.wad')).arrayBuffer());
      const e = await L.library.addBytes(bytes, 'freedoom2.wad', {{ source: 'upload' }});
      const S = (await import('./src/shell/screens.js')).screens(__shell);
      const labels = [...S.newGame().items(), ...S.addons().items()].map((i) => i.label).filter(Boolean);
      const g = L.iwadGame(e, (await import('./src/shell/catalog.js')).IWADS.find((w) => w.id === 'freedoom2').episodes);
      __shell.startGame(g, g.episodes[0], 2);
      for (let i = 0; i < 150 && !(__shell.engine && __shell.engine.running && __shell.state === 'game'); i++) await new Promise((r) => setTimeout(r, 100));
      await new Promise((r) => setTimeout(r, 2500));
      const eng = __shell.engine;
      return {{ game: e.game, kind: e.kind, labels, file: g.file, id: __shell.current && __shell.current.iwad.id,
        running: !!(eng && eng.running), gamestate: eng ? eng.status()[0] : -1,
        inFs: !!(eng && eng.readFile('/' + g.file)) }};
    }}""")
    ok(sp['kind'] == 'iwad' and sp['game'] == 'freedoom2' and 'Freedoom: Phase 2 (your copy)' in sp['labels'],
       f'Singleplayer lists the uploaded IWAD ({sp["labels"]})')
    ok(sp['running'] and sp['gamestate'] == 0 and sp['inFs'] and str(sp['id']).startswith('lib:'),
       f'a game runs on the library IWAD, written to the engine FS as /{sp["file"]}')
    page.evaluate("() => __shell.quitToTitle()")

    errs = page.errors
    ok(not errs, f'no page errors ({errs[:3]})')
    page.close()


if __name__ == '__main__':
    main()
