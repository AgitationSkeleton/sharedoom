"""Screenshots of the shell's menus for a look by eye (headless; never a visible window).

    "C:/Program Files/Python313/python.exe" tools/verify/uishots.py OUTDIR [lobby popup split find pads wads board ...]

At desktop 1806x1295 and 1280x720, phone portrait 390x844 and phone landscape 844x390. The
lobby screens use the fake room (fakeroom.js). Static server on SHAREDOOM_TEST_PORT (8790).
"""
import functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch  # noqa: E402

HERE = os.path.dirname(__file__)
SIZES = {
    'd1806': dict(viewport={'width': 1806, 'height': 1295}),
    'd1280': dict(viewport={'width': 1280, 'height': 720}),
    'pport': dict(viewport={'width': 390, 'height': 844}, device_scale_factor=3, is_mobile=True, has_touch=True),
    'pland': dict(viewport={'width': 844, 'height': 390}, device_scale_factor=3, is_mobile=True, has_touch=True),
}
W = 'const w = (ms) => new Promise((r) => setTimeout(r, ms));'
SCENES = {
    # a guest in a Doom Shareware room named with an apostrophe, a chat line with apostrophes
    'lobby': W + """const ui = __shell.onlineUI; __shell.menu.push(ui.multiplayer());
        await ui.join('K7RQ2M', ''); await w(300);
        __fake.patch((r) => { r.game = { ...r.game, iwad: 'doom1', episode: 'doom1.e1', map: 1, mapName: 'E1M1 Hangar' }; r.name = "Vio's Lobby"; });
        __fake.say('h0', "it's Vio's room, hi!"); await w(1500);""",
    # the host's lobby with the Episode drop-down open
    'popup': W + """const ui = __shell.onlineUI; __shell.menu.push(ui.multiplayer());
        await ui.host({ name: "Vio's Lobby", access: 'public', password: '' }); await w(800);
        const m = __shell.menu;
        const set = m.items.find((x) => x.label === 'Game'); set.set('doom1'); await w(600);
        const i = m.items.findIndex((x) => x.label === 'Skill');
        document.querySelector(`.item[data-i="${i}"]`).click(); await w(400);""",
    'split': W + """__shell.menu.push(__shell.onlineUI.multiplayer());
        __shell.menu.items.find((i) => i.label === 'Splitscreen').run(); await w(300);
        const m = __shell.menu; const b = m.items.findIndex((i) => i.label === 'Bots');
        if (b >= 0) { m.select(b, false); await w(100); } await w(300);""",
    'find': W + """const ui = __shell.onlineUI; __shell.menu.push(ui.multiplayer());
        __shell.menu.items.find((i) => i.label === 'Find game').run(); await w(2000);""",
    'pads': W + """const S = __shell.menu; S.push({ title: 'x', items: [] }); S.pop();
        const c = __shell.menu.stack[0].items.find((i) => i.label === 'Options'); c.run(); await w(200);
        __shell.menu.items.find((i) => i.label === 'Controls').run(); await w(200);
        __shell.menu.items.find((i) => i.label === 'Gamepad').run(); await w(200);
        const b = __shell.menu.items.find((i) => /bind/i.test(i.label || '')); if (b) b.run(); await w(500);""",
    'wads': W + """const c = __shell.menu.stack[0].items.find((i) => i.label === 'Singleplayer'); c.run(); await w(300);
        const x = __shell.menu.items.find((i) => /wad/i.test(i.label || '')); if (x) x.run(); await w(1500);""",
    # the idgames tab (its controls row), and a subscribed card, and a detail page with long lines
    'wadsidg': W + """const c = __shell.menu.stack[0].items.find((i) => i.label === 'Singleplayer'); c.run(); await w(300);
        const x = __shell.menu.items.find((i) => /wad/i.test(i.label || '')); if (x) x.run(); await w(800);
        const tab = __shell.menu.items.find((i) => i.tab === 'idgames'); tab.run(); await w(2500);""",
    'wadssub': W + """const L = (await import('/src/wads/library.js')).library; const find = L.find.bind(L);
        L.find = (q) => (q.catalogId === 'dwango5' ? { sha1: 'aa', kind: 'pwad', subscribed: true, title: 'Dwango 5' } : find(q));
        const c = __shell.menu.stack[0].items.find((i) => i.label === 'Singleplayer'); c.run(); await w(300);
        const x = __shell.menu.items.find((i) => /wad/i.test(i.label || '')); if (x) x.run(); await w(1500);""",
    'wadsdetail': W + """const c = __shell.menu.stack[0].items.find((i) => i.label === 'Singleplayer'); c.run(); await w(300);
        const x = __shell.menu.items.find((i) => /wad/i.test(i.label || '')); if (x) x.run(); await w(1200);
        const card = __shell.menu.items.find((i) => i.card === 'c:greenwar') || __shell.menu.items.find((i) => i.card); card.run(); await w(800);
        const l = document.querySelector('#menu .items'); if (l) l.scrollTop = l.scrollHeight; await w(300);""",
}


def main():
    out = sys.argv[1]
    which = sys.argv[2:] or list(SCENES)
    os.makedirs(out, exist_ok=True)
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        b = launch(p)
        for size, kw in SIZES.items():
            for scene in which:
                ctx = b.new_context(**kw)
                page = ctx.new_page()
                page.add_init_script(path=os.path.join(HERE, 'nolock.js'))
                page.add_init_script(path=os.path.join(HERE, 'fakeroom.js'))
                errors = []
                page.on('pageerror', lambda e: errors.append(str(e)))
                page.goto(f'http://127.0.0.1:{PORT}/index.html?test&fakeroom')
                page.wait_for_function('window.__shell !== undefined', timeout=30000)
                time.sleep(1)
                page.evaluate('async () => {' + SCENES[scene] + '}')
                page.screenshot(path=os.path.join(out, f'{scene}-{size}.png'))
                print(scene, size, 'errors:', errors[:2])
                ctx.close()
        b.close()
    srv.shutdown()


if __name__ == '__main__':
    main()
