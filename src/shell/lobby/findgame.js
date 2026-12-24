// Multiplayer > Find game: the open rooms as rows of Doom boxes.
//
//   [thumbnail]  Vio's Lobby                         [marine] 2/4
//                Deathmatch - FreeDM                 48ms  [flag]
//                Hangway (LIMEWAR)                   CUSTOM WADS  IN GAME  *
//
// The thumbnail is the map's automap when the game is curated (a bundled IWAD, catalog
// PWADs); otherwise, or until it loads, the TITLEPIC of the closest bundled IWAD. Above the
// list: a live search, a room code with Join, and Refresh. GET /lobbies entries (net branch):
// { code, name, hostName, country, hostRtt, players, humans, bots, maxPlayers, access, inGame, customWads,
//   game: { iwad, episode, map, mapName, mode, wads } }.

import { clone } from '../theme.js';
import { iwadInfo, episodeById, mapsOf, IWADS } from '../catalog.js';
import { cleanCode } from '../../online/net.js';
import { catalog } from '../../wads/library.js';
import { assets } from './assets.js';
import { mapLines, drawMap } from './automap.js';
import { MODE_NAME, mapLump, mapNumber } from './game.js';

// The bundled IWAD whose art stands in for a game (stock thumbnail, marine sprite).
const STOCK = { doom1: 'doom1', doom: 'doom1', doom2: 'freedoom2', plutonia: 'freedoom2', tnt: 'freedoom2',
  freedoom1: 'freedoom1', chex: 'freedoom1', freedoom2: 'freedoom2', freedm: 'freedm' };
// Catalog episodes that ship with ShareDoom (LIMEWAR): their PWAD is here already.
const BUNDLED = Object.fromEntries(IWADS.flatMap((w) => w.episodes).filter((e) => e.files?.length).map((e) => [e.id, e.files[0]]));

// Catalog previews and map titles load asynchronously (src/wads/library.js): cached here,
// and the list is drawn again when one arrives.
const KIND_COLOR = [176, 64, 231];                    // wall, floor step, ceiling step (automap.js)
const previewCache = new Map(), titleCache = new Map();
let redraw = null;
function fromPreview(p) {
  if (!p || !p.lines?.length) return null;
  const lines = [], colors = [], box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x1, y1, x2, y2, k] of p.lines) {
    lines.push([x1, y1, x2, y2]);
    colors.push(KIND_COLOR[k] ?? 176);
    box[0] = Math.min(box[0], x1, x2); box[1] = Math.min(box[1], y1, y2);
    box[2] = Math.max(box[2], x1, x2); box[3] = Math.max(box[3], y1, y2);
  }
  return { lines, colors, box };
}
/** A catalog map's preview in automap.js's shape: undefined while loading, null if none. */
function catalogPreview(id, map) {
  const key = id + '|' + map;
  if (!previewCache.has(key)) {
    previewCache.set(key, undefined);
    Promise.resolve(catalog.mapPreview(id, map)).then(fromPreview, () => null).then((v) => { previewCache.set(key, v); redraw?.(key); });
  }
  return previewCache.get(key);
}
function catalogTitle(id, map) {
  if (!titleCache.has(id)) {
    titleCache.set(id, null);
    Promise.resolve(catalog.maps(id)).then((list) => { titleCache.set(id, new Map(list || [])); redraw?.(null); }, () => {});
  }
  const t = titleCache.get(id)?.get(map);
  return t && !/^MAP\d\d$/.test(t) ? t : null;
}

export const stockIwad = (g) => (g?.episode === 'limewar' ? 'freedm' : STOCK[g?.iwad] || 'doom1');
/** A game's face and marine (assets.picture): a commercial game's own (the player's copy, else Doomguy), never Freedoom's. */
export const artIwad = (g) => (g?.episode !== 'limewar' && iwadInfo(g?.iwad)?.commercial ? assets.art(g.iwad) : stockIwad(g));

/** The room's name, or "<Host>'s Lobby" when the host left the default. */
export function roomTitle(r) {
  const host = r.hostName || '';
  if (!r.name || (host && r.name === `Game by ${host}`)) return host ? `${host}'s Lobby` : 'Lobby';
  return r.name;
}

/** "Hangway (LIMEWAR)", "Hangar (Knee-Deep in the Dead)", "MAP01 (Greenwar)". */
export function mapLine(g) {
  if (!g) return '';
  const iwad = iwadInfo(g.iwad);
  const ep = iwad && episodeById(iwad, g.episode);
  const m = iwad && ep ? mapsOf(iwad, ep).find((x) => x.map === g.map) : null;
  const pwad = (g.wads || []).find((w) => !(w.catalogId && BUNDLED[w.catalogId]));
  if (pwad) {
    const t = pwad.catalogId && catalogTitle(pwad.catalogId, mapNumber(g));
    return `${t || m?.lump || g.mapName || ''} (${pwad.title || pwad.name})`;
  }
  const name = m?.name || (g.mapName || '').replace(/^(E\dM\d|MAP\d\d)\s*/, '') || m?.lump || g.mapName || '';
  return ep ? `${name} (${ep.title})` : name;
}

