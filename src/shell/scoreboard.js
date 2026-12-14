// The scoreboard: a Doom box over the running game, toggled by the "Scoreboard" action (F1, the
// pad's Back). The game keeps running underneath (it is only dimmed a little); the board polls
// the engine's read-only stats (sharedoom_scoreboard in engine/src/doom/sd_game.c) a few times
// a second while it is open.
//
//   deathmatch / altdeath   rows sorted by frags, the leader in gold: frags, deaths, ping
//   co-op, single player    rows by slot: kills, items, secrets (of the level's totals), deaths, ping
//   team DM / CTF           a line per team (its score; CTF: its flag at home, taken or dropped),
//                           its players under it in the team's colour; CTF adds captures and
//                           tags the flag carriers
//
// One row per player in the game, in the players' colours (green, indigo, brown, red) with the
// status bar face from the game's own IWAD (STFST01 on STFBn, like the lobby). Names come from
// the room online, the splitscreen setup, or the player's name; bots are tagged.
//
// Splitscreen on one screen: each local player's own Scoreboard press toggles a board inside that
// player's view (sharedoom_view_geometry), sized to it. Single player and online have one board.
// Every board picks the largest pixel scale at which all of it fits its space; the number columns
// are as wide as their headings, the tags go under the names when a row runs short.

import { clone } from './theme.js';
import { toCanvas } from '../wad/wad.js';
import { TEAMS, TEAM_COLOURS } from './rules.js';

const TEAM_FACE = [3, 1, 0, 2];                   // a team's STFBn (green, gray, brown, red)
const TEAM_INK = ['red', 'blue', 'green', 'gold'];
const FLAG_STATE = ['Home', 'Taken', 'Dropped'];

const RANGES = [0x70, 0x60, 0x40, 0x20];          // the players' colour ranges in PLAYPAL
const FALLBACK = [['#37a32f', '#0f4f07'], ['#6f6f6f', '#2f2f2f'], ['#a3734f', '#5b3b1f'], ['#d70000', '#7b0000']];
const POLL_MS = 250;
const TICRATE = 35;

export class Scoreboard {
  /**
   * @param {object} app  the shell (engine, gameWads, themeData, online, netgame, current, menu)
   * @param {object} o    { settings() }
   */
  constructor(app, o = {}) {
    this.app = app;
    this.o = o;
    this.views = new Set();       // open boards: local players' views in splitscreen, else just 0
    this.el = document.createElement('div');
    this.el.id = 'scoreboard';
    this.el.setAttribute('aria-hidden', 'true');
    document.body.append(this.el);
    this.faces = new Map();       // WadStack -> [canvas per slot]
    this.timer = 0;
    this.lastKey = '';
    this.data = null;
  }

  get open() { return this.views.size > 0; }

  /** Splitscreen on this screen (not online): a board per local player's view. */
  split() {
    const eng = this.app.engine;
    return !!(eng?.running && this.app.current?.local && !this.app.netgame && eng.playerStatus(0)[10] > 1);
  }

  /** Toggle local player `local`'s board (the one board outside splitscreen); on: force it. */
  toggle(local = 0, on) {
    const v = this.split() ? local : 0;
    if (on === undefined) on = !this.views.has(v);
    if (on && !this.app.engine?.running) on = false;
    if (on) this.views.add(v); else this.views.delete(v);
    document.body.classList.toggle('scoreboard-open', this.open);
    clearInterval(this.timer);
    this.lastKey = '';
    if (this.open) {
      this.poll();
      this.timer = setInterval(() => this.poll(), POLL_MS);
    } else {
      this.el.replaceChildren();
    }
    return on;
  }

  close() {
    if (!this.open) return;
    this.views.clear();
    this.toggle(0, false);
  }

  poll() {
    const eng = this.app.engine;
    if (!eng?.running || this.app.state !== 'game') { this.close(); return; }
    const d = eng.scoreboard();
    if (!d) return;
    this.data = this.describe(d);
    const spaces = this.spaces();
    const key = JSON.stringify([this.data, spaces]) + '|' + devicePixelRatio + '|' + (this.app.gameWads ? 1 : 0);
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.render(this.data, spaces);
  }

