"""Chocolate Doom servers end to end, headless: the UDP relay, real Chocolate/Crispy dedicated
servers on loopback, a fake master server, and two browser pages.

    "C:/Program Files/Python313/python.exe" tools/verify/chocolate.py [--verbose] [--shots DIR]

Needs the server binaries in CHOCO_BIN (untrusted copies, never in the repo):
    CHOCO_BIN/crispy/crispy-server.exe (+ SDL2.dll, SDL2_net.dll)
    CHOCO_BIN/choco/chocolate-doom.exe (+ its DLLs)
They run with -privateserver (never registering with the real master). The relay polls a fake
master (a UDP responder here) that lists only the local servers; nothing leaves the machine.

1. The list shows both servers (name, players, state, ping), the pinned one (the Crispy server,
   ?chocopin=) first.
2. Page A clicks the empty Crispy server: the setup screen; Freedoom: Phase 2, MAP01,
   deathmatch, no monsters; Connect. A's lobby shows it as the controller.
3. Page B joins the same server: both lobbies show 2 players.
4. A starts: both engines run the game (real crispy-server accepted our GAMESTART, i.e. the
   settings are Chocolate's byte for byte), the same game tic pace, the same positions after a
   move on B, no consistency failure for ~10 s.
5. B leaves: back to the list, where the server is "In game" and refuses a join. A quits: back
   to the list.
6. Chocolate Doom 3.0.1 (-server -dedicated): A connects as controller, then disbands.
7. (optional) a native chocolate-doom client (SDL dummy video, no window) joins a lobby.
8. Native interop (CHOCO_BIN; tools/verify/choco_native.py):
   - for each bundled IWAD, ShareDoom's SYN connect data, the server's query answer and the
     waiting data's WAD checksum equal a native client's (a UDP spy decodes the packets);
   - a ShareDoom joiner that picked Freedoom 2 for a FreeDM game switches by the checksum;
   - a game ShareDoom has no WADs for (native host with a PWAD): it leaves before the start;
   - the matrix: IWAD x native client (chocolate-doom 3.0.1, crispy-doom) x setup (ShareDoom
     controls a crispy-server lobby / a native controls it / a native -server host). Each cell
     plays --play seconds (30) with ShareDoom moving, turning and firing and the native client
     moving and turning, driven by tools/verify/sdlinput (a proxy SDL2.dll that adds scripted
     key events to the process's own event queue: no window, no real keyboard or mouse). A cell
     fails on a refusal, no start, a consistency failure, a native that exits, or a lockstep
     that stops keeping pace. The table is printed at the end.
   CHOCO_IWADS: an optional folder with DOOM.WAD, DOOM2.WAD, PLUTONIA.WAD, TNT.WAD (local tests
   only; never committed): the page uploads them into its library and the matrix covers them.
   --only freedm,doom2 limits the matrix's IWADs. Needs MSVC (vcvars32.bat) to build sdlinput.

Static server on SHAREDOOM_TEST_PORT (default 8803), relay on CHOCO_RELAY_PORT (8790), servers on
2399 (Crispy) and 2398 (Chocolate), fake master on 2397. Only processes this test started are
stopped.
"""
import argparse, functools, http.server, json, os, socket, subprocess, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT  # noqa: E402
from browser import launch, new_page  # noqa: E402
import choco_native  # noqa: E402

PORT = int(os.environ.get('SHAREDOOM_TEST_PORT', '8803'))
RPORT = int(os.environ.get('CHOCO_RELAY_PORT', '8790'))
CRISPY_PORT, CHOCO_PORT, MASTER_PORT = 2399, 2398, 2397
BIN = os.environ.get('CHOCO_BIN', '')
IWADS = os.environ.get('CHOCO_IWADS', '')   # optional: DOOM.WAD, DOOM2.WAD, PLUTONIA.WAD, TNT.WAD (local tests only)
PROCS = []


