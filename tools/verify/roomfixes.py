"""Online rooms, end to end against a local server (wrangler dev, mock Discord webhook), headless.

    "C:/Program Files/Python313/python.exe" tools/verify/roomfixes.py [--only stock,options,rando] [--verbose]

stock    A room on LIMEWAR (a PWAD every page ships): the joiner is never marked as getting WADs
         and asks the host for nothing: not on joining, not when it joins the same room again,
         not after its connection drops and comes back, and not when the host's room lists its
         own copy of LIMEWAR (an upload with the same SHA-1). The game starts on both.
options  The lobby's Options button opens the main menu's Options screens and Back returns to
         the room; Player name cannot be changed while in a room (with a note why).
rando    A co-op room with the Randomizer (Full): the members' engines stay in step with the
         host (no state-hash mismatch, no snapshot reloads) and the screen does not melt again
         and again (Doom's wipe runs once, at the start).

Ports: static SHAREDOOM_TEST_PORT (default 8953), wrangler ONLINE_SERVER_PORT (8954), mock
webhook ONLINE_HOOK_PORT (8955; the real webhook is never used). Only processes this test
started are stopped. Never opens a visible window (tools/verify/browser.py).
"""
import argparse, os, sys, time
os.environ.setdefault('SHAREDOOM_TEST_PORT', '8953')
os.environ.setdefault('ONLINE_SERVER_PORT', '8954')
os.environ.setdefault('ONLINE_HOOK_PORT', '8955')
sys.path.insert(0, os.path.dirname(__file__))
from playwright.sync_api import sync_playwright  # noqa: E402
from browser import launch  # noqa: E402
import online  # noqa: E402
from online import serve, hook, start_wrangler, stop, open_page, wait, ok, NET, ONL, LOBBY, players_in  # noqa: E402

BASE = f'http://127.0.0.1:{online.PORT}/index.html?test&server={online.SERVER}'

# Every room update the host sees: the members marked as missing WADs (by name).
WATCH_MISSING = """(() => { window.__miss = []; const net = __shell.online; const on = net.on.room;
  net.on.room = (room) => { for (const m of room.members) if (m.missing && m.missing.wads && m.missing.wads.length) window.__miss.push(m.name + ':' + m.missing.wads.length);
    return on(room); }; })()"""
# The joiner's requests for WADs (from the host, the catalog or idgames) and its WAD progress lines.
WATCH_REQUESTS = """(() => { window.__req = []; window.__prog = []; const net = __shell.online; const rq = net.requestWad.bind(net);
  net.requestWad = (sha1) => { window.__req.push(sha1); return rq(sha1); };
  const ui = __shell.onlineUI; clearInterval(window.__progT);
  window.__progT = setInterval(() => { if (ui.progress) window.__prog.push(ui.progress); }, 20);
  const f = window.fetch; window.fetch = (u, o) => { if (/catalog|idgames|\\/wads\\//.test(String(u)) && !/\\/wads\\/[a-z0-9]+\\.wad$/i.test(String(u))) window.__req.push(String(u)); return f(u, o); }; })()"""


