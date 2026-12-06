// Main menu > High Scores: the master server's lists (server/src/scores.js) in Find Game's look.
//
//   [TITLEPIC]  VIO                                     0:42
//               E1M1 Hangar - Doom Shareware            PAR 0:30
//               K 100%  I 80%  S 50%  HMP               3 DEC
//
// Tables: Levels, Ultra Nightmare, Deathmatch (wins, losses, K:D). Weekly or All Time, one game
// or all, and a search on names and maps.

import { clone } from './theme.js';
import { iwadInfo, mapsOf, IWADS, COMMERCIAL_IWADS } from './catalog.js';
import { serverRoot } from '../online/net.js';
import { assets } from './lobby/assets.js';
import { stockIwad } from './lobby/findgame.js';

const TABLES = [['level', 'Levels'], ['un', 'Ultra Nightmare'], ['dm', 'Deathmatch']];
const PERIODS = [['week', 'Weekly'], ['all', 'All Time']];
const SKILL = ['ITYTD', 'HNTR', 'HMP', 'UV', 'NM'];
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const GAMES = [['', 'All games'], ...[...IWADS, ...COMMERCIAL_IWADS].map((w) => [w.id, w.title])];

const two = (n) => String(n).padStart(2, '0');
const clock = (tics) => {
  const s = Math.floor(tics / 35), h = Math.floor(s / 3600);
  return h ? `${h}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
};
const day = (t) => { const d = new Date(t); return `${d.getDate()} ${MON[d.getMonth()]}`; };

/** "E1M1 Hangar" (the map's name where the catalog has one). */
function mapLabel(iwadId, lump) {
  const w = iwadInfo(iwadId);
  const m = /^E(\d)M(\d)$/.exec(lump);
  const ep = w && (m ? w.episodes.find((e) => e.episode === Number(m[1]) && !e.deathmatch) : w.episodes.find((e) => !e.deathmatch && !e.files));
  const name = ep && mapsOf(w, ep).find((x) => x.lump === lump)?.name;
  return name ? `${lump} ${name}` : lump;
}

export function scoresScreen(app) {
  // (title pictures arrive later: redraw this screen too, keeping the lobby's handler)
  const prev = assets.onLoad?.scores ? assets.onLoad.prev : assets.onLoad;
  const onLoad = () => { prev?.(); if (app.menu.screen?.id === 'scores') app.menu.render(); };
  onLoad.scores = true; onLoad.prev = prev;
  assets.onLoad = onLoad;
  const st = { table: 'level', period: 'week', game: '', search: '', rows: null, error: '', seq: 0 };

  const load = async () => {
    const seq = ++st.seq;
    st.rows = null;
    st.error = '';
    app.menu.render();
    try {
      const q = new URLSearchParams({ table: st.table, period: st.period, ...(st.game ? { iwad: st.game } : {}) });
      const r = await fetch(`${serverRoot()}/scores?${q}`);
      if (!r.ok) throw new Error(String(r.status));
      const j = await r.json();
      if (seq === st.seq) st.rows = j.rows || [];
    } catch (e) {
      if (seq === st.seq) st.error = 'No connection to the server.';
    }
    if (seq === st.seq) app.menu.render();
  };
  load();

  const narrow = () => innerWidth < 640;
  const matches = (r) => {
    const q = st.search.trim().toLowerCase();
    if (!q) return true;
    return [r.name, r.map, r.map && mapLabel(r.iwad, r.map), iwadInfo(r.iwad)?.title].some((s) => s && String(s).toLowerCase().includes(q));
  };

  const screen = {
    id: 'scores',
    title: 'High Scores',
    layout: () => (narrow() ? 'find find1' : 'find'),
    scale: () => (narrow() ? 2 : Math.max(2, Math.min(4, Math.floor(Math.min(innerWidth / 470, innerHeight / 300))))),
    panels: () => {
      const list = (st.rows || []).filter(matches);
      return [
        {
          id: 'controls', row: true, items: [
            { type: 'choice', label: 'Table', options: TABLES, get: () => st.table, set: (v) => { st.table = v; load(); } },
            { type: 'choice', label: 'Period', options: PERIODS, get: () => st.period, set: (v) => { st.period = v; load(); } },
            { type: 'choice', label: 'Game', options: GAMES, get: () => st.game, set: (v) => { st.game = v; load(); } },
            { type: 'text', label: 'Search', max: 24, live: true, placeholder: 'Name, map', get: () => st.search, set: (v) => { st.search = v; app.menu.render(); } },
          ],
        },
        {
          id: 'rooms', items: [
            ...(st.rows === null ? [{ type: 'para', text: st.error || 'Loading...', color: st.error ? 'red' : 'gray', center: true }] : []),
            ...(st.rows && !list.length ? [{ type: 'para', text: st.rows.length ? 'Nothing matches.' : 'No scores yet.', color: 'gray', center: true }] : []),
            ...list.map((r, i) => (st.table === 'dm' ? dmRow(r, i) : levelRow(r))),
          ],
        },
      ];
    },
  };

  const card = (sel, iwad, S, lines, side) => {
    const el = document.createElement('div');
    el.className = 'roomcard scorecard' + (sel ? ' sel' : '');
    const box = document.createElement('div');
    box.className = 'thumb';
    const pic = iwad && assets.picture(stockIwad({ iwad }), 'TITLEPIC');
    if (pic) { const c = clone(pic); c.style.width = '100%'; c.style.height = '100%'; box.append(c); }
    const mid = document.createElement('div');
    mid.className = 'rtext';
    lines.forEach((node, i) => { const d = document.createElement('div'); d.className = 'rl' + (i + 1); d.append(node); mid.append(d); });
    const sideEl = document.createElement('div');
    sideEl.className = 'rside';
    for (const node of side) { const d = document.createElement('div'); d.className = 'rcount'; d.append(node); sideEl.append(d); }
    el.append(box, mid, sideEl);
    return el;
  };

  function levelRow(r) {
    return {
      type: 'custom', cls: 'room-row', score: r.id, run: () => {},
      render: ({ t, S, sel }) => {
        const txt = (s, color) => clone(t.smallText(String(s).toUpperCase(), { color }), S);
        const late = r.par && r.time > r.par * 35;
        return card(sel, r.iwad, S, [
          txt(r.name, sel ? 'white' : null),
          txt(`${mapLabel(r.iwad, r.map)} - ${iwadInfo(r.iwad)?.title || r.iwad}`, 'gold'),
          txt(`K ${r.kills}%  I ${r.items}%  S ${r.secrets}%  ${st.table === 'un' ? 'UN' : SKILL[r.skill] || ''}`, 'gray'),
        ], [
          txt(clock(r.time), late ? 'white' : 'green'),
          txt(r.par ? `Par ${clock(r.par * 35)}` : 'No par', 'gray'),
          txt(day(r.t), 'gray'),
        ]);
      },
    };
  }

  function dmRow(r, i) {
    return {
      type: 'custom', cls: 'room-row', score: r.name, run: () => {},
      render: ({ t, S, sel }) => {
        const txt = (s, color) => clone(t.smallText(String(s).toUpperCase(), { color }), S);
        return card(sel, st.game || 'freedm', S, [
          txt(r.name, sel ? 'white' : null),
          txt(`${r.wins} W  ${r.losses} L`, 'gold'),
          txt(`${r.frags} frags  ${r.deaths} deaths`, 'gray'),
        ], [
          txt(`#${i + 1}`, i === 0 ? 'gold' : 'white'),
          txt(`K:D ${Number(r.kd).toFixed(2)}`, 'green'),
          txt(`${r.games} games`, 'gray'),
        ]);
      },
    };
  }

  screen.state = st;
  return screen;
}
