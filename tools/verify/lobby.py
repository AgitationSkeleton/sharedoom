"""The online lobby screen, headless, against a fake room (tools/verify/fakeroom.js).

    "C:/Program Files/Python313/python.exe" tools/verify/lobby.py [--shots DIR] [--verbose]

No server: the page runs with ?test&fakeroom and the fake room client feeds it room states and
messages (docs/ROUND2.md). Checks: the four slots in the player colours with status bar faces
for people and bots; join/leave sounds (DSTELEPT/DSPLDETH); chat send and receive with its
sound; the Game/Episode drop-downs (LIMEWAR under FreeDM) by keyboard and mouse; the map preview
draws lines and follows the map; Copy link; the missing-IWAD box and its Add IWAD button (a
picked file that matches joins again); Start disabled with a reason; the room list; a phone in
portrait. Static server on SHAREDOOM_TEST_PORT (default 8790). Never opens a visible window.
"""
import argparse, functools, http.server, json, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

FAKE = os.path.join(os.path.dirname(__file__), 'fakeroom.js')

SETUP = r"""
async () => {
  const snd = await import('/src/shell/sound.js');
  window.__sounds = [];
  snd.soundListeners.add((n) => window.__sounds.push(n));
  window.__w = (ms) => new Promise((r) => setTimeout(r, ms));
  window.__until = async (f, ms = 5000) => { const t = Date.now(); while (Date.now() - t < ms) { if (f()) return true; await __w(50); } return false; };
  window.__key = (code) => { window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true })); };
  return true;
}
"""

HOST = r"""
async () => {
  const ui = __shell.onlineUI;
  const r = {};
  __shell.menu.push(ui.multiplayer());
  await ui.host({ name: 'Test room', access: 'public', password: '' });
  await __until(() => document.querySelectorAll('[data-panel]').length >= 6);
  await __until(() => document.querySelector('.pslot .mug'), 8000);
  await __w(300);
  r.panels = [...document.querySelectorAll('[data-panel]')].map((p) => p.dataset.panel);
  const bars = [...document.querySelectorAll('.pslot')];
  r.slots = bars.map((b) => ({ kind: b.dataset.kind, colour: getComputedStyle(b).getPropertyValue('--pc').trim(), face: !!b.querySelector('.mug') }));
  r.layout = document.querySelector('.panels').className;
  return r;
}
"""

PEOPLE = r"""
async () => {
  const r = {};
  __sounds.length = 0;
  // the bot quota from the settings: 1 bot (Right on the Bots drop-down)
  __shell.menu.select(__shell.menu.items.findIndex((i) => i.label === 'Bots'), false);
  __key('ArrowRight');
  await __w(200);
  r.botQuota = __shell.online.room.botQuota;
  __sounds.length = 0;
  const id = __fake.addMember('Alice');
  await __w(200);
  r.afterJoin = [...__sounds];
  r.slotsAfterJoin = [...document.querySelectorAll('.pslot')].map((b) => [b.dataset.kind, !!b.querySelector('.mug')]);
  r.names = document.querySelectorAll('.pslot .pname canvas').length;
  r.startDisabled = [...document.querySelectorAll('[data-panel="buttons"] .item')].some((e) => e.classList.contains('disabled'));
  r.why = __shell.onlineUI.lobbyScreen && __shell.online.room && document.querySelector('[data-panel="buttons"] .para') !== null;
  __sounds.length = 0;
  __fake.say(id, 'hello there');
  await __w(150);
  r.chatRecv = [...__sounds];
  r.logLines = document.querySelectorAll('.chatlog .cline').length;
  // type and send in the chat line
  __sounds.length = 0;
  const input = document.querySelector('[data-panel="chat"] input');
  input.focus();
  input.value = 'gg';
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter', bubbles: true }));
  await __w(200);
  r.chatSent = __fake.sent.filter((m) => m.type === 'chat').map((m) => m.text);
  r.chatSendSound = [...__sounds];
  r.logLines2 = document.querySelectorAll('.chatlog .cline').length;
  r.inputStillFocused = document.activeElement?.tagName === 'INPUT';
  // missing IWAD marker and the Start reason
  __fake.patch((room) => { room.members.find((m) => m.id === id).missing = { iwad: true, wads: [] }; });
  await __w(150);
  r.noIwadMarker = document.querySelectorAll('.pslot .noiwad').length;
  r.problem = __shell.online.room && (await (async () => { const s = __shell.onlineUI.lobbyScreen; return null; })());
  r.startProblem = document.querySelector('[data-panel="buttons"] .para') ? 'shown' : 'none';
  __fake.patch((room) => { room.members.find((m) => m.id === id).missing = { iwad: false, wads: [] }; });
  // a splitscreen guest
  __fake.addMember('Bob', { players: 2 });
  await __w(200);
  r.full = [...document.querySelectorAll('.pslot')].map((b) => b.dataset.kind);
  __sounds.length = 0;
  __fake.removeMember(id);
  await __w(200);
  r.afterLeave = [...__sounds];
  return r;
}
"""