def stock(browser, verbose):
    host = open_page(browser, BASE, verbose, 'host')
    joiner = open_page(browser, BASE, verbose, 'join')
    try:
        host.evaluate("""(async () => { const ui = __shell.onlineUI; const { makeGame } = await import('./src/shell/lobby/game.js');
            ui.draft.game = makeGame({ iwad: 'freedm', episode: 'limewar', mode: 'dm' });
            ui.draft.botQuota = 0;
            return ui.host({ name: 'Stock', access: 'public', password: '' }); })()""")
        ok(wait(host, '__shell.online.room && __shell.online.isHost && __shell.online.room.game.wads.some((w) => w.bundled === "limewar.wad" && w.sha1)'),
           'a room on LIMEWAR (bundled, with its SHA-1)')
        code = host.evaluate('__shell.online.room.code')
        host.evaluate(WATCH_MISSING)
        joiner.evaluate(WATCH_REQUESTS)
        joined = '__shell.online.room && __shell.online.room.members.length === 2 && __shell.onlineUI.inLobby()'
        clear = '__shell.online.room.members.length === 2 && __shell.online.room.members.every((m) => !m.missing || !m.missing.wads.length)'

        joiner.evaluate(f'__shell.onlineUI.join("{code}", "")')
        ok(wait(joiner, joined), 'the joiner is in')
        ok(wait(host, clear, 10000), 'it has every WAD of the room: ' + str(host.evaluate('__shell.online.room.members.map((m) => m.name + ":" + (m.missing ? m.missing.wads.length : "-"))')))
        time.sleep(0.8)
        miss = host.evaluate('window.__miss')
        ok(not miss, 'it was never shown as getting WADs: ' + str(miss))
        ok(not joiner.evaluate('window.__req') and not joiner.evaluate('window.__prog'),
           'and asked for none: ' + str(joiner.evaluate('[window.__req, window.__prog]')))

        # the same room again (leave and come back)
        joiner.evaluate('__shell.onlineUI.leave()')
        ok(wait(host, '__shell.online.room.members.length === 1', 8000), 'the joiner leaves')
        host.evaluate('window.__miss = []')
        joiner.evaluate(f'__shell.onlineUI.join("{code}", "")')
        ok(wait(joiner, joined), 'and joins the same room again')
        ok(wait(host, clear, 5000), 'it has every WAD of the room again: ' + str(host.evaluate('__shell.online.room.members.map((m) => m.name + ":" + (m.missing ? m.missing.wads.length : "-"))')))
        time.sleep(0.5)
        ok(not host.evaluate('window.__miss'), 'never shown as getting WADs: ' + str(host.evaluate('window.__miss')))

        # the connection drops and comes back (the hello again)
        host.evaluate('window.__miss = []')
        joiner.evaluate('__shell.online.ws.close()')
        ok(wait(joiner, '__shell.online.ws && __shell.online.ws.readyState === 1', 8000), 'the joiner\'s connection drops and comes back')
        time.sleep(1.5)
        ok(host.evaluate(clear), 'it still has every WAD: ' + str(host.evaluate('__shell.online.room.members.map((m) => m.name + ":" + (m.missing ? m.missing.wads.length : "-"))')))
        ok(not host.evaluate('window.__miss'), 'never shown as getting WADs: ' + str(host.evaluate('window.__miss')))

        # the host's own copy of LIMEWAR from its library (an upload, same bytes): still stock
        host.evaluate("""(() => { const g = __shell.online.room.game; const lw = g.wads.find((w) => w.bundled);
            __shell.online.setGame({ ...g, wads: [{ sha1: lw.sha1, name: 'LIMEWAR.WAD', size: lw.size, title: 'LIMEWAR', author: '', source: 'upload', catalogId: null }] }); })()""")
        ok(wait(joiner, '__shell.online.room.game.wads.length === 1 && __shell.online.room.game.wads[0].source === "upload"'), 'the host lists its own copy of LIMEWAR (an upload)')
        ok(wait(host, clear, 5000), 'the joiner has it (the page ships it)')
        joiner.evaluate('__shell.online.ready(true)')
        ok(wait(host, '__shell.online.room.members.every((m) => m.ready)'), 'the joiner is ready')
        host.evaluate('__shell.onlineUI.start()')
        started = wait(host, players_in(2), 60000) and wait(joiner, players_in(2), 60000)
        ok(started, 'the game runs on both: ' + str(joiner.evaluate('__shell.onlineUI.status')))
        ok(not joiner.evaluate('window.__req') and not joiner.evaluate('window.__prog'),
           'and the joiner asked for no WAD at all: ' + str(joiner.evaluate('[window.__req, window.__prog]')))
        host.evaluate('__shell.quitToTitle()')
        wait(joiner, LOBBY, 15000)
        for name, pg in (('host', host), ('joiner', joiner)):
            ok(not pg.errors, f'no page errors on {name}' + (': ' + '; '.join(pg.errors[:3]) if pg.errors else ''))
    finally:
        for pg in (joiner, host):
            try:
                pg.evaluate('__shell.onlineUI.leave()')
            except Exception:
                pass
            pg.close()