  /**
   * Where each open board goes, in CSS pixels: { view, x, y, w, h }. Splitscreen: the view's
   * rectangle above its status bar; else the top of the window.
   */
  spaces() {
    const eng = this.app.engine;
    const views = [...this.views].sort();
    if (!this.split()) return views.slice(0, 1).map((view) => ({ view, x: 0, y: 0, w: innerWidth, h: innerHeight, whole: true }));
    const c = eng.canvas;
    let r = c?.getBoundingClientRect();
    if (!r || !r.width) r = { left: 0, top: 0, width: innerWidth, height: innerHeight };
    const n = eng.playerStatus(0)[10];
    // the frame's rectangle in the canvas (sharedoom_frame_rect: SDL's letterbox), in CSS pixels
    const m = eng.mod, fp = m._sharedoom_frame_rect ? m._sharedoom_frame_rect() >> 2 : 0;
    const f = fp ? m.HEAP32.subarray(fp, fp + 6) : null;
    const csx = f && f[4] ? r.width / f[4] : 1, csy = f && f[5] ? r.height / f[5] : 1;
    const frame = f && f[2] ? { x: r.left + f[0] * csx, y: r.top + f[1] * csy, w: f[2] * csx, h: f[3] * csy }
      : { x: r.left, y: r.top, w: r.width, h: r.height };
    return views.filter((v) => v < n).map((view) => {
      const p = m._sharedoom_view_geometry(view) >> 2;
      const g = m.HEAP32.subarray(p, p + 16);
      const kx = frame.w / (g[13] || 1), ky = frame.h / (g[14] || 1);
      // (Facing: player 2's view is drawn turned 180 degrees, its status bar on top: so is its board)
      const flip = view === 1 && n === 2 && !!this.app.current?.local?.facing;
      return { view, x: Math.round(frame.x + g[0] * kx), y: Math.round(frame.y + (g[1] + (flip ? g[5] : 0)) * ky),
        w: Math.round(g[2] * kx), h: Math.round((g[3] - g[5]) * ky), flip };
    });
  }

  // ---- names ------------------------------------------------------------------------------------
  /** A player slot's name: from the room online, the splitscreen setup, or the player's name. */
  slotName(d, slot) {
    const app = this.app;
    const room = app.netgame ? app.online?.room : null;
    const local = app.current?.local;
    const p = d.players[slot];
    const li = d.locals.indexOf(slot);
    let name;
    if (room) {
      const s = room.slots?.[slot];
      const m = s?.kind === 'human' ? room.members.find((x) => x.id === s.member) : null;
      name = s?.name || m?.name || (p.bot ? `Bot ${slot + 1}` : `Player ${slot + 1}`);
    } else if (p.bot) {
      name = `Bot ${slot + 1}`;
    } else if (local?.names?.[li >= 0 ? li : slot]) {
      name = local.names[li >= 0 ? li : slot];
    } else {
      name = li <= 0 ? this.o.settings?.().name || 'Player' : `Player ${slot + 1}`;
    }
    return String(name).slice(0, 16);
  }

  /** Tell the engine every player's name (its obituaries), when one changes. */
  sendNames() {
    const eng = this.app.engine;
    if (!eng?.running || this.app.state !== 'game') return;
    const d = eng.scoreboard();
    if (!d) return;
    if (this.namesFor !== eng) { this.namesFor = eng; this.sentNames = []; }
    d.players.forEach((p, slot) => {
      if (!p.ingame) return;
      const name = this.slotName(d, slot);
      if (this.sentNames[slot] !== name) { this.sentNames[slot] = name; eng.playerName(slot, name); }
    });
  }