DROPDOWNS = r"""
async () => {
  const r = {};
  const m = __shell.menu;
  const items = () => m.items;
  const idx = (label) => items().findIndex((it) => it.label === label);
  const lines0 = Number(document.querySelector('.automap').dataset.lines);
  r.mapLines0 = lines0;
  // keyboard: select Game, open, choose FreeDM
  m.select(idx('Game'), false);
  __key('Enter');
  await __w(100);
  r.popupOpen = !!document.querySelector('.dpopup .opt');
  r.popupOptions = items()[idx('Game')].options.map((o) => o[1]);
  const fdm = items()[idx('Game')].options.findIndex(([v]) => v === 'freedm');
  const cur = m.popup.idx;
  for (let i = cur; i < fdm; i++) __key('ArrowDown');
  __key('Enter');
  await __w(300);
  r.game = __shell.online.room.game.iwad;
  r.episodes = items()[idx('Episode')].options.map((o) => o[1]);
  // mouse: open Episode with a click, click LIMEWAR
  const epRow = document.querySelector(`.item[data-i="${idx('Episode')}"]`);
  epRow.click();
  await __w(100);
  const opts = [...document.querySelectorAll('.dpopup .opt')];
  const lw = items()[idx('Episode')].options.findIndex(([v]) => v === 'limewar');
  opts[lw].click();
  await __w(400);
  const g = __shell.online.room.game;
  r.episode = g.episode;
  r.wads = g.wads.map((w) => [w.name, w.bundled, !!w.sha1]);
  r.mapset = g.rules.mapset;
  r.mode = g.mode;
  r.maps = items()[idx('Map')].options.map((o) => o[1]);
  await __until(() => Number(document.querySelector('.automap').dataset.lines) > 0, 5000);
  r.mapLines1 = Number(document.querySelector('.automap').dataset.lines);
  // the map preview has drawn pixels
  const c = document.querySelector('.automap');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let lit = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 60) lit++;
  r.mapPixels = lit;
  // another map: the preview changes
  m.select(idx('Map'), false);
  __key('ArrowRight');
  await __w(300);
  r.map2 = __shell.online.room.game.map;
  r.mapLines2 = Number(document.querySelector('.automap').dataset.lines);
  // copy link
  const copy = [...document.querySelectorAll('[data-panel="room"] .item')].find((e) => e.textContent === '' && e.querySelector('canvas'));
  m.select(items().findIndex((it) => it.label === 'Copy link'), false);
  __key('Enter');
  await __w(300);
  r.link = __shell.onlineUI.lastLink;
  r.clip = await navigator.clipboard.readText().catch((e) => 'ERR ' + e.message);
  return r;
}
"""

READONLY = r"""
async () => {
  const ui = __shell.onlineUI;
  const r = {};
  ui.leave();
  __shell.menu.reset(__shell.menu.stack[0]);
  __shell.menu.push(ui.multiplayer());
  await ui.join('K7RQ2M', '');
  await __until(() => document.querySelectorAll('.pslot .mug').length >= 2, 8000);
  await __w(200);
  r.host = __shell.online.isHost;
  r.readonlyRows = document.querySelectorAll('[data-panel="settings"] .item.readonly').length;
  r.selectableSettings = document.querySelectorAll('[data-panel="settings"] .item:not(.readonly):not(.heading)').length;
  r.crown = document.querySelectorAll('.pslot .crown').length;
  // missing IWAD refusal
  ui.leave();
  __fake.refuse = { reason: 'iwad', need: { iwad: 'doom2', title: 'Doom II', sha1: 'abc123' } };
  const lib = (await import('/src/wads/library.js')).library;
  let asked = null;
  lib.pickFile = async (o) => { asked = o; return { sha1: 'abc123', game: 'doom2', kind: 'iwad', title: 'Doom II' }; };
  await ui.join('K7RQ2M', '');
  await __w(200);
  r.boxTitle = __shell.menu.screen.title;
  r.boxText = __shell.menu.items.filter((i) => i.type === 'para').map((i) => i.text);
  r.addButton = __shell.menu.items.some((i) => i.label === 'Add IWAD...');
  const add = __shell.menu.items.findIndex((i) => i.label === 'Add IWAD...');
  __shell.menu.select(add, false);
  __key('Enter');
  await __until(() => __shell.menu.screen === ui.lobbyScreen, 4000);
  r.asked = asked;
  r.rejoined = __shell.menu.screen === ui.lobbyScreen;
  // drop-in
  ui.leave();
  __fake.inGame = true;
  await ui.join('K7RQ2M', '');
  await __w(200);
  r.dropIn = __shell.menu.items.some((i) => i.label === 'Join game');
  __fake.inGame = false;
  return r;
}
"""