def options(browser, verbose):
    host = open_page(browser, BASE, verbose, 'host')
    try:
        host.evaluate("""(() => { const ui = __shell.onlineUI; ui.draft.botQuota = 0;
            return ui.host({ name: 'Opts', access: 'public', password: '' }); })()""")
        ok(wait(host, '__shell.online.room && __shell.onlineUI.inLobby()'), 'in a lobby')
        idx = host.evaluate("__shell.menu.items.findIndex((i) => i.label === 'Options')")
        ok(idx >= 0, 'the lobby has an Options button')
        if idx < 0:
            return
        host.evaluate(f'__shell.menu.select({idx}, false); window.dispatchEvent(new KeyboardEvent("keydown", {{ code: "Enter", bubbles: true }}))')
        ok(wait(host, '__shell.menu.screen.title === "Options"', 3000), 'it opens Options: ' + host.evaluate('__shell.menu.screen.title'))
        labels = host.evaluate('__shell.menu.items.map((i) => i.label || i.text || "")')
        ok(all(x in labels for x in ('Game', 'Video', 'Sound', 'Controls')), 'the same Options screens as the main menu: ' + str(labels))
        name = host.evaluate("__shell.menu.items.find((i) => i.label === 'Player name')")
        ok(name and (name.get('disabled') or name.get('readonly')), 'Player name cannot be changed in a room')
        ok(any('room' in str(x).lower() for x in labels), 'with a note why: ' + str([x for x in labels if 'room' in str(x).lower()]))
        # into Video and back, then Back to the room
        vi = labels.index('Video')
        host.evaluate(f'__shell.menu.select({vi}, false); window.dispatchEvent(new KeyboardEvent("keydown", {{ code: "Enter", bubbles: true }}))')
        ok(wait(host, '__shell.menu.screen.title === "Video"', 3000), 'Options > Video opens')
        host.evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape", bubbles: true }))')
        ok(wait(host, '__shell.menu.screen.title === "Options"', 3000), 'Esc: back in Options')
        host.evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape", bubbles: true }))')
        ok(wait(host, '__shell.onlineUI.inLobby() && !!__shell.online.room', 3000), 'Esc again: back in the room (still in it)')
        ok(host.evaluate('__shell.online.room.members.length') == 1, 'the room is as it was')
        # a chat line arriving while Options is open does not pull the page out of Options
        host.evaluate(f'__shell.menu.select({idx}, false); window.dispatchEvent(new KeyboardEvent("keydown", {{ code: "Enter", bubbles: true }}))')
        wait(host, '__shell.menu.screen.title === "Options"', 3000)
        host.evaluate('__shell.online.chat("still here")')
        time.sleep(0.5)
        ok(host.evaluate('__shell.menu.screen.title') == 'Options', 'room events do not close Options')
        host.evaluate('__shell.menu.pop()')
        ok(wait(host, '__shell.onlineUI.inLobby()', 3000), 'and Back returns to the room')
        # out of the room, the name can be changed again
        host.evaluate('__shell.onlineUI.leave()')
        host.evaluate('__shell.menu.reset(__shell.menu.stack[0]); __shell.menu.push(__shell.menu.stack[0].items ? null : null)')
        free = host.evaluate("""(async () => { const m = __shell.menu; m.reset(m.stack[0]);
            const it = m.items.find((i) => i.label === 'Options'); it.run(); await new Promise((r) => setTimeout(r, 200));
            const n = m.items.find((i) => i.label === 'Player name'); return !!n && !n.disabled && !n.readonly; })()""")
        ok(free, 'out of a room, Player name can be changed')
        ok(not host.errors, 'no page errors' + (': ' + '; '.join(host.errors[:3]) if host.errors else ''))
    finally:
        host.close()


# Engine-side screen wipes: Doom's melt starts when the drawn gamestate differs from the last
# (d_main.c D_Display). Read from the engine's status (sharedoom_game_status: wipes started).
WIPES = "(() => { const e = __shell.engine; return e && e.running ? e.gameStatus()[49] : null; })()"