  // ---- what the board shows -------------------------------------------------------------------
  describe(d) {
    const app = this.app;
    const room = app.netgame ? app.online?.room : null;
    const dm = d.deathmatch > 0;
    // (the big font has a hyphen now, built from E's bar)
    const mode = d.ctf ? 'CTF' : d.teams ? 'Team DM' : dm ? (d.deathmatch === 2 ? 'AltDeath' : 'Deathmatch') : d.netgame ? 'Co-op' : 'Single player';
    const info = [];
    // (short pieces: each one stays whole, a narrow board wraps between them)
    const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    if (d.ctf) { if (d.capturelimit) info.push(`Caps ${d.capturelimit}`); } else if (d.fraglimit && dm) info.push(`Frags ${d.fraglimit}`);
    if (d.timelimit) info.push(`${clock(Math.ceil(Math.max(0, d.timelimit * 60 * TICRATE - d.leveltime) / TICRATE))} left`);
    else info.push(`Time ${clock(Math.floor(d.leveltime / TICRATE))}`);
    if (room) info.push(`Room ${room.code}`);
    const lump = d.commercial ? `MAP${String(d.map).padStart(2, '0')}` : `E${d.episode}M${d.map}`;
    const rows = [];
    d.players.forEach((p, slot) => {
      if (!p.ingame) return;
      const li = d.locals.indexOf(slot);
      let ping = null;
      if (room) {
        const s = room.slots?.[slot];
        const m = s?.kind === 'human' ? room.members.find((x) => x.id === s.member) : null;
        if (m && !s.local && !p.bot && Number.isFinite(m.rtt)) ping = Math.round(m.rtt);
      }
      rows.push({
        slot, name: this.slotName(d, slot), bot: !!p.bot, frags: p.frags, deaths: p.deaths,
        kills: p.kills, items: p.items, secrets: p.secrets, dead: !p.alive && d.gamestate === 0, ping,
        you: li >= 0 ? (d.locals.filter((x) => x >= 0).length > 1 ? `P${li + 1}` : 'You') : '',
        team: d.teams ? p.team : -1, caps: p.captures || 0, flag: d.ctf ? p.carrying : 0,
      });
    });
    // team games: teams by score, their players under them
    let teams = null;
    if (d.teams) {
      teams = [0, 1, 2, 3].filter((t) => rows.some((r) => r.team === t))
        .map((t) => ({ team: t, score: d.teamScores[t], flag: d.ctf && t < 2 ? FLAG_STATE[d.flags[t]] || '' : '' }))
        .sort((a, b) => b.score - a.score || a.team - b.team);
      const order = teams.map((x) => x.team);
      rows.sort((a, b) => order.indexOf(a.team) - order.indexOf(b.team) || b.caps - a.caps || b.frags - a.frags || a.slot - b.slot);
    } else if (dm) rows.sort((a, b) => b.frags - a.frags || a.deaths - b.deaths || a.slot - b.slot);
    const leader = teams ? -1 : dm && rows.length > 1 && rows[0].frags > (rows[1]?.frags ?? -1e9) ? rows[0].slot : dm && rows.length === 1 ? rows[0].slot : -1;
    const leadTeam = teams && (teams.length === 1 || teams[0].score > teams[1].score) ? teams[0].team : -1;
    return {
      dm, mode, map: d.title || lump, info, leader, rows, teams, leadTeam, ctf: !!d.ctf,
      totals: [d.totalkills, d.totalitems, d.totalsecret], online: !!room,
    };
  }

  // ---- drawing --------------------------------------------------------------------------------
  // The pixel scale: the largest (in half steps, at most 2.5) at which the whole board fits.
  // Over the whole window it stays a compact strip at the top (about half the width and two
  // fifths of the height) where it can; a small screen gets more of it before the scale drops.
  // In a splitscreen view it may take most of the view.
  scales(space) {
    const min = devicePixelRatio >= 2 ? 0.5 : 1;
    const steps = [];
    for (let s = 2.5; s >= min; s -= 0.5) steps.push(s);
    const tries = [];
    if (space.whole) {
      // (the compact strip only with the tags beside the names)
      for (const s of steps) tries.push([s, space.w * 0.55, space.h * 0.4, true]);
      for (const s of steps) tries.push([s, space.w * 0.96, space.h * 0.9]);
    } else {
      for (const s of steps) tries.push([s, space.w * 0.94, space.h * 0.9]);
    }
    return tries;
  }

  render(b, spaces) {
    const t = this.app.themeData;
    if (!t) return;
    const out = [];
    for (const sp of spaces) {
      const wrap = document.createElement('div');
      wrap.className = 'sbview' + (sp.whole ? ' whole' : '');
      wrap.dataset.view = sp.view;
      Object.assign(wrap.style, { left: sp.x + 'px', top: sp.y + 'px', width: sp.w + 'px', height: sp.h + 'px' });
      if (sp.flip) wrap.style.transform = 'rotate(180deg)';
      out.push(wrap);
    }
    this.el.replaceChildren(...out);
    spaces.forEach((sp, i) => {
      const wrap = out[i];
      let fit = null;
      // (then tight: one small heading line, no faces, short rows; a short splitscreen view)
      for (const tight of [false, true]) {
        for (const [S, w, h, wide] of this.scales(sp)) {
          const built = this.build(b, S, w, { tight });
          if (!built || (wide && built.stack)) continue;
          wrap.replaceChildren(built.box);
          if (built.box.offsetHeight <= (tight ? sp.h - 4 * S : h)) { fit = built; break; }
        }
        if (fit) break;
      }
      if (!fit) {                 // nothing fits: the smallest, clipped by its space
        const tries = this.scales(sp);
        const [S] = tries[tries.length - 1];
        fit = this.build(b, S, sp.w * 0.98, { tight: true, force: true });
        if (fit) wrap.replaceChildren(fit.box);
      }
      if (fit) {
        wrap.style.setProperty('--s', fit.S);
        wrap.dataset.scale = fit.S;
      }
    });
  }