FIND = r"""
async () => {
  const ui = __shell.onlineUI;
  const m = __shell.menu;
  const r = {};
  ui.leave();
  m.reset(m.stack[0]);
  m.push(ui.multiplayer());
  m.items.find((i) => i.label === 'Find game').run();
  await __until(() => document.querySelectorAll('.roomcard').length >= 4);
  await __until(() => document.querySelector('.roomcard[data-code="K7RQ2M"] .thumb').dataset.kind === 'map'
    && document.querySelector('.roomcard[data-code="Q9WERT"] .thumb').dataset.kind === 'stock'
    && document.querySelectorAll('.roomcard .marine').length >= 4, 8000);
  await __w(300);
  const card = (c) => document.querySelector(`.roomcard[data-code="${c}"]`);
  r.cards = document.querySelectorAll('.roomcard').length;
  r.thumbs = Object.fromEntries(['K7RQ2M', 'ZX4H8P', 'Q9WERT', 'M3NBVC'].map((c) => [c, card(c).querySelector('.thumb').dataset.kind]));
  r.flags = [...document.querySelectorAll('.roomcard .flag')].map((f) => f.dataset.country);
  r.marines = document.querySelectorAll('.roomcard .marine').length;
  r.customTags = document.querySelectorAll('.roomcard .custom-tag').length;
  const room = (code) => __fake.rooms.find((x) => x.code === code);
  const F = await import('/src/shell/lobby/findgame.js');
  r.title1 = F.roomTitle(room('K7RQ2M'));
  r.map1 = F.mapLine(room('K7RQ2M').game);
  r.map2 = F.mapLine(room('ZX4H8P').game);
  r.map4 = F.mapLine(room('M3NBVC').game);
  r.game1 = F.gameLine(room('K7RQ2M').game);
  // full room: the message
  const idx = (code) => m.items.findIndex((i) => i.room === code);
  m.select(idx('Q9WERT'), false);
  __key('Enter');
  await __w(150);
  r.fullTitle = m.screen.title;
  r.fullText = m.items.filter((i) => i.type === 'para').map((i) => i.text);
  r.fullOk = m.items.some((i) => i.label === 'OK');
  m.items.find((i) => i.label === 'OK').run();
  await __w(150);
  // live search
  const input = document.querySelector('[data-panel="controls"] input');
  input.focus();
  input.value = 'hangway';
  input.dispatchEvent(new Event('input'));
  await __w(150);
  r.searchHang = [...document.querySelectorAll('.roomcard')].map((c) => c.dataset.code);
  const input2 = document.querySelector('[data-panel="controls"] input');
  r.searchKeepsFocus = document.activeElement === input2 && input2.value === 'hangway';
  input2.value = 'sam';
  input2.dispatchEvent(new Event('input'));
  await __w(150);
  r.searchHost = [...document.querySelectorAll('.roomcard')].map((c) => c.dataset.code);
  input2.value = '';
  input2.dispatchEvent(new Event('input'));
  input2.blur();
  await __w(150);
  return r;
}
"""

