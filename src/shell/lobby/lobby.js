// The online lobby: one screen of Doom boxes (menu.js `panels`).
//
//   players   the four slots in the players' colours, status bar faces, host, ready, ping
//   chat      the room's chat log and a line to type in
//   map       the chosen map's automap, drawn from the WADs
//   room      the code, Copy link, the WADs tab
//   settings  the game: IWAD, episode, map, mode, skill, bots, rules, privacy (host edits)
//   buttons   Start / Ready / Join game / Options / Leave
//
// Wide windows get three columns, phones one or two (the menu scrolls).

import { clone } from '../theme.js';
import { SKILLS, iwadInfo } from '../catalog.js';
import { BOT_SKILLS, RULE_DEFAULTS, TEAMS, TEAM_COLOURS, isTeamMode, teamsOf, slotTeams } from '../rules.js';
import { rulesItems } from '../screens-rules.js';
import { assets, PLAYER_RAMPS } from './assets.js';
import { splitscreenAvailable } from '../screens-local.js';
import { mapLines, drawMap } from './automap.js';
import {
  MODES, ACCESS, RULE_MODE, iwadOptions, iwadValue, episodeOptions, mapOptions, mapLump, gameTitle,
  withIwad, withEpisode, withMap,
} from './game.js';
import { ML_SHA1 } from '../../wads/mldata.js';

/** The room's four slots; rooms without a slot list get one from their members. */
export function slotsOf(room) {
  if (Array.isArray(room?.slots)) return room.slots.slice(0, 4);
  const out = [];
  for (const m of room?.members || []) {
    for (let l = 0; l < Math.max(1, m.players || 1); l++) out.push({ kind: 'human', member: m.id, local: l, name: m.name });
  }
  let bots = room?.botQuota || 0;
  while (out.length < 4) out.push(bots-- > 0 ? { kind: 'bot', member: null, local: 0, name: '' } : { kind: 'empty', member: null, local: 0, name: '' });
  return out.slice(0, 4);
}

/** Team games: each slot's team (people's choices, bots on the smallest team). */
export function teamsOfRoom(room, mode) {
  const slots = slotsOf(room);
  return slotTeams(mode, slots.map((s) => (s.kind === 'human' ? s.team : null)), slots.map((s) => s.kind !== 'human'));
}

// the status bar face background of a team (STFB0-3: green, gray, brown, red)
const TEAM_FACE = [3, 1, 0, 2];

/** Who a slot is, for people: "Vio", "Vio (2)" for a splitscreen guest, "Bot 3". */
export function slotName(room, slot, i) {
  if (slot.kind === 'bot') return slot.name || `Bot ${i + 1}`;
  if (slot.kind !== 'human') return '';
  const m = room.members.find((x) => x.id === slot.member);
  const base = m?.name || slot.name || 'Player';
  return m && (m.players || 1) > 1 ? `${base} (${(slot.local || 0) + 1})` : slot.name && !m ? slot.name : base;
}

const SHORT_IWAD = { doom1: 'Doom SW', freedoom1: 'Freedoom 1', freedoom2: 'Freedoom 2', freedm: 'FreeDM', doom: 'Doom',
  doom2: 'Doom II', plutonia: 'Plutonia', tnt: 'TNT', chex: 'Chex Quest' };

/**
 * @param {object} L  the online screens' state and actions (screens-online.js):
 *   app, net, ui, draft() (the host's game), setGame(game), setBots(n), setAccess(a, pw),
 *   start(), ready(on), joinGame(), leave(), copyLink(), options(), openWads(), kick(member), sound(name),
 *   startProblem()
 */
