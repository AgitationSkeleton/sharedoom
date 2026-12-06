"""Save Game / Load Game test (headless; keys are simulated inside the page,
never on real hardware).

    "C:/Program Files/Python313/python.exe" tools/verify/saves.py

Doom Shareware: save from the pause menu (slot 1, Crispy's default name),
walk, load it back live (the position returns), a page 2 slot saves and
loads, overwriting asks first, a slot can be deleted. Freedoom: Phase 2 keeps
its own list (no Doom saves in it, and the other way round). A WAD swap (the
Doom 1 look) saves to its own file, never slot 7. A skirmish and splitscreen
offer no Save Game. After a page reload the saves are still there and Load
Game from the main menu starts the saved game where it was.
"""
import functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

FAKEPADS = os.path.join(os.path.dirname(__file__), 'fakepads.js')

HELPERS = r"""
window.__t = {
  w: (ms) => new Promise(r => setTimeout(r, ms)),
  kd: (c) => window.dispatchEvent(new KeyboardEvent('keydown', { code: c, bubbles: true })),
  ku: (c) => window.dispatchEvent(new KeyboardEvent('keyup', { code: c, bubbles: true })),
  async tap(c) { __t.kd(c); await __t.w(40); __t.ku(c); await __t.w(80); },
  async hold(c, ms) { __t.kd(c); await __t.w(ms); __t.ku(c); await __t.w(200); },
  pos: () => { const s = __shell.engine.status(); return [s[25], s[26]]; },
  m: () => __shell.menu,
  title: () => __shell.menu.screen?.title,
  labels: () => __shell.menu.items.map(it => it.label || (it.saveSlot != null ? 'slot' + it.saveSlot : it.type)),
  // pick a menu row by label (or a save slot by number) and press Enter on it
  async pick(what) {
    const m = __shell.menu;
    const i = m.items.findIndex(it => (typeof what === 'number' ? it.saveSlot === what : it.label === what));
    if (i < 0) throw new Error('no menu row ' + what + ' in ' + __t.title() + ': ' + __t.labels().join(',') + ' ' + m.items.map(it => it.text || '').join(' '));
    m.select ? m.select(i) : (m.sel = i);
    m.sel = i;
    await __t.tap('Enter');
    await __t.w(400);
  },
  async until(f, ms = 8000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (f()) return true; await __t.w(50); } return false; },
  async list(game) { const s = await import('/src/storage/saves.js'); return (await s.saves.list(game)).map(m => m && { slot: m.slot, d: m.description, map: m.map, time: m.time, size: m.size }); },
  async game(iwadId, ep = 0, skill = 2) {
    const c = await import('/src/shell/catalog.js');
    const w = c.IWADS.find(x => x.id === iwadId);
    __shell.menu.reset(__shell.menu.stack[0]);
    await __shell.startGame(w, w.episodes[ep], skill);
    await __t.w(2500);
  },
  // turn the slot screen's pages (Left/Right or PgUp/PgDn) until a slot shows
  async toSlot(slot, keys) {
    for (let n = 0; n < 8; n++) {
      const shown = __shell.menu.items.filter(it => it.saveSlot != null).map(it => it.saveSlot);
      if (shown.includes(slot)) return;
      await __t.tap(slot < shown[0] ? keys[0] : keys[1]);
    }
  },
  // Save to a slot from the pause menu (name: keep the default unless given)
  async save(slot, name = null) {
    __shell.pause(); await __t.w(200);
    await __t.pick('Save Game');
    await __t.toSlot(slot, ['ArrowLeft', 'ArrowRight']);
    await __t.pick(slot);
    if (__t.title() === 'Overwrite?') await __t.pick('Overwrite');
    const box = __shell.menu.items.find(it => it.type === 'text');
    const dflt = box.get();
    // type the name into the line (as the keyboard would), then leave it
    const input = __shell.menu.root.querySelector('.item[data-i="0"] input');
    if (name) { input.value = name; input.dispatchEvent(new Event('input')); }
    input.blur();
    await __t.pick('Save');
    await __t.until(() => __shell.state === 'game');
    await __t.w(300);
    return dflt;
  },
  async load(slot) {
    __shell.pause(); await __t.w(200);
    await __t.pick('Load Game');
    await __t.toSlot(slot, ['PageUp', 'PageDown']);
    await __t.pick(slot);
    await __t.until(() => __shell.state === 'game');
    await __t.w(800);
  },
};
"""

