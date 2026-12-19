"""Online play end to end, headless: a local server (wrangler dev, with a mock Discord webhook)
and up to four pages.

    "C:/Program Files/Python313/python.exe" tools/verify/online.py [--verbose] [--shots DIR]

1. The host makes a room (Freedoom: Phase 2, deathmatch); the second page joins by code; lobby
   chat goes both ways; the host starts. Both engines run the game with 2 players, a move on the
   joiner shows on the host, and time runs on while the host's menu is open.
2. The host quits the game: both pages are back in the lobby (the room stays).
3. Bot quota 2: a game with 2 humans and 2 bots. A third page opens the invite link during the
   game and drops in: it takes a bot's slot and its engine loads the running game; all three
   nodes agree exactly (positions, health, frags at the same game tic; no state-hash mismatch).
4. In-game chat: T on the joiner, typed text, Enter: it shows on the host's HUD.
5. The third page leaves mid-game: the room and the game go on, and a bot takes the slot back.
6. Splitscreen online: host and joiner bring 2 players each (2+2); both engines show two views
   and a move by the joiner's second player shows on the host.
7. A page with other WADs dropping in is turned away with a clear message; the others play on.
8. Commercial IWAD (a dummy SHA-1, no real WAD): a page without it is refused (close 4006) with
   the "need" for the Add IWAD button.
9. The host closes its page mid-game: the joiner is the host now and its engine goes on making
   the game's tics; a third page drops in to it (a snapshot from the new host) and all agree;
   that host leaves too and the third page takes over; the last one out closes the room.

Static server on SHAREDOOM_TEST_PORT (default 8791), wrangler dev on ONLINE_SERVER_PORT (default
8821), mock webhook on ONLINE_HOOK_PORT (default 8822; the real webhook is never used). Wrangler:
server/node_modules, or WRANGLER_JS. Never opens a visible window: pages get nolock.js
(tools/verify/browser.py). Only processes this test started are stopped.
"""
import argparse, functools, http.server, json, os, shutil, subprocess, sys, threading, time, urllib.request
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import launch, new_page  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PORT = int(os.environ.get('SHAREDOOM_TEST_PORT', '8791'))
SPORT = int(os.environ.get('ONLINE_SERVER_PORT', '8821'))
HPORT = int(os.environ.get('ONLINE_HOOK_PORT', '8822'))
HOOKED = []
SERVER = f'http://127.0.0.1:{SPORT}'


class Quiet(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      '.wasm': 'application/wasm', '.js': 'text/javascript', '.mjs': 'text/javascript'}

    def log_message(self, *a):
        pass


def serve():
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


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


def hook():
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', HPORT), Hook)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def start_wrangler():
    js = os.path.join(ROOT, 'server', 'node_modules', 'wrangler', 'bin', 'wrangler.js')
    if not os.path.exists(js):
        js = os.environ.get('WRANGLER_JS')
        if not js:
            sys.exit('wrangler not found: npm install in server/, or set WRANGLER_JS')
    node = shutil.which('node')
    log = open(os.path.join(ROOT, 'work', 'online-wrangler.log'), 'w')
    proc = subprocess.Popen([node, js, 'dev', '--port', str(SPORT), '--ip', '127.0.0.1', '--show-interactive-dev-session=false',
                             '--var', f'DISCORD_WEBHOOK:http://127.0.0.1:{HPORT}/hook'],
                            cwd=os.path.join(ROOT, 'server'), stdout=log, stderr=subprocess.STDOUT)
    for _ in range(120):
        time.sleep(0.5)
        try:
            if urllib.request.urlopen(SERVER + '/health', timeout=2).status == 200:
                return proc, log
        except Exception:
            pass
    stop(proc)
    raise SystemExit('wrangler dev did not start (see work/online-wrangler.log)')


def stop(proc):
    if proc and proc.poll() is None:
        if os.name == 'nt':
            subprocess.run(['taskkill', '/PID', str(proc.pid), '/T', '/F'], capture_output=True)
        else:
            proc.kill()