export const gameLine = (g) => (g ? `${MODE_NAME[g.mode] || g.mode || ''} - ${iwadInfo(g.iwad)?.title || g.iwad}` : '');

/** Is every WAD of this game curated (bundled IWAD, catalog PWADs)? */
const curated = (g) => !!(iwadInfo(g?.iwad)?.file && (g.wads || []).every((w) => w.source === 'catalog' || w.catalogId));

// ---- flags: a sprite sheet built from country-flag-icons (MIT), src/shell/flags ----
const FLAGS = { sheet: new URL('../flags/flags.png', import.meta.url).href, index: null };
fetch(new URL('../flags/flags.json', import.meta.url)).then((r) => r.json()).then((j) => { FLAGS.index = j; assets.onLoad?.(); }).catch(() => {});

function flag(country, S) {
  const j = FLAGS.index;
  const i = j && country ? j.codes.indexOf(String(country).toUpperCase()) : -1;
  if (i < 0) return null;
  const el = document.createElement('i');
  el.className = 'flag';
  el.dataset.country = j.codes[i];
  const k = Math.max(1, S / 2);       // a 24x16 cell at half the menu scale: 12x8 Doom pixels
  el.style.width = j.w * k + 'px';
  el.style.height = j.h * k + 'px';
  el.style.backgroundImage = `url(${FLAGS.sheet})`;
  el.style.backgroundSize = `${j.cols * j.w * k}px auto`;
  el.style.backgroundPosition = `${-(i % j.cols) * j.w * k}px ${-Math.floor(i / j.cols) * j.h * k}px`;
  return el;
}

/**
 * @param {object} F { app, net, join(code, password), passwordScreen(code), back() }
 */
