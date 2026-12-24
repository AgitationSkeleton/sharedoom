// The Multiplayer menu's online screens: host a room, join one by code or from the list, and
// the room's lobby (src/shell/lobby/lobby.js). The room client is src/online/net.js; the game is
// Doom's own netcode with the host's engine as a listen server (engine/src/net_web.c), so when
// the host starts, every page starts a fresh engine. After a game everyone is back in the lobby.
//
//   ?join=CODE   on page load: straight into that room (asks for a password if it has one)
//   ?server=URL  another server (tests)
//   ?test&fakeroom   (tests only) a fake room client, tools/verify/fakeroom.js

import { iwadInfo } from './catalog.js';
import { wadBytes } from '../storage/wads.js';
import { settings, update } from './settings.js';
import { play, sfxGain } from './sound.js';
import { Online, serverRoot, reasonText, cleanCode, CODE_RE } from '../online/net.js';
import { linkCaps, startHosting, stopHosting, hosting, hostingKind, scanRooms, linkRoot } from '../online/link.js';
import { library, iwadGame } from '../wads/library.js';
import { mlAvailable, pickMlFiles } from '../wads/masterlevels.js';
import { ML_SHA1 } from '../wads/mldata.js';
import { NetSession } from '../online/session.js';
import { wadsTab } from './screens-wads.js';
import { lobbyScreen, slotsOf } from './lobby/lobby.js';
import { findGameScreen } from './lobby/findgame.js';
import { chocoScreens } from './screens-choco.js';
import { assets, PLAYER_RAMPS } from './lobby/assets.js';
import { makeGame, finishGame, describeGame, gameTitle, chatSound, netArgs, stockWads, withWad, withoutWad, ACCESS } from './lobby/game.js';

export { describeGame, netArgs };

const HOST_KEY = 'sharedoom.host';
const PARAMS = new URLSearchParams(location.search);
const FAKE = PARAMS.has('test') && PARAMS.has('fakeroom') && window.__FakeOnline;

const MORE_REASONS = {
  iwad: 'This room plays a game you have not added.',
  'iwad mismatch': 'Your copy of the room\'s IWAD is a different version.',
  wads: 'Could not get the room\'s WADs.',
};
const why = (r) => MORE_REASONS[r] || reasonText(r);

function loadDraft() {
  let d = {};
  try { d = JSON.parse(localStorage.getItem(HOST_KEY) || '{}') || {}; } catch (e) { /* none */ }
  return {
    name: typeof d.name === 'string' && d.name && !/^Game by /.test(d.name) ? d.name.slice(0, 32) : `${settings.name}'s Lobby`,
    access: ACCESS.some(([a]) => a === d.access) ? d.access : 'public',
    password: '',
    game: makeGame(d.game && typeof d.game === 'object' ? { ...d.game, xbox: undefined } : {}),
    botQuota: Number.isInteger(d.botQuota) && d.botQuota >= 0 && d.botQuota <= 3 ? d.botQuota : 0,
    readyUp: d.readyUp !== false,     // the start: everyone ready first, or whenever the host likes
  };
}

// A room's start: everyone else says they are ready first, or the host starts whenever they like
const START_RULES = [[true, 'Everyone ready'], [false, "Host's call"]];

function saveDraft(d) {
  const { password, ...keep } = d;
  try { localStorage.setItem(HOST_KEY, JSON.stringify(keep)); } catch (e) { /* private mode */ }
}

// What this page has for a room's game: the library's files, and the game's WADs this page
// ships itself (stock: LIMEWAR, or the host's own copy of it), which are never downloaded or
// waited for (lobby/game.js stockWads). Resolves.
const libraryHave = async (game = null) => {
  const stock = await stockWads(game?.wads);
  try {
    // (the Master Levels: the room's stand-in ref, when this device has all of them)
    return { iwads: library.list({ kind: 'iwad' }).map((e) => e.sha1), wads: [...new Set([...library.list({ kind: 'pwad' }).map((e) => e.sha1), ...stock.keys(), ...(mlAvailable() ? [ML_SHA1] : [])])] };
  } catch (e) { return { iwads: [], wads: [...stock.keys()] }; }
};