  /**
   * One board at pixel scale S, at most maxW CSS pixels wide, or null if its rows cannot fit
   * (force: build it anyway, names clipped; tight: the mode in small text on the map's line, no
   * faces, short rows). Widths come from the text canvases themselves.
   */
  build(b, S, maxW, { force = false, tight = false } = {}) {
    const t = this.app.themeData;
    const px = (c) => parseFloat(c.style.width) || 0;
    const txt = (s, color = 'white', k = 1) => clone(t.smallText(String(s).toUpperCase(), { color }), S * k);
    const cell = (cls, ...kids) => {
      const e = document.createElement('div');
      e.className = cls;
      e.append(...kids.filter(Boolean));
      return e;
    };
    const cols = b.ctf ? ['Caps', 'Frags', 'Deaths'] : b.dm ? ['Frags', 'Deaths'] : ['Kills', 'Items', 'Secret', 'Deaths'];
    if (b.online) cols.push('Ping');

    // the pieces, measured
    const heads = cols.map((c) => txt(c, 'gray', 0.75));      // column headings: a size down
    const totals = b.dm ? [] : [...b.totals.map((n) => txt('of ' + n, 'gray', 0.75)), null, ...(b.online ? [null] : [])];
    const player = txt('Player', 'gray');
    const rows = b.rows.map((r) => {
      const lead = r.slot === b.leader;
      const tags = [];
      if (r.bot) tags.push(txt('Bot', 'gold', 0.75));
      if (r.you) tags.push(txt(r.you, 'white', 0.75));
      if (lead) tags.push(txt('Leader', 'gold', 0.75));
      if (r.flag) tags.push(txt('Flag', TEAM_INK[r.flag - 1], 0.75));
      if (r.dead) tags.push(txt('Dead', 'red', 0.75));
      const nums = (b.ctf ? [r.caps, r.frags, r.deaths] : b.dm ? [r.frags, r.deaths] : [r.kills, r.items, r.secrets, r.deaths]).map((n) => txt(n, lead ? 'gold' : 'white'));
      if (b.online) nums.push(r.ping == null ? null : txt(r.ping, 'gray'));
      return { r, lead, name: txt(r.name, lead ? 'gold' : 'white'), tags, nums };
    });
    // team lines: the team's name (and its flag), its score in the first column
    const teamLines = (b.teams || []).map((x) => {
      const lead = x.team === b.leadTeam;
      return { x, lead, name: txt(TEAMS[x.team][1], TEAM_INK[x.team]), tags: x.flag ? [txt(x.flag, x.flag === 'Home' ? 'gray' : 'gold', 0.75)] : [],
        nums: [txt(x.score, lead ? 'gold' : 'white'), ...cols.slice(1).map(() => null)] };
    });
    const gap = 3 * S, numPad = 2 * S, tagGap = 3 * S, nameGap = 5 * S;
    const colW = cols.map((_, i) => Math.ceil(Math.max(px(heads[i]), totals[i] ? px(totals[i]) : 0,
      ...[...rows, ...teamLines].map((x) => (x.nums[i] ? px(x.nums[i]) : 0))) + numPad + S));
    const tagsW = (x) => x.tags.reduce((s, c) => s + px(c), 0) + tagGap * Math.max(0, x.tags.length - 1);
    const nameSide = Math.max(px(player), ...[...rows, ...teamLines].map((x) => px(x.name) + (x.tags.length ? nameGap + tagsW(x) : 0)));
    const nameStack = Math.max(px(player), ...[...rows, ...teamLines].map((x) => Math.max(px(x.name), tagsW(x))));
    const chrome = 12 * S + S;                                // frame and padding, both sides; row padding
    const numsW = gap * cols.length + colW.reduce((s, w) => s + w, 0) + chrome;
    let faceW = tight ? 0 : 18 * S;
    let fixed = faceW + (faceW ? gap : 0) + numsW;
    // the heading: the mode and map on one line, then the limits / time / room; pieces stay whole
    const mode = tight ? txt(b.mode, 'red') : clone(t.bigText(b.mode), S * 0.6), map = txt(b.map, 'gold');
    const info = b.info.map((s) => txt(s, 'gray'));
    const headMin = Math.max(px(mode), px(map), ...info.map(px)) + chrome;
    const headLine = Math.max(px(mode) + nameGap + px(map), info.reduce((s, c) => s + px(c), 0) + 6 * S * (info.length - 1)) + chrome;

    let stack = false, width = Math.max(fixed + nameSide, headMin);
    if (width > maxW) { stack = true; width = Math.max(fixed + nameStack, headMin); }
    if (width > maxW && faceW) { faceW = 0; fixed = numsW; width = Math.max(fixed + nameStack, headMin); }   // (no faces)
    if (width > maxW && !force) return null;
    width = Math.min(maxW, Math.max(width, headLine));     // (room for the heading on two lines)

    const box = cell('dbox board' + (b.dm ? ' dm' : ' coop') + (stack ? ' stack' : '') + (faceW ? '' : ' noface') + (tight ? ' tight' : ''));
    box.dataset.mode = b.mode;
    box.style.setProperty('--s', S);
    box.style.width = Math.floor(width) + 'px';
    const tmpl = `${faceW ? faceW + 'px ' : ''}minmax(0, 1fr) ${colW.map((w) => w + 'px').join(' ')}`;
    box.append(tight ? cell('bhead', cell('bline info', mode, map, ...info))
      : cell('bhead', cell('bline', mode, map), info.length ? cell('bline info', ...info) : null));
    const grid = cell('bgrid');
    const line = (cls, ...kids) => { const e = cell('brow ' + cls, ...kids); e.style.gridTemplateColumns = tmpl; return e; };
    const blank = () => (faceW ? cell('bc face') : null);
    grid.append(line('hdr', blank(), cell('bc name', player), ...heads.map((h) => cell('bc num', h))));
    if (!b.dm) grid.append(line('hdr tot', blank(), cell('bc name'), ...totals.map((h) => cell('bc num', h))));
    let lastTeam = -1;
    for (const x of rows) {
      if (x.r.team >= 0 && x.r.team !== lastTeam) {
        // the team's line before its players
        lastTeam = x.r.team;
        const tl = teamLines.find((y) => y.x.team === x.r.team);
        if (tl) {
          tl.tags.forEach((c) => c.classList.add('tag'));
          const row = line('team' + (tl.lead ? ' lead' : ''), blank(), cell('bc name', tl.name, tl.tags.length ? cell('btags', ...tl.tags) : null),
            ...tl.nums.map((n) => cell('bc num', n)));
          row.dataset.team = tl.x.team;
          row.dataset.score = tl.x.score;
          if (tl.x.flag) row.dataset.flag = tl.x.flag;
          row.style.setProperty('--pc', TEAM_COLOURS[tl.x.team][0]);
          row.style.setProperty('--pd', TEAM_COLOURS[tl.x.team][1]);
          grid.append(row);
        }
      }
      const [light, dark] = x.r.team >= 0 ? TEAM_COLOURS[x.r.team] : this.colours(x.r.slot);
      const f = this.face(x.r.team >= 0 ? TEAM_FACE[x.r.team] : x.r.slot);
      const mug = f ? clone(f, S * 0.5) : null;
      if (mug) mug.className = 'mug';
      x.tags.forEach((c) => c.classList.add('tag'));
      const row = line('player' + (x.lead ? ' lead' : '') + (x.r.you ? ' you' : ''),
        faceW ? cell('bc face', mug) : null, cell('bc name', x.name, x.tags.length ? cell('btags', ...x.tags) : null),
        ...x.nums.map((n) => cell('bc num', n)));
      row.dataset.slot = x.r.slot;
      row.dataset.frags = x.r.frags;
      if (x.r.team >= 0) row.dataset.team = x.r.team;
      if (x.r.flag) row.dataset.flag = x.r.flag;
      row.style.setProperty('--pc', light);
      row.style.setProperty('--pd', dark);
      grid.append(row);
    }
    box.append(grid);
    return { box, S, stack };
  }

  face(slot) {
    const st = this.app.gameWads;
    if (!st) return null;
    let per = this.faces.get(st);
    if (!per) this.faces.set(st, (per = []));
    if (per[slot] !== undefined) return per[slot];
    const face = st.patch('STFST01');
    const back = st.patch('STFB' + slot);
    if (!face) return (per[slot] = null);
    const c = document.createElement('canvas');
    c.width = back ? back.width : face.width;
    c.height = back ? back.height : face.height;
    const g = c.getContext('2d');
    if (back) g.drawImage(toCanvas(back), 0, 0);
    g.drawImage(toCanvas(face), back ? back.left - face.left : 0, back ? back.top - face.top : 0);
    return (per[slot] = c);
  }

  colours(slot) {
    const p = this.app.gameWads?.lump('PLAYPAL');
    if (!p) return FALLBACK[slot];
    const css = (i) => `rgb(${p[i * 3]},${p[i * 3 + 1]},${p[i * 3 + 2]})`;
    return [css(RANGES[slot] + 3), css(RANGES[slot] + 10)];
  }

}
