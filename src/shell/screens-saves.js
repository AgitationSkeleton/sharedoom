// Save Game and Load Game for plain single-player games (not a skirmish,
// splitscreen, a netgame or a demo), kept on this device (src/storage/saves.js):
// Crispy's 8 pages of 8 slots per game. Saving goes through the engine's own
// G_SaveGame (so "game saved." shows as in vanilla); loading is live into the
// running game when it is the same game, else a fresh engine with -loadgame.

import { saves, SLOTS_PER_PAGE, PAGES } from '../storage/saves.js';
import { IWADS } from './catalog.js';
import { clone } from './theme.js';
import { library, iwadGame, engineFile } from '../wads/library.js';
import { registerMl } from '../wads/masterlevels.js';
import { mlModeOf } from '../wads/mldata.js';

const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const two = (n) => String(n).padStart(2, '0');

/** Crispy's save file number for a slot: page * 10 + slot (doomsav<n>.dsg). */
export const fileNo = (slot) => 10 * Math.floor(slot / SLOTS_PER_PAGE) + (slot % SLOTS_PER_PAGE);

function when(t) {
  const d = new Date(t), now = new Date();
  const day = `${d.getDate()} ${MON[d.getMonth()]}`;
  return d.getFullYear() === now.getFullYear() ? `${day} ${two(d.getHours())}:${two(d.getMinutes())}` : `${day} ${d.getFullYear()}`;
}

const clock = (secs) => {
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
};

// "E1M1: Hangar" -> "Hangar"
const levelName = (title) => String(title || '').replace(/^[^:]*:\s*/, '').trim();

/** The engine file name of a library WAD -> its sha1 (null for a bundled WAD). */
function libSha1(file) {
  try {
    for (const e of library.list({ temporary: true })) if (engineFile(e.sha1) === file) return e.sha1;
  } catch (e) { /* the library is not loaded */ }
  return null;
}

/**
 * A game's save list: its IWAD and PWADs. key: 'doom1', 'freedm+limewar',
 * 'lib:<sha1>+lib:<sha1>'... (the Doom 1 look and the music are not part of it).
 */
export function gameRef({ iwad, files = [], ep = null }) {
  const pwads = files.map((f) => {
    const sha1 = libSha1(f);
    return sha1 ? { file: f, sha1 } : { file: f };
  });
  const key = [iwad.id, ...pwads.map((p) => (p.sha1 ? 'lib:' + p.sha1 : p.file.replace(/\.wad$/i, '').toLowerCase()))].join('+');
  const title = files.length && ep?.title ? `${ep.title} - ${iwad.title}` : iwad.title;
  return { key, iwad: iwad.sha1 ? { id: iwad.id, sha1: iwad.sha1 } : { id: iwad.id }, pwads, title };
}

const refOf = (meta) => ({ key: meta.game, iwad: meta.iwad, pwads: meta.pwads, title: meta.title });

/** A saved game's IWAD and PWADs, ready for app.startSaved (throws if a library WAD is gone). */
function resolveGame(meta) {
  let iwad;
  if (meta.iwad.sha1) {
    const e = library.find({ sha1: meta.iwad.sha1 });
    if (!e) throw new Error('This game\'s IWAD is no longer on this device.');
    iwad = iwadGame(e, IWADS.find((w) => w.id === e.game)?.episodes);
  } else {
    iwad = IWADS.find((w) => w.id === meta.iwad.id);
    if (!iwad) throw new Error('Unknown game.');
  }
  let files;
  try {
    // (a Master Levels game's PWAD is built again from the player's own files)
    files = meta.pwads.map((p) => (p.sha1 ? engineFile(p.sha1) : mlModeOf(p.file) ? registerMl(mlModeOf(p.file)) : p.file));
  } catch (e) {
    throw new Error('A WAD of this game is no longer on this device.');
  }
  return { iwad, files };
}

/** The saved map's plain start (for an asset swap that has nothing to save). */
function mapArgs(meta, iwad) {
  const args = ['-skill', String((meta.skill | 0) + 1)];
  if (iwad.format === 'ExMy') args.push('-warp', String(meta.episode || 1), String(meta.mapNum || 1));
  else args.push('-warp', two(meta.mapNum || 1));
  return args;
}