export function onlineScreens(app, S) {
  const ui = {
    status: '',            // the last error or event, under the lobby's buttons
    progress: '',          // WAD downloads
    chat: [],              // the room's chat and events: { name, text, slot, system }
    get playing() { return session.playing; },   // our engine runs this room's game (src/online/session.js)
    draft: loadDraft(),    // the host's room and game
  };
  app.onlineUI = ui;
  ui.inLobby = () => inLobby();
  const P = (text, color = 'gold') => ({ type: 'para', text, center: true, color });
  const rerender = () => app.menu.render();
  const inLobby = () => app.menu.screen === lobby;
  const setStatus = (t) => { ui.status = t || ''; rerender(); };

  const log = (e) => {
    ui.chat.push(e);
    if (ui.chat.length > 60) ui.chat.shift();
    if (inLobby()) rerender();
  };
  const sound = (name) => play(assets.sound(net.room?.game || ui.draft.game, name), sfxGain(settings.sfxVolume), name);
  const slotOf = (member) => slotsOf(net.room).findIndex((s) => s.kind === 'human' && s.member === member && !s.local);

  const Client = FAKE || Online;
  const net = new Client(serverRoot(), {
    room: (room) => roomChanged(room),
    notice: (text) => log({ text, system: true }),
    chat: (m) => {
      const slot = Number.isInteger(m.slot) ? m.slot : slotOf(m.from);
      log({ name: m.name, text: m.text, slot });
      // in a game the engine shows it on the HUD with the chat sound; in the lobby, ours (ours played on send)
      if (session.playing) session.chat(m);
      else if (m.from !== net.you) sound(chatSound(net.room?.game));
    },
    joined: (m) => { announce('joined', m.member, m.name); session.joined(m); },
    left: (m) => { announce('left', m.member, m.name); session.left(m); },
    start: (m) => startGame(m),
    status: (t) => setStatus(t),
    closed: (reason) => roomClosed(reason),
    packet: (peer, bytes) => session.packet(peer, bytes),
  });
  app.online = net;
  // The room's game on this page: engine start, packets, slots, in-game chat (src/online/session.js).
  const session = new NetSession(app, net, {
    ended: (why, text) => gameEnded(why, text),
    status: (t) => setStatus(t),
  });
  app.wadLibrary = library;
  // A commercial IWAD from the library: its canonical engine name (Crispy tells Plutonia, TNT
  // and Chex apart by file name) and, for Chex, chex.deh beside it.
  app.resolveIwad = (game) => {
    const info = iwadInfo(game.iwad);
    if (!info) return null;
    if (info.file) return info;
    const lg = iwadGame(library.entry(game.iwadSha1));
    return { ...info, file: lg.file, extra: lg.extra, commercial: true };
  };
  assets.onLoad = () => { if (inLobby() || (ui.findScreen && app.menu.screen === ui.findScreen) || String(app.menu.screen?.id || '').startsWith('choco')) rerender(); };
  // The lobby's WADs from other players are only for this room (the user's rule).
  addEventListener('pagehide', () => {
    if (hosting()) stopHosting();      // (a local room lives in this page: everyone is told)
    if (!net.room) return;
    dropTemporary();
    // The host closing the page: leave now, so the room hands over at once instead of waiting
    // to notice the connection is gone.
    if (net.isHost) net.leave();
  });
  const dropTemporary = () => { try { library.dropTemporary?.(); } catch (e) { /* stub */ } };

  // Join and leave sounds: from the room's messages, or a member list that changed (once each).
  const announced = new Map();
  function announce(kind, id, name) {
    if (!id || id === net.you) return;
    const key = kind + ':' + id;
    if (performance.now() - (announced.get(key) || -1e9) < 3000) return;
    announced.set(key, performance.now());
    sound(kind === 'joined' ? 'DSTELEPT' : 'DSPLDETH');
    log({ text: `${name || 'Someone'} ${kind === 'joined' ? 'joined' : 'left'}.`, system: true });
  }

  // ---- screens ---------------------------------------------------------------------------------
  let multiplayerScreen = null;
  // Chocolate Doom servers through the UDP relay (screens-choco.js)
  const choco = chocoScreens(app, S, { back: () => [S.main(), multiplayerScreen || ui.multiplayer()] });
  ui.multiplayer = () => (multiplayerScreen = {
    title: 'Multiplayer',
    items: () => [
      { type: 'action', label: 'Host a game', run: () => { ui.status = ''; online(); app.menu.push(hostScreen(loadDraft())); } },
      { type: 'action', label: 'Join by code', run: () => { ui.status = ''; online(); app.menu.push(joinScreen()); } },
      { type: 'action', label: 'Find game', run: () => { ui.status = ''; online(); app.menu.push(ui.findScreen = findGameScreen(finder)); } },
      { type: 'action', label: 'LAN', run: () => { ui.status = ''; app.menu.push(localScreen('lan')); } },
      { type: 'action', label: 'Bluetooth', run: () => { ui.status = ''; app.menu.push(localScreen('bt')); } },
      { type: 'action', label: 'Chocolate Doom Servers', id: 'choco-servers', run: () => choco.open() },
      { type: 'action', label: 'Splitscreen', run: () => app.menu.push(S.splitscreen()) },   // (phones too: touch players)
    ],
  });

  // A new room: its name and privacy; the game is chosen in the lobby. kind: online, lan or bt.
  function hostScreen(d, kind = 'online') {
    if (kind !== 'online' && d.access === 'invite') d.access = 'public';
    return {
      title: kind === 'online' ? 'Host a Game' : `Host a ${KIND_NAME[kind]} Game`,
      items: () => [
        { type: 'text', label: 'Room name', max: 24, get: () => d.name, set: (v) => { d.name = v.trim() || d.name; } },
        { type: 'dropdown', label: 'Privacy', options: kind === 'online' ? ACCESS : LOCAL_ACCESS, get: () => d.access, set: (v) => { d.access = v; } },
        ...(d.access === 'password' ? [{ type: 'text', label: 'Password', max: 16, get: () => d.password, set: (v) => { d.password = v; } }] : []),
        { type: 'dropdown', label: 'Start', options: START_RULES, get: () => d.readyUp !== false, set: (v) => { d.readyUp = v; } },
        { type: 'gap' },
        { type: 'action', label: 'Create room', run: () => ui.host(d, kind) },
        P(ui.status || (kind === 'bt' ? BT_HOST_NOTE() : 'You choose the game in the lobby.'), ui.status ? 'red' : 'gray'),
      ],
    };
  }

  // ---- local games: LAN and Bluetooth (docs/LINK.md). The same rooms, served by the host's own
  // app (src/online/link.js), found on the network or nearby instead of by code. The apps only.
  const KIND_NAME = { lan: 'LAN', bt: 'Bluetooth' };
  const LOCAL_ACCESS = ACCESS.filter(([a]) => a !== 'invite');
  const caps = { lan: false, bt: false, web: false, btWhy: '', known: false };
  const checkCaps = () => linkCaps().then((c) => { Object.assign(caps, { web: false }, c, { known: true }); rerender(); });
  const BT_HOST_NOTE = () => (/Android/i.test(navigator.userAgent) ? 'Nearby devices find your room once you allow it.'
    : 'Pair the devices first, or keep Bluetooth settings open while others look.');
  const RELEASES = 'https://github.com/AgitationSkeleton/sharedoom/releases/latest';
  /** Rooms from here on are online ones. */
  function online() { if (!net.room) net.useServer?.(null); }
  function localScreen(kind) {
    checkCaps();
    return {
      title: KIND_NAME[kind],
      items: () => {
        if (!caps.known) return [P('...', 'gray')];
        if (caps.web) {
          return [
            P(`${KIND_NAME[kind]} games need the ShareDoom app.`, 'gray'),
            { type: 'action', label: 'Get the app', run: () => window.open(RELEASES, '_blank', 'noopener') },
          ];
        }
        if (!caps[kind]) return [P(kind === 'bt' ? caps.btWhy || 'Bluetooth is not available here.' : 'The local network is not available here.', 'gray')];
        return [
          { type: 'action', label: 'Host a game', run: () => { ui.status = ''; app.menu.push(hostScreen(loadDraft(), kind)); } },
          { type: 'action', label: 'Find game', run: () => { ui.status = ''; app.menu.push(ui.findScreen = findGameScreen(localFinder(kind))); } },
          P(kind === 'lan' ? 'Everyone on the same Wi-Fi or network.' : 'Devices within Bluetooth range.', 'gray'),
        ];
      },
    };
  }
  let localScan = null;              // (the local Find game looking now: it stops once a room is joined)
  /** Find game for local rooms: the list fills as hosts are found; no codes. */
  function localFinder(kind) {
    let rooms = [], stop = null, waiting = null;
    const F = {
      app, net, why, local: kind, status: () => ui.status,
      list: () => {
        localScan = F;
        if (!stop) {
          stop = scanRooms(kind, (r) => {
            rooms = r;
            if (waiting) { waiting(r); waiting = null; } else F.update?.(r);
          });
          stop.catch((e) => { setStatus(e.message); stop = null; });
        }
        return stop.then(() => new Promise((res) => {
          if (rooms.length) return res(rooms);
          waiting = res;
          setTimeout(() => { if (waiting === res) { waiting = null; res(rooms); } }, kind === 'bt' ? 12000 : 3000);
        }));
      },
      join: (code, pw, r) => { if (r) net.useServer?.(r.server); F.leaving(r?.server); ui.join(code, pw); },
      passwordScreen: (code, r) => { if (r) net.useServer?.(r.server); return passwordScreen(code); },
      leaving: (keep) => { stop?.then((f) => f(keep)).catch(() => {}); stop = null; if (localScan === F) localScan = null; },
    };
    return F;
  }
  /** Out of a local room: a room this page hosted closes for everyone; rooms are online again. */
  function endLocal() {
    if (hosting()) stopHosting();
    net.useServer?.(null);
  }

  function joinScreen() {
    const j = { code: '', password: '' };
    return {
      title: 'Join by Code',
      items: () => [
        { type: 'text', label: 'Room code', max: 6, get: () => j.code, set: (v) => { j.code = cleanCode(v); } },
        { type: 'text', label: 'Password', max: 16, get: () => j.password, set: (v) => { j.password = v; } },
        { type: 'action', label: 'Join', run: () => ui.join(j.code, j.password) },
        { type: 'gap' },
        P(ui.status || 'Enter the six-letter code from the host.', ui.status ? 'red' : 'gray'),
      ],
    };
  }

  function passwordScreen(code) {
    const j = { password: '' };
    return {
      title: 'Password',
      items: () => [
        P(`Room ${code} needs a password.`, 'gray'),
        { type: 'text', label: 'Password', max: 16, get: () => j.password, set: (v) => { j.password = v; } },
        { type: 'action', label: 'Join', run: () => ui.join(code, j.password) },
        ...(ui.status ? [P(ui.status, 'red')] : []),
      ],
    };
  }

  const finder = { app, net, why, join: (code, pw) => ui.join(code, pw), passwordScreen: (code) => passwordScreen(code), status: () => ui.status };

  // Refused for a commercial IWAD this player has not added: add it here, then in again.
  function iwadScreen(code, password, need) {
    const title = need?.title || gameTitle({ iwad: need?.iwad }) || 'a game you have not added';
    const box = { status: '' };
    return {
      title: need?.ml ? 'Missing WADs' : 'Missing IWAD',
      id: 'missing-iwad',
      items: () => [
        P(`This room plays ${title}. Add your copy to join.`, 'white'),
        { type: 'gap' },
        // the Master Levels: their 20 WADs or masterlevels.wad (retail: never sent by the room)
        ...(need?.ml ? [{
          type: 'action', label: 'Add WADs...', id: 'add-ml',
          run: async () => {
            await pickMlFiles();
            if (!mlAvailable()) { box.status = 'Not all of the Master Levels yet: add all 20 WADs, or masterlevels.wad.'; rerender(); return; }
            app.menu.pop();
            ui.join(code, password);
          },
        }] : [{
          type: 'action', label: 'Add IWAD...', id: 'add-iwad',
          run: async () => {
            const e = await library.pickFile({ accept: 'iwad', expect: need?.iwad || null });
            if (!e) return;
            const ok = need?.sha1 ? e.sha1 === need.sha1 : e.game === need?.iwad;
            if (!ok) { box.status = `That file is not ${title}.`; rerender(); return; }
            app.menu.pop();
            ui.join(code, password);
          },
        }]),
        { type: 'action', label: 'Cancel', run: () => app.menu.pop() },
        ...(box.status ? [P(box.status, 'red')] : []),
      ],
    };
  }

  // A room with WADs that are not on the curated list: every time, before any download,
  // unless the player ticked "Don't show this again" (Options > Game turns it back on).
  // proceed() runs after the box closes; cancel() -> true lets Back close it, false if it moved on.
  function customScreen(proceed, cancel) {
    const box = { never: false, done: false };
    return {
      title: 'Custom WADs',
      id: 'custom-wads',
      onBack: () => box.done || cancel(),
      items: () => [
        P("This room uses add-ons that aren't on ShareDoom's curated list. They come from the host. "
          + "ShareDoom doesn't check or endorse them and isn't responsible for their content.", 'white'),
        { type: 'gap' },
        { type: 'check', label: "Don't show this again", get: () => box.never, set: (v) => { box.never = v; } },
        { type: 'gap' },
        { type: 'action', label: 'Proceed', run: () => {
          if (box.never) update({ warnCustomWads: false });
          box.done = true;
          app.menu.pop();
          proceed();
        } },
        { type: 'action', label: 'Cancel', run: () => app.menu.pop() },
      ],
    };
  }
  const warnCustom = () => settings.warnCustomWads;
  const needsCustomOk = (room) => !!(room?.customWads && !net.isHost && warnCustom() && ui.customOk !== room.code);

  // The host switched the open room to custom WADs: ask the members who have not accepted yet.
  function checkCustom(room) {
    if (!room?.customWads) { if (ui.customOk === room?.code) ui.customOk = null; return; }
    if (!needsCustomOk(room) || ui.customAsking || !app.menu.stack.includes(lobby)) return;
    ui.customAsking = true;
    const code = room.code;
    app.menu.push(customScreen(() => {
      ui.customAsking = false;
      ui.customOk = code;
      getWads();
    }, () => {
      ui.customAsking = false;
      ui.leave();
      app.menu.stack = [S.main()];
      app.menu.push(multiplayerScreen || ui.multiplayer());
      return false;
    }));
  }

  const kickScreen = (m) => ({
    title: 'Kick',
    items: [
      P(`Ask ${m.name} to leave the room?`, 'white'),
      { type: 'action', label: 'Kick', run: () => { net.kick(m.id); app.menu.pop(); } },
      { type: 'action', label: 'Cancel', run: () => app.menu.pop() },
    ],
  });

  // ---- the lobby -------------------------------------------------------------------------------
  const L = {
    app, net, ui,
    draft: () => ui.draft.game,
    bots: () => ui.draft.botQuota,
    libraryIwads: () => { try { return library.list({ kind: 'iwad' }); } catch (e) { return []; } },
    setGame: (g) => { ui.draft.game = g; pushGame(); },
    setBots: (n) => { ui.draft.botQuota = n; pushGame(); },
    setReadyUp: (v) => { ui.draft.readyUp = v; net.send({ type: 'settings', readyUp: v }); saveDraft(ui.draft); },
    setAccess: (a, pw) => {
      ui.access = a;
      if (pw !== undefined) ui.password = pw;
      if (a === 'password' && !ui.password) { ui.status = 'Type a password for the room.'; rerender(); return; }
      ui.status = '';
      net.setAccess(a, a === 'password' ? ui.password : undefined);
      ui.draft.access = a;
      saveDraft(ui.draft);
      rerender();
    },
    chat: (text) => {
      if (net.chat) net.chat(text); else net.send({ type: 'chat', text });
      sound(chatSound(net.room?.game));
    },
    start: () => ui.start(),
    ready: (on) => net.ready(on),
    joinGame: () => (net.joinGame ? net.joinGame() : net.send({ type: 'dropin' })),
    leave: (pop) => {
      ui.leave();
      if (pop) app.menu.pop();                 // (back to Multiplayer)
    },
    copyLink: () => copyLink(),
    local: () => (net.local ? (/^link:\/\/bt\//.test(net.root) || hostingKind() === 'bt' ? 'Bluetooth' : 'LAN') : null),
    // the main menu's Options, over the lobby; Back returns to it. The host's room takes on what
    // changed there (the Doom 1 look and music go into the room's game)
    options: () => app.menu.push({ ...S.options(), onBack: () => { if (net.isHost && net.room) pushGame(); return true; } }),
    kick: (m) => app.menu.push(kickScreen(m)),
    openWads: () => app.menu.push(wadsTab(app.menu, {
      mode: 'lobby',
      onPick: (e) => {
        const ref = roomRef(e);
        const g = ui.draft.game;
        // (a WAD with an episode the IWAD lacks, e.g. SIGIL's E5, takes the room to its first map)
        if (!g.wads.some((w) => w.sha1 === ref.sha1)) L.setGame(withWad(g, ref));
        // straight back to the lobby (the WADs screens close; the lobby's own Back is not run)
        const at = app.menu.stack.indexOf(lobby);
        if (at >= 0) {
          app.menu.stack.length = at + 1;
          app.menu.popup = null;
          app.menu.sel = lobby._sel ?? app.menu.firstSelectable();
          app.menu.hooks.sound('select');
          app.menu.render();
        }
      },
      isPicked: (e) => (ui.draft.game.wads || []).some((w) => w.sha1 === roomRef(e).sha1),
      onUnpick: (e) => L.removeWad(roomRef(e).sha1),
    })),
    removeWad: (sha1) => L.setGame(withoutWad(ui.draft.game, sha1)),
    startProblem: () => startProblem(net.room),
  };
  const lobby = lobbyScreen(L);
  ui.lobbyScreen = lobby;
  // A library WAD as the room lists it (SIGIL from the re-release: the catalog's own SIGIL)
  function roomRef(e) {
    return library.ref?.(e.sha1) || { sha1: e.sha1, name: e.name, size: e.size, title: e.title, author: e.author || '', source: e.source, catalogId: e.catalogId ?? null };
  }

  let pushing = 0;
  async function pushGame() {
    saveDraft(ui.draft);
    rerender();
    if (!net.isHost) return;
    const ticket = ++pushing;
    const g = await finishGame(ui.draft.game);
    if (ticket !== pushing) return;
    ui.draft.game = g;
    if (net.setGame) net.setGame(g, ui.draft.botQuota);
    else net.setSettings(net.room?.name || ui.draft.name, g);
  }

  function startProblem(room) {
    if (!room?.game) return 'Choose a game first.';
    const others = room.members.filter((m) => m.id !== room.host);
    if (room.members.some((m) => m.missing?.iwad)) return `Everyone needs ${gameTitle(room.game)}.`;
    if (room.members.some((m) => m.missing?.wads?.includes(ML_SHA1))) return 'Everyone needs the Master Levels.';
    const nv = (room.game.wads || []).find((w) => w.nerve);
    if (nv && room.members.some((m) => m.missing?.wads?.includes(nv.sha1))) return 'Everyone needs the same No Rest for the Living (nerve.wad).';
    if (room.members.some((m) => m.missing?.wads?.length)) return 'Waiting for WAD downloads.';
    if (room.readyUp !== false && !others.every((m) => m.ready && m.connected !== false)) return 'Waiting for everyone to be ready.';
    return '';
  }

  // ---- actions ---------------------------------------------------------------------------------
  // (the room's game, when known before joining: its stock WADs go in the hello, so the room
  // never counts this page as getting them)
  const who = async (password, game = null) => ({ name: settings.name, password: password || undefined, players: ui.localPlayers || 1, have: await libraryHave(game) });

  function showLobby() {
    ui.status = '';
    ui.copied = false;
    app.menu.stack = [S.main(), multiplayerScreen || ui.multiplayer()];
    app.menu.push(lobby);
  }

  ui.host = async (d, kind = 'online') => {
    if (d.access === 'password' && !d.password) return setStatus('Set a password, or choose another privacy.');
    ui.draft = { ...ui.draft, name: d.name, access: d.access, readyUp: d.readyUp !== false };
    saveDraft(ui.draft);
    setStatus('Making the room...');
    try {
      const game = await finishGame(ui.draft.game);
      if (kind === 'online') net.useServer?.(null);
      else {
        await startHosting(kind, d.name);
        net.useServer?.(linkRoot('self'));
      }
      const code = await net.create({ name: d.name, access: d.access, password: d.password || undefined, game, botQuota: ui.draft.botQuota, readyUp: d.readyUp !== false });
      ui.password = d.password;
      ui.access = d.access;
      await net.join(code, await who(d.password, game));
      entered();
    } catch (e) {
      if (kind !== 'online') endLocal();
      setStatus(why(e.message));
    }
  };

  ui.join = async (code, password) => {
    code = cleanCode(code);
    if (!CODE_RE.test(code)) return setStatus('A room code has six letters and digits.');
    setStatus('Joining...');
    try {
      const info = await net.info(code);
      if (info.exists === false) throw new Error('no such room');
      if (info.customWads && warnCustom() && ui.customOk !== code) {
        ui.status = '';
        app.menu.push(customScreen(() => { ui.customOk = code; ui.join(code, password); }, () => true));
        return;
      }
      if (info.access === 'password' && !password) {
        ui.status = '';
        app.menu.push(passwordScreen(code));
        return;
      }
      ui.access = null;
      localScan?.leaving(net.local ? net.root : null);
      await net.join(code, await who(password, info.game));
      entered();
    } catch (e) {
      const reason = e.message;
      if (reason === 'iwad') {
        ui.status = '';
        app.menu.push(iwadScreen(code, password, e.need || net.need || net.lastNeed || null));
        return;
      }
      setStatus(why(reason));
    }
  };

  // In a room: the lobby, then the WADs it needs from the catalog or the host.
  function entered() {
    ui.chat = [];
    ui.knownCode = null;
    lastHave = '';
    if (net.isHost) {
      ui.draft = { ...ui.draft, game: net.room.game ? makeGame(net.room.game) : ui.draft.game, botQuota: net.room.botQuota ?? ui.draft.botQuota };
      ui.draft.game.wads = net.room.game?.wads || ui.draft.game.wads;
      // (the library's PWADs; and the room's stock WADs, for a page whose own copy differs)
      net.serveWads?.(async (sha1) => (await library.shareable(sha1)) || stockBytes(sha1));
    }
    ui.customAsking = false;
    showLobby();
    roomChanged(net.room);
    getWads();
  }

  async function stockBytes(sha1) {
    const file = (await stockWads(net.room?.game?.wads)).get(sha1);
    return file ? wadBytes(file) : null;
  }

  // what this page has, the stock WADs of the room's game included (the room checks before a
  // start). Kept in the hello too (net.setHave), so a connection that drops and comes back says
  // the same; sent again whenever it changes, and once in every room (entered).
  let lastHave = '';
  async function sendHave() {
    const room = net.room;
    const have = await libraryHave(room?.game);
    if (net.room !== room && net.room?.code !== room?.code) return;
    const key = (room?.code || '') + JSON.stringify(have);
    if (key === lastHave) return;
    lastHave = key;
    if (net.setHave) net.setHave(have); else if (net.have) net.have(have); else net.send({ type: 'have', ...have });
  }

  async function getWads() {
    if (needsCustomOk(net.room)) return;        // (not before the player accepts them)
    const wads = net.room?.game?.wads || [];
    const stock = await stockWads(wads);
    // (never the Master Levels: retail, each player brings their own)
    if (wads.some((w) => w.sha1 === ML_SHA1) && !mlAvailable()) ui.status = 'This room plays the Master Levels: add your copy in WADs.';
    // (nor No Rest for the Living: the same release as the host's, the player's own)
    const nv = wads.find((w) => w.nerve);
    if (nv && !library.has(nv.sha1)) ui.status = 'This room plays No Rest for the Living: add your nerve.wad (the same release as the host\'s) in WADs.';
    const refs = wads.filter((w) => !stock.has(w.sha1) && !library.has(w.sha1) && w.sha1 !== ML_SHA1 && !w.nerve);
    if (!refs.length) { await sendHave(); return; }
    ui.progress = `Getting ${refs.length} WAD${refs.length > 1 ? 's' : ''}...`;
    rerender();
    try {
      await library.ensure(refs, { fromPeer: (sha1) => net.requestWad(sha1), temporary: true });
      ui.progress = '';
      await sendHave();
    } catch (e) {
      ui.progress = '';
      ui.status = why('wads');
    }
    rerender();
  }

  ui.leave = () => {
    session.end();
    net.leave();
    endLocal();
    showAddress(null);
    dropTemporary();
    ui.customOk = null;
    ui.status = '';
    ui.progress = '';
  };

  ui.start = () => {
    if (startProblem(net.room)) return;
    net.start();
  };

  // The address bar shows the room's link (?join=CODE) while this page is in a room, so the
  // address itself can be shared; gone again when it leaves. Not in the apps (no address bar).
  function showAddress(code) {
    if (!/^https?:$/.test(location.protocol) || window.Capacitor?.isNativePlatform?.() || window.sharedoomApp || (code && net.local)) return;
    const params = new URLSearchParams(location.search);
    if (code) params.set('join', code);
    else params.delete('join');
    const q = params.toString();
    const want = location.pathname + (q ? '?' + q : '') + location.hash;
    if (want !== location.pathname + location.search + location.hash) history.replaceState(history.state, '', want);
  }

  ui.inviteLink = () => {
    const u = new URL(location.href);
    u.search = '';
    u.hash = '';
    u.searchParams.set('join', net.code || net.room?.code || '');
    // (a development page's own server goes along; the real site's links never carry one)
    const server = serverRoot();
    if (server !== serverRoot(new URLSearchParams())) u.searchParams.set('server', server);
    return u.toString();
  };

  async function copyLink() {
    const link = ui.inviteLink();
    ui.lastLink = link;
    try {
      await navigator.clipboard.writeText(link);
      ui.copied = true;
      log({ text: 'Invite link copied.', system: true });
    } catch (e) {
      log({ text: link, system: true });
    }
  }

  // ?join=CODE: into the room at once (the shell is up and the title runs).
  ui.fromLink = () => {
    const code = cleanCode(PARAMS.get('join'));
    if (!code) return;
    // (gone from the address until the room lets us in: showAddress puts it back then, and a
    // refused join leaves a clean address)
    const params = new URLSearchParams(location.search);
    params.delete('join');
    history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params : '') + location.hash);
    app.menu.stack = [S.main()];
    app.menu.push(multiplayerScreen || ui.multiplayer());
    ui.join(code, '');
  };

  // ---- the room --------------------------------------------------------------------------------
  function roomChanged(room) {
    if (!room) return;
    showAddress(room.code);
    // members who came or went (the room's joined/left messages may say so too)
    const ids = new Map(room.members.map((m) => [m.id, m.name]));
    if (ui.knownCode === room.code) {
      for (const [id, name] of ids) if (!ui.known.has(id)) announce('joined', id, name);
      for (const [id, name] of ui.known) if (!ids.has(id)) announce('left', id, name);
    }
    ui.knownCode = room.code;
    ui.known = ids;
    // slots for the host's engine; the host's game ended: ours too (gameEnded)
    session.roomChanged(room);
    if (room.game?.wads?.length && !ui.progress) getWads();   // (fetches what is missing, tells the room what we have)
    checkCustom(room);
    if (inLobby()) rerender();
  }

  function roomClosed(reason) {
    showAddress(null);
    endLocal();
    session.end();
    dropTemporary();
    ui.customOk = null;
    ui.chat = [];
    app.menu.stack = [S.main(), multiplayerScreen || ui.multiplayer()];
    app.menu.push(S.message('Room closed', [why(reason)]));
  }

  function showLobbyAgain() {
    if (!net.room) return;
    if (!inLobby()) {
      app.menu.stack = [S.main(), multiplayerScreen || ui.multiplayer()];
      app.menu.push(lobby);
    }
    rerender();
  }

  // The room started the game (or we drop into one under way): a fresh engine.
  function startGame(m) {
    ui.status = '';
    return session.start(m);
  }

  // Our game is over: the host ended it, we quit it, or our engine stopped (an error).
  function gameEnded(why, text) {
    if (why === 'over') log({ text: 'The game is over.', system: true });
    if (why === 'error' && text) ui.status = text;
    if (net.room) showLobbyAgain();
    else app.menu.reset(S.main());
  }

  ui.colourRamp = (slot) => PLAYER_RAMPS[slot];
  return ui;
}