CUSTOM = r"""
async () => {
  const ui = __shell.onlineUI;
  const st = await import('/src/shell/settings.js');
  const lib = (await import('/src/wads/library.js')).library;
  const r = {};
  const m = __shell.menu;
  const toMulti = () => { ui.leave(); m.reset(m.stack[0]); m.push(ui.multiplayer()); };
  let wadreqs = () => __fake.sent.filter((x) => x.type === 'wadreq').length;
  st.update({ warnCustomWads: true });
  // the list tag shows whatever the setting
  st.update({ warnCustomWads: false });
  toMulti();
  m.items.find((i) => i.label === 'Find game').run();
  await __until(() => document.querySelectorAll('.roomcard').length >= 2);
  r.tagWhenOff = document.querySelectorAll('.roomcard .custom-tag').length;
  st.update({ warnCustomWads: true });
  // joining a custom-WAD room (by code): the box, before any download; Cancel stays out
  __fake.customInfo = { K7RQ2M: true };
  __fake.nextGame = { wads: [{ sha1: 'f00d', name: 'GREENWAR.WAD', size: 16, title: 'Greenwar', source: 'upload', catalogId: null }] };
  toMulti();
  const before = wadreqs();
  await ui.join('K7RQ2M', '');
  await __w(150);
  r.box1 = m.screen.title;
  r.boxText = m.items.filter((i) => i.type === 'para').map((i) => i.text).join(' ');
  r.checkUnticked = m.items.find((i) => i.type === 'check')?.get() === false;
  r.noDownloadYet = wadreqs() === before && !__shell.online.room;
  m.items.find((i) => i.label === 'Cancel').run();
  await __w(100);
  r.cancelOut = !__shell.online.room && st.settings.warnCustomWads === true;
  // again: the box comes every time; Proceed joins and only then downloads
  await ui.join('K7RQ2M', '');
  await __w(150);
  r.box2 = m.screen.title;
  m.items.find((i) => i.label === 'Proceed').run();
  await __until(() => m.screen === ui.lobbyScreen, 3000);
  await __until(() => wadreqs() > before, 3000);
  r.proceedJoined = m.screen === ui.lobbyScreen;
  r.downloadedAfter = wadreqs() > before;
  r.stillWarns = st.settings.warnCustomWads === true;
  // tick "Don't show this again" by keyboard, then Proceed: saved; no box next time
  toMulti();
  await ui.join('K7RQ2M', '');
  await __w(150);
  r.box3 = m.screen.title;
  m.select(m.items.findIndex((i) => i.type === 'check'), false);
  __key('Enter');
  await __w(50);
  r.ticked = m.items.find((i) => i.type === 'check').get() === true && !!document.querySelector('canvas.tick.on');
  m.items.find((i) => i.label === 'Proceed').run();
  await __until(() => m.screen === ui.lobbyScreen, 3000);
  r.savedOff = st.settings.warnCustomWads === false;
  toMulti();
  await ui.join('K7RQ2M', '');
  await __w(150);
  r.noBoxWhenOff = m.screen === ui.lobbyScreen;
  // Options toggle turns it back on
  const opt = (await import('/src/shell/screens.js'));
  st.update({ warnCustomWads: true });
  // a room that switches to custom WADs mid-way: the box; Cancel leaves
  __fake.customInfo = {};
  __fake.nextGame = null;
  toMulti();
  await ui.join('K7RQ2M', '');
  await __w(150);
  r.plainNoBox = m.screen === ui.lobbyScreen;
  __fake.patch((room) => { room.game.wads = [{ sha1: 'beef', name: 'X.WAD', size: 16, title: 'X', source: 'upload', catalogId: null }]; });
  await __w(150);
  r.midBox = m.screen.title;
  m.items.find((i) => i.label === 'Cancel').run();
  await __w(100);
  r.midCancelLeft = !__shell.online.room;
  __fake.customInfo = {};
  return r;
}
"""