PART1 = r"""
async () => {
  const t = __t, r = {};
  await new Promise((ok) => { const q = indexedDB.deleteDatabase('sharedoom-saves'); q.onsuccess = q.onerror = q.onblocked = ok; });
  // ---- Doom Shareware: save, walk, load live
  await t.game('doom1');
  __shell.pause(); await t.w(200);
  r.pauseRows = t.labels();
  __shell.resume(); await t.w(200);
  const p0 = t.pos();
  r.defaultName = await t.save(0);
  r.savedLog = __shell.engine.log.some(l => l.includes('G_DoSaveGame'));
  r.list1 = await t.list('doom1');
  await t.hold('KeyW', 700);
  const p1 = t.pos();
  r.moved = Math.abs(p1[0] - p0[0]) + Math.abs(p1[1] - p0[1]);
  const eng = __shell.engine;
  await t.load(0);
  const p2 = t.pos();
  r.live = __shell.engine === eng;
  r.restored = Math.abs(p2[0] - p0[0]) + Math.abs(p2[1] - p0[1]);
  r.p = [p0, p1, p2];
  r.state = __shell.state;
  // ---- page 2: slot 9 (page 2, second row) = Crispy's file doomsav11.dsg
  await t.hold('KeyW', 500);
  await t.w(1000);                 // (stand still: no momentum left when saving)
  const q0 = t.pos();
  await t.save(9, 'PAGE TWO');
  r.page2File = !!__shell.engine.readFile(__shell.engine.savePath(11));
  await t.hold('KeyS', 600);
  await t.load(9);
  const q1 = t.pos();
  r.page2Restored = Math.abs(q1[0] - q0[0]) + Math.abs(q1[1] - q0[1]);
  r.list2 = (await t.list('doom1')).filter(Boolean).map(m => [m.slot, m.d]);
  // ---- quick save (F6) and quick load (F9): the last slot of the last page
  await t.w(1000);
  const k0 = t.pos();
  await t.tap('F6');
  await t.until(() => !!__shell.engine.readFile(__shell.engine.savePath(77)), 4000);
  await t.w(600);
  r.quick = (await t.list('doom1'))[63];
  await t.hold('KeyW', 600);
  const k1 = t.pos();
  await t.tap('F9');
  await t.w(1500);
  const k2 = t.pos();
  r.quickMoved = Math.abs(k1[0] - k0[0]) + Math.abs(k1[1] - k0[1]);
  r.quickRestored = Math.abs(k2[0] - k0[0]) + Math.abs(k2[1] - k0[1]);
  r.quickState = __shell.state;
  // ---- overwrite asks first
  __shell.pause(); await t.w(200);
  await t.pick('Save Game');
  r.opensOnNewest = t.m().items[t.m().sel]?.saveSlot;     // (as Crispy: the last slot used)
  await t.toSlot(0, ['ArrowLeft', 'ArrowRight']);
  await t.pick(0);
  r.overwriteAsks = t.title();
  await t.pick('Cancel');
  r.afterCancel = t.title();
  __shell.resume(); await t.w(200);
  // ---- delete a slot (Del on the slot, then confirm)
  await t.save(3, 'DELETE ME');
  __shell.pause(); await t.w(200);
  await t.pick('Load Game');
  t.m().sel = t.m().items.findIndex(it => it.saveSlot === 3);
  await t.tap('Delete'); await t.w(300);
  r.deleteAsks = t.title();
  await t.pick('Delete');
  await t.w(400);
  r.afterDelete = (await t.list('doom1'))[3];
  r.deletedRowEmpty = t.m().items.find(it => it.saveSlot === 3)?.disabled === true;
  __shell.resume(); await t.w(200);
  // ---- Freedoom: Phase 2 has its own list
  await t.game('freedoom2');
  __shell.pause(); await t.w(200);
  await t.pick('Load Game');
  r.fd2SlotsBefore = t.m().items.filter(it => it.saveSlot != null && !it.disabled).length;
  __shell.resume(); await t.w(200);
  await t.save(2, 'FD2 SAVE');
  r.fd2List = (await t.list('freedoom2')).filter(Boolean).map(m => m.slot);
  r.doom1List = (await t.list('doom1')).filter(Boolean).map(m => m.slot);
  // ---- a WAD swap (the Doom 1 look) never uses slot 7
  await t.save(7, 'SLOT SEVEN');
  const seven = (await t.list('freedoom2'))[7];
  const S = await import('/src/shell/settings.js');
  const look = S.settings.doom1Overlay;
  const before = __shell.engine;
  S.update({ doom1Overlay: !look });
  await __shell.swapAssets();
  await t.w(2500);
  const after = __shell.engine;
  r.swapNewEngine = after !== before;
  r.swapFile90 = !!after.readFile(after.savePath(90));
  r.swapNoFile7 = !after.readFile(after.savePath(7));
  const seven2 = (await t.list('freedoom2'))[7];
  r.slot7Kept = !!seven2 && seven2.time === seven.time && seven2.size === seven.size;
  r.swapInLevel = after.status()[0] === 0;
  // a save made with the look on loads with it off (and back)
  await t.load(2);
  r.lookLoad = __shell.state === 'game' && __shell.engine.status()[0] === 0;
  S.update({ doom1Overlay: look });
  // ---- a skirmish and splitscreen offer no Save Game
  await t.game('freedm', 0, 0);
  __shell.pause(); await t.w(200);
  r.skirmishRows = t.labels();
  __shell.resume();
  const L = await import('/src/shell/screens-local.js');
  __padConnect(0);
  __shell.menu.reset(__shell.menu.stack[0]);
  await __shell.startLocal(L.localStart({ ...S.settings.local, players: 2, devices: ['kbd', 'pad0'], game: 'doom1:0', map: 1, mode: 'coop', skill: 2, monsters: true, side: false }));
  await t.w(2500);
  __shell.pause(); await t.w(200);
  r.splitRows = t.labels();
  __shell.quitToTitle();
  await t.w(1500);
  r.saved0 = r.p[0];
  return r;
}
"""