def rando(browser, verbose, secs=12):
    host = open_page(browser, BASE, verbose, 'host')
    joiner = open_page(browser, BASE, verbose, 'join')
    for pg in (host, joiner):
        pg.evaluate("""(() => { window.__desync = []; const s = __shell.netSession; const ev = s.event.bind(s);
            s.event = (what, d) => { if (what === 'desync') window.__desync.push(d); return ev(what, d); };
            window.__melts = 0; const layer = document.querySelector('.wipe-layer');
            if (layer) new MutationObserver(() => { if (layer.style.display === 'block') window.__melts++; }).observe(layer, { attributes: true, attributeFilter: ['style'] }); })()""")
    try:
        host.evaluate("""(async () => { const ui = __shell.onlineUI; const { makeGame } = await import('./src/shell/lobby/game.js');
            const g = makeGame({ iwad: 'freedoom2', episode: 'freedoom2', map: 1, mode: 'coop', skill: 3, monsters: true });
            ui.draft.game = { ...g, rules: { ...g.rules, mutators: 2 } };
            ui.draft.botQuota = 0;
            return ui.host({ name: 'Coop rando', access: 'public', password: '' }); })()""")
        ok(wait(host, '__shell.online.room && __shell.online.room.game.rules.mutators === 2 && __shell.online.room.game.mode === "coop"'), 'a co-op room with the Full Randomizer')
        code = host.evaluate('__shell.online.room.code')
        joiner.evaluate(f'__shell.onlineUI.join("{code}", "")')
        ok(wait(joiner, '__shell.online.room && __shell.online.room.members.length === 2'), 'the joiner is in')
        joiner.evaluate('__shell.online.ready(true)')
        wait(host, '__shell.online.room.members.every((m) => m.ready)')
        host.evaluate('__shell.onlineUI.start()')
        ok(wait(host, players_in(2), 60000) and wait(joiner, players_in(2), 60000), 'the game runs on both')
        time.sleep(1.5)

        def play(seconds):
            """Both players run about, turning, firing (the shots wake monsters) and pressing Use."""
            for pg in (host, joiner):
                pg.evaluate('__shell.engine.key(true, 0xad)')
            t_end, turn = time.time() + seconds, False
            while time.time() < t_end:
                for pg in (host, joiner):
                    pg.evaluate(f'__shell.engine.key({str(turn).lower()}, 0xae); __shell.engine.key(true, 0x9d); __shell.engine.key({str(not turn).lower()}, 0x20)')
                turn = not turn
                time.sleep(0.7)
            for pg in (host, joiner):
                pg.evaluate('__shell.engine.key(false, 0xad); __shell.engine.key(false, 0xae); __shell.engine.key(false, 0x9d); __shell.engine.key(false, 0x20)')

        w0 = [host.evaluate(WIPES), joiner.evaluate(WIPES)]
        m0 = [host.evaluate('window.__melts'), joiner.evaluate('window.__melts')]
        play(4)
        # The joiner's connection hiccups (a second of the host's tics lost, as on a busy page or a
        # dropped packet): it resyncs from a fresh snapshot of the level under way, monsters the
        # shots woke included.
        joiner.evaluate("""(() => { window.__desync = []; const s = __shell.netSession; const p = s.packet.bind(s); const until = Date.now() + 1000;
            s.packet = (peer, b) => { if (Date.now() < until) return; s.packet = p; p(peer, b); }; })()""")
        time.sleep(1.2)
        ok(wait(joiner, '(() => { const o = ' + ONL + '; return o && o[2] === 1 && o[3] === 0; })()', 30000), 'the joiner resyncs from a snapshot')
        play(secs)
        time.sleep(1)
        w1 = [host.evaluate(WIPES), joiner.evaluate(WIPES)]
        m1 = [host.evaluate('window.__melts'), joiner.evaluate('window.__melts')]
        print(f'     (engine wipes {w0} -> {w1}; shell melts {m0} -> {m1})', flush=True)
        desyncs = joiner.evaluate('window.__desync')
        gaps = [d for d in desyncs if d.startswith('gap')]
        hashes = [d for d in desyncs if not d.startswith('gap')]
        ok(gaps and not hashes, f'after the snapshot the joiner stays in step: {len(hashes)} state mismatches in {secs} s ' + str(hashes[:4]))
        ok(w1[0] is not None and w1[1] is not None, f'wipe counts read ({w1})')
        if w1[0] is not None and w1[1] is not None:
            ok(w1[1] - w0[1] == 0 and w1[0] - w0[0] == 0 and m1 == m0,
               f'no screen wipe during play, the resync included (engine: host {w0[0]}->{w1[0]}, joiner {w0[1]}->{w1[1]}; shell {m0}->{m1})')
        st = [host.evaluate(NET), joiner.evaluate(NET)]
        ok(all(s and s[5] == 0 for s in st), 'both still in the level (gamestate GS_LEVEL)')
        for name, pg in (('host', host), ('joiner', joiner)):
            ok(not pg.errors, f'no page errors on {name}' + (': ' + '; '.join(pg.errors[:3]) if pg.errors else ''))
    finally:
        for pg in (joiner, host):
            try:
                pg.evaluate('__shell.onlineUI.leave()')
            except Exception:
                pass
            pg.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--only', default='stock,options,rando')
    ap.add_argument('--secs', type=int, default=12)
    ap.add_argument('--verbose', action='store_true')
    a = ap.parse_args()
    parts = a.only.split(',')
    os.makedirs(os.path.join(online.ROOT, 'work'), exist_ok=True)
    srv = serve()
    hk = hook()
    proc, log = start_wrangler() if ('stock' in parts or 'rando' in parts or 'options' in parts) else (None, None)
    try:
        with sync_playwright() as p:
            browser = launch(p)
            if 'stock' in parts:
                print('-- stock WADs', flush=True)
                stock(browser, a.verbose)
            if 'options' in parts:
                print('-- options in a lobby', flush=True)
                options(browser, a.verbose)
            if 'rando' in parts:
                print('-- co-op Randomizer', flush=True)
                rando(browser, a.verbose, a.secs)
            browser.close()
    finally:
        stop(proc)
        if log:
            log.close()
        srv.shutdown()
        hk.shutdown()
    print('all passed' if not online.failures else f'{online.failures} failed')
    sys.exit(1 if online.failures else 0)


if __name__ == '__main__':
    main()
