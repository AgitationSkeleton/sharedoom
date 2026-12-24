"""Local games (LAN and Bluetooth, docs/LINK.md), headless: two pages whose native layer is
tools/verify/fakelink.js, the network between them tools/verify/linkrelay.mjs (--real: LAN through
the desktop app's own client/link.js, TCP and UDP on 127.0.0.1).

    "C:/Program Files/Python313/python.exe" tools/verify/lan.py [--kinds lan,bt] [--real] [--verbose]

For each kind: the host makes a room with the room server in its own page (Freedoom: Phase 2,
deathmatch); the room box says "LAN game" (no code, no link, nothing in the address). The joiner
finds it in Multiplayer > LAN > Find game (no code field) and joins by picking it; lobby chat; a
300 KB WAD goes host -> joiner over the link; the host starts and both engines run the game with
2 players, the joiner's move showing on the host. The host leaves: the joiner is told the host
left. The website (no native layer) says the app is needed.
"""
import argparse, os, subprocess, sys, threading, time
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import launch  # noqa: E402
from online import serve, wait, NET  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
PORT = int(os.environ.get('SHAREDOOM_TEST_PORT', '8791'))
RELAY = int(os.environ.get('SHAREDOOM_RELAY_PORT', '8794'))
KIND_NAME = {'lan': 'LAN', 'bt': 'Bluetooth'}
fails = []