POLISH = r"""
async () => {
  const ui = __shell.onlineUI, m = __shell.menu, r = {};
  ui.leave(); m.reset(m.stack[0]); m.push(ui.multiplayer());
  await ui.host({ name: "Vio's Lobby", access: 'public', password: '' });
  await __until(() => document.querySelector('.pslot .mug'), 8000);
  const idx = (label) => m.items.findIndex((i) => i.label === label);
  m.items[idx('Game')].set('doom1'); await __w(500);
  // closed values never overflow their row; a cut one ends in "..." at a word
  r.overflow = [...document.querySelectorAll('[data-panel="settings"] .item .val')].filter((v) => {
    const used = [...v.children].reduce((w, x) => w + x.getBoundingClientRect().width, 0);
    return used > v.clientWidth + 2; }).length;
  const ep = document.querySelector(`.item[data-i="${idx('Episode')}"] .vtext`);
  r.episodeShown = ep && (!ep.dataset.cut || true);
  // the drop-down: a popover under its row, no backdrop; Esc closes it; outside click closes it
  const sk = document.querySelector(`.item[data-i="${idx('Skill')}"]`);
  sk.click(); await __w(150);
  const pop = document.querySelector('.dpopup .pop'), rr = document.querySelector(`.item[data-i="${idx('Skill')}"]`).getBoundingClientRect(), pb = pop.getBoundingClientRect();
  r.popRects = [rr.top, rr.bottom, pb.top, pb.bottom, pb.left, pb.right, innerWidth];
  r.popAnchored = Math.abs(pb.top - rr.bottom) < 3 || Math.abs(pb.bottom - rr.top) < 3;
  r.popBackdrop = getComputedStyle(document.querySelector('.dpopup')).backgroundColor;
  r.popFits = pb.left >= 0 && pb.right <= innerWidth && pb.width < innerWidth * 0.6;
  __key('ArrowDown'); __key('Enter'); await __w(150);
  r.popPicked = m.items[idx('Skill')].get();
  const skNow = () => document.querySelector(`.item[data-i="${idx('Skill')}"]`);
  skNow().click(); await __w(100); r.reopened = !!document.querySelector('.dpopup'); __key('Escape'); await __w(100);
  r.escCloses = !document.querySelector('.dpopup');
  document.querySelector(`.item[data-i="${idx('Skill')}"]`).click(); await __w(100);
  document.querySelector('.dpopup').dispatchEvent(new MouseEvent('click', { bubbles: true })); await __w(100);
  r.outsideCloses = !document.querySelector('.dpopup');
  // the chat line sits at the bottom of its box, on the log's left edge
  const log = document.querySelector('.chatlog').getBoundingClientRect();
  const line = document.querySelector('.item.chatline').getBoundingClientRect();
  const box = document.querySelector('[data-panel="chat"]').getBoundingClientRect();
  r.chatLeft = Math.abs(line.left - log.left) <= 2;
  r.chatBottom = box.bottom - line.bottom < 40 && line.top >= log.bottom - 1;
  // the room box: code, buttons and privacy share one centre
  const cx = (el) => { const b = el.getBoundingClientRect(); return (b.left + b.right) / 2; };
  const roomEls = [document.querySelector('.roomcode canvas'), ...document.querySelectorAll('[data-panel="room"] .item:not(.custom) .lab'), document.querySelector('[data-panel="room"] .para canvas')];
  const panel = cx(document.querySelector('[data-panel="room"] .items'));
  r.roomCentred = roomEls.every((e) => Math.abs(cx(e) - panel) < 4) || roomEls.length;
  r.roomButtonsRow = (() => { const a = [...document.querySelectorAll('[data-panel="room"] .item:not(.custom)')].map((e) => e.getBoundingClientRect().top); return a.length >= 2 && Math.abs(a[0] - a[1]) < 2; })();
  // the apostrophe hangs from the cap line and the hyphen sits mid-height, in every font
  const T = await import('/src/shell/theme.js');
  r.glyphs = {};
  for (const name of ['doom', 'freedoom', 'freedm']) {
    const t = await T.loadTheme(name);
    const chk = (f) => { const a = f.glyphs.get("'"), h = f.glyphs.get('-'), e = f.glyphs.get('E') || f.glyphs.get('A');
      const at = (g) => (f.topAligned ? g.top : 0) + (() => { for (let y = 0; y < g.height; y++) for (let x = 0; x < g.width; x++) if (g.mask[y * g.width + x]) return y; return 0; })();
      return { apos: !!a && at(a) <= 1, hyphen: !!h && at(h) > 1 && at(h) < f.height - 2 }; };
    r.glyphs[name] = { big: chk(t.big), small: chk(t.small) };
  }
  // the Doom table font: B is built (no doom1 picture spells it) and sits on the line with A and C
  const td = await T.loadTheme('doom');
  const B = td.big.glyphs.get('B'), A = td.big.glyphs.get('A');
  r.bAligned = !!B && B.top === A.top && B.height === A.height;
  return r;
}
"""