export function lobbyScreen(L) {
  const { app, net, ui } = L;
  const mapCache = { key: '', canvas: null, lines: 0 };

  const layoutOf = () => {
    const w = innerWidth, h = innerHeight;
    const s3 = Math.floor(Math.min(w / 640, h / 330));
    if (s3 >= 2) return { name: 'lobby3', S: Math.min(4, s3) };
    if (w >= 800) return { name: 'lobby2', S: 2 };
    return { name: 'lobby1', S: 2 };
  };
  // panel widths inside the frames, in Doom pixels (for wrapping and the map)
  const innerOf = (lay, id) => {
    if (lay.name === 'lobby3') return { players: 196, chat: 196, map: 150, room: 150, settings: 196, buttons: 360 }[id];
    if (lay.name === 'lobby2') return Math.floor((innerWidth / lay.S - 60) / 2) - 4;
    return Math.floor(innerWidth / lay.S) - 34;
  };

  const screen = {
    get title() { return net.room?.name || 'Lobby'; },
    layout: () => (screen._lay = layoutOf()).name,
    scale: () => layoutOf().S,
    hint: 'ENTER SELECT - ESC LEAVE',
    onBack: () => { L.leave(); return true; },
    panels: () => {
      const room = net.room;
      const lay = layoutOf();
      if (!room) return [{ id: 'players', items: [{ type: 'para', text: 'Connecting...', color: 'gray', center: true }] }];
      return [
        { id: 'players', title: `Players ${slotsOf(room).filter((s) => s.kind === 'human').length}/4`, inner: innerOf(lay, 'players'), items: playerItems(room) },
        { id: 'buttons', row: true, inner: innerOf(lay, 'buttons'), items: buttonItems(room) },
        { id: 'chat', title: 'Chat', cls: 'chatbox', inner: innerOf(lay, 'chat'), items: chatItems(room, innerOf(lay, 'chat')) },
        { id: 'map', title: 'Map', inner: innerOf(lay, 'map'), items: mapItems(room, innerOf(lay, 'map')) },
        { id: 'room', title: 'Room', tag: ACCESS.find(([a]) => a === room.access)?.[1] || '', row: true, cls: 'roombox', inner: innerOf(lay, 'room'), items: roomItems(room) },
        { id: 'settings', title: 'Game', inner: innerOf(lay, 'settings'), items: settingItems(room) },
      ];
    },
  };

  const shown = () => (net.isHost ? L.draft() : net.room.game) || L.draft();

  // ---- players -----------------------------------------------------------------------------------
  // Splitscreen online: this page's players join in a free (or bot's) slot and leave again from
  // the player list; not while a game runs.
  const myPlayers = (room) => room.members.find((x) => x.id === net.you)?.players || ui.localPlayers || 1;
  const setMyPlayers = (n) => { ui.localPlayers = n; net.setPlayers?.(n); };

  function playerItems(room) {
    const game = room.game;
    const slots = slotsOf(room);
    const canChange = !room.inGame;
    const firstFree = canChange ? slots.findIndex((s) => s.kind !== 'human') : -1;
    const mode = shown()?.mode;
    const teams = isTeamMode(mode) ? teamsOfRoom(room, mode) : null;
    const rows = slots.map((slot, i) => {
      const m = slot.kind === 'human' ? room.members.find((x) => x.id === slot.member) : null;
      const kickable = net.isHost && m && m.id !== net.you && !slot.local;
      const mineExtra = canChange && m && m.id === net.you && slot.local > 0;
      const join = i === firstFree && splitscreenAvailable();   // (another local player: not on phones)
      return {
        type: 'custom', cls: 'pslot-row',
        run: kickable ? () => L.kick(m)
          : mineExtra ? () => setMyPlayers(Math.max(1, myPlayers(room) - 1))
            : join ? () => setMyPlayers(Math.min(4, myPlayers(room) + 1)) : undefined,
        render: ({ t, S, sel }) => slotBar(t, S, sel, room, game, slot, i, m, join ? 'join' : mineExtra ? 'remove' : null, teams?.[i]),
      };
    });
    // team games: this page's players pick their teams (bots fill the smallest team)
    if (teams && canChange) {
      const mine = slots.map((s, i) => (s.kind === 'human' && s.member === net.you ? i : -1)).filter((i) => i >= 0);
      for (const i of mine) {
        const l = slots[i].local || 0;
        rows.push({
          type: 'choice', label: mine.length > 1 ? `Team ${l + 1}` : 'Team', id: 'team-' + l, options: teamsOf(mode),
          get: () => teamsOfRoom(net.room, shown()?.mode)[i] ?? 0,
          set: (v) => net.setTeam?.(l, v),
        });
      }
    }
    return rows;
  }

  function slotBar(t, S, sel, room, game, slot, i, m, action = null, team = undefined) {
    const bar = document.createElement('div');
    bar.className = 'pslot ' + slot.kind + (sel ? ' sel' : '');
    bar.dataset.slot = i;
    bar.dataset.kind = slot.kind;
    const teamed = Number.isInteger(team) && slot.kind !== 'empty';
    if (teamed) bar.dataset.team = team;
    const [light, dark] = teamed ? TEAM_COLOURS[team] : assets.colours(game, i);
    bar.style.setProperty('--pc', light);
    bar.style.setProperty('--pd', dark);
    const faceBox = document.createElement('div');
    faceBox.className = 'face';
    if (slot.kind !== 'empty') {
      const face = assets.face(game, teamed ? TEAM_FACE[team] : i);
      if (face) { const f = clone(face, S); f.className = 'mug'; faceBox.append(f); }
    }
    const info = document.createElement('div');
    info.className = 'pinfo';
    const top = document.createElement('div');
    top.className = 'pname';
    const txt = (s, color) => clone(t.smallText(String(s).toUpperCase(), { color }), S);
    if (slot.kind === 'empty') top.append(txt('Open', 'gray'));
    else top.append(txt(slotName(room, slot, i), 'white'));
    if (m && m.id === room.host && !slot.local) top.append(crown(S));
    const tags = document.createElement('div');
    tags.className = 'ptags';
    if (teamed) tags.append(txt(TEAMS[team][1], ['red', 'blue', 'green', 'gold'][team]));
    if (slot.kind === 'bot') tags.append(txt('Bot', 'gold'));
    if (action === 'join') tags.append(txt('+ Join', 'green'));
    if (action === 'remove') tags.append(txt('- Remove', 'red'));
    if (m) {
      if (m.id === room.host) tags.append(txt('Host', 'gold'));
      else tags.append(m.ready ? txt('Ready', 'green') : txt('Not ready', 'gray'));
      if (m.id === net.you && !slot.local) tags.append(txt('You', 'white'));
      if (m.missing?.iwad) { const x = txt('No IWAD', 'red'); x.classList.add('noiwad'); tags.append(x); }
      // (the Master Levels are retail: a member without them has to add their own)
      else if (m.missing?.wads?.includes(ML_SHA1)) { const x = txt('No WADs', 'red'); x.classList.add('noiwad'); tags.append(x); }
      else if (m.missing?.wads?.length) tags.append(txt('Getting WADs', 'gold'));
      if (m.connected === false) tags.append(txt('...', 'gray'));
      if (Number.isFinite(m.rtt) && !slot.local) tags.append(txt(`${Math.round(m.rtt)}ms`, 'gray'));
    }
    info.append(top, tags);
    bar.append(faceBox, info);
    return bar;
  }

  // ---- chat --------------------------------------------------------------------------------------
  function chatItems(room, inner) {
    return [
      { type: 'custom', render: ({ t, S }) => chatLog(t, S, inner) },
      {
        type: 'text', label: '>', wide: true, cls: 'chatline', max: 120, placeholder: 'Say something',
        get: () => ui.chatDraft || '', set: (v) => { ui.chatDraft = v; },
        submit: (v) => L.chat(v),
      },
    ];
  }

  function chatLog(t, S, inner) {
    const box = document.createElement('div');
    box.className = 'chatlog';
    for (const e of ui.chat) {
      const name = e.name ? `${e.name}: ` : '';
      const lines = app.menu.wrap(t, name + e.text, inner);
      lines.forEach((line, k) => {
        const row = document.createElement('div');
        row.className = 'cline' + (e.system ? ' sys' : '');
        let rest = line.toUpperCase();
        if (k === 0 && name && rest.startsWith(name.trim().toUpperCase())) {
          row.append(clone(t.smallText(name.toUpperCase(), { color: e.slot >= 0 ? PLAYER_RAMPS[e.slot] : 'gold' }), S));
          rest = rest.slice(name.length);
        }
        if (rest) row.append(clone(t.smallText(rest, { color: e.system ? 'gray' : 'white' }), S));
        box.append(row);
      });
    }
    // newest at the bottom, in view
    requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
    return box;
  }

  // ---- map preview -------------------------------------------------------------------------------
  function mapItems(room, inner) {
    const g = shown();
    return [
      { type: 'custom', render: ({ S }) => mapCanvas(g, inner, S) },
      { type: 'para', text: g.mapName || '', color: 'gold', center: true },
    ];
  }

  function mapCanvas(g, inner, S) {
    const W = inner * 2, H = Math.round(inner * 1.3);
    const stack = assets.game(g);
    const lump = mapLump(g);
    const key = `${W}x${H}|${lump}|${stack ? 'ready' : 'wait'}|${(g.wads || []).map((w) => w.sha1 || w.bundled).join(',')}|${g.iwad}`;
    if (mapCache.key !== key) {
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      mapCache.lines = stack && lump ? drawMap(c, mapLines(stack, lump), stack.palette()) : drawMap(c, null, null);
      mapCache.canvas = c;
      mapCache.key = key;
    }
    const out = clone(mapCache.canvas);
    out.className = 'automap';
    out.dataset.lines = mapCache.lines;
    out.style.width = inner * S + 'px';
    out.style.height = (H / 2) * S + 'px';
    ui.mapLinesDrawn = mapCache.lines;
    return out;
  }

  // ---- room: code, link, WADs --------------------------------------------------------------------
  function roomItems(room) {
    const g = shown();
    const extra = (g.wads || []).filter((w) => !w.episode);
    // (a local game: found on the network or nearby, never by code)
    const localName = L.local?.();
    return [
      localName ? { type: 'para', text: `${localName} game`, color: 'gold', center: true } : {
        type: 'custom', cls: 'code-row',
        render: ({ t, S }) => {
          const d = document.createElement('div');
          d.className = 'roomcode';
          // (the HUD font: one consistent glyph for every letter and digit, unlike the menu font's)
          d.append(clone(t.smallText(room.code || net.code || '', { color: 'red' }), S * 2));
          return d;
        },
      },
      // (a row box: the code centred, Copy link and WADs... side by side; the privacy beside the title)
      ...(localName ? [] : [{ type: 'action', label: ui.copied ? 'Link copied' : 'Copy link', run: () => L.copyLink() }]),
      ...(net.isHost ? [{ type: 'action', label: 'WADs...', run: () => L.openWads() }] : []),
      // the room's WADs; the host takes one out with its minus button
      ...(extra.length && net.isHost
        ? extra.map((w) => ({ type: 'action', label: (w.title || w.name).slice(0, 18), value: '-', id: 'wad-' + w.sha1, run: () => L.removeWad(w.sha1) }))
        : extra.length ? [{ type: 'para', text: extra.map((w) => w.title || w.name).join(', '), color: 'white', center: true }] : []),
    ];
  }

  // ---- settings ----------------------------------------------------------------------------------
  function settingItems(room) {
    const host = net.isHost;
    const g = shown();
    const ro = !host;
    const family = app.theme()?.name === 'doom' ? 'doom' : 'freedoom';
    const dd = (label, options, get, set, short) => ({ type: 'dropdown', label, options, get, set, short, readonly: ro });
    const items = [
      dd('Game', iwadOptions(L.libraryIwads(), g), () => iwadValue(g), (v) => {
        const [id, sha1] = v.split(':');
        L.setGame(withIwad(L.draft(), id, sha1 || null));
      }, (v) => SHORT_IWAD[String(v).split(':')[0]] || gameTitle(g)),
      dd('Episode', episodeOptions(g), () => g.episode, (v) => L.setGame(withEpisode(L.draft(), v)),
        (v, o) => (!o ? v : o[1] === gameTitle(g) ? SHORT_IWAD[g.iwad] || o[1] : o[1].replace(/ by .*$/, ''))),
      dd('Map', mapOptions(g), () => g.map, (v) => L.setGame(withMap(L.draft(), v)), () => mapLump(g) || ''),
      dd('Mode', MODES, () => g.mode, (v) => L.setGame({ ...L.draft(), mode: v, monsters: v === 'coop' })),
      dd('Skill', SKILLS.map((s, i) => [i, s[family]]), () => g.skill, (v) => L.setGame({ ...L.draft(), skill: v })),
      dd('Bots', [0, 1, 2, 3].map((n) => [n, n ? String(n) : 'None']), () => (host ? L.bots() : room.botQuota ?? 0), (v) => L.setBots(v)),
      dd('Bot skill', BOT_SKILLS, () => g.rules?.botskill ?? 1, (v) => L.setGame({ ...L.draft(), rules: { ...L.draft().rules, botskill: v } })),
      dd('Monsters', [[true, 'On'], [false, 'Off']], () => g.monsters !== false, (v) => L.setGame({ ...L.draft(), monsters: v })),
      // (the start: everyone ready first, or the host's call)
      dd('Start', [[true, 'Everyone ready'], [false, "Host's call"]], () => room?.readyUp !== false, (v) => L.setReadyUp(v)),
    ];
    // (rules the room has not sent show their defaults, never "?")
    const rules = () => ({ ...RULE_DEFAULTS, ...(shown().rules || {}), mode: RULE_MODE[shown().mode] || 'coop' });
    const change = (patch) => L.setGame({ ...L.draft(), rules: { ...L.draft().rules, ...patch } });
    for (const it of rulesItems(rules, change, { mode: false, maxBots: 0, online: true })) {
      if (it.type === 'choice') items.push({ ...it, type: 'dropdown', readonly: ro });
      else if (it.type === 'heading') items.push(it);
      else items.push({ ...it, readonly: ro });
    }
    items.push({ type: 'heading', label: 'Room', left: true });
    items.push(dd('Privacy', L.local?.() ? ACCESS.filter(([a]) => a !== 'invite') : ACCESS, () => (host ? ui.access || room.access : room.access), (v) => L.setAccess(v)));
    if (host && (ui.access || room.access) === 'password') {
      items.push({ type: 'text', label: 'Password', max: 16, get: () => ui.password || '', set: (v) => { ui.password = v; L.setAccess('password', v); } });
    }
    return items;
  }

  // ---- buttons -----------------------------------------------------------------------------------
  function buttonItems(room) {
    const items = [];
    const inGame = room.inGame ?? room.phase === 'playing';
    if (inGame && !ui.playing) items.push({ type: 'action', label: 'Join game', run: () => L.joinGame() });
    if (!inGame && net.isHost) {
      const why = L.startProblem();
      items.push({ type: 'action', label: 'Start', disabled: !!why, run: () => L.start() });
    }
    // (no Ready where the host starts whenever they like)
    if (!net.isHost && room?.readyUp !== false) items.push({ type: 'toggle', label: 'Ready', get: () => !!net.me?.ready, set: (v) => L.ready(v) });
    items.push({ type: 'action', label: 'Options', id: 'lobby-options', run: () => L.options() });
    items.push({ type: 'action', label: 'Leave', run: () => L.leave(true) });
    const lines = [];
    if (net.isHost && !inGame && L.startProblem()) lines.push({ text: L.startProblem(), color: 'gray', cls: 'why' });
    if (inGame && !ui.playing) lines.push({ text: 'A game is under way: you can drop in.', color: 'gray' });
    if (!inGame && !net.isHost && room?.readyUp === false) lines.push({ text: 'The host starts the game.', color: 'gray' });
    if (ui.progress) lines.push({ text: ui.progress, color: 'gold' });
    if (ui.status) lines.push({ text: ui.status, color: 'red' });
    for (const l of lines) items.push({ type: 'para', text: l.text, color: l.color, center: true });
    return items;
  }

  screen.mapCache = mapCache;
  return screen;
}

/** A small gold crown for the host (drawn here, not taken from any game). */
function crown(S) {
  const c = document.createElement('canvas');
  const rows = ['1.1.1', '11111', '11111', '22222'];
  c.width = 5; c.height = 4;
  const g = c.getContext('2d');
  rows.forEach((r, y) => [...r].forEach((ch, x) => {
    if (ch === '.') return;
    g.fillStyle = ch === '1' ? '#f0c040' : '#b8740c';
    g.fillRect(x, y, 1, 1);
  }));
  c.className = 'crown';
  c.style.width = 5 * S + 'px';
  c.style.height = 4 * S + 'px';
  return c;
}

export { iwadInfo, gameTitle };