def ok(cond, what):
    print(('PASS ' if cond else 'FAIL ') + what, flush=True)
    if not cond:
        fails.append(what)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--kinds', default='lan,bt')
    ap.add_argument('--real', action='store_true')
    ap.add_argument('--verbose', action='store_true')
    a = ap.parse_args()
    srv = serve()
    relay = subprocess.Popen(['node', os.path.join(HERE, 'linkrelay.mjs'), str(RELAY), *(['--real'] if a.real else [])],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f'http://127.0.0.1:{PORT}/index.html?test'
    try:
        time.sleep(1)
        with sync_playwright() as p:
            browser = launch(p)

            def page(name, linked=True):
                ctx = browser.new_context(viewport={'width': 800, 'height': 500})
                ctx.add_init_script(path=os.path.join(HERE, 'nolock.js'))
                if linked:
                    ctx.add_init_script(f"window.__linkRelay = {{ url: 'ws://127.0.0.1:{RELAY}', id: '{name}' }};")
                    ctx.add_init_script(path=os.path.join(HERE, 'fakelink.js'))
                pg = ctx.new_page()
                pg.errors = []
                pg.on('pageerror', lambda e: pg.errors.append(str(e)))
                if a.verbose:
                    pg.on('console', lambda m: print(f'   [{name}]', m.text[:220], flush=True))
                pg.goto(base)
                pg.wait_for_function('window.__shell && window.__shell.onlineUI && document.body.classList.contains("ready")', timeout=90000)
                pg.evaluate("import('./src/shell/settings.js').then((m) => m.update({ warnCustomWads: false, name: '%s' }))" % name)
                return pg

            def texts(pg):
                return pg.evaluate('''(() => { const m = __shell.menu, sc = m.screen || {};
                    const items = sc.panels ? sc.panels().flatMap(p => p.items) : (typeof sc.items === 'function' ? sc.items() : sc.items || []);
                    return items.map(i => i && (i.text || i.label)).filter(Boolean).map(String); })()''')

            def to_local(pg, kind):
                pg.evaluate("(k) => { __shell.menu.reset(__shell.menu.stack[0]); __shell.menu.push(__shell.onlineUI.multiplayer()); }", kind)
                labels = texts(pg)
                pg.evaluate("(l) => { const it = __shell.menu.screen.items().find(i => i.label === l); it.run(); }", KIND_NAME[kind])
                time.sleep(0.5)
                return labels

            # ---- the website ----
            W = page('Web', linked=False)
            labels = to_local(W, 'lan')
            ok('LAN' in labels and 'Bluetooth' in labels, f'Multiplayer lists LAN and Bluetooth: {labels}')
            t = texts(W)
            ok(any('need the ShareDoom app' in x for x in t) and 'Get the app' in t, f'the website: LAN says the app is needed, with a link: {t}')
            W.context.close()

            host, join = page('Alpha'), page('Bravo')
            for kind in a.kinds.split(','):
                K = KIND_NAME[kind]
                to_local(host, kind)
                ok(texts(host)[:2] == ['Host a game', 'Find game'], f'{K}: Host a game and Find game: {texts(host)}')
                host.evaluate("""(k) => { const ui = __shell.onlineUI;
                    ui.draft.game = { ...ui.draft.game, iwad: 'freedoom2', iwadSha1: null, commercial: false, episode: 'freedoom2', map: 1, mode: 'dm', skill: 2, monsters: false, wads: [],
                      rules: { ...(ui.draft.game.rules || {}), fraglimit: 0, timelimit: 0 } };
                    ui.draft.botQuota = 0;
                    return ui.host({ name: 'LAN DM', access: 'public', password: '' }, k); }""", kind)
                ok(wait(host, '__shell.online.room && __shell.online.isHost && __shell.onlineUI.inLobby()', 15000), f'{K}: the host makes a room in its own page')
                room = host.evaluate('__shell.menu.screen.panels().find(p => p.id === "room").items.map(i => i.text || i.label)')
                ok(f'{K} game' in room and 'Copy link' not in room, f'{K}: the room box says "{K} game" (no code, no link): {room}')
                ok('join=' not in host.url, f'{K}: no code in the address')

                to_local(join, kind)
                join.evaluate("__shell.menu.screen.items().find(i => i.label === 'Find game').run()")
                ctrl = join.evaluate('__shell.menu.screen.panels().find(p => p.id === "controls").items.map(i => i.label)')
                ok('Code' not in ctrl and 'Search' in ctrl, f'{K}: Find game has no code field: {ctrl}')
                found = wait(join, 'document.querySelectorAll("#menu .roomcard").length >= 1', 30000)
                ok(found, f'{K}: the joiner finds the room')
                if found:
                    join.evaluate('document.querySelector("#menu .roomcard").click()')
                ok(wait(join, '__shell.online.room && __shell.online.room.members.length === 2 && __shell.onlineUI.inLobby()', 20000), f'{K}: the joiner joins by picking it')
                ok(wait(host, '__shell.online.room.members.length === 2'), f'{K}: the host sees them')
                join.evaluate('__shell.online.chat("hello lan")')
                ok(wait(host, '__shell.onlineUI.chat.some((e) => /hello lan/.test(e.text || ""))', 5000), f'{K}: lobby chat over the link')
                sha = host.evaluate("""(async () => { const { sha1Hex } = await import('./src/online/net.js');
                    const b = new Uint8Array(300000); for (let i = 0; i < b.length; i++) b[i] = (i * 7 + (i >> 8)) & 255;
                    window.__wad = b; const sha = await sha1Hex(b);
                    __shell.online.serveWads(async (s) => (s === sha ? window.__wad : null));
                    const g = { ...__shell.online.room.game, wads: [{ sha1: sha, name: 'TEST.WAD', size: b.length, title: 'Test', author: '', source: 'upload', catalogId: null }] };
                    __shell.online.setGame(g); return sha; })()""")
                wait(join, f'__shell.online.room.customWads && __shell.online.room.game.wads[0].sha1 === "{sha}"')
                got = join.evaluate(f"""__shell.online.requestWad("{sha}").then(async (b) => {{ const {{ sha1Hex }} = await import('./src/online/net.js');
                    return [b.length, await sha1Hex(b)]; }}, (e) => String(e))""")
                ok(got == [300000, sha], f'{K}: a 300 KB WAD goes host -> joiner over the link, intact ({got if not isinstance(got, list) else got[0]})')
                host.evaluate("__shell.online.setGame({ ...__shell.online.room.game, wads: [] })")
                wait(join, '!__shell.online.room.customWads')
                join.evaluate('__shell.online.ready(true)')
                wait(host, '__shell.online.room.members.every((m) => m.ready)')
                host.evaluate('__shell.onlineUI.start()')
                two = '(() => { const s = ' + NET + '; return s && s[0] === 1 && s[3] === 2 && s[5] === 0 && s[4] > 10; })()'
                ok(wait(host, two, 60000) and wait(join, two, 60000), f'{K}: both engines run the netgame with 2 players')
                js_ = join.evaluate(NET)
                me = js_[2] if js_ else 1
                before = host.evaluate(NET)
                join.evaluate('__shell.engine.key(true, 0xad)')
                time.sleep(1.5)
                join.evaluate('__shell.engine.key(false, 0xad)')
                time.sleep(0.8)
                after = host.evaluate(NET)
                moved = before and after and (before[8 + 6 * me + 1], before[8 + 6 * me + 2]) != (after[8 + 6 * me + 1], after[8 + 6 * me + 2])
                ok(bool(moved), f'{K}: the joiner moves, and the host sees it')
                host.evaluate('__shell.onlineUI.leave()')
                left = wait(join, '!__shell.online.room', 15000)
                time.sleep(0.5)
                t = texts(join)
                shown = join.evaluate('JSON.stringify({ title: __shell.menu.screen && __shell.menu.screen.title, state: __shell.state, items: (__shell.menu.items || []).map(i => i && (i.text || i.label || i.lines)) })')
                ok(left and ('host left' in shown.lower()), f'{K}: the host leaves: the joiner is told the host left: {shown[:200]}')
                ok(not host.evaluate("import('./src/online/link.js').then(m => m.hosting())"), f'{K}: the host is no longer hosting')
            errs = host.errors + join.errors
            ok(not errs, f'no page errors {errs[:2]}')
            browser.close()
    finally:
        relay.terminate()
        srv.shutdown()
    print('ALL PASS' if not fails else f'{len(fails)} FAILED: ' + '; '.join(fails))
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