PART2 = r"""
async (saved0) => {
  const t = __t, r = {};
  r.list = (await t.list('doom1')).filter(Boolean).map(m => m.slot);
  // main menu: Singleplayer > Load Game -> the game -> its slot
  __shell.menu.reset(__shell.menu.stack[0]);
  r.mainRows = t.labels();
  await t.pick('Singleplayer');
  await t.w(200);
  await t.pick('Load Game');
  await t.w(300);
  r.gameRows = t.labels();
  const doomRow = t.m().items.find(it => it.label === 'Doom Shareware');
  r.gameValue = doomRow && doomRow.value;
  await t.pick('Doom Shareware');
  r.slotTitle = t.title();
  r.slotRows = t.labels();
  await t.toSlot(0, ['ArrowLeft', 'ArrowRight']);
  await t.pick(0);
  await t.until(() => __shell.state === 'game' && __shell.engine?.running && __shell.engine.status()[0] === 0, 15000);
  await t.w(1500);
  r.iwad = __shell.current?.iwad?.id;
  const p = t.pos();
  r.pos = p;
  r.restored = Math.abs(p[0] - saved0[0]) + Math.abs(p[1] - saved0[1]);
  // the loaded game can save and load again (live)
  __shell.pause(); await t.w(200);
  r.pauseRows = t.labels();
  __shell.resume();
  // a WAD swap in a game loaded from the menu (its saves live in another folder)
  const before = __shell.engine;
  await __shell.swapAssets();
  await t.w(2500);
  r.swapAfterLoad = __shell.engine !== before && !!__shell.engine?.running && __shell.engine.status()[0] === 0;
  // the Singleplayer menu has Load Game too
  __shell.quitToTitle(); await t.w(1500);
  __shell.menu.reset(__shell.menu.stack[0]);
  await t.pick('Singleplayer');
  r.spRows = t.labels();
  return r;
}
"""


