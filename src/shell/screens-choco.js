// Multiplayer > Chocolate Doom Servers: the public Chocolate Doom servers (Chocolate, Crispy,
// Woof...; the master server's list through ShareDoom's UDP relay, src/online/choco.js), a game
// setup screen for an empty server (we become its controller), and our own lobby screen for the
// server's waiting room. The protocol is Chocolate's own (engine -sdchoco, doom/d_net.c): the
// engine connects as soon as the WADs are chosen (the server compares their SHA-1), waits in the
// server's lobby and starts when the server's GAMESTART arrives. No bots, no ShareDoom rules.
//
// Rows: name, status, players, ping, "seen for" (since the relay first saw the server: Chocolate
// servers do not report their uptime), game. The user's server (PIN) is pinned first.

import { clone, snapScale } from './theme.js';
import { IWADS, iwadById, iwadInfo, SKILLS } from './catalog.js';
import { library, iwadGame, engineFile } from '../wads/library.js';
import { wadBytes } from '../storage/wads.js';
import { assets } from './lobby/assets.js';
import {
  Relay, fetchServers, queryServer, PIN, MISSION, STATE, MODE, PACKET, iwadMode, since, parseFlags, validAddr, wadChecksum,
} from '../online/choco.js';

const CFG_KEY = 'sharedoom.choco';
const ADDR_KEY = 'sharedoom.chocoAddrs';
const REQUERY_MS = 5000;        // a server answered this recently is not asked again on a refresh
const MODES = [['coop', 'Co-op'], ['dm', 'Deathmatch'], ['altdeath', 'AltDeath']];
const MODE_NAME = Object.fromEntries(MODES);
const FLAGS = [['nomonsters', 'No monsters'], ['fast', 'Fast monsters'], ['respawn', 'Respawn monsters'], ['avg', 'AVG (20 min)'], ['oldsync', 'Old sync']];
// The bundled IWAD whose art stands in for a server's game (thumbnail, faces)
const STOCK = { 0: 'doom1', 1: 'freedoom2', 2: 'freedoom2', 3: 'freedoom2', 4: 'freedoom1' };

function loadJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch (e) { return fallback; }
}
const saveJson = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* private mode */ } };

function loadCfg() {
  const d = loadJson(CFG_KEY, {}) || {};
  const int = (v, lo, hi, def) => (Number.isInteger(v) && v >= lo && v <= hi ? v : def);
  return {
    iwad: typeof d.iwad === 'string' ? d.iwad : 'b:freedoom2',
    pwads: Array.isArray(d.pwads) ? d.pwads.filter((x) => typeof x === 'string') : [],
    episode: int(d.episode, 1, 4, 1), map: int(d.map, 1, 32, 1),
    mode: MODE_NAME[d.mode] ? d.mode : 'dm', skill: int(d.skill, 0, 4, 2),
    nomonsters: !!d.nomonsters, fast: !!d.fast, respawn: !!d.respawn, avg: !!d.avg, oldsync: !!d.oldsync,
    timer: typeof d.timer === 'string' ? d.timer : '', dup: typeof d.dup === 'string' ? d.dup : '',
    extratics: typeof d.extratics === 'string' ? d.extratics : '', extra: typeof d.extra === 'string' ? d.extra : '',
  };
}