export function saveScreens(app, S) {
  const menu = app.menu;
  const sound = (name) => menu.hooks.sound(name);
  const P = (text, extra = {}) => ({ type: 'para', text, ...extra });
  const GAP = { type: 'gap' };

  // The slot screens turn pages with Left/Right (pads too) and PgUp/PgDn; Del deletes a slot.
  const adjust = menu.adjust.bind(menu);
  menu.adjust = (it, dir) => (menu.screen?.pageTurn ? menu.screen.pageTurn(dir) : adjust(it, dir));
  const key = menu.key.bind(menu);
  menu.key = (e) => {
    const s = menu.screen;
    if (s?.pageTurn && !menu.capture && !menu.popup && !(e.target instanceof HTMLInputElement)) {
      if (e.code === 'PageUp' || e.code === 'PageDown') { s.pageTurn(e.code === 'PageUp' ? -1 : 1); return true; }
      if (e.code === 'Delete') { const it = menu.items[menu.sel]; if (it?.saveSlot != null) s.deleteSlot?.(it.saveSlot); return true; }
    }
    return key(e);
  };

  // ---- when ---------------------------------------------------------------

  /** A plain single-player game runs (saves are offered). */
  const plain = () => {
    const c = app.current;
    if (!c || c.local || c.saver || app.netgame || !(app.state === 'game' || app.state === 'paused')) return false;
    if ((c.args || []).includes('-sdrules')) return false;      // a skirmish
    if (c.rando || c.un || c.wotd) return false;                // Randomizer, Ultra Nightmare, the Wad of the Day: no saves
    const e = app.engine;
    if (!e?.running) return false;
    const st = e.status();
    return !st[21] && !st[3];                                    // not a netgame, no demo
  };
  /** Saving is possible now: in a level, with a living player (as vanilla). */
  const canSaveNow = () => {
    if (!plain()) return false;
    const st = app.engine.status();
    return st[0] === 0 && !!st[4] && st[5] === 0 && st[28] > 0;  // GS_LEVEL, usergame, PST_LIVE
  };
  const message = (title, text) => menu.push({ title, items: [P(text, { center: true })] });

  // ---- save -----------------------------------------------------------------

  async function doSave(ref, slot, name) {
    const eng = app.engine;
    if (!canSaveNow()) { message('Save Game', 'You can\'t save if you aren\'t playing.'); return; }
    const sb = eng.scoreboard(), st = Array.from(eng.status());
    const n = fileNo(slot);
    const path = eng.savePath(n);
    try { eng.mod.FS.unlink(path); } catch { /* none yet */ }
    let bytes = null;
    if (eng.save(n, name)) {
      for (let i = 0; i < 60 && !bytes && eng.running; i++) { await new Promise((r) => setTimeout(r, 50)); bytes = eng.readFile(path); }
    }
    if (!bytes) { message('Save Game', 'The game could not be saved.'); return; }
    const lump = sb.commercial ? 'MAP' + two(sb.map) : `E${sb.episode}M${sb.map}`;
    try {
      await saves.put({
        game: ref.key, slot, description: name, title: ref.title, iwad: ref.iwad, pwads: ref.pwads,
        map: lump, mapTitle: levelName(sb.title), skill: st[30], episode: sb.episode, mapNum: sb.map, time: Date.now(),
      }, new Uint8Array(bytes));
    } catch (e) {
      message('Save Game', 'The save could not be stored: ' + (e.message || e));
      return;
    }
    app.resume();
  }

  /** Crispy's default description: the map and its time; a name of your own is kept. */
  const defaultName = (old) => {
    if (old && !/^(E\dM\d|MAP\d\d)/i.test(old.description)) return old.description;
    const sb = app.engine?.scoreboard();
    if (!sb) return '';
    const lump = sb.commercial ? 'MAP' + two(sb.map) : `E${sb.episode}M${sb.map}`;
    return `${lump} ${clock(Math.floor(sb.leveltime / 35))}`.toUpperCase();
  };

  // Crispy's save-string entry: the name, prefilled; Enter saves.
  S.saveName = (ref, slot, old) => {
    let name = defaultName(old);
    const go = () => { const v = name.trim().slice(0, 23); if (v) doSave(ref, slot, v); };
    return {
      titlePic: 'M_SAVEG',
      title: 'Save Game',
      items: [
        { type: 'text', label: 'Name', max: 23, live: true, get: () => name, set: (v) => { name = v; },
          submit: (v) => { name = v; sound('select'); go(); } },
        GAP,
        { type: 'action', label: 'Save', run: go },
        { type: 'action', label: 'Cancel', run: () => menu.pop() },
      ],
    };
  };

  const pickSave = (ref, slot, old) => {
    if (!old) { openName(ref, slot, null); return; }
    menu.push({
      title: 'Overwrite?',
      items: [
        P(old.description, { center: true, color: 'gold' }),
        GAP,
        { type: 'action', label: 'Overwrite', run: () => { menu.stack.pop(); menu.sel = menu.screen._sel ?? menu.sel; openName(ref, slot, old); } },
        { type: 'action', label: 'Cancel', run: () => menu.pop() },
      ],
    });
  };
  const openName = (ref, slot, old) => {
    menu.push(S.saveName(ref, slot, old));
    setTimeout(() => menu.root.querySelector('.item[data-i="0"] input')?.focus(), 0);
  };

  // ---- load -----------------------------------------------------------------

  async function doLoad(meta) {
    let bytes;
    try { bytes = await saves.bytes(meta.game, meta.slot); } catch (e) { bytes = null; }
    if (!bytes) { message('Load Game', 'This save could not be read.'); return; }
    const n = fileNo(meta.slot);
    // the same game: straight into the running engine
    if (plain() && gameRef(app.current).key === meta.game) {
      app.records?.loaded();               // (High Scores: not this level, the next ones)
      if (!app.engine.load(n, bytes)) { message('Load Game', 'The game could not be loaded.'); return; }
      app.resume();
      return;
    }
    let game;
    try { game = resolveGame(meta); } catch (e) { message('Load Game', e.message); return; }
    app.startSaved(game.iwad, game.files, { slot: n, bytes, args: mapArgs(meta, game.iwad) });
  }

  // ---- delete ---------------------------------------------------------------

  const pickDelete = (meta, done) => menu.push({
    title: 'Delete?',
    items: [
      P(meta.description, { center: true, color: 'gold' }),
      GAP,
      { type: 'action', label: 'Delete', run: async () => { await saves.remove(meta.game, meta.slot); menu.pop(); done(); } },
      { type: 'action', label: 'Cancel', run: () => menu.pop() },
    ],
  });

  // ---- the slots: 8 pages of 8 -----------------------------------------------

  const selectable = (it) => it && !it.disabled && (it.type !== 'custom' || !!it.run) && !['gap', 'heading', 'para', 'info', 'rule'].includes(it.type);

  /** mode: 'save' | 'load' | 'delete'; heading: show the game's title (loading from the menus). */
  async function openSlots(mode, ref, { heading = false, parentRefresh = null } = {}) {
    let list;
    try { list = await saves.list(ref.key); } catch (e) { message('Load Game', 'Saved games are not available: ' + (e.message || e)); return; }
    // start on the newest save, as Crispy starts on the last slot used (saving: the quick save's
    // slot aside, so F6 does not move where Save Game opens)
    let newest = -1;
    list.forEach((m, i) => { if (m && !(mode === 'save' && i === QUICK) && (newest < 0 || m.time > list[newest].time)) newest = i; });
    const st = { page: newest >= 0 ? Math.floor(newest / SLOTS_PER_PAGE) : 0 };
    const refresh = async () => { list = await saves.list(ref.key); fixSel(); menu.render(); };
    const first = heading ? 2 : 1;          // index of the page's first slot

    // after a page turn the cursor stays on its row, or the nearest slot that can be picked
    const fixSel = () => {
      const items = menu.items;
      if (selectable(items[menu.sel])) return;
      let i = items.findIndex((it, j) => j >= first && j < first + SLOTS_PER_PAGE && selectable(it));
      if (i < 0) i = first - 1;                // no save on this page: the page row
      menu.sel = Math.max(0, i);
    };
    const turn = (dir) => {
      const p = Math.max(0, Math.min(PAGES - 1, st.page + dir));
      if (p === st.page) return;
      st.page = p;
      sound('move');
      fixSel();
      menu.render();
    };

    const pageRow = {
      type: 'custom', cls: 'savepage',
      run: () => turn(st.page === PAGES - 1 ? -(PAGES - 1) : 1),
      render: ({ S: sc, sel, small }) => {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;justify-content:center;align-items:center;gap:calc(var(--s) * 6px)';
        const arrow = (ch, dir, on) => {
          const b = document.createElement('span');
          b.className = 'pagearrow';
          b.dataset.dir = dir;
          b.style.cssText = `padding:0 calc(var(--s) * 4px);cursor:${on ? 'pointer' : 'default'}`;
          b.append(small(ch, on ? 'gold' : 'gray', sc));
          b.addEventListener('click', (e) => { e.stopPropagation(); turn(dir); });
          return b;
        };
        row.append(arrow('<', -1, st.page > 0), small(`PAGE ${st.page + 1}/${PAGES}`, sel ? 'white' : null, sc), arrow('>', 1, st.page < PAGES - 1));
        return row;
      },
    };

    const slotItem = (slot) => {
      const meta = list[slot];
      const run = mode === 'save' ? () => pickSave(ref, slot, meta)
        : !meta ? null
        : mode === 'load' ? () => doLoad(meta)
        : () => pickDelete(meta, refresh);
      return {
        type: 'custom', cls: 'saveslot', saveSlot: slot, run, disabled: !run,
        render: ({ t, S: sc, sel, small }) => {
          const el = document.createElement('div');
          el.style.cssText = 'display:grid;grid-template-columns:calc(var(--s) * 11px) minmax(0,1fr) auto;align-items:center;column-gap:calc(var(--s) * 4px);padding:calc(var(--s) * 1px) 0';
          const cur = document.createElement('span');
          cur.className = 'cur';
          cur.style.cssText = 'display:flex;justify-content:center;align-items:center;grid-row:span 2';
          if (sel && t.skull.length) {
            const sk = clone(t.skull[menu.skullFrame % t.skull.length]);
            const h = sc * 10;
            sk.style.height = h + 'px';
            sk.style.width = (sk.width * h) / sk.height + 'px';
            cur.append(sk);
          }
          const cell = (node, extra = '') => {
            const c = document.createElement('span');
            c.style.cssText = 'display:flex;overflow:hidden;white-space:nowrap;min-width:0;' + extra;
            c.append(node);
            return c;
          };
          el.append(cur, cell(small(meta ? meta.description : 'Empty', meta ? (sel ? 'white' : null) : 'gray', sc)));
          if (meta) {
            el.append(cell(small(when(meta.time), 'gold', sc), 'justify-content:flex-end'));
            el.append(cell(small(`${meta.map}${meta.mapTitle ? ' ' + meta.mapTitle : ''}`, 'gray', sc), 'grid-column:2 / span 2'));
          } else el.append(document.createElement('span'));
          return el;
        },
      };
    };

    const screen = {
      titlePic: mode === 'save' ? 'M_SAVEG' : mode === 'load' ? 'M_LOADG' : null,
      title: mode === 'save' ? 'Save Game' : mode === 'load' ? 'Load Game' : 'Delete',
      pageTurn: turn,
      deleteSlot: (slot) => { if (list[slot]) pickDelete(list[slot], refresh); },
      items: () => [
        ...(heading ? [{ type: 'heading', label: ref.title }] : []),
        pageRow,
        ...Array.from({ length: SLOTS_PER_PAGE }, (_, i) => slotItem(st.page * SLOTS_PER_PAGE + i)),
        ...(mode !== 'delete' && list.some(Boolean) ? [GAP, { type: 'action', label: 'Delete', run: () => openSlots('delete', ref, { heading, parentRefresh: refresh }) }] : []),
      ],
    };
    const startAt = newest >= 0 ? newest % SLOTS_PER_PAGE : 0;
    if (mode === 'save' || list[st.page * SLOTS_PER_PAGE + startAt]) screen.selectIndex = first + startAt;
    // (leaving the Delete screen: the screen below shows the slots as they are now)
    if (parentRefresh) screen.onBack = () => { parentRefresh(); };
    menu.push(screen);
  }

  /** Load Game from the main and Singleplayer menus: the game, then its slots. */
  async function openLoadMenu() {
    let games;
    try { games = await saves.games(); } catch (e) { message('Load Game', 'Saved games are not available: ' + (e.message || e)); return; }
    if (!games.length) { message('Load Game', 'No saved games.'); return; }
    if (games.length === 1) { openSlots('load', refOf(games[0].latest), { heading: true }); return; }
    menu.push({
      titlePic: 'M_LOADG',
      title: 'Load Game',
      items: games.map((g) => ({ type: 'action', label: g.title, value: String(g.count), run: () => openSlots('load', refOf(g.latest), { heading: true }) })),
    });
  }

  // ---- quick save and load (F6 / F9): the last slot of the last page ------------

  const QUICK = PAGES * SLOTS_PER_PAGE - 1;
  const hud = (text) => app.engine?.hudMessage(text, false);

  async function quickSave() {
    if (!canSaveNow()) { if (plain()) hud("You can't save now."); return; }
    await doSave(gameRef(app.current), QUICK, 'QUICKSAVE');
  }

  async function quickLoad() {
    if (!plain()) return;
    const ref = gameRef(app.current);
    let meta = null;
    try { meta = (await saves.list(ref.key))[QUICK] || null; } catch (e) { meta = null; }
    if (!meta) { hud('No quick save yet.'); return; }
    await doLoad(meta);
  }

  return {
    plain,
    canSaveNow,
    quickSave,
    quickLoad,
    openSlots,
    /** Pause menu rows: Load Game and Save Game in a plain single-player game, else none. */
    pauseItems: () => (plain() ? [
      { type: 'action', label: 'Load Game', pic: 'M_LOADG', run: () => openSlots('load', gameRef(app.current)) },
      { type: 'action', label: 'Save Game', pic: 'M_SAVEG',
        run: () => (canSaveNow() ? openSlots('save', gameRef(app.current)) : message('Save Game', 'You can\'t save if you aren\'t playing.')) },
    ] : []),
    /** Load Game for the main and Singleplayer menus. */
    loadItem: (extra = {}) => ({ type: 'action', label: 'Load Game', run: () => openLoadMenu(), ...extra }),
  };
}