def main():
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    fails = []

    def check(name, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
        if not ok:
            fails.append(name)

    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': 1200, 'height': 800})
        page.add_init_script(path=FAKEPADS)
        page.add_init_script(HELPERS)
        errors = []
        page.on('pageerror', lambda e: errors.append(e.stack or str(e)))
        page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
        page.wait_for_function('window.__shell !== undefined', timeout=30000)
        time.sleep(2)
        r = page.evaluate(PART1)
        check('pause menu has Load Game and Save Game', 'Save Game' in r['pauseRows'] and 'Load Game' in r['pauseRows'], r['pauseRows'])
        check("Crispy's default name (map and time)", r['defaultName'].startswith('E1M1 '), r['defaultName'])
        check('saved through G_SaveGame', r['savedLog'])
        check('slot 1 stored', bool(r['list1'][0]) and r['list1'][0]['map'] == 'E1M1', r['list1'][0])
        check('player moved after saving', r['moved'] > 40, r['moved'])
        check('load is live (same engine)', r['live'])
        check('load restores the position', r['restored'] <= 1, r['p'])
        check('load closes the pause menu', r['state'] == 'game', r['state'])
        check('page 2 slot saves (doomsav11.dsg)', r['page2File'])
        check('page 2 slot loads', r['page2Restored'] <= 1, r['page2Restored'])
        check('page 2 slot listed', [9, 'PAGE TWO'] in r['list2'], r['list2'])
        check('F6 quick saves to the last slot', bool(r['quick']) and r['quick']['d'] == 'QUICKSAVE', r['quick'])
        check('F9 quick loads it (the position returns), still playing',
              r['quickMoved'] > 40 and r['quickRestored'] <= 1 and r['quickState'] == 'game', (r['quickMoved'], r['quickRestored'], r['quickState']))
        check('save screen opens on the newest save', r['opensOnNewest'] == 9, r['opensOnNewest'])
        check('overwrite asks first', r['overwriteAsks'] == 'Overwrite?' and r['afterCancel'] == 'Save Game', f"{r['overwriteAsks']} -> {r['afterCancel']}")
        check('delete asks, then empties the slot', r['deleteAsks'] == 'Delete?' and r['afterDelete'] is None and r['deletedRowEmpty'], r['deleteAsks'])
        check('freedoom2 shows no doom1 saves', r['fd2SlotsBefore'] == 0, r['fd2SlotsBefore'])
        check('saves kept per game', r['fd2List'] == [2] and 2 not in r['doom1List'], f"fd2 {r['fd2List']} doom1 {r['doom1List']}")
        check('WAD swap restarts the engine from a save', r['swapNewEngine'] and r['swapInLevel'])
        check('WAD swap uses its own file (90), not slot 7', r['swapFile90'] and r['swapNoFile7'])
        check('WAD swap leaves slot 7 alone', r['slot7Kept'])
        check('a save loads with the Doom 1 look changed', r['lookLoad'])
        check('skirmish: no Save/Load Game', 'Save Game' not in r['skirmishRows'] and 'Load Game' not in r['skirmishRows'], r['skirmishRows'])
        check('splitscreen: no Save/Load Game', 'Save Game' not in r['splitRows'] and 'Load Game' not in r['splitRows'], r['splitRows'])

        page.reload()
        page.wait_for_function('window.__shell !== undefined', timeout=30000)
        time.sleep(2)
        r2 = page.evaluate(PART2, r['saved0'])
        check('saves survive a page reload', 0 in r2['list'] and 9 in r2['list'], r2['list'])
        check('main menu has no Load Game (it is under Singleplayer)', 'Load Game' not in r2['mainRows'], r2['mainRows'])
        check('Load Game lists the games with saves', 'Doom Shareware' in r2['gameRows'] and 'Freedoom: Phase 2' in r2['gameRows'], r2['gameRows'])
        check('load from the main menu starts doom1', r2['iwad'] == 'doom1', r2['iwad'])
        check('...where it was saved', r2['restored'] <= 1, f"{r2['pos']} vs {r['saved0']}")
        check('loaded game offers Save Game', 'Save Game' in r2['pauseRows'], r2['pauseRows'])
        check('WAD swap works in a game loaded from the menu', r2['swapAfterLoad'])
        check('Singleplayer menu has Load Game', 'Load Game' in r2['spRows'], r2['spRows'][-3:])
        check('no page errors', not errors, errors[0][:300] if errors else '')
        b.close()
    srv.shutdown()
    print('saves:', 'ALL PASS' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
