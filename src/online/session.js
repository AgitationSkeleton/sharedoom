// A room's game on this page: starts the engine when the room starts a game (or when this page
// drops into one under way), carries the engine's packets to and from the room, keeps the host's
// engine told who the room wants in each slot, and runs the in-game chat (T opens the input line,
// Enter sends, Esc cancels; messages show on the HUD with the chat sound).
//
// The game's protocol is the engine's own (engine/src/doom/sd_online.c): the host's engine is
// the clock and sends every tic; a drop-in joiner's engine starts with -sdjoin and loads a
// snapshot of the running game from the host. The room (server/src/room.js) decides the slots;
// this page only turns them into engine arguments (everyone) and slot wishes (the host).
//
//   const session = new NetSession(app, online, { ended(why), status(text) })
//   session.start(startMessage)   room 'start' {game, players, slots, dropin}
//   session.quit()                Quit Game: out of the game (the room stays); the host ends it
//   session.end()                 stop our engine (the room's game is over, or the room closed)

import { iwadById, iwadInfo, episodeById, PWADS } from '../shell/catalog.js';
import { rulesArgs, slotTeams, isTeamMode, STANDIN_MUTATORS } from '../shell/rules.js';
import { DOOM1_GAMES } from '../wad/randopool.js';
import { cleanFileName } from '../wads/identify.js';
import { ML_SHA1, mlOrderOf, mlFileName } from '../wads/mldata.js';
import { stockWads } from '../shell/lobby/game.js';

const KIND = { empty: 0, human: 1, bot: 2 };
const MAX_BUFFERED = 60000;     // packets kept while our engine starts
const CHAT_MAX = 120;

/**
 * The PWADs a room's game needs: bundled file names, and library WADs (by WadRef). stock: the
 * game's WADs this page ships (sha1 -> file, lobby/game.js stockWads): those are its own files,
 * however the host listed them; without it, bundled names as the host gave them.
 */
export function gameWads(game, stock = null) {
  const files = [];
  const refs = [];
  const bundled = (name) => PWADS.flatMap((p) => p.episodes.flatMap((e) => e.files || [])).find((f) => f.toLowerCase() === String(name).toLowerCase());
  if (game.pwad) {
    const p = PWADS.find((x) => x.id === game.pwad);
    files.push(...(p?.episodes[0].files || []));
  } else if (game.wads?.length) {
    for (const w of game.wads) {
      const f = stock ? stock.get(w.sha1)
        : w.source !== 'upload' && (bundled(w.name) || (w.catalogId && PWADS.find((p) => p.id === w.catalogId)?.episodes[0].files?.[0]));
      if (f) files.push(f);
      else refs.push(w);
    }
  } else if (typeof game.episode === 'string') {
    const p = PWADS.find((x) => x.id === game.episode);
    if (p) files.push(...(p.episodes[0].files || []));
  }
  return { files, refs };
}

/**
 * Engine arguments for a room's game. Every node gets the same game arguments; the slots at the
 * start (-sdslots), this node's slots (-sdme) and -sdjoin (a drop-in) differ.
 */
/** A number from the room's code: every node gets the same. */
export const codeSeed = (code) => [...String(code || '')].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7) & 0x7fffffff;

// (the room's game comes from the host, through the server: every field that becomes an engine
// argument is a whole number in range, so nothing in it can be read as an option or a file)
const int = (v, lo, hi, dflt) => (Number.isInteger(v) && v >= lo && v <= hi ? v : dflt);

/**
 * Mutators that may place Doom II's things in a Doom 1 game: every node adds Freedoom 2's art
 * and sounds to the IWAD (main.js app.standinSources). Read from the room's game, so all agree.
 */
export const standinsFor = (game) => DOOM1_GAMES.includes(game?.iwad) && !!((game.rules?.mutators || 0) & STANDIN_MUTATORS);

