// Main menu > High Scores: the master server's lists (server/src/scores.js), one line a score:
//
//    1. [face] VIO     E1M1 Hangar - Doom Shareware   K100 I80 S50 HMP   0:42  PAR 0:30   3 DEC
//
// The face is the game's own status bar face: Freedoom's for Freedoom; for Doom, Doom II, TNT,
// Plutonia and Chex Quest the player's own IWAD's (Doomguy from Doom Shareware without one). A narrow screen puts the
// map on a second line. Ranks are places in the whole table (a search keeps them).
//
// Tables: Levels, Ultra Nightmare, Deathmatch (wins, losses, K:D). Weekly or All Time, one game
// or all, and a search on names and maps.

import { clone } from './theme.js';
import { iwadInfo, iwadShort, mapsOf, IWADS, COMMERCIAL_IWADS } from './catalog.js';
import { serverRoot } from '../online/net.js';
import { assets } from './lobby/assets.js';
import { artIwad } from './lobby/findgame.js';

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
            ...list.map((r) => (st.table === 'dm' ? dmRow(r, st.rows.indexOf(r)) : levelRow(r, st.rows.indexOf(r)))),
          ],
        },
      ];
    },
  };

  // One score: rank, face, name, then the cells (each [node, cls]); a narrow screen wraps the
  // map onto a second line.
  const line = (sel, iwad, rank, txt, name, cells) => {
    const el = document.createElement('div');
    el.className = 'scorerow' + (st.table === 'dm' ? ' dm' : '') + (sel ? ' sel' : '');
    const add = (node, cls) => { const d = document.createElement('div'); d.className = cls; if (node) d.append(node); el.append(d); return d; };
    add(txt(`${rank + 1}.`, rank === 0 ? 'gold' : rank < 3 ? 'white' : 'gray'), 'srank');
    const face = assets.picture(artIwad({ iwad }), 'STFST01');
    const f = add(null, 'sface');
    if (face) f.append(clone(face));
    add(name, 'sname');
    for (const [node, cls] of cells) add(node, cls);
    return el;
  };

  function levelRow(r, rank) {
    return {
      type: 'custom', cls: 'room-row', score: r.id, run: () => {},
      render: ({ t, S, sel }) => {
        const txt = (s, color) => clone(t.smallText(String(s).toUpperCase(), { color }), S);
        const late = r.par && r.time > r.par * 35;
        return line(sel, r.iwad, rank, txt, txt(r.name, sel ? 'white' : null), [
          [txt(`${mapLabel(r.iwad, r.map)} - ${iwadShort(r.iwad)}`, 'gold'), 'smap'],
          [txt(`K${r.kills} I${r.items} S${r.secrets} ${st.table === 'un' ? 'UN' : SKILL[r.skill] || ''}`, 'gray'), 'sstat'],
          [txt(clock(r.time), late ? 'white' : 'green'), 'stime'],
          [txt(r.par ? `Par ${clock(r.par * 35)}` : '', 'gray'), 'spar'],
          [txt(day(r.t), 'gray'), 'sday'],
        ]);
      },
    };
  }

  function dmRow(r, rank) {
    return {
      type: 'custom', cls: 'room-row', score: r.name, run: () => {},
      render: ({ t, S, sel }) => {
        const txt = (s, color) => clone(t.smallText(String(s).toUpperCase(), { color }), S);
        return line(sel, st.game || 'freedm', rank, txt, txt(r.name, sel ? 'white' : null), [
          [txt(`${r.wins}W ${r.losses}L`, 'gold'), 'smap'],
          [txt(`${r.frags} frags ${r.deaths} deaths`, 'gray'), 'sstat'],
          [txt(`K:D ${Number(r.kd).toFixed(2)}`, 'green'), 'stime'],
          [txt(`${r.games} games`, 'gray'), 'sday'],
        ]);
      },
    };
  }

  screen.state = st;
  return screen;
}