export function chocoScreens(app, S, { back }) {
  const st = {
    list: null,          // the relay's servers (null: loading)
    error: '',
    rows: new Map(),     // addr -> our query result { info, ping, error }
    asked: new Map(),    // addr -> when we last asked it
    extra: loadJson(ADDR_KEY, []).filter(validAddr).slice(0, 12),
    addr: '',
    status: '',
    relay: null,         // the list's own relay socket (pings)
  };
  const ui = { session: null, st };
  app.choco = ui;                      // (tests)
  const rerender = () => app.menu.render();
  // ping replies arrive in a burst (a few dozen servers): one redraw for all of them, at most
  // every 200 ms and only while the list is showing, so the game behind does not stutter
  let soon = 0;
  const rerenderSoon = () => {
    if (soon) return;
    soon = setTimeout(() => { soon = 0; if (app.menu.screen === listScreen) rerender(); }, 200);
  };
  const P = (text, color = 'gray') => ({ type: 'para', text, center: true, color });
  const narrow = () => innerWidth < 640;

  // ---- the server list ---------------------------------------------------------------------
  let listScreen = null;

  async function listRelay() {
    if (st.relay && !st.relay.closed) return st.relay.open();
    st.relay = new Relay();
    st.relay.onClose = () => { st.relay = null; };
    return st.relay.open();
  }

  async function refresh() {
    st.list = null;
    st.error = '';
    rerender();
    try {
      const j = await fetchServers();
      st.list = j.servers || [];
    } catch (e) {
      st.list = [];
      st.error = 'Relay not reachable.';
    }
    rerender();
    let relay;
    try { relay = await listRelay(); } catch (e) { st.error = 'Relay not reachable.'; rerender(); return; }
    // Each server once: the pinned one (or one added by hand) is often in the list already under
    // its IP (the relay names it as the entry's alias), and two queries to one server under two
    // names were one answer short. And not again within a few seconds of the last answer, so
    // refreshing quickly does not flood a server.
    const known = new Set(st.list.flatMap((s) => [s.addr, s.alias].filter(Boolean)));
    const addrs = new Set(st.list.map((s) => s.addr));
    for (const a of [...st.extra, PIN.addr]) if (!known.has(a)) addrs.add(a);
    const now = performance.now();
    for (const addr of addrs) {
      if (st.rows.has(addr) && now - (st.asked.get(addr) || -1e9) < REQUERY_MS) continue;
      st.asked.set(addr, now);
      queryServer(relay, addr).then((r) => { st.rows.set(addr, r); }, (e) => {
        st.rows.set(addr, { error: e.message === 'denied' ? 'Not allowed by relay' : 'No answer' });
      }).then(rerenderSoon);
    }
  }

  /** Every server: the relay's list with our own query results, the pinned one first. */
  function servers() {
    const out = new Map();
    for (const s of st.list || []) out.set(s.addr, { ...s });
    for (const addr of [PIN.addr, ...st.extra]) {
      const dup = [...out.values()].some((s) => s.addr === addr || s.alias === addr);
      if (!dup && st.rows.has(addr)) out.set(addr, { addr, firstSeen: null });
    }
    const list = [...out.values()].map((s) => {
      const r = st.rows.get(s.addr) || (s.alias && st.rows.get(s.alias));
      const q = r?.info;
      const merged = q ? { ...s, name: q.name, state: q.state, players: q.players, max: q.max, gamemode: q.gamemode,
        gamemission: q.gamemission, version: q.version } : s;
      merged.ping = r?.ping ?? null;
      merged.error = r && !q ? r.error : '';
      merged.pinned = !!(s.pinned || s.addr === PIN.addr || s.alias === PIN.addr || (PIN.name && merged.name === PIN.name));
      merged.extra = st.extra.includes(s.addr);
      return merged;
    }).filter((s) => s.name !== undefined || s.error);
    list.sort((a, b) => (b.pinned - a.pinned) || ((b.players || 0) - (a.players || 0)) || String(a.name || a.addr).localeCompare(String(b.name || b.addr)));
    return list;
  }

  const statusOf = (s) => (s.error ? ['Offline', 'gray'] : s.state === STATE.IN_GAME ? ['In game', 'gold'] : s.state === STATE.STARTING ? ['Starting', 'gold']
    : s.players > 0 ? ['Waiting', 'green'] : ['Empty', 'gray']);
  const gameOf = (s) => (s.players > 0 && s.gamemode !== MODE.INDETERMINED ? MISSION[s.gamemission] || 'Unknown' : 'Any game');
  const shortVersion = (v) => String(v || '').replace(/ Doom/, '');

  ui.list = () => (listScreen = {
    title: 'Chocolate Doom',
    id: 'choco-list',
    layout: () => (narrow() ? 'find find1' : 'find'),
    scale: () => (narrow() ? 2 : Math.max(2, Math.min(4, Math.floor(Math.min(innerWidth / 470, innerHeight / 300))))),
    panels: () => {
      const list = st.list === null ? [] : servers();
      return [
        {
          id: 'controls', row: true, items: [
            { type: 'text', label: 'Address', max: 64, placeholder: 'host:port', get: () => st.addr, set: (v) => { st.addr = v.trim(); },
              submit: (v) => addAddr(v) },
            { type: 'action', label: 'Add', run: () => addAddr(st.addr) },
            { type: 'action', label: 'Refresh', run: refresh },
          ],
        },
        {
          id: 'rooms', items: [
            ...(st.list === null ? [P('Looking for servers...')] : []),
            ...(st.list !== null && !list.length ? [P(st.error || 'No servers found.', st.error ? 'red' : 'gray')] : []),
            ...list.map((s) => row(s)),
            ...(st.status ? [P(st.status, 'red')] : []),
          ],
        },
      ];
    },
  });

  function addAddr(v) {
    v = String(v || '').trim().toLowerCase();
    if (!validAddr(v)) { st.status = 'Use host:port, e.g. example.org:2342.'; rerender(); return; }
    st.status = '';
    if (!st.extra.includes(v)) st.extra = [v, ...st.extra].slice(0, 12);
    saveJson(ADDR_KEY, st.extra);
    st.addr = '';
    listRelay().then((relay) => queryServer(relay, v)).then((r) => st.rows.set(v, r), (e) => {
      st.rows.set(v, { error: e.message === 'denied' ? 'Not allowed by relay' : 'No answer' });
    }).then(rerender);
    rerender();
  }

  function row(s) {
    const [status, scolor] = statusOf(s);
    return {
      type: 'custom', cls: 'room-row choco-row', addr: s.addr,
      run: () => pick(s),
      render: ({ t, S, sel }) => {
        const txt = (x, color) => clone(t.smallText(String(x).toUpperCase(), { color }), S);
        const el = document.createElement('div');
        el.className = 'roomcard choco' + (sel ? ' sel' : '') + (s.pinned ? ' pinned' : '');
        el.dataset.addr = s.addr;
        el.dataset.status = status.toLowerCase();
        const th = document.createElement('div');
        th.className = 'thumb';
        const pic = assets.picture(STOCK[s.players > 0 ? s.gamemission : -1] || 'freedm', 'TITLEPIC');
        if (pic) { const c = clone(pic); c.style.width = '100%'; c.style.height = '100%'; th.append(c); }
        el.append(th);
        const mid = document.createElement('div');
        mid.className = 'rtext';
        const l1 = document.createElement('div'); l1.className = 'rl1';
        if (s.pinned) l1.append(star(S));
        l1.append(txt(s.name || s.addr, sel ? 'white' : null));
        const l2 = document.createElement('div'); l2.className = 'rl2';
        l2.append(txt(s.error ? s.error : `${gameOf(s)} - ${shortVersion(s.version)}`, s.error ? 'red' : 'gold'));
        const l3 = document.createElement('div'); l3.className = 'rl3';
        const seen = s.firstSeen ? `Seen ${since(Date.now() - s.firstSeen)}` : '';
        l3.append(txt(narrow() ? seen || s.addr : [s.addr, seen].filter(Boolean).join('  '), 'gray'));
        mid.append(l1, l2, l3);
        const side = document.createElement('div');
        side.className = 'rside';
        const count = document.createElement('div');
        count.className = 'rcount';
        const marine = assets.picture(STOCK[s.gamemission] || 'freedoom2', 'PLAYA1');
        if (marine) { const m = clone(marine, S / 2); m.className = 'marine'; count.append(m); }
        if (!s.error) count.append(txt(`${s.players ?? 0}/${s.max ?? '?'}`, s.players >= s.max ? 'red' : 'white'));
        const net2 = document.createElement('div');
        net2.className = 'rnet';
        if (Number.isFinite(s.ping)) net2.append(txt(`${s.ping}ms`, 'gray'));
        const tags = document.createElement('div');
        tags.className = 'rtags';
        const tag = txt(status, scolor);
        tag.classList.add('status-tag');
        tags.append(tag);
        if (s.pinned) tags.append(txt('Pinned', 'gold'));
        side.append(count, net2, tags);
        el.append(mid, side);
        return el;
      },
    };
  }

  const message = (title, text) => ({
    title, id: 'choco-msg',
    items: [P(text, 'white'), { type: 'action', label: 'OK', run: () => app.menu.pop() }],
  });

  function pick(s) {
    st.status = '';
    if (s.error) return app.menu.push(message('Offline', 'That server did not answer.'));
    if (s.state === STATE.IN_GAME) return app.menu.push(message('In Game', "In progress, can't join."));
    if (s.state === STATE.STARTING) return app.menu.push(message('Starting', "Starting now, can't join."));
    if (s.players >= s.max) return app.menu.push(message('Full', 'That server is full.'));
    library.ready().then(() => app.menu.push(s.players > 0 ? joinScreen(s) : setupScreen(s)));
  }

  // ---- WADs ----------------------------------------------------------------------------------
  // IWADs: the bundled ones and the library's; PWADs: the library's only (ShareDoom's own
  // LIMEWAR is a modified copy whose SHA-1 matches nobody else's, so it is never offered here).
  function iwadChoices() {
    const out = IWADS.map((w) => ({ value: 'b:' + w.id, label: w.title, kind: w.id, maps: null }));
    let lib = [];
    try { lib = library.list({ kind: 'iwad' }); } catch (e) { /* none */ }
    for (const e of lib) {
      const info = iwadInfo(e.game);
      out.push({ value: 'l:' + e.sha1, label: (info?.title || e.title) + (info?.commercial ? '' : ' (yours)'), kind: e.game, maps: e.maps || null, entry: e });
    }
    return out;
  }
  const pwadChoices = () => { try { return library.list({ kind: 'pwad' }); } catch (e) { return []; } };
  const findIwad = (value) => iwadChoices().find((c) => c.value === value) || iwadChoices().find((c) => c.value === 'b:freedoom2');

  /** The engine's IWAD object for a choice (a library IWAD is registered with the WAD loader). */
  function engineIwad(c) {
    if (c.entry) return iwadGame(c.entry);
    return iwadById(c.kind);
  }

  const fmtOf = (c) => (['doom1', 'freedoom1', 'doom', 'chex'].includes(c.kind) ? 'ExMy' : 'MAPxx');
  function episodesOf(c) {
    if (c.kind === 'freedoom1') return 4;
    if (c.kind === 'doom') return c.maps && !c.maps.includes('E4M1') ? 3 : 4;
    return 1;
  }
  const warpText = (c, cfg) => (fmtOf(c) === 'ExMy' ? `E${cfg.episode}M${cfg.map}` : `MAP${String(cfg.map).padStart(2, '0')}`);

  /** A server game's mismatch with an IWAD choice ('' if fine or unknown). */
  function mismatch(s, c) {
    if (!s || !(s.players > 0) || s.gamemode === MODE.INDETERMINED) return '';
    const [mode, mission] = iwadMode(c.kind, c.maps);
    if (mission !== s.gamemission || mode !== s.gamemode) return `The server plays ${MISSION[s.gamemission] || 'another game'}.`;
    return '';
  }

  /** Pick the IWAD that suits a server's game. */
  function suitedIwad(s, current) {
    const all = iwadChoices();
    const ok = (c) => !mismatch(s, c);
    const cur = all.find((c) => c.value === current);
    if (cur && ok(cur)) return cur.value;
    return (all.find((c) => ok(c) && c.entry) || all.find(ok) || cur || all[0]).value;
  }

  function pwadItems(cfg) {
    const list = pwadChoices();
    if (!list.length) return [P('No PWADs in My WADs.')];
    return list.map((e) => ({
      type: 'check', label: (e.title || e.name).slice(0, 22), id: 'pwad-' + e.sha1,
      get: () => cfg.pwads.includes(e.sha1),
      set: (v) => { cfg.pwads = v ? [...cfg.pwads.filter((x) => x !== e.sha1), e.sha1] : cfg.pwads.filter((x) => x !== e.sha1); },
    }));
  }
  const pwadFiles = (cfg) => cfg.pwads.filter((h) => library.has(h)).map((h) => engineFile(h));
  const pwadTitles = (cfg) => cfg.pwads.map((h) => library.entry(h)).filter(Boolean).map((e) => e.title || e.name);

  // ---- setup: an empty server, we are the controller ---------------------------------------
  function setupScreen(s) {
    const cfg = loadCfg();
    cfg.iwad = findIwad(cfg.iwad).value;
    const box = { status: '' };
    return {
      title: 'Game Setup',
      id: 'choco-setup',
      items: () => {
        const c = findIwad(cfg.iwad);
        const exmy = fmtOf(c) === 'ExMy';
        const eps = episodesOf(c);
        if (cfg.episode > eps) cfg.episode = 1;
        if (cfg.map > (exmy ? 9 : 32)) cfg.map = 1;
        const flags = parseFlags(cfg.extra);
        return [
          P(s.name || s.addr, 'gold'),
          { type: 'dropdown', label: 'IWAD', id: 'choco-iwad', options: iwadChoices().map((x) => [x.value, x.label]), get: () => cfg.iwad, set: (v) => { cfg.iwad = v; } },
          ...(mismatch(s, c) ? [P(mismatch(s, c), 'red')] : []),
          { type: 'heading', label: 'PWADs', left: true },
          ...pwadItems(cfg),
          { type: 'heading', label: 'Game', left: true },
          ...(exmy && eps > 1 ? [{ type: 'dropdown', label: 'Episode', id: 'choco-episode', options: Array.from({ length: eps }, (_, i) => [i + 1, `Episode ${i + 1}`]), get: () => cfg.episode, set: (v) => { cfg.episode = v; } }] : []),
          { type: 'dropdown', label: 'Map', id: 'choco-map', options: Array.from({ length: exmy ? 9 : 32 }, (_, i) => [i + 1, exmy ? `E${cfg.episode}M${i + 1}` : `MAP${String(i + 1).padStart(2, '0')}`]), get: () => cfg.map, set: (v) => { cfg.map = v; } },
          { type: 'dropdown', label: 'Mode', id: 'choco-mode', options: MODES, get: () => cfg.mode, set: (v) => { cfg.mode = v; } },
          { type: 'dropdown', label: 'Skill', id: 'choco-skill', options: SKILLS.map((k, i) => [i, k.doom]), get: () => cfg.skill, set: (v) => { cfg.skill = v; } },
          ...FLAGS.map(([k, label]) => ({ type: 'check', label, id: 'choco-' + k, get: () => cfg[k], set: (v) => { cfg[k] = v; } })),
          { type: 'text', label: 'Timer (min)', id: 'choco-timer', max: 3, get: () => cfg.timer, set: (v) => { cfg.timer = v.replace(/\D/g, ''); } },
          { type: 'text', label: 'Dup', id: 'choco-dup', max: 1, get: () => cfg.dup, set: (v) => { cfg.dup = v.replace(/[^1-9]/g, ''); } },
          { type: 'text', label: 'Extra tics', id: 'choco-extratics', max: 1, get: () => cfg.extratics, set: (v) => { cfg.extratics = v.replace(/\D/g, ''); } },
          { type: 'text', label: 'Extra flags', id: 'choco-extra', max: 60, placeholder: '-timer 10', get: () => cfg.extra, set: (v) => { cfg.extra = v; } },
          ...(flags.unknown.length ? [P(`Ignored: ${flags.unknown.join(' ')}`, 'red')] : []),
          { type: 'gap' },
          { type: 'action', label: 'Connect', id: 'choco-connect', run: () => {
            saveJson(CFG_KEY, cfg);
            connect(s, { choice: c, cfg, controller: true, args: controllerArgs(c, cfg) }, box);
          } },
          ...(box.status ? [P(box.status, 'red')] : []),
        ];
      },
    };
  }

  function controllerArgs(c, cfg) {
    const a = [...parseFlags(cfg.extra).args];       // (first: M_CheckParm takes the first one)
    a.push('-skill', String(cfg.skill + 1));
    if (fmtOf(c) === 'ExMy') a.push('-warp', String(cfg.episode), String(cfg.map));
    else a.push('-warp', String(cfg.map).padStart(2, '0'));
    if (cfg.mode === 'dm') a.push('-deathmatch');
    if (cfg.mode === 'altdeath') a.push('-altdeath');
    for (const [k] of FLAGS) if (cfg[k]) a.push('-' + k);
    if (cfg.timer && !cfg.avg) a.push('-timer', cfg.timer);
    if (cfg.dup) a.push('-dup', cfg.dup);
    if (cfg.extratics) a.push('-extratics', cfg.extratics);
    return a;
  }

  function flagsText(cfg) {
    const out = FLAGS.filter(([k]) => cfg[k]).map(([, l]) => l);
    if (cfg.timer && !cfg.avg) out.push(`Timer ${cfg.timer}`);
    if (cfg.dup) out.push(`Dup ${cfg.dup}`);
    if (cfg.extratics) out.push(`Extra tics ${cfg.extratics}`);
    out.push(...parseFlags(cfg.extra).args.filter((x) => x.startsWith('-')));
    return out.join(', ') || 'None';
  }

  // ---- join: a server with players waiting -------------------------------------------------
  function joinScreen(s) {
    const cfg = loadCfg();
    cfg.iwad = suitedIwad(s, cfg.iwad);
    const box = { status: '' };
    return {
      title: 'Join Server',
      id: 'choco-join',
      items: () => {
        const c = findIwad(cfg.iwad);
        return [
          P(s.name || s.addr, 'gold'),
          P(`${s.players}/${s.max} players - ${gameOf(s)}`, 'white'),
          { type: 'dropdown', label: 'IWAD', id: 'choco-iwad', options: iwadChoices().map((x) => [x.value, x.label]), get: () => cfg.iwad, set: (v) => { cfg.iwad = v; } },
          ...(mismatch(s, c) ? [P(mismatch(s, c), 'red')] : []),
          { type: 'heading', label: 'PWADs', left: true },
          ...pwadItems(cfg),
          P('Game set by the controller.'),
          { type: 'action', label: 'Connect', id: 'choco-connect', run: () => {
            saveJson(CFG_KEY, { ...loadCfg(), iwad: cfg.iwad, pwads: cfg.pwads });
            connect(s, { choice: c, cfg, controller: false, args: [] }, box);
          } },
          ...(box.status ? [P(box.status, 'red')] : []),
        ];
      },
    };
  }

  // ---- the connection: relay socket + engine -----------------------------------------------
  async function connect(s, { choice, cfg, controller, args }, box) {
    if (ui.session) return;
    box.status = '';
    const addr = s.alias || s.addr;
    const relay = new Relay();
    try { await relay.open(); } catch (e) { box.status = 'Relay not reachable.'; rerender(); return; }
    const sess = {
      server: { ...s, shown: s.alias || s.addr }, addr, relay, choice, cfg, controller, files: pwadFiles(cfg), iwad: engineIwad(choice),
      engine: null, buffer: [], started: false, status: 'Connecting...', wait: null, timer: 0, over: false,
    };
    ui.session = sess;
    relay.on(addr, (b) => {
      if (sess.engine?.running) sess.engine.netRecv(0, b);
      else if (sess.buffer.length < 200) sess.buffer.push(b.slice());
    });
    relay.onControl = (m) => { if (m?.addr === addr && m.error === 'denied') finish('That server is not allowed by the relay.'); };
    relay.onClose = () => { if (!sess.over) finish('Lost the relay.'); };
    showLobby();
    const eng = await app.startChocoEngine({
      iwad: sess.iwad, files: sess.files,
      // held until the server says whether our WADs match the controller's (poll)
      args: ['-sdchoco', '-sdchocohold', ...args],
      net: {
        send: (peer, bytes) => relay.send(addr, bytes),
        event: (what, detail) => event(sess, what, detail),
        exited: (code, msg) => { if (!sess.over) finish(code === 0 ? '' : cleanError(msg)); },
        quit: () => leave(),
      },
    });
    if (!eng || sess.over) { if (!sess.over) finish('Could not start the game.'); return; }
    sess.engine = eng;
    for (const b of sess.buffer) eng.netRecv(0, b);
    sess.buffer = [];
    sess.timer = setInterval(() => poll(sess), 250);
  }

  const cleanError = (msg) => String(msg || 'The game stopped.').replace(/^D_InitNetGame:\s*/, '').trim();

  function poll(sess) {
    if (ui.session !== sess || !sess.engine?.running) return;
    const w = sess.engine.chocoWait();
    const key = JSON.stringify(w);
    if (key === sess.waitKey) return;
    sess.waitKey = key;
    sess.wait = w;
    if (w?.phase >= 1 && sess.status === 'Connecting...') sess.status = '';
    if (w?.got && !sess.wadChecked) {
      sess.wadChecked = true;
      if (w.controller || w.wadOk) sess.engine.chocoHold(false);   // our files are the game, or the same
      else matchWads(sess, w.sha1?.theirs);
    }
    if (app.menu.screen === lobby) rerender();
  }

  function event(sess, what, detail) {
    if (ui.session !== sess) return;
    if (what === 'started') {
      sess.started = true;
      clearInterval(sess.timer);
      app.chocoStarted({ iwad: sess.iwad, files: sess.files });
    } else if (what === 'disconnected' && sess.started) {
      finish('Disconnected from the server.');
    } else if (what === 'launched') {
      sess.status = 'Starting...';
      rerender();
    }
  }

  // ---- WADs that match the controller's -------------------------------------------------------
  // The server gives every client the controller's WAD checksum (Chocolate's W_Checksum) and
  // never refuses different files, so joining with the wrong IWAD (FreeDM, Freedoom 2 and Doom II
  // all report the same game) starts a game on other maps: an instant consistency failure for
  // everyone. Find the IWAD (with the chosen PWADs, or alone) whose checksum matches, and connect
  // again with it; if none does, leave before the game can start.
  const sums = new Map();
  async function stackSum(c, pwads) {
    const key = c.value + '|' + pwads.join(',');
    if (!sums.has(key)) {
      sums.set(key, (async () => {
        const iwad = c.entry ? await library.get(c.entry.sha1) : await wadBytes(iwadById(c.kind).file);
        const files = await Promise.all(pwads.map((h) => library.get(h)));
        return wadChecksum([iwad, ...files]);
      })());
      sums.get(key).catch(() => sums.delete(key));
    }
    return sums.get(key);
  }

  async function matchWads(sess, theirs) {
    sess.status = 'Checking WADs...';
    rerender();
    const pwads = sess.cfg.pwads.filter((h) => library.has(h));
    let found = null;
    try {
      for (const set of pwads.length ? [pwads, []] : [[]]) {
        for (const c of iwadChoices()) {
          if (await stackSum(c, set).catch(() => null) === theirs) { found = { c, set }; break; }
        }
        if (found) break;
      }
    } catch (e) { /* none */ }
    if (ui.session !== sess || sess.over) return;
    if (!found) {
      finish("Your WADs differ from the controller's. Add the same IWAD and PWADs.");
      return;
    }
    const { server } = sess;
    const cfg = { ...sess.cfg, iwad: found.c.value, pwads: found.set };
    finish('', { quiet: true });
    ui.note = `Using ${found.c.label} to match.`;
    connect(server, { choice: found.c, cfg, controller: false, args: [] }, { status: '' });
  }

  /** Disband (controller) or Leave: out of the server's lobby or game, back to the list. */
  function leave() { finish(''); }

  function finish(text, { quiet = false } = {}) {
    const sess = ui.session;
    if (!sess || sess.over) return;
    if (!quiet) ui.note = '';
    sess.over = true;
    ui.session = null;
    clearInterval(sess.timer);
    // Chocolate's DISCONNECT, a few times (the engine sends one too; the server answers with an
    // ACK and frees the slot at once instead of timing us out)
    const bye = () => sess.relay.send(sess.addr, new Uint8Array([0, PACKET.DISCONNECT]));
    bye();
    setTimeout(bye, 250);
    setTimeout(() => { bye(); sess.relay.close(); }, 700);
    if (app.netgame) app.endNetGame();
    app.menu.stack = [...back(), listScreen || ui.list()];
    app.menu.sel = app.menu.firstSelectable();
    if (text) app.menu.push(message('Disconnected', text));
    else app.menu.render();
    if (!quiet) setTimeout(refresh, 900);
  }

  // ---- the lobby: the server's waiting room in our own panels ------------------------------
  const lobby = {
    get title() { return ui.session?.server.name || 'Lobby'; },
    id: 'choco-lobby',
    noBack: true,
    layout: () => (innerWidth >= 700 ? 'choco2' : 'choco1'),
    scale: () => (innerWidth >= 700 ? Math.max(2, Math.min(4, Math.floor(Math.min(innerWidth / 460, innerHeight / 260)))) : 2),
    hint: 'ENTER SELECT - ESC LEAVE',
    onBack: () => { leave(); return false; },
    panels: () => {
      const sess = ui.session;
      if (!sess) return [{ id: 'players', items: [P('Not connected.')] }];
      const w = sess.wait;
      const max = w?.got ? w.max : 4;
      return [
        { id: 'players', title: `Players ${w?.got ? w.numPlayers : 0}/${max}`, items: playerItems(sess, w, max) },
        { id: 'settings', title: 'Game', items: settingItems(sess, w) },
        { id: 'buttons', row: true, items: buttonItems(sess, w) },
      ];
    },
  };
  ui.lobby = lobby;

  // the lobby's art: the IWAD we play with (faces, colours)
  const artGame = (sess) => (sess.choice.entry ? { iwad: sess.choice.kind, iwadSha1: sess.choice.entry.sha1 } : { iwad: sess.choice.kind });

  function playerItems(sess, w, max) {
    const items = [];
    const ctrl = !w?.got ? -1 : w.controller ? w.me : 0;    // (the oldest client; usually player 1)
    for (let i = 0; i < Math.min(max, 8); i++) {
      const p = w?.got && i < w.numPlayers ? w.players[i] : null;
      items.push({
        type: 'custom', cls: 'pslot-row',
        render: ({ t, S, sel }) => slotBar(t, S, sel, sess, i, p, { controller: i === ctrl, me: w?.got && i === w.me }),
      });
    }
    return items;
  }

  function slotBar(t, S, sel, sess, i, p, { controller, me }) {
    const g = artGame(sess);
    const slot = i % 4;
    const bar = document.createElement('div');
    bar.className = 'pslot ' + (p ? 'human' : 'empty') + (sel ? ' sel' : '');
    bar.dataset.slot = i;
    bar.dataset.kind = p ? 'human' : 'empty';
    const [light, dark] = assets.colours(g, slot);
    bar.style.setProperty('--pc', light);
    bar.style.setProperty('--pd', dark);
    const faceBox = document.createElement('div');
    faceBox.className = 'face';
    if (p) {
      const face = assets.face(g, slot);
      if (face) { const f = clone(face, S); f.className = 'mug'; faceBox.append(f); }
    }
    const info = document.createElement('div');
    info.className = 'pinfo';
    const txt = (x, color) => clone(t.smallText(String(x).toUpperCase(), { color }), S);
    const top = document.createElement('div');
    top.className = 'pname';
    top.append(p ? txt(p.name || `Player ${i + 1}`, 'white') : txt('Open', 'gray'));
    const tags = document.createElement('div');
    tags.className = 'ptags';
    if (p) {
      if (controller) { const c = txt('Controller', 'gold'); c.classList.add('controller-tag'); tags.append(c); }
      if (me) { const c = txt('You', 'white'); c.classList.add('you-tag'); tags.append(c); }
      if (p.addr && !/hidden/.test(p.addr) && !me) tags.append(txt(p.addr, 'gray'));
    }
    info.append(top, tags);
    bar.append(faceBox, info);
    return bar;
  }

  const ro = (label, value, color) => ({ type: 'action', label, value: String(value), valueColor: color, readonly: true });

  // A long value on its own full-width lines under its label (the server address, the PWADs,
  // the flags): never clipped; a line still too long is cut at the end with "...", an address
  // keeping its port.
  const stacked = (label, lines, { id, color = 'gold', keep = false } = {}) => ({
    type: 'custom', cls: 'kv-stack', id,
    render: ({ t, S }) => {
      const box = document.createElement('div');
      box.className = 'kvstack';
      box.dataset.label = label;
      const lab = document.createElement('div');
      lab.className = 'kvlab';
      lab.append(clone(t.smallText(label.toUpperCase()), S));
      box.append(lab);
      for (const text of lines) {
        const row = document.createElement('div');
        row.className = 'kvline';
        row.dataset.text = text;
        const draw = (str) => { const c = clone(t.smallText(str.toUpperCase(), { color }), S); c.className = 'kvtext'; row.replaceChildren(c); return c; };
        draw(text);
        box.append(row);
        requestAnimationFrame(() => {
          const room = row.clientWidth;
          if (!room || row.firstChild.getBoundingClientRect().width <= room + 1) return;
          const tail = keep ? (/:\d+$/.exec(text)?.[0] || '') : '';
          let n = text.length - tail.length;
          const unit = snapScale(S);
          while (n > 1 && t.smallText((text.slice(0, n) + '...' + tail).toUpperCase()).width * unit > room) n--;
          draw(text.slice(0, n).trimEnd() + '...' + tail).dataset.cut = '1';
        });
      }
      return box;
    },
  });

  function settingItems(sess, w) {
    const s = sess.server;
    const pw = pwadTitles(sess.cfg);
    const items = [stacked('Server', [s.shown || sess.addr], { id: 'kv-server', keep: true }), ro('Version', shortVersion(s.version) || '?')];
    const wadLine = !w?.got ? ro('WADs', '...') : w.wadOk ? ro('WADs', 'Match', 'green') : ro('WADs', 'Differ', 'red');
    const pwadItem = pw.length ? stacked('PWADs', pw, { id: 'kv-pwads' }) : ro('PWADs', 'None');
    if (w?.got && w.controller) {
      const cfg = sess.cfg, c = sess.choice;
      items.push(
        ro('IWAD', c.label),
        pwadItem,
        ro('Warp', warpText(c, cfg)),
        ro('Mode', MODE_NAME[cfg.mode]),
        ro('Skill', SKILLS[cfg.skill]?.doom || cfg.skill + 1),
        stacked('Flags', flagsText(cfg).split(', '), { id: 'kv-flags' }),
        // (Chocolate servers report only the game type: FreeDM, Freedoom 2 and Doom II all read
        // "Doom II", so other players must pick this exact IWAD themselves)
        P(`Others need ${c.label}${pw.length ? ' and the PWADs' : ''}.`, 'gold'),
      );
    } else {
      items.push(
        ro('IWAD', sess.choice.label),
        pwadItem,
        ro('Game', s.players > 0 && s.gamemode !== MODE.INDETERMINED ? MISSION[s.gamemission] || '?' : 'Any'),
        wadLine,
        P('Set by the controller.'),
      );
    }
    return items;
  }


  function buttonItems(sess, w) {
    const items = [];
    const ctrl = w?.got && w.controller;
    if (ctrl) {
      items.push({ type: 'action', label: 'Start', id: 'choco-start', disabled: !w.waiting || sess.status === 'Starting...', run: () => {
        sess.engine?.chocoLaunch();
        sess.status = 'Starting...';
        rerender();
      } });
      items.push({ type: 'action', label: 'Disband', id: 'choco-leave', run: () => leave() });
    } else {
      items.push({ type: 'action', label: 'Leave', id: 'choco-leave', run: () => leave() });
    }
    const lines = [];
    if (ui.note) lines.push([ui.note, 'gold']);
    if (sess.status) lines.push([sess.status, sess.status === 'Starting...' ? 'gold' : 'gray']);
    else if (w?.got && !ctrl) lines.push(['Waiting for the controller.', 'gray']);
    if (w?.got && !w.wadOk && !ctrl) lines.push(["Your WADs differ from the controller's. Add the same IWAD and PWADs.", 'red']);
    for (const [text, color] of lines) items.push(P(text, color));
    return items;
  }

  function showLobby() {
    app.menu.stack = [...back(), listScreen || ui.list()];
    app.menu.push(lobby);
  }

  ui.open = () => {
    st.status = '';
    app.menu.push(ui.list());
    refresh();
  };
  ui.refresh = refresh;
  return ui;
}

/** A small gold star for the pinned server (drawn here, not taken from any game). */
function star(S) {
  const c = document.createElement('canvas');
  const rows = ['..1..', '.111.', '11111', '.111.', '1.1.1'];
  c.width = 5; c.height = 5;
  const g = c.getContext('2d');
  rows.forEach((r, y) => [...r].forEach((ch, x) => { if (ch === '1') { g.fillStyle = '#f0c040'; g.fillRect(x, y, 1, 1); } }));
  c.className = 'pin-star';
  c.style.width = 5 * S + 'px';
  c.style.height = 5 * S + 'px';
  c.style.marginRight = S * 2 + 'px';
  return c;
}