export function netArgs(game, { host, slots, me, dropin, code = '' }) {
  const iwad = iwadInfo(game.iwad) || iwadById(game.iwad);
  const map = int(game.map, 1, 99, 1);
  const a = ['-sdnet', host ? 'host' : 'join', '-skill', String(int(game.skill ?? 2, 0, 4, 2) + 1)];
  if (iwad.format === 'ExMy') {
    // episode: a number, an episode id (the lobby's), or folded into map as e*10+m
    const ep = Number.isInteger(game.episode) ? int(game.episode, 1, 9, 1)
      : map > 10 ? Math.floor(map / 10)
      : (typeof game.episode === 'string' && iwad.episodes ? episodeById(iwad, game.episode)?.episode : 0) || iwad.episodes?.[0]?.episode || 1;
    a.push('-warp', String(ep || 1), String(map > 10 ? map % 10 : map));   // (10: E1M10, the Xbox's Sewers)
  } else {
    a.push('-warp', String(map).padStart(2, '0'));
  }
  if (game.mode === 'dm' || isTeamMode(game.mode)) a.push('-deathmatch');
  if (game.mode === 'altdeath') a.push('-altdeath');
  const rules = game.rules || {};
  if (game.monsters === false || rules.nomonsters) a.push('-nomonsters');
  // the shared rules contract (engine/src/doom/sd_rules.h); bots come from the room's slots,
  // teams from the slots' choices, the mutators' seed from the room's code
  a.push(...rulesArgs({
    ...rules, mode: 'coop', bots: 0,
    fraglimit: rules.fraglimit ?? game.fraglimit ?? 0, timelimit: rules.timelimit ?? game.timelimit ?? 0,
    teams: isTeamMode(game.mode) ? game.mode : undefined,
    team: slotTeams(game.mode, slots.map((s) => (s.kind === 'human' ? s.team : null)), slots.map((s) => s.kind !== 'human')),
    seed: codeSeed(code),
  }));
  a.push('-sdslots', slots.map((s) => (s.kind === 'human' ? 'h' : s.kind === 'bot' ? 'b' : 'e')).join(''));
  a.push('-sdme', me.join(','));
  if (dropin) a.push('-sdjoin');
  if (standinsFor(game)) a.push('-sdstandins');
  if (rules.lagcomp === 0) a.push('-sdunlagged', '0');   // (Lag compensation: on unless the room says off)
  return a;
}

export class NetSession {
  constructor(app, online, hooks = {}) {
    this.app = app;
    this.net = online;
    this.hooks = hooks;
    this.playing = false;          // our engine runs this room's game
    this.engine = null;
    this.buffer = [];
    this.peers = new Map();        // member id -> peer (the host forgets leavers' nodes)
    this.lastEvent = null;
    this.chatting = false;
    this.chatText = '';
    app.chatKey = (e, down) => this.chatKey(e, down);
    app.netSession = this;
    // A hidden page gets no animation frames: the engine's online loop runs from a timer then,
    // so the host's game goes on for everyone and a hidden member keeps up.
    setInterval(() => this.pump(), 200);
    // Between frames, a visible page's engine makes (host) or sends (member) what is due at once
    // instead of at the next frame (sharedoom_online_tick).
    setInterval(() => this.tick(), 4);
  }

  tick() {
    const eng = this.engine;
    if (!this.playing || document.hidden || !eng?.running || !eng.mod._sharedoom_online_tick) return;
    try {
      eng.mod._sharedoom_online_tick();
    } catch (e) {
      if (e !== 'unwind' && e?.name !== 'ExitStatus') console.warn(e);
    }
  }

  pump() {
    const eng = this.engine;
    if (!this.playing || !document.hidden || !eng?.running) return;
    try {
      eng.mod._sharedoom_online_pump();
    } catch (e) {
      if (e !== 'unwind' && e?.name !== 'ExitStatus') console.warn(e);
    }
  }

  get isHost() { return this.net.isHost; }