failures = 0


def ok(cond, what):
    global failures
    failures += not cond
    print(('ok   ' if cond else 'FAIL ') + what, flush=True)
    return cond


def wait(page, js, timeout=30000):
    try:
        page.wait_for_function(js, timeout=timeout)
        return True
    except Exception:
        return False


def open_page(browser, url, verbose, name):
    page = new_page(browser, viewport={'width': 800, 'height': 500})
    page.errors = []
    page.on('pageerror', lambda e: page.errors.append(str(e) + ' @ ' + str(getattr(e, 'stack', '') or '')[:600]))
    if verbose:
        page.on('console', lambda m: print(f'   [{name}]', m.text[:220], flush=True))
    page.goto(url)
    page.wait_for_function('window.__shell && window.__shell.onlineUI && document.body.classList.contains("ready")', timeout=90000)
    # (the custom-WAD warning is the lobby test's; here it would sit over the lobby)
    page.evaluate("import('./src/shell/settings.js').then((m) => m.update({ warnCustomWads: false }))")
    return page


NET = '(() => { const e = __shell.engine; const s = e && e.running && e.netStatus(); return s ? Array.from(s) : null; })()'
ONL = '(() => { const e = __shell.engine; const s = e && e.running && e.onlineStatus(); return s ? Array.from(s) : null; })()'
LOBBY = '__shell.state === "title" && __shell.onlineUI.inLobby() && __shell.online.room && !__shell.online.room.inGame'

# Every page keeps the players' state per game tic, so nodes can be compared at the same tic.
RECORD = """(() => { window.__rec = {}; clearInterval(window.__recT);
  window.__recT = setInterval(() => { const e = __shell.engine; const s = e && e.running && e.netStatus();
    if (s && s[5] === 0) window.__rec[s[4]] = Array.from(s.slice(8, 32)); }, 3); })()"""


def players_in(n):
    return '(() => { const s = ' + NET + '; return s && s[0] === 1 && s[3] === ' + str(n) + ' && s[5] === 0; })()'


def compare(pages, names):
    """The players' state at game tics every page saw: must be identical."""
    recs = [{int(k): v for k, v in pg.evaluate('window.__rec || {}').items()} for pg in pages]
    common = sorted(set.intersection(*[set(r) for r in recs]))
    if not common:
        return False, 'no game tic seen by every page (' + ', '.join(f'{n}: {min(r) if r else "-"}..{max(r) if r else "-"}' for n, r in zip(names, recs)) + ')'
    bad = [t for t in common if any(r[t] != recs[0][t] for r in recs[1:])]
    return not bad, f'{len(common)} common tics ({common[0]}..{common[-1]}), {len(bad)} differ' + (f': at {bad[0]} ' + ' / '.join(str(r[bad[0]][:12]) for r in recs) if bad else '')


def dump(pages):
    for name, pg in pages:
        try:
            print(f'   --- {name}:', pg.evaluate('JSON.stringify({st: __shell.state, ui: __shell.onlineUI.status, ev: __shell.onlineUI.lastEvent, scr: __shell.menu.screen.title, net: ' + NET + ', onl: ' + ONL + ', slots: __shell.online.room && __shell.online.room.slots.map((s) => s.kind[0]).join("")})'))
            for line in pg.evaluate('(__shell.engine && __shell.engine.log || []).slice(-10)'):
                print('      ', line[:200])
        except Exception as e:
            print(f'   --- {name}: {e}')


def key(page, code, down=True, k=None):
    page.evaluate(f'window.dispatchEvent(new KeyboardEvent("{"keydown" if down else "keyup"}", {{ code: "{code}", key: {json.dumps(k or code)}, bubbles: true }}))')