def serve():
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def fake_master(stop):
    """NET_MASTER_PACKET_TYPE_QUERY (2) -> QUERY_RESPONSE (3) listing the local servers."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(('127.0.0.1', MASTER_PORT))
    s.settimeout(0.3)
    reply = b'\x00\x03' + f'127.0.0.1:{CRISPY_PORT}\x00127.0.0.1:{CHOCO_PORT}\x00'.encode()
    while not stop.is_set():
        try:
            data, addr = s.recvfrom(2048)
        except socket.timeout:
            continue
        except OSError:
            continue
        if data[:2] == b'\x00\x02':
            s.sendto(reply, addr)
    s.close()


def start(args, cwd, log, env=None):
    p = subprocess.Popen(args, cwd=cwd, stdout=open(log, 'w'), stderr=subprocess.STDOUT, env=env,
                         creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    PROCS.append(p)
    return p


SETUP = r"""
async () => {
  window.__w = (ms) => new Promise((r) => setTimeout(r, ms));
  window.__until = async (f, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await f()) return true; } catch (e) {} await __w(100); } return false; };
  window.__item = (id) => __shell.menu.items.find((i) => i && (i.id === id || i.label === id));
  window.__run = (id) => { const it = __item(id); if (!it) throw new Error('no item ' + id); it.run(); return true; };
  return true;
}
"""

OPEN_LIST = r"""
async () => {
  const r = {};
  __shell.menu.push(__shell.onlineUI.multiplayer());
  r.menu = __shell.menu.items.filter((i) => i.type === 'action').map((i) => i.label);
  __run('choco-servers');
  r.ok = await __until(() => {
    const cards = [...document.querySelectorAll('.roomcard.choco')];
    return cards.length >= 2 && cards.every((c) => c.querySelector('.rnet canvas'));
  }, 15000);
  await __w(300);
  const st = __shell.choco.st;
  r.cards = [...document.querySelectorAll('.roomcard.choco')].map((c) => ({ addr: c.dataset.addr, status: c.dataset.status, pinned: c.classList.contains('pinned') }));
  r.rows = Object.fromEntries([...st.rows].map(([k, v]) => [k, v.info ? { name: v.info.name, players: v.info.players, max: v.info.max, state: v.info.state, ping: v.ping, version: v.info.version } : v]));
  r.relayList = (st.list || []).map((s) => ({ addr: s.addr, name: s.name, firstSeen: !!s.firstSeen, pinned: s.pinned }));
  r.screen = __shell.menu.screen.id;
  return r;
}
"""

# click the server's row (a menu item of type custom with .addr)
PICK = r"""
async (addr) => {
  await __until(() => __shell.menu.items.some((i) => i.addr === addr), 8000);
  const it = __shell.menu.items.find((i) => i.addr === addr);
  it.run();
  await __until(() => ['choco-setup', 'choco-join', 'choco-msg'].includes(__shell.menu.screen.id), 5000);
  return { screen: __shell.menu.screen.id, title: __shell.menu.screen.title,
    text: [...document.querySelectorAll('#menu .para')].map((p) => p.textContent || p.getAttribute('aria-label') || '').join('|') };
}
"""

CONFIGURE = r"""
async () => {
  __item('choco-iwad').set('b:freedoom2');
  __item('choco-map').set(1);
  __item('choco-mode').set('dm');
  for (const k of ['nomonsters', 'fast', 'respawn', 'avg', 'oldsync']) __item('choco-' + k).set(k === 'nomonsters');
  __item('choco-timer').set('');
  __item('choco-dup').set('');
  __item('choco-extratics').set('');
  __item('choco-extra').set('');
  __shell.menu.render();
  return __shell.menu.items.filter((i) => i.id && i.get).map((i) => [i.id, i.get()]);
}
"""

CONNECT = r"""
async () => {
  __run('choco-connect');
  const r = {};
  r.lobby = await __until(() => __shell.menu.screen.id === 'choco-lobby', 8000);
  r.got = await __until(() => __shell.choco.session?.wait?.got, 15000);
  await __w(400);
  const w = __shell.choco.session?.wait;
  r.wait = w;
  r.controllerTag = !!document.querySelector('.controller-tag');
  r.youTag = !!document.querySelector('.you-tag');
  r.panels = [...document.querySelectorAll('[data-panel]')].map((p) => p.dataset.panel);
  r.buttons = __shell.menu.items.filter((i) => i.type === 'action' && !i.readonly).map((i) => i.label);
  r.settings = __shell.menu.items.filter((i) => i.readonly).map((i) => i.label + '=' + i.value);
  r.error = __shell.menu.screen.id === 'choco-msg' ? document.querySelector('#menu').textContent : '';
  return r;
}
"""

WAIT_PLAYERS = r"""
async (n) => {
  const ok = await __until(() => __shell.choco.session?.wait?.numPlayers === n, 15000);
  await __w(300);
  return { ok, n: __shell.choco.session?.wait?.numPlayers, slots: [...document.querySelectorAll('.pslot')].map((b) => b.dataset.kind),
    names: (__shell.choco.session?.wait?.players || []).map((p) => p.name), wadOk: __shell.choco.session?.wait?.wadOk };
}
"""

STARTED = r"""
async () => {
  const ok = await __until(() => __shell.choco.session?.started && __shell.engine?.netStatus()?.[4] > 10, 20000);
  const s = __shell.engine?.netStatus();
  return { ok, state: __shell.state, gametic: s?.[4], players: s?.[3], deathmatch: s?.[6] };
}
"""

STATUS = r"""
() => {
  const e = __shell.engine;
  if (!e?.running) return null;
  const s = Array.from(e.netStatus());
  return { gametic: s[4], gamestate: s[5], dm: s[6], me: s[2], n: s[3],
    pos: [0, 1, 2, 3].map((i) => s.slice(8 + 6 * i, 14 + 6 * i)), t: performance.now() };
}
"""

MOVE = r"""
async (ms) => {
  const e = __shell.engine;
  e.key(true, 0xad);                   // KEY_UPARROW: forward
  await __w(ms);
  e.key(false, 0xad);
  e.key(true, 0xae);                   // KEY_RIGHTARROW: turn
  await __w(300);
  e.key(false, 0xae);
  return true;
}
"""

LEAVE = r"""
async () => {
  __shell.choco.session ? __run('choco-leave') : null;
  const ok = await __until(() => __shell.menu.screen.id === 'choco-list' && !__shell.choco.session, 8000);
  return { ok, screen: __shell.menu.screen.id, state: __shell.state };
}
"""

QUIT = r"""
async () => {
  __shell.quitToTitle();
  const ok = await __until(() => __shell.menu.screen.id === 'choco-list' && !__shell.choco.session, 8000);
  return { ok, screen: __shell.menu.screen.id, state: __shell.state };
}
"""

REFRESH_STATUS = r"""
async (addr) => {
  await __shell.choco.refresh();
  const ok = await __until(() => document.querySelector(`.roomcard.choco[data-addr="${addr}"]`)?.dataset.status === 'in game', 10000);
  return { ok, status: document.querySelector(`.roomcard.choco[data-addr="${addr}"]`)?.dataset.status };
}
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--verbose', action='store_true')
    ap.add_argument('--shots')
    ap.add_argument('--no-native', action='store_true')
    ap.add_argument('--play', type=int, default=30, help='seconds of play per matrix cell')
    ap.add_argument('--only', help='matrix IWADs only, e.g. freedm,doom2')
    ap.add_argument('--setups', help='matrix setups only: sd-ctrl,native-ctrl,native-host')
    a = ap.parse_args()
    crispy = os.path.join(BIN, 'crispy', 'crispy-server.exe')
    crispy_cmd = [crispy]
    if not os.path.exists(crispy):   # (Crispy 7's Windows builds have no crispy-server.exe: the game's -dedicated)
        crispy = os.path.join(BIN, 'crispy', 'crispy-doom.exe')
        crispy_cmd = [crispy, '-dedicated']
    choco = os.path.join(BIN, 'choco', 'chocolate-doom.exe')
    if not (BIN and os.path.exists(crispy) and os.path.exists(choco)):
        print('SKIP: set CHOCO_BIN to a folder with crispy/crispy-server.exe (or crispy-doom.exe) and choco/chocolate-doom.exe')
        return 2
    work = os.path.join(ROOT, 'work')
    os.makedirs(work, exist_ok=True)
    results = []

    def check(name, ok, info=''):
        results.append((name, bool(ok)))
        print(('PASS ' if ok else 'FAIL ') + name + (f'  {info}' if (a.verbose or not ok) and info != '' else ''), flush=True)

    stop = threading.Event()
    threading.Thread(target=fake_master, args=(stop,), daemon=True).start()
    srv = serve()
    iwad_srv = None
    if IWADS and os.path.isdir(IWADS):   # the commercial IWADs, for the page to upload into its library
        class Cors(Quiet):
            def end_headers(self):
                self.send_header('Access-Control-Allow-Origin', '*')
                super().end_headers()
        iwad_srv = http.server.ThreadingHTTPServer(('127.0.0.1', choco_native.IWAD_PORT), functools.partial(Cors, directory=IWADS))
        threading.Thread(target=iwad_srv.serve_forever, daemon=True).start()
    start(crispy_cmd + ['-privateserver', '-servername', 'Test Crispy', '-port', str(CRISPY_PORT)],
          os.path.dirname(crispy), os.path.join(work, 'choco-crispy.log'))
    start([choco, '-server', '-dedicated', '-privateserver', '-servername', 'Test Chocolate', '-port', str(CHOCO_PORT)],
          os.path.dirname(choco), os.path.join(work, 'choco-chocolate.log'))
    start(['node', os.path.join(ROOT, 'relay', 'chocolate-relay.mjs'), '--port', str(RPORT), '--master', f'127.0.0.1:{MASTER_PORT}',
           '--allow-private', '--allow', '127.0.0.1:2393,127.0.0.1:2394,127.0.0.1:2396', '--pin', f'127.0.0.1:{CRISPY_PORT}', '--pin-name', 'Test Crispy', '--poll', '3'] + (['--verbose'] if a.verbose else []),
          ROOT, os.path.join(work, 'choco-relay.log'))
    crispy_addr, choco_addr = f'127.0.0.1:{CRISPY_PORT}', f'127.0.0.1:{CHOCO_PORT}'
    url = f'http://127.0.0.1:{PORT}/?test&relay=ws://127.0.0.1:{RPORT}&chocopin={crispy_addr}'
    try:
        time.sleep(2.0)
        with sync_playwright() as p:
            b = launch(p)

            def page():
                pg = new_page(b, viewport={'width': 1280, 'height': 800})
                if a.verbose:
                    pg.on('console', lambda m: print('  [page]', m.text) if m.type in ('error', 'warning') else None)
                pg.goto(url)
                pg.wait_for_function('window.__shell && window.__shell.engine && window.__shell.choco', timeout=60000)
                pg.evaluate(SETUP)
                return pg

            A, B = page(), page()

            # 1. the list
            r = A.evaluate(OPEN_LIST)
            check('menu: "Chocolate Doom Servers" below "Find game"',
                  r['menu'].index('Chocolate Doom Servers') == r['menu'].index('Find game') + 1, r['menu'])
            check('list: both servers listed', r['ok'] and {c['addr'] for c in r['cards']} >= {crispy_addr, choco_addr}, r)
            check('list: pinned server first', r['cards'] and r['cards'][0]['addr'] == crispy_addr and r['cards'][0]['pinned'], r['cards'])
            rows = r['rows']
            check('list: names, players, state and ping', rows.get(crispy_addr, {}).get('name') == 'Test Crispy'
                  and rows.get(choco_addr, {}).get('name') == 'Test Chocolate'
                  and all(isinstance(rows.get(x, {}).get('ping'), int) for x in (crispy_addr, choco_addr))
                  and rows[crispy_addr]['players'] == 0 and rows[crispy_addr]['state'] == 0, rows)
            check('list: relay knows "seen for"', all(s['firstSeen'] for s in r['relayList']) and len(r['relayList']) >= 2, r['relayList'])
            print(f"  versions: {rows.get(crispy_addr, {}).get('version')} / {rows.get(choco_addr, {}).get('version')}")
            if a.shots:
                A.screenshot(path=os.path.join(a.shots, 'choco-list.png'))

            # relay limits: a destination it was not given, a page from another origin
            r = A.evaluate(DENIED)
            check('relay: refuses a destination not listed', r.get('error') == 'denied', r)
            check('relay: refuses a foreign Origin', foreign_origin_refused(), '')

            # phone layout
            ph = new_page(b, viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
            ph.goto(url)
            ph.wait_for_function('window.__shell && window.__shell.engine && window.__shell.choco', timeout=60000)
            ph.evaluate(SETUP)
            r = ph.evaluate(OPEN_LIST)
            lay = ph.evaluate("() => document.querySelector('.panels')?.className || ''")
            wide = ph.evaluate("() => Math.max(...[...document.querySelectorAll('.roomcard.choco')].map((c) => c.getBoundingClientRect().right))")
            check('phone: list in the one-column layout, inside the screen', r['ok'] and 'find1' in lay and wide <= 391, (lay, wide))
            if a.shots:
                ph.screenshot(path=os.path.join(a.shots, 'choco-phone.png'))
            ph.close()

            # 2. setup and connect as controller
            r = A.evaluate(PICK, crispy_addr)
            check('empty server opens the setup screen', r['screen'] == 'choco-setup', r)
            cfg = A.evaluate(CONFIGURE)
            check('setup: freedoom2 MAP01 deathmatch no monsters', dict(cfg).get('choco-mode') == 'dm' and dict(cfg).get('choco-nomonsters') is True, cfg)
            if a.shots:
                A.screenshot(path=os.path.join(a.shots, 'choco-setup.png'))
            r = A.evaluate(CONNECT)
            w = r.get('wait') or {}
            check('lobby: we are the controller', r['lobby'] and r['got'] and w.get('controller') and r['controllerTag'] and r['youTag'], r)
            check('lobby: settings shown', any(s.startswith('Mode=Deathmatch') for s in r['settings']) and any(s.startswith('Warp=MAP01') for s in r['settings']), r['settings'])
            check('lobby: Start and Disband', 'Start' in r['buttons'] and 'Disband' in r['buttons'], r['buttons'])
            # long values never clip (the user's server address, e.g.), at three window sizes
            for vw, vh in ((1806, 1295), (1280, 720), (390, 844)):
                A.set_viewport_size({'width': vw, 'height': vh})
                time.sleep(0.6)
                o = A.evaluate(OVERFLOW)
                check(f'lobby {vw}x{vh}: no value overflows its row, address keeps its port', not o['over'] and o['port'], o)
            A.set_viewport_size({'width': 1280, 'height': 800})
            time.sleep(0.4)

            # 3. a second page joins
            rb = B.evaluate(OPEN_LIST)
            r = B.evaluate(PICK, crispy_addr)
            check('waiting server opens the join screen', r['screen'] == 'choco-join', r)
            r = B.evaluate(CONNECT)
            wb = r.get('wait') or {}
            check('joiner lobby: not controller, Leave', r['got'] and not wb.get('controller') and 'Leave' in r['buttons'] and 'Start' not in r['buttons'], r)
            check('joiner lobby: "Set by the controller", WADs match', wb.get('wadOk') and any(s.startswith('WADs=Match') for s in r['settings']), r['settings'])
            ra, rb2 = A.evaluate(WAIT_PLAYERS, 2), B.evaluate(WAIT_PLAYERS, 2)
            check('both lobbies show 2 players', ra['ok'] and rb2['ok'] and ra['slots'][:2] == ['human', 'human'], (ra, rb2))
            if a.shots:
                A.screenshot(path=os.path.join(a.shots, 'choco-lobby.png'))

            # 4. start and play
            A.evaluate("() => __run('choco-start')")
            sa, sb = A.evaluate(STARTED), B.evaluate(STARTED)
            check('crispy-server accepted the start: both engines in game', sa['ok'] and sb['ok'] and sa['players'] == 2 and sb['players'] == 2
                  and sa['deathmatch'] == 1, (sa, sb))
            # Options > Video > Damage flash in a Chocolate server's game: a local view setting
            # (never on the wire), so it applies at once and the game stays in step (checked below)
            fv = A.evaluate("""async () => { const s = await import('/src/shell/settings.js'); s.update({ damageFlash: 3 });
              await new Promise((r) => setTimeout(r, 300)); const v = __shell.engine.getVar('sharedoom_damage_flash');
              s.update({ damageFlash: 10 }); return v; }""")
            check('Damage flash applies in a Chocolate game', fv == 3, fv)
            before = B.evaluate(STATUS)
            B.evaluate(MOVE, 700)
            t0 = time.time()
            bad = []
            last = None
            while time.time() - t0 < 10:
                x, y = A.evaluate(STATUS), B.evaluate(STATUS)
                if not x or not y:
                    bad.append('engine stopped')
                    break
                if abs(x['gametic'] - y['gametic']) > 40:
                    bad.append(f"tics {x['gametic']} vs {y['gametic']}")
                last = (x, y)
                time.sleep(1)
            check('~10 s in game: both running, tics in step', not bad and last, bad or (last and (last[0]['gametic'], last[1]['gametic'])))
            # positions: no input now, so both nodes must show the same spots
            same = False
            for _ in range(10):
                x, y = A.evaluate(STATUS), B.evaluate(STATUS)
                if x and y and x['pos'][:2] == y['pos'][:2]:
                    same = True
                    break
                time.sleep(0.5)
            me = before['me']
            moved = same and x['pos'][me][1:3] != before['pos'][me][1:3]
            check('same positions on both nodes (joiner moved)', same and moved,
                  (before['pos'][me], x and x['pos'][:2], y and y['pos'][:2]))
            if a.shots:
                A.screenshot(path=os.path.join(a.shots, 'choco-game.png'))

            # 5. leave, in-game refusal, quit
            r = B.evaluate(LEAVE)
            check('joiner Leave: back to the list', r['ok'], r)
            r = B.evaluate(REFRESH_STATUS, crispy_addr)
            check('list: server now "In game"', r['ok'], r)
            r = B.evaluate(PICK, crispy_addr)
            check('in-game server refuses a join', r['screen'] == 'choco-msg' and r['title'] == 'In Game', r)
            B.evaluate("() => __shell.menu.pop()")
            r = A.evaluate(QUIT)
            check('controller Quit Game: back to the list', r['ok'], r)

            # 6. Chocolate Doom 3.0.1 dedicated server
            time.sleep(1)
            r = A.evaluate(PICK, choco_addr)
            if r['screen'] == 'choco-setup':
                A.evaluate(CONFIGURE)
                r = A.evaluate(CONNECT)
                check('chocolate-doom server: controller lobby', r['got'] and (r.get('wait') or {}).get('controller'), r)
                r = A.evaluate(LEAVE)
                check('Disband: back to the list', r['ok'], r)
            else:
                check('chocolate-doom server: setup screen', False, r)

            # 7. a native client in our lobby (optional)
            if not a.no_native:
                native_check(A, choco, choco_addr, check, work)
            # 8. native interop: connect data, the joiner's IWAD switch, wrong WADs, the matrix
            if not a.no_native:
                wads = os.path.join(ROOT, 'wads')
                args = (check, work, start)
                choco_native.syn_compare(A, crispy, choco, wads, *args, LEAVE)
                choco_native.sd_join_switch(A, B, crispy, *args, LEAVE, QUIT)
                choco_native.wrong_wads_leave(A, choco, wads, ROOT, *args)
                only = set(a.only.split(',')) if a.only else None
                choco_native.matrix(A, crispy, os.path.dirname(choco), wads, IWADS, *args, LEAVE, QUIT, '() => true',
                                    secs=a.play, only=only, setups=a.setups.split(',') if a.setups else None)
            b.close()
    finally:
        stop.set()
        for pr in PROCS:
            try:
                pr.kill()
            except Exception:
                pass
        srv.shutdown()
        if iwad_srv:
            iwad_srv.shutdown()
    failed = [n for n, ok in results if not ok]
    print(f'\n{len(results) - len(failed)}/{len(results)} passed' + (f'; failed: {failed}' if failed else ''))
    return 1 if failed else 0


DENIED = r"""
async () => {
  const { Relay } = await import('/src/online/choco.js');
  const relay = new Relay();
  await relay.open();
  const got = new Promise((res) => { relay.onControl = res; setTimeout(() => res({ error: 'none' }), 3000); });
  relay.send('127.0.0.1:9', new Uint8Array([0, 13]));
  const m = await got;
  relay.close();
  return m;
}
"""


def foreign_origin_refused():
    import base64
    s = socket.create_connection(('127.0.0.1', RPORT), timeout=3)
    key = base64.b64encode(os.urandom(16)).decode()
    req = ('GET / HTTP/1.1', f'Host: 127.0.0.1:{RPORT}', 'Upgrade: websocket', 'Connection: Upgrade',
           f'Sec-WebSocket-Key: {key}', 'Sec-WebSocket-Version: 13', 'Origin: https://evil.example', '', '')
    s.sendall('\r\n'.join(req).encode())
    line = s.recv(200).decode(errors='replace').split('\r\n')[0]
    s.close()
    return ' 403 ' in line + ' '


OVERFLOW = r"""
async () => {
  const s = __shell.choco.session;
  s.server.shown = 'play.viosarcade.xyz:2342';
  s.server.version = 'Crispy Doom 7.1.0';
  __shell.menu.render();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await new Promise((r) => setTimeout(r, 150));
  const over = [];
  for (const v of document.querySelectorAll('[data-panel="settings"] .item .val')) {
    const used = [...v.children].reduce((w, x) => w + x.getBoundingClientRect().width, 0);
    if (used > v.clientWidth + 2) over.push(['val', used, v.clientWidth]);
  }
  for (const l of document.querySelectorAll('[data-panel="settings"] .kvline')) {
    const c = l.firstChild.getBoundingClientRect(), r = l.getBoundingClientRect();
    if (c.width > r.width + 2 || c.left < r.left - 1) over.push(['line', l.dataset.text, c.width, r.width]);
  }
  const srv = document.querySelector('.kvstack[data-label="Server"] .kvline');
  return { over, port: !!srv && srv.dataset.text.endsWith(':2342'), cut: !!srv?.querySelector('[data-cut]') };
}
"""


NATIVE_WAIT = r"""
async () => {
  const ok = await __until(() => __shell.choco.session?.wait?.numPlayers === 2, 20000);
  return { ok, names: (__shell.choco.session?.wait?.players || []).map((p) => p.name) };
}
"""


def native_check(A, choco, server_addr, check, work):
    """chocolate-doom.exe -connect with SDL's dummy video and audio drivers: no window."""
    wad = os.path.join(ROOT, 'wads', 'freedoom2.wad')
    if not os.path.exists(wad):
        print('  (native client skipped: no wads/freedoom2.wad)')
        return
    time.sleep(1.5)
    r = A.evaluate(PICK, server_addr)
    if r['screen'] != 'choco-setup':
        check('native: setup screen', False, r)
        return
    A.evaluate(CONFIGURE)
    r = A.evaluate(CONNECT)
    if not r['got']:
        check('native: our lobby', False, r)
        return
    env = dict(os.environ, SDL_VIDEODRIVER='dummy', SDL_AUDIODRIVER='dummy')
    cfgdir = os.path.join(work, 'choco-native')
    os.makedirs(cfgdir, exist_ok=True)
    pr = start([choco, '-iwad', wad, '-connect', server_addr, '-nosound', '-nomusic', '-nograbmouse', '-window',
                '-config', os.path.join(cfgdir, 'c.cfg'), '-extraconfig', os.path.join(cfgdir, 'x.cfg')],
               cfgdir, os.path.join(work, 'choco-native.log'), env=env)
    r = A.evaluate(NATIVE_WAIT)
    check('native chocolate-doom client shows in our lobby (2 players)', r['ok'], r)
    if r['ok']:
        # informational: Chocolate Doom 3.0.1 and Crispy-based ShareDoom in one game
        A.evaluate("() => __run('choco-start')")
        s = A.evaluate(STARTED)
        alive = s['ok']
        tics = []
        for _ in range(8):
            time.sleep(1)
            x = A.evaluate(STATUS)
            if not x or pr.poll() is not None:
                alive = False
                break
            tics.append(x['gametic'])
        info = 'ran 8 s together' if alive and tics and tics[-1] > tics[0] else 'stopped'
        print(f'  INFO native chocolate-doom in game with us: {info} (tics {tics[:1]}..{tics[-1:]}, client running: {pr.poll() is None})')
        A.evaluate(QUIT) if A.evaluate('() => !!__shell.choco.session') else None
    else:
        A.evaluate(LEAVE)
    try:
        pr.kill()
    except Exception:
        pass


if __name__ == '__main__':
    sys.exit(main())