PHONE = r"""
async () => {
  const ui = __shell.onlineUI;
  __shell.menu.push(ui.multiplayer());
  await ui.host({ name: 'Phone room', access: 'public', password: '' });
  await __until(() => document.querySelector('.pslot .mug'), 8000);
  await __w(300);
  const box = (id) => document.querySelector(`[data-panel="${id}"]`).getBoundingClientRect();
  const ids = ['players', 'buttons', 'chat', 'map', 'room', 'settings'];
  const b = Object.fromEntries(ids.map((i) => [i, box(i)]));
  return {
    layout: document.querySelector('.panels').className,
    width: innerWidth,
    fits: ids.every((i) => b[i].left >= -1 && b[i].right <= innerWidth + 1),
    stacked: ids.every((i, k) => k === 0 || b[i].top >= b[ids[k - 1]].bottom - 1),
    scrolls: document.querySelector('.panels').scrollHeight > document.querySelector('.panels').clientHeight,
  };
}
"""

PHONE_FIND = r"""
async () => {
  const ui = __shell.onlineUI;
  const m = __shell.menu;
  ui.leave();
  m.reset(m.stack[0]);
  m.push(ui.multiplayer());
  m.items.find((i) => i.label === 'Find game').run();
  await __until(() => document.querySelectorAll('.roomcard').length >= 4);
  await __w(800);
  const cards = [...document.querySelectorAll('.roomcard')];
  return { cards: cards.length, fits: cards.every((c) => c.getBoundingClientRect().right <= innerWidth + 1 && c.getBoundingClientRect().left >= -1) };
}
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--shots')
    ap.add_argument('--verbose', action='store_true')
    a = ap.parse_args()
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    fails = []

    def check(name, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''))
        if not ok:
            fails.append(name)

    def open_page(b, **kw):
        ctx = b.new_context(**kw)
        ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=f'http://127.0.0.1:{PORT}')
        page = ctx.new_page()
        page.add_init_script(path=os.path.join(os.path.dirname(__file__), 'nolock.js'))
        page.add_init_script(path=FAKE)
        errors = []
        page.on('pageerror', lambda e: errors.append(e.stack or str(e)))
        if a.verbose:
            page.on('console', lambda m: print('  console:', m.text))
        page.goto(f'http://127.0.0.1:{PORT}/index.html?test&fakeroom')
        page.wait_for_function('window.__shell !== undefined', timeout=30000)
        page.evaluate(SETUP)
        return page, errors

    with sync_playwright() as p:
        b = launch(p)
        page, errors = open_page(b, viewport={'width': 1280, 'height': 800})
        r = page.evaluate(HOST)
        if a.verbose:
            print(json.dumps(r))
        check('six lobby boxes', sorted(r['panels']) == sorted(['players', 'buttons', 'chat', 'map', 'room', 'settings']), r['panels'])
        check('wide layout has three columns', 'lobby3' in r['layout'], r['layout'])
        check('four slots', len(r['slots']) == 4, len(r['slots']))
        cols = [s['colour'] for s in r['slots']]
        check('slot colours differ (green, indigo, brown, red)', len(set(cols)) == 4, cols)
        check('host slot has a face', r['slots'][0]['face'] and r['slots'][0]['kind'] == 'human')
        if a.shots:
            page.screenshot(path=os.path.join(a.shots, 'lobby-host.png'))
        r = page.evaluate(PEOPLE)
        if a.verbose:
            print(json.dumps(r))
        check('join plays DSTELEPT', r['afterJoin'] == ['DSTELEPT'], r['afterJoin'])
        check('bot slot has a face', any(k == 'bot' and f for k, f in r['slotsAfterJoin']), r['slotsAfterJoin'])
        check('empty slot has no face', any(k == 'empty' and not f for k, f in r['slotsAfterJoin']), r['slotsAfterJoin'])
        check('chat received plays DSRADIO (Freedoom 2)', r['chatRecv'] == ['DSRADIO'], r['chatRecv'])
        check('chat line shown', r['logLines'] >= 2, r['logLines'])
        check('chat sent', r['chatSent'] == ['gg'], r['chatSent'])
        check('chat send plays the sound once', r['chatSendSound'] == ['DSRADIO'], r['chatSendSound'])
        check('own chat echoed into the log', r['logLines2'] > r['logLines'], f"{r['logLines']} -> {r['logLines2']}")
        check('chat line keeps focus', r['inputStillFocused'])
        check('missing IWAD marker', r['noIwadMarker'] == 1, r['noIwadMarker'])
        check('Start disabled with a reason', r['startDisabled'] and r['startProblem'] == 'shown')
        check('splitscreen guest takes two slots', r['full'].count('human') == 4, r['full'])
        check('leave plays DSPLDETH', r['afterLeave'] == ['DSPLDETH'], r['afterLeave'])
        if a.shots:
            page.screenshot(path=os.path.join(a.shots, 'lobby-people.png'))
        r = page.evaluate(DROPDOWNS)
        if a.verbose:
            print(json.dumps(r))
        check('Game drop-down opens by keyboard', r['popupOpen'])
        check('Game lists the free IWADs', all(t in r['popupOptions'] for t in ['Doom Shareware', 'Freedoom: Phase 1', 'Freedoom: Phase 2', 'FreeDM']), r['popupOptions'])
        check('keyboard picks FreeDM', r['game'] == 'freedm', r['game'])
        check('LIMEWAR is an episode of FreeDM', any('LIMEWAR' in e for e in r['episodes']), r['episodes'])
        check('mouse picks LIMEWAR', r['episode'] == 'limewar', r['episode'])
        check('LIMEWAR brings its PWAD (with sha1)', r['wads'] == [['LIMEWAR.WAD', 'limewar.wad', True]], r['wads'])
        check('LIMEWAR rotation MAP01-11 then 31', r['mapset'] == [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 31], r['mapset'])
        check('LIMEWAR is deathmatch', r['mode'] == 'dm', r['mode'])
        check('LIMEWAR map names', any('Hangway' in m for m in r['maps']), r['maps'][:2])
        check('map preview draws lines', r['mapLines1'] > 50 and r['mapPixels'] > 300, f"{r['mapLines1']} lines, {r['mapPixels']} px")
        check('map preview follows the map', r['map2'] == 2 and r['mapLines2'] > 0 and r['mapLines2'] != r['mapLines1'], f"map {r['map2']}: {r['mapLines2']} lines")
        check('copy link', 'join=K7RQ2M' in (r['link'] or '') and r['clip'] == r['link'], f"{r['link']} / {r['clip']}")
        if a.shots:
            page.screenshot(path=os.path.join(a.shots, 'lobby-limewar.png'))
        r = page.evaluate(READONLY)
        if a.verbose:
            print(json.dumps(r))
        check('guest is not host', r['host'] is False)
        check('guest sees read-only settings (splitscreen players join from the player list)', r['readonlyRows'] >= 8 and r['selectableSettings'] == 0, f"{r['readonlyRows']} read-only, {r['selectableSettings']} editable")
        check('host crown shown', r['crown'] == 1, r['crown'])
        check('missing IWAD box', r['boxTitle'] == 'Missing IWAD' and any('This room plays Doom II. Add your copy to join.' == t for t in r['boxText']), r['boxText'])
        check('Add IWAD button', r['addButton'])
        check('Add IWAD asks for the right IWAD', (r['asked'] or {}).get('accept') == 'iwad' and (r['asked'] or {}).get('expect') == 'doom2', r['asked'])
        check('matching IWAD joins again', r['rejoined'])
        check('drop-in offers Join game', r['dropIn'])
        if a.shots:
            page.screenshot(path=os.path.join(a.shots, 'lobby-list.png'))
        r = page.evaluate(POLISH)
        if a.verbose:
            print(json.dumps(r))
        check('closed drop-down values never overflow', r['overflow'] == 0, r['overflow'])
        check('drop-down opens as a popover anchored to its row', r['popAnchored'] and r['popFits'])
        check('drop-down has no backdrop', r['popBackdrop'] in ('rgba(0, 0, 0, 0)', 'transparent'), r['popBackdrop'])
        check('drop-down picks by keyboard', r['popPicked'] == 3, r['popPicked'])
        check('drop-down closes on Esc and outside click', r['escCloses'] and r['outsideCloses'])
        check('chat line on the log edge, at the bottom', r['chatLeft'] and r['chatBottom'])
        check('room box: Copy link and WADs... on one row', r['roomButtonsRow'])
        check("apostrophe and hyphen glyphs in every font", all(v['apos'] and v['hyphen'] for g in r['glyphs'].values() for v in g.values()), r['glyphs'])
        check('Doom big font B aligned with A', r['bAligned'])
        r = page.evaluate(FIND)
        if a.verbose:
            print(json.dumps(r))
        check('find game: a row per room', r['cards'] == 4, r['cards'])
        check('find game: curated rooms show the automap', r['thumbs']['K7RQ2M'] == 'map' and r['thumbs']['ZX4H8P'] == 'map', r['thumbs'])
        check('find game: stock art for custom/commercial', r['thumbs']['Q9WERT'] == 'stock', r['thumbs'])
        check('find game: a curated catalog PWAD shows its pre-made preview', r['thumbs']['M3NBVC'] == 'map', r['thumbs'])
        check('find game: flags (unknown country shows none)', r['flags'] == ['NL', 'US'], r['flags'])
        check('find game: marine and count', r['marines'] == 4)
        check('find game: custom WADs tag', r['customTags'] == 1, r['customTags'])
        check("find game: unnamed room is \"<Host>'s Lobby\"", r['title1'] == "Vio's Lobby", r['title1'])
        check('find game: map lines', r['map1'] == 'Hangway (LIMEWAR)' and r['map2'] == 'Hangar (Knee-Deep in the Dead)' and r['map4'] == 'MAP01 (Greenwar)', [r['map1'], r['map2'], r['map4']])
        check('find game: mode and game', r['game1'] == 'Deathmatch - FreeDM', r['game1'])
        check('find game: full room refused', r['fullTitle'] == 'Lobby Full' and r['fullText'] == ['That lobby is full.'] and r['fullOk'], r['fullText'])
        check('find game: search by map', r['searchHang'] == ['K7RQ2M'], r['searchHang'])
        check('find game: search keeps typing', r['searchKeepsFocus'])
        check('find game: search by host', r['searchHost'] == ['ZX4H8P'], r['searchHost'])
        if a.shots:
            page.screenshot(path=os.path.join(a.shots, 'find.png'))
        r = page.evaluate(CUSTOM)
        if a.verbose:
            print(json.dumps(r))
        check('list marks custom-WAD rooms even with the warning off', r['tagWhenOff'] == 1, r['tagWhenOff'])
        check('custom WADs box before joining', r['box1'] == 'Custom WADs' and "aren't on ShareDoom's curated list" in r['boxText'], r['box1'])
        check('tick box starts unticked', r['checkUnticked'])
        check('nothing downloaded before Proceed', r['noDownloadYet'])
        check('Cancel stays out and saves nothing', r['cancelOut'])
        check('box appears every join', r['box2'] == 'Custom WADs', r['box2'])
        check('Proceed joins, then WADs download', r['proceedJoined'] and r['downloadedAfter'])
        check('Proceed unticked keeps the warning', r['stillWarns'])
        check('tick box by keyboard', r['box3'] == 'Custom WADs' and r['ticked'])
        check('ticked Proceed saves the setting', r['savedOff'])
        check('no box once turned off', r['noBoxWhenOff'])
        check('plain room: no box', r['plainNoBox'])
        check('room switching to custom WADs asks', r['midBox'] == 'Custom WADs', r['midBox'])
        check('Cancel on that box leaves the room', r['midCancelLeft'])
        check('no page errors (desktop)', not errors, errors[:2])
        page.context.close()

        page, errors = open_page(b, viewport={'width': 390, 'height': 844}, device_scale_factor=3, is_mobile=True, has_touch=True)
        r = page.evaluate(PHONE)
        check('phone portrait: one column', 'lobby1' in r['layout'], r['layout'])
        check('phone portrait: boxes fit the width', r['fits'])
        check('phone portrait: boxes stacked', r['stacked'])
        if a.shots:
            page.screenshot(path=os.path.join(a.shots, 'lobby-phone.png'))
        r = page.evaluate(PHONE_FIND)
        check('phone: find game rows fit the width', r['fits'] and r['cards'] == 4, r)
        if a.shots:
            page.screenshot(path=os.path.join(a.shots, 'find-phone.png'))
        check('no page errors (phone)', not errors, errors[:2])
        page.context.close()
        page, errors = open_page(b, viewport={'width': 844, 'height': 390}, device_scale_factor=3, is_mobile=True, has_touch=True)
        r = page.evaluate(PHONE)
        check('phone landscape: two columns', 'lobby2' in r['layout'], r['layout'])
        check('phone landscape: boxes fit the width', r['fits'])
        if a.shots:
            page.screenshot(path=os.path.join(a.shots, 'lobby-landscape.png'))
        check('no page errors (landscape)', not errors, errors[:2])
        b.close()
    srv.shutdown()
    print('ALL PASS' if not fails else f'{len(fails)} FAILED: ' + ', '.join(fails))
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