export function findGameScreen(F) {
  const { app, net } = F;
  const st = { rooms: null, error: '', search: '', code: '', rtt: 0, thumbs: new Map() };
  // a local game's list (LAN or Bluetooth, docs/LINK.md): found as the hosts are, never by code
  const local = F.local ? { lan: 'LAN', bt: 'Bluetooth' }[F.local] : null;
  F.update = (rooms) => { st.rooms = rooms; app.menu.render(); };

  const refresh = async () => {
    st.rooms = null;
    st.error = '';
    app.menu.render();
    const t0 = performance.now();
    try {
      st.rooms = await (F.list ? F.list() : net.list());
      st.rtt = local ? 0 : Math.round(performance.now() - t0);
    } catch (e) { st.error = local ? e?.message || 'Could not look for games.' : F.why(e.message); }
    app.menu.render();
  };
  refresh();

  const narrow = () => innerWidth < 640;
  const matches = (r) => {
    const q = st.search.trim().toLowerCase();
    if (!q) return true;
    return [roomTitle(r), r.hostName, r.name, gameLine(r.game), mapLine(r.game), iwadInfo(r.game?.iwad)?.title,
      r.game && iwadInfo(r.game.iwad) ? episodeById(iwadInfo(r.game.iwad), r.game.episode)?.title : '']
      .some((s) => s && String(s).toLowerCase().includes(q));
  };

  const full = () => ({
    title: 'Lobby Full',
    items: [
      { type: 'para', text: 'That lobby is full.', center: true, color: 'white' },
      { type: 'action', label: 'OK', run: () => app.menu.pop() },
    ],
  });

  const screen = {
    title: local ? `Find ${local} Game` : 'Find Game',
    onBack: () => { F.leaving?.(); },
    layout: () => (narrow() ? 'find find1' : 'find'),
    scale: (S) => (narrow() ? 2 : Math.max(2, Math.min(4, Math.floor(Math.min(innerWidth / 470, innerHeight / 300))))),
    panels: () => {
      const list = (st.rooms || []).filter(matches);
      return [
        {
          id: 'controls', row: true, items: [
            { type: 'text', label: 'Search', max: 24, live: true, placeholder: 'Name, game, map', get: () => st.search, set: (v) => { st.search = v; app.menu.render(); } },
            ...(local ? [] : [
              { type: 'text', label: 'Code', max: 6, get: () => st.code, set: (v) => { st.code = cleanCode(v); }, submit: (v) => { st.code = cleanCode(v); F.join(st.code, ''); } },
              { type: 'action', label: 'Join', run: () => F.join(st.code, '') },
            ]),
            { type: 'action', label: 'Refresh', run: refresh },
          ],
        },
        {
          id: 'rooms', items: [
            ...(st.rooms === null ? [{ type: 'para', text: st.error || (local ? `Looking for ${local} games...` : 'Looking for rooms...'), color: st.error ? 'red' : 'gray', center: true }] : []),
            ...(st.rooms && !st.rooms.length ? [{ type: 'para', text: local ? `No ${local} games found yet. Host one!` : 'No public rooms right now. Host one!', color: 'gray', center: true }] : []),
            ...(st.rooms?.length && !list.length ? [{ type: 'para', text: 'No rooms match.', color: 'gray', center: true }] : []),
            ...list.map((r) => row(r)),
            ...(F.status() ? [{ type: 'para', text: F.status(), color: 'red', center: true }] : []),
          ],
        },
      ];
    },
  };

  function row(r) {
    const max = r.maxPlayers || 4;
    // people only: a bot gives its slot to a player who joins (older servers counted bots in players)
    const players = r.humans ?? r.players ?? 0;
    const isFull = players >= max;
    return {
      type: 'custom', cls: 'room-row', room: r.code, full: isFull,
      run: () => (isFull ? app.menu.push(full()) : r.access === 'password' ? app.menu.push(F.passwordScreen(r.code, r)) : F.join(r.code, '', r)),
      render: ({ t, S, sel }) => {
        const txt = (s, color) => clone(t.smallText(String(s).toUpperCase(), { color }), S);
        const el = document.createElement('div');
        el.className = 'roomcard' + (sel ? ' sel' : '') + (isFull ? ' full' : '');
        el.dataset.code = r.code;
        el.append(thumb(r, S));
        const mid = document.createElement('div');
        mid.className = 'rtext';
        const l1 = document.createElement('div'); l1.className = 'rl1';
        l1.append(txt(roomTitle(r), sel ? 'white' : null));
        const l2 = document.createElement('div'); l2.className = 'rl2';
        l2.append(txt(gameLine(r.game), 'gold'));
        const l3 = document.createElement('div'); l3.className = 'rl3';
        l3.append(txt(mapLine(r.game), 'gray'));
        mid.append(l1, l2, l3);
        const side = document.createElement('div');
        side.className = 'rside';
        const count = document.createElement('div');
        count.className = 'rcount';
        const marine = assets.picture(artIwad(r.game), 'PLAYA1');
        if (marine) { const m = clone(marine, S / 2); m.className = 'marine'; count.append(m); }
        count.append(txt(`${players}/${max}`, isFull ? 'red' : 'white'));
        const net2 = document.createElement('div');
        net2.className = 'rnet';
        if (!local && (Number.isFinite(r.hostRtt) || st.rtt)) net2.append(txt(`${Math.round(st.rtt + (r.hostRtt || 0))}ms`, 'gray'));
        const f = flag(r.country, S);
        if (f) net2.append(f);
        const tags = document.createElement('div');
        tags.className = 'rtags';
        if (r.customWads) { const c = txt('Custom WADs', 'red'); c.classList.add('custom-tag'); tags.append(c); }
        if (r.inGame ?? r.phase === 'playing') tags.append(txt('In game', 'gold'));
        if (r.bots > 0) { const b = txt(`${r.bots} bot${r.bots > 1 ? 's' : ''}`, 'gray'); b.classList.add('bots-tag'); tags.append(b); }
        if (r.access === 'password') tags.append(txt('Password', 'gray'));
        else if (r.access === 'invite') tags.append(txt('Invite', 'gray'));
        side.append(count, net2, tags);
        el.append(mid, side);
        return el;
      },
    };
  }

  // The automap of a curated game, else the stock TITLEPIC (both drawn once per room).
  function thumb(r, S) {
    const g = r.game || {};
    const W = 64, H = 40;
    const key = `${r.code}|${g.iwad}|${g.episode}|${g.map}`;
    let th = st.thumbs.get(key);
    if (!th || th.kind === 'wait') {
      th = { kind: 'wait', canvas: null };
      let lines = null;
      if (curated(g)) {
        const pw = (g.wads || []).find((w) => !(w.catalogId && BUNDLED[w.catalogId]));
        if (pw) {
          lines = pw.catalogId ? catalogPreview(pw.catalogId, mapLump(g) || g.map) : null;
          if (lines === undefined) { lines = null; th.pending = true; }
        }
        else {
          const local = { ...g, wads: (g.wads || []).map((w) => ({ ...w, bundled: w.bundled || BUNDLED[w.catalogId] })) };
          const stack = assets.game(local);
          const iwad = iwadInfo(g.iwad);
          const m = iwad && mapsOf(iwad, episodeById(iwad, g.episode)).find((x) => x.map === g.map);
          if (stack && m) lines = mapLines(stack, m.lump);
          else if (!stack) th.pending = true;
          if (stack) th.pal = stack.palette();
        }
      }
      if (lines && (th.pal || assets.iwad({ iwad: stockIwad(g) }))) {
        const c = document.createElement('canvas');
        c.width = W * 2; c.height = H * 2;
        drawMap(c, lines, th.pal || assets.iwad({ iwad: stockIwad(g) }).palette());
        th = { kind: 'map', canvas: c };
      } else if (!th.pending) {
        const pic = assets.picture(stockIwad(g), 'TITLEPIC');
        if (pic) th = { kind: 'stock', canvas: pic };
      }
      st.thumbs.set(key, th);
    }
    const box = document.createElement('div');
    box.className = 'thumb';
    box.dataset.kind = th.kind;
    if (th.canvas) {
      const c = clone(th.canvas);
      c.style.width = '100%';
      c.style.height = '100%';
      box.append(c);
    }
    return box;
  }

  redraw = () => { for (const [k, t] of st.thumbs) if (t.kind === 'wait') st.thumbs.delete(k); app.menu.render(); };
  screen.state = st;
  return screen;
}