def type_text(page, text):
    for ch in text:
        code = 'Space' if ch == ' ' else 'Key' + ch.upper() if ch.isalpha() else 'Digit' + ch
        key(page, code, True, ch)
        key(page, code, False, ch)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--verbose', action='store_true')
    ap.add_argument('--shots')
    a = ap.parse_args()
    os.makedirs(os.path.join(ROOT, 'work'), exist_ok=True)
    srv = serve()
    hk = hook()
    proc, log = start_wrangler()
    base = f'http://127.0.0.1:{PORT}/index.html?test&server={SERVER}'
    pages = []
    try:
        with sync_playwright() as p:
            browser = launch(p)
            host = open_page(browser, base, a.verbose, 'host')
            pages.append(('host', host))
            # ---- 1. host, join by code, lobby chat, start, play ---------------------------------
            host.evaluate("""(() => { const ui = __shell.onlineUI;
                ui.draft.game = { ...ui.draft.game, iwad: 'freedoom2', iwadSha1: null, commercial: false, episode: 'freedoom2', map: 1, mode: 'dm', skill: 2, monsters: false, wads: [],
                  rules: { ...(ui.draft.game.rules || {}), fraglimit: 0, timelimit: 0 } };
                ui.draft.botQuota = 0;
                return ui.host({ name: 'Test DM', access: 'public', password: '' }); })()""")
            ok(wait(host, '__shell.online.room && __shell.online.isHost'), 'the host makes a room')
            code = host.evaluate('__shell.online.room.code')
            ok(host.evaluate('__shell.onlineUI.inLobby()'), f'and is in its lobby ({code})')
            listed = json.load(urllib.request.urlopen(SERVER + '/lobbies'))['rooms']
            ok(any(r['code'] == code and r['game']['iwad'] == 'freedoom2' and r['hostName'] for r in listed), 'the room is in the public list')

            joiner = open_page(browser, base, a.verbose, 'join')
            pages.append(('joiner', joiner))
            if a.shots:
                os.makedirs(a.shots, exist_ok=True)
                joiner.evaluate('__shell.menu.push(__shell.onlineUI.multiplayer())')
                time.sleep(0.3)
                joiner.screenshot(path=os.path.join(a.shots, 'multiplayer.png'))
                joiner.evaluate('__shell.menu.reset(__shell.menu.stack[0])')
            joiner.evaluate(f'__shell.onlineUI.join("{code.lower()}", "")')
            ok(wait(joiner, '__shell.online.room && __shell.online.room.members.length === 2 && __shell.onlineUI.inLobby()'),
               'the second page joins by code')
            ok(wait(host, '__shell.online.room.members.length === 2'), 'the host sees them')
            ok(joiner.evaluate(f'new URLSearchParams(location.search).get("join") === "{code}"')
               and host.evaluate(f'new URLSearchParams(location.search).get("join") === "{code}"'),
               "the address bar shows the room's link on both pages: " + joiner.evaluate('location.search'))
            joiner.evaluate('__shell.online.chat("hello lobby")')
            ok(wait(host, '__shell.onlineUI.chat.some((e) => /hello lobby/.test(e.text || ""))', 5000), 'lobby chat: the joiner says hello, the host reads it')
            host.evaluate('__shell.online.chat("hi back")')
            ok(wait(joiner, '__shell.onlineUI.chat.some((e) => /hi back/.test(e.text || ""))', 5000), 'and the other way')
            # A WAD the host added from its files goes host -> member through the room (300 KB of
            # made-up bytes: several frames), checked by SHA-1 on arrival.
            sha = host.evaluate("""(async () => { const { sha1Hex } = await import('./src/online/net.js');
                const b = new Uint8Array(300000); for (let i = 0; i < b.length; i++) b[i] = (i * 7 + (i >> 8)) & 255;
                window.__wad = b; const sha = await sha1Hex(b);
                __shell.online.serveWads(async (s) => (s === sha ? window.__wad : null));
                const g = { ...__shell.online.room.game, wads: [{ sha1: sha, name: 'TEST.WAD', size: b.length, title: 'Test', author: '', source: 'upload', catalogId: null }] };
                __shell.online.setGame(g); return sha; })()""")
            ok(wait(joiner, f'__shell.online.room.customWads && __shell.online.room.game.wads[0].sha1 === "{sha}"'), 'the host adds an uploaded WAD: the room marks it')
            got = joiner.evaluate(f"""__shell.online.requestWad("{sha}").then(async (b) => {{ const {{ sha1Hex }} = await import('./src/online/net.js');
                return [b.length, await sha1Hex(b)]; }}, (e) => String(e))""")
            ok(got == [300000, sha], f'the joiner gets it from the host, intact ({got if not isinstance(got, list) else got[0]} bytes)')
            bad = joiner.evaluate('__shell.online.requestWad("' + 'ab' * 20 + '").then(() => "got", (e) => e.message)')
            ok(bad == 'wad failed', 'a WAD that is not the game\'s is refused: ' + str(bad))
            host.evaluate("__shell.online.setGame({ ...__shell.online.room.game, wads: [] })")
            wait(joiner, '!__shell.online.room.customWads')
            joiner.evaluate('__shell.online.ready(true)')
            ok(wait(host, '__shell.online.room.members.every((m) => m.ready)'), 'the joiner is ready')
            host.evaluate('__shell.onlineUI.start()')
            ok(wait(host, '__shell.online.room.inGame'), 'the host starts the game')
            two = '(() => { const s = ' + NET + '; return s && s[0] === 1 && s[3] === 2 && s[5] === 0 && s[4] > 10; })()'
            started = wait(host, two, 60000) and wait(joiner, two, 60000)
            ok(started, 'both engines run the netgame with 2 players in the level')
            hs, js_ = host.evaluate(NET), joiner.evaluate(NET)
            if hs and js_:
                ok(hs[2] == 0 and js_[2] == 1, f'the host is player 1, the joiner player 2 (console {hs[2]} / {js_[2]})')
                ok(hs[6] == 1 and js_[6] == 1, 'deathmatch on both')
            me = js_[2] if js_ else 1
            before = host.evaluate(NET)
            bx, by = before[8 + 6 * me + 1], before[8 + 6 * me + 2]
            joiner.evaluate('__shell.engine.key(true, 0xad)')
            time.sleep(1.5)
            joiner.evaluate('__shell.engine.key(false, 0xad)')
            time.sleep(0.8)
            after_h, after_j = host.evaluate(NET), joiner.evaluate(NET)
            ax, ay = after_h[8 + 6 * me + 1], after_h[8 + 6 * me + 2]
            ok(abs(ax - bx) + abs(ay - by) > 64, f'a move on the joiner shows on the host ({bx},{by}) -> ({ax},{ay})')
            jx, jy = after_j[8 + 6 * me + 1], after_j[8 + 6 * me + 2]
            ok(abs(jx - ax) + abs(jy - ay) <= 32, f'both agree where the joiner is (host sees {ax},{ay}; joiner {jx},{jy})')
            t0 = host.evaluate(NET)[4]
            key(host, 'Escape', True, 'Escape')
            time.sleep(1.0)
            t1 = host.evaluate(NET)[4]
            ok(t1 - t0 > 20, f'time runs on in a netgame (tics {t0} -> {t1}, state {host.evaluate("__shell.state")})')
            host.evaluate('__shell.resume()')

            # ---- 2. the host's Return to Lobby: everyone back in the lobby ------------------------
            PAUSE = "__shell.S.pause().items.map((i) => i.label).filter(Boolean)"
            hp, jp = host.evaluate(PAUSE), joiner.evaluate(PAUSE)
            ok('Return to Lobby' in hp and 'Quit Game' not in hp and 'Back to the Room' in jp, f'pause menus in a room: host {hp}, member {jp}')
            host.evaluate('__shell.quitToTitle()')
            ok(wait(host, LOBBY, 15000), 'the host quits the game: back in the lobby')
            ok(wait(joiner, LOBBY, 15000), 'and so is the joiner: the room stays')
            ok(joiner.evaluate('!__shell.engine || !__shell.engine.netStatus()[0]'), "the joiner's netgame engine is gone (title loop)")

            # ---- the start: the host's call (no Ready) starts with the member not ready ----------
            host.evaluate("__shell.online.send({ type: 'settings', readyUp: false })")
            ok(wait(joiner, '__shell.online.room.readyUp === false'), "Start: Host's call reaches the room")
            joiner.evaluate('__shell.online.ready(false)')
            time.sleep(0.5)
            host.evaluate('__shell.onlineUI.start()')
            ok(wait(host, players_in(2), 60000) and wait(joiner, players_in(2), 60000), "Host's call: the game starts with the member not ready")
            host.evaluate('__shell.quitToTitle()')
            wait(host, LOBBY, 15000); wait(joiner, LOBBY, 15000)
            host.evaluate("__shell.online.send({ type: 'settings', readyUp: true })")
            ok(wait(joiner, '__shell.online.room.readyUp === true'), 'Start: Everyone ready again')

            # ---- 3. bots, and a third page drops into the game under way ------------------------
            host.evaluate('__shell.online.setBotQuota(2)')
            ok(wait(joiner, '__shell.online.room.slots.map((s) => s.kind[0]).join("") === "hhbb"'), 'bot quota 2: slots human, human, bot, bot')
            joiner.evaluate('__shell.online.ready(true)')
            wait(host, '__shell.online.room.members.every((m) => m.ready)')
            host.evaluate('__shell.onlineUI.start()')
            ok(wait(host, players_in(4), 60000) and wait(joiner, players_in(4), 60000), 'a game with 2 humans and 2 bots on both')
            time.sleep(2)
            link = host.evaluate('__shell.onlineUI.inviteLink()')
            ok(f'join={code}' in link and 'server=' in link, 'the invite link has the code: ' + link)
            third = open_page(browser, link + '&test', a.verbose, 'link')
            pages.append(('third', third))
            ok(wait(third, '__shell.online.room && __shell.online.room.members.length === 3'), 'the link opens straight into the room during the game')
            ok(wait(third, '(() => { const o = ' + ONL + '; return o && o[2] === 1 && o[3] === 0; })()', 60000), "the third page's engine loads the running game (snapshot)")
            ok(wait(third, players_in(4), 30000), 'and plays: 4 players in the level')
            ts = third.evaluate(NET)
            ok(ts and ts[2] == 2, f'it took the slot of the first bot (player {ts[2] + 1 if ts else "?"})')
            ok(wait(host, '__shell.online.room.slots.map((s) => s.kind[0]).join("") === "hhhb"'), 'the room: three humans and one bot')
            ok(wait(host, '(() => { const o = ' + ONL + '; return o && ((o[9] >> 4) & 3) === 1 && ((o[9] >> 6) & 3) === 2; })()', 10000),
               "the host's game: slot 3 human, slot 4 a bot")
            snap = host.evaluate(ONL)
            print(f'     (snapshot {snap[7] if snap else "?"} bytes)', flush=True)
            for _, pg in pages:
                pg.evaluate(RECORD)
            time.sleep(4)
            same, why = compare([host, joiner, third], ['host', 'joiner', 'third'])
            ok(same, 'all three nodes agree exactly at the same game tics: ' + why)
            ds = [pg.evaluate(NET)[7] for _, pg in pages]
            ok(all(d == 0 for d in ds), f'no state-hash mismatch on any node (desyncs {ds})')
            gt = [pg.evaluate(NET)[4] for _, pg in pages]
            ok(max(gt) - min(gt) < 35, f'and they run at the same pace (game tics {gt})')
            if a.shots:
                third.screenshot(path=os.path.join(a.shots, 'dropin-third.png'))
            # The joiner loses a second of the game's packets (as in a dropped connection): its engine
            # sees the gap, asks for a fresh snapshot, and is back in step.
            joiner.evaluate("""(() => { const s = __shell.netSession; const p = s.packet.bind(s); const until = Date.now() + 1000;
                s.packet = (peer, b) => { if (Date.now() < until) return; s.packet = p; p(peer, b); }; })()""")
            time.sleep(1.5)
            ok(wait(joiner, '(() => { const s = ' + NET + '; const o = ' + ONL + '; return s && s[7] > 0 && o[2] === 1 && o[3] === 0; })()', 30000),
               'a member that missed tics resyncs from a fresh snapshot: ' + str(joiner.evaluate(ONL)))
            for _, pg in pages:
                pg.evaluate(RECORD)
            time.sleep(3)
            same, why = compare([host, joiner, third], ['host', 'joiner', 'third'])
            ok(same, 'and all three agree exactly again: ' + why)
            dj = joiner.evaluate(NET)[7]

            # ---- 4. chat in the game -------------------------------------------------------------
            host.evaluate("""(() => { const e = __shell.engine; window.__hud = []; const h = e.hudMessage.bind(e);
                e.hudMessage = (t, s) => { window.__hud.push([t, s]); h(t, s); }; })()""")
            key(joiner, 'KeyT', True, 't')
            key(joiner, 'KeyT', False, 't')
            ok(joiner.evaluate('__shell.netSession.chatting'), 'T opens the chat line in the game')
            type_text(joiner, 'gg all')
            key(joiner, 'Enter', True, 'Enter')
            ok(not joiner.evaluate('__shell.netSession.chatting'), 'Enter sends it')
            ok(wait(host, 'window.__hud.some(([t, s]) => /: gg all$/.test(t) && s)', 5000), "it shows on the host's HUD with the chat sound: " + str(host.evaluate('window.__hud')))
            key(joiner, 'KeyT', True, 't')
            type_text(joiner, 'nope')
            key(joiner, 'Escape', True, 'Escape')
            ok(not joiner.evaluate('__shell.netSession.chatting') and joiner.evaluate('__shell.state') == 'game', 'Esc cancels it (and does not open the menu)')

            # ---- 5. the third page leaves mid-game ------------------------------------------------
            third.evaluate('__shell.onlineUI.leave()')
            ok(wait(host, '__shell.online.room.members.length === 2 && __shell.online.room.inGame', 10000), 'a member leaves mid-game: the room and the game go on')
            ok(wait(host, '(() => { const o = ' + ONL + '; return o && ((o[9] >> 4) & 3) === 2 && ((o[9] >> 6) & 3) === 2; })()', 10000),
               'a bot takes the slot back (slots 3 and 4 bots)')
            ok(wait(joiner, players_in(4), 10000), 'the joiner plays on with 4 players')
            time.sleep(2)
            ok(joiner.evaluate(NET)[7] == dj, 'still in step (no new desync)')
            hlog = [h.get('content', '') for h in HOOKED]
            ok(any('joined the game' in t for t in hlog) and any(' left in ' in t for t in hlog), 'the log has the drop-in and the leave')
            ok(all(h.get('flags') == 4096 for h in HOOKED if 'joined the game' in h.get('content', '')), 'as silent messages')
            host.evaluate('__shell.quitToTitle()')
            ok(wait(host, LOBBY, 15000) and wait(joiner, LOBBY, 15000), 'the host ends the game: both in the lobby')

            # ---- 6. splitscreen online: 2 + 2 ------------------------------------------------------
            host.evaluate('__shell.online.setBotQuota(0); __shell.online.setPlayers(2)')
            joiner.evaluate('__shell.online.setPlayers(2)')
            ok(wait(host, '__shell.online.room.slots.map((s) => s.kind[0] + s.local).join("") === "h0h1h0h1"'), 'two players each: slots 1-2 the host, 3-4 the joiner')
            joiner.evaluate('__shell.online.ready(true)')
            wait(host, '__shell.online.room.members.every((m) => m.ready)')
            host.evaluate('__shell.onlineUI.start()')
            split = '(() => { const o = ' + ONL + '; const s = ' + NET + '; return o && o[10] === 2 && s && s[3] === 4 && s[5] === 0 && __shell.engine.playerStatus(0)[10] === 2; })()'
            ok(wait(host, split, 60000) and wait(joiner, split, 60000), 'both engines: 2 local players in 2 views, 4 in the game')
            js_ = joiner.evaluate(NET)
            ok(js_[2] == 2, f'the first player of the joiner is player 3 (console {js_[2]})')
            before = host.evaluate(NET)
            joiner.evaluate('__shell.engine.padAxes(1, 50, 0, 0, 0)')
            time.sleep(1.5)
            joiner.evaluate('__shell.engine.padAxes(1, 0, 0, 0, 0)')
            time.sleep(0.8)
            after_h = host.evaluate(NET)
            moved = abs(after_h[8 + 6 * 3 + 1] - before[8 + 6 * 3 + 1]) + abs(after_h[8 + 6 * 3 + 2] - before[8 + 6 * 3 + 2])
            ok(moved > 64, f"the joiner's second player moves; the host sees player 4 move ({moved})")
            for _, pg in (('host', host), ('joiner', joiner)):
                pg.evaluate(RECORD)
            time.sleep(2)
            same, why = compare([host, joiner], ['host', 'joiner'])
            ok(same, 'and both agree exactly: ' + why)
            if a.shots:
                joiner.screenshot(path=os.path.join(a.shots, 'split-online.png'))
            host.evaluate('__shell.quitToTitle()')
            wait(host, LOBBY, 15000)
            wait(joiner, LOBBY, 15000)
            host.evaluate('__shell.online.setPlayers(1)')
            joiner.evaluate('__shell.online.setPlayers(1)')

            # ---- 7. different WADs are turned away ------------------------------------------------
            joiner.evaluate('__shell.online.ready(true)')
            wait(host, '__shell.online.room.members.every((m) => m.ready) && __shell.online.room.slots[1].kind === "human"')
            host.evaluate('__shell.onlineUI.start()')
            ok(wait(joiner, players_in(2), 60000), 'a new game')
            odd = open_page(browser, base, a.verbose, 'odd')
            pages.append(('odd', odd))
            odd.evaluate("""(() => { const s = __shell.startNetGame;
                __shell.startNetGame = (o) => s({ ...o, wadOpts: { assets: !o.wadOpts.assets, music: o.wadOpts.music } }); })()""")
            odd.evaluate(f'__shell.onlineUI.join("{code}", "")')
            ok(wait(odd, '/files differ/i.test(__shell.onlineUI.status) && __shell.onlineUI.inLobby()', 60000),
               'a page with other WADs dropping in is turned away: ' + odd.evaluate('__shell.onlineUI.status'))
            ok(wait(host, '__shell.online.room.members.some((m) => m.name && !m.playing && !m.host)', 10000), 'it stays in the room, out of the game')
            ok(wait(joiner, players_in(2), 10000), 'the others play on')
            odd.evaluate('__shell.onlineUI.leave()')
            ok(wait(odd, '!new URLSearchParams(location.search).has("join")', 5000), 'leaving the room takes the link out of the address')

            # ---- 8. commercial IWAD: refused without it ------------------------------------------
            IW = 'ef' * 20
            ccode = host.evaluate(f"""__shell.online.create({{ name: 'Doom 2', access: 'public',
                game: {{ iwad: 'doom2', iwadSha1: '{IW}', commercial: true, mode: 'coop', map: 1 }} }})""")
            # (a second client on the host's page makes the room, holding the IWAD)
            maker = host.evaluate(f"""(async () => {{ const {{ Online }} = await import('./src/online/net.js');
                const o = new Online('{SERVER}'); o.token = 'maker-token-0000'; window.__maker = o;
                await o.join('{ccode}', {{ name: 'Maker', have: {{ iwads: ['{IW}'], wads: [] }} }}); return o.isHost; }})()""")
            ok(maker, 'a room playing a commercial IWAD (a dummy SHA-1)')
            third.evaluate(f'__shell.onlineUI.join("{ccode}", "")')
            ok(wait(third, '/IWAD/.test(__shell.onlineUI.status) || __shell.menu.screen.id === "missing-iwad"', 10000), 'a page without it is refused: ' + third.evaluate('__shell.menu.screen.title + " / " + __shell.onlineUI.status'))
            ok(third.evaluate(f'__shell.online.lastNeed && __shell.online.lastNeed.sha1 === "{IW}" && __shell.online.lastNeed.iwad === "doom2"'),
               'with what it needs (for the Add IWAD button)')
            host.evaluate('window.__maker.leave()')
            if failures:
                dump(pages)
            host.evaluate('__shell.quitToTitle()')
            wait(joiner, LOBBY, 15000)

            # ---- 9. the host leaves: the next member hosts, the game goes on ----------------------
            joiner.evaluate('__shell.online.ready(true)')
            wait(host, '__shell.online.room.members.length === 2 && __shell.online.room.members.every((m) => m.ready)')
            host.evaluate('__shell.onlineUI.start()')
            ok(wait(joiner, players_in(2), 60000), 'a game to hand over')
            time.sleep(1.5)
            t0 = joiner.evaluate(ONL)[4]
            host.close()    # (pagehide: the host's page says it is leaving)
            mine = '__shell.online.room && __shell.online.room.host === __shell.online.you && __shell.online.room.inGame'
            ok(wait(joiner, mine, 10000), 'the host closes the page: the joiner is the host now and the game goes on')
            ok(wait(joiner, f'(() => {{ const s = {ONL}; return s && s[1] === 1 && s[4] > {t0} + 70; }})()', 10000),
               "its engine makes the game's tics now: " + str(joiner.evaluate(ONL)))
            ok(joiner.evaluate('__shell.state') == 'game' and joiner.evaluate('__shell.menu.screen.title') != 'Room closed', 'nobody was told the room closed')
            third.evaluate(f'__shell.onlineUI.join("{code}", "")')
            ok(wait(third, f'(() => {{ const s = {ONL}; return s && s[2] === 1 && s[3] === 0 && s[4] > 0; }})()', 60000),
               'a page drops in to the new host (its snapshot): ' + str(third.evaluate(ONL)))
            joiner.evaluate(RECORD)
            third.evaluate(RECORD)
            time.sleep(4)
            same, info = compare([joiner, third], ['joiner', 'third'])
            ok(same, 'they agree at the same game tics: ' + info)
            ok(joiner.evaluate(ONL)[6] == 0 and third.evaluate(ONL)[6] == 0, 'no desync: ' + str([joiner.evaluate(ONL)[6], third.evaluate(ONL)[6]]))
            t1 = third.evaluate(ONL)[4]
            joiner.evaluate('__shell.onlineUI.leave()')
            ok(wait(third, mine, 10000), 'that host leaves too: the third page hosts')
            ok(wait(third, f'(() => {{ const s = {ONL}; return s && s[1] === 1 && s[4] > {t1} + 70; }})()', 10000), 'and its engine goes on')
            third.evaluate('__shell.onlineUI.leave()')
            time.sleep(1.5)
            gone = json.loads(urllib.request.urlopen(f'{SERVER}/rooms/{code}', timeout=5).read())
            ok(gone.get('exists') is False, 'the last one out closes the room')
            for name, pg in pages:
                ok(not pg.errors, f'no page errors on {name}' + (': ' + '; '.join(pg.errors[:3]) if pg.errors else ''))
            browser.close()
    finally:
        stop(proc)
        log.close()
        srv.shutdown()
        hk.shutdown()
    print('all passed' if not failures else f'{failures} failed')
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