  // ---- the game starts ----------------------------------------------------------------------
  async start(m) {
    const room = this.net.room;
    if (!room || !m.slots || !m.players.some((p) => p.id === this.net.you)) return;
    if (this.playing) return;
    const game = m.game;
    const me = m.slots.map((s, i) => (s.kind === 'human' && s.member === this.net.you ? [s.local, i] : null))
      .filter(Boolean).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
    if (!me.length) return;
    const host = room.host === this.net.you;
    const { files, refs } = gameWads(game, await stockWads(game.wads));
    let fileEntries = [];
    try {
      fileEntries = await this.libraryWads(refs, game);
    } catch (e) {
      this.hooks.status?.(e.message || 'Could not get the game\'s WADs.');
      if (!host) this.net.leaveGame();
      return;
    }
    this.playing = true;
    this.started = false;
    this.hostId = room.host;
    this.dropin = !!m.dropin;
    this.lastEvent = null;
    this.buffer = [];
    this.engine = null;
    const eng = await this.app.startNetGame({
      iwad: this.app.resolveIwad?.(game) || iwadById(game.iwad),
      files,
      fileEntries,
      args: netArgs(game, { host, slots: m.slots, me, dropin: m.dropin, code: room.code || this.net.code }),
      wadOpts: { assets: !!game.overlay, music: game.music === 'doom', standins: standinsFor(game) },
      xbox: game.xbox !== false,     // (the host's Game > Enable Xbox Levels)
      // one local player: any pad; splitscreen: keyboard and mouse for the first, a pad each for
      // the others (the lobby may choose: this.padOwners)
      padOwners: this.padOwners || (me.length > 1 ? me.map((_, i) => (i ? i - 1 : null)) : ['any']),
      net: {
        send: (peer, bytes) => this.net.sendPacket(peer, bytes),
        event: (what, detail) => this.event(what, detail),
        exited: (code, msg) => this.exited(code, msg),
        quit: () => this.quit(),
        isHost: () => this.isHost,      // (the pause menu: Return to Lobby, or Back to the Room)
      },
    });
    if (!eng || !this.playing) return;
    this.engine = eng;
    const local = me.map((slot) => m.slots[slot]);
    if (me.length > 1) {
      eng.localKeyboard(0);
      local.forEach((s, i) => eng.localName(i, s.name || ''));
    }
    if (host) this.tellHost(this.net.room);
    const buffered = this.buffer;
    this.buffer = [];
    for (const [peer, bytes] of buffered) eng.netRecv(peer, bytes);
  }

  // WADs of the game this page does not bundle: from the wads library (src/wads/library.js, if
  // present), fetching what is missing (upload-source ones from the host through the room).
  async libraryWads(refs, game = null) {
    // The Master Levels: every node builds the game's PWAD from its own copy (retail: never sent)
    const ml = refs.some((w) => w.sha1 === ML_SHA1) && mlOrderOf(game?.episode);
    if (refs.some((w) => w.sha1 === ML_SHA1)) {
      if (!ml) throw new Error('Unknown Master Levels game.');
      const { buildMl, mlAvailable } = await import('../wads/masterlevels.js');
      if (!mlAvailable()) throw new Error('This game needs the Master Levels: add your copy in WADs.');
      const rest = await this.libraryWads(refs.filter((w) => w.sha1 !== ML_SHA1));
      return [...rest, { name: mlFileName(ml), bytes: await buildMl(ml) }];
    }
    if (!refs.length) return [];
    const lib = this.app.wadLibrary;
    if (!lib) throw new Error('This game needs WADs this page cannot load.');
    await lib.ensure?.(refs, { fromPeer: (sha1) => this.net.requestWad(sha1), temporary: true });   // (lobby WADs: temporary unless curated)
    // (names from the host: plain file names only; the engine also makes them unique)
    return Promise.all(refs.map(async (w) => ({ name: cleanFileName(w.name, 'LOBBY.WAD').toLowerCase(), bytes: await lib.get(w.sha1) })));
  }

  packet(peer, bytes) {
    if (!this.playing) return;
    if (this.engine?.running) this.engine.netRecv(peer, bytes);
    else if (this.buffer.length < MAX_BUFFERED) this.buffer.push([peer, bytes.slice()]);
  }

  // The host's engine: who the room wants in each slot.
  tellHost(room) {
    const eng = this.engine;
    if (!eng?.running || !room) return;
    const peerOf = new Map(room.members.map((m) => [m.id, m.peer]));
    room.slots.forEach((s, i) => {
      const peer = s.kind === 'human' ? peerOf.get(s.member) : 0;
      eng.onlineWant(i, s.kind === 'human' && peer === undefined ? 0 : KIND[s.kind] ?? 0, peer || 0, s.local || 0);
    });
  }

  // ---- the room changes ---------------------------------------------------------------------
  roomChanged(room) {
    // The host left and the room has a new one (server/src/room.js handOff): if it is us, our
    // engine becomes the game's clock; otherwise ours says hello to the new host's.
    if (this.playing && this.hostId && room.host !== this.hostId) {
      const was = this.hostId;
      this.hostId = room.host;
      if (was === this.net.you) {
        // (we were the host and lost the room for a while: the game went on without us)
        this.end();
        this.hooks.ended?.('error', 'You lost the connection, so the game went on with another host.');
        return;
      }
      if (room.host === this.net.you) {
        this.tellHost(room);
        if (!this.engine?.running || !this.engine.onlinePromote()) {
          this.net.ended();
          this.end();
          this.hooks.ended?.('error', 'The host left before the game reached you.');
          return;
        }
      } else {
        this.engine?.onlineNewHost();
      }
    }
    if (this.playing) this.hostId = room.host;
    if (this.playing && this.isHost) {
      // members gone from the room: their nodes start over if the peer comes back
      for (const [id, peer] of this.peers) if (!room.members.some((m) => m.id === id)) this.engine?.onlineForget(peer);
      this.tellHost(room);
    }
    this.peers = new Map(room.members.map((m) => [m.id, m.peer]));
    // The host's game ended (they quit it): ours ends too.
    if (this.playing && !room.inGame) {
      this.end();
      this.hooks.ended?.('over');
    }
  }

  chat(m) {
    if (this.playing && this.engine?.running) this.engine.hudMessage(`${m.name}: ${m.text}`, true);
  }

  joined(m) {
    if (this.playing && this.engine?.running && m.member !== this.net.you) this.engine.hudMessage(`${m.name} joined`, false);
  }

  left(m) {
    if (this.playing && this.engine?.running) this.engine.hudMessage(`${m.name} left`, false);
  }

  // ---- the engine says ------------------------------------------------------------------------
  event(what, detail) {
    this.lastEvent = what;
    if (what === 'started') this.started = true;
    if (what === 'desync') console.warn('netgame out of sync:', detail);
  }

  // Our engine stopped by itself: an error (other WADs, the host's game unreachable).
  exited(code, msg) {
    const was = this.playing;
    this.playing = false;
    this.engine = null;
    this.closeChat();
    if (!was) return;
    if (this.isHost && this.net.room?.inGame) this.net.ended();
    else if (this.net.room?.inGame) this.net.leaveGame();
    const why = code === 0 ? '' : this.lastEvent === 'wadmismatch' ? 'Your game files differ from the host\'s, so you cannot play this game.' : msg || 'The game stopped.';
    this.hooks.ended?.('error', why);
  }

  /** Quit Game in the pause menu: out of the game, the room stays (the host's quit ends it). */
  quit() {
    if (!this.playing) return;
    if (this.isHost) this.net.ended();
    else this.net.leaveGame();
    this.end();
    this.hooks.ended?.('quit');
  }

  /** Stop our engine. */
  end() {
    if (!this.playing) return;
    this.playing = false;
    this.engine = null;
    this.closeChat();
    this.app.endNetGame();
  }

  // ---- chat -----------------------------------------------------------------------------------
  chatKey(e, down) {
    if (!this.playing || !this.engine?.running) return false;
    if (!this.chatting) {
      if (!down || e.code !== 'KeyT' || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return false;
      this.app.releaseInput?.();
      this.chatting = true;
      this.chatText = '';
      this.engine.chatLine(true, '');
      this.swallowT = true;          // (the T's own character must not be typed)
      return true;
    }
    if (!down) return true;
    if (e.code === 'Escape') {
      this.closeChat();
    } else if (e.code === 'Enter' || e.code === 'NumpadEnter') {
      const text = this.chatText.trim();
      this.closeChat();
      if (text) this.net.chat(text);
    } else if (e.code === 'Backspace') {
      this.chatText = this.chatText.slice(0, -1);
    } else if (e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      if (this.swallowT && e.code === 'KeyT' && e.repeat) return true;
      if (this.chatText.length < CHAT_MAX) this.chatText += e.key;
    }
    this.swallowT = false;
    if (this.chatting) this.engine.chatLine(true, this.chatText);
    return true;
  }

  closeChat() {
    if (!this.chatting) return;
    this.chatting = false;
    this.chatText = '';
    this.engine?.chatLine(false);
  }
}
