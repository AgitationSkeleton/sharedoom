// Injected by lobby tests before any page script: an `Online`-shaped room client
// (src/online/net.js) that keeps the room in the page and speaks the room
// messages of docs/ROUND2.md, so the lobby is tested without the server.
// screens-online.js uses it only with ?test&fakeroom. Test controls: window.__fake.
(() => {
  let next = 1;
  class FakeOnline {
    constructor(root, on = {}) {
      this.on = on;
      this.room = null;
      this.you = null;
      this.code = null;
      this.sent = [];
      this.refuse = null;          // { reason, need } for the next join
      this.inGame = false;
      this.created = null;
      // GET /lobbies entries (the net branch's fields)
      const lw = { sha1: 'aa', name: 'LIMEWAR.WAD', size: 1, title: 'LIMEWAR', source: 'catalog', catalogId: 'limewar' };
      this.rooms = [
        { code: 'K7RQ2M', name: '', hostName: 'Vio', country: 'NL', hostRtt: 20, players: 2, maxPlayers: 4, access: 'public',
          inGame: false, customWads: false, game: { iwad: 'freedm', episode: 'limewar', map: 1, mapName: 'MAP01 Hangway', mode: 'dm', wads: [lw] } },
        { code: 'ZX4H8P', name: 'Coop night', hostName: 'Sam', country: 'US', hostRtt: 80, players: 1, maxPlayers: 4, access: 'password',
          inGame: true, customWads: false, game: { iwad: 'doom1', episode: 'doom1.e1', map: 1, mapName: 'E1M1', mode: 'coop', wads: [] } },
        { code: 'Q9WERT', name: 'Plutonia pain', hostName: 'Kim', country: 'XX', hostRtt: 140, players: 4, maxPlayers: 4, access: 'public',
          inGame: false, customWads: true, game: { iwad: 'plutonia', episode: 'plutonia', map: 7, mapName: 'MAP07', mode: 'coop',
            wads: [{ sha1: 'bb', name: 'PL2.WAD', size: 1, title: 'Plutonia 2', source: 'upload', catalogId: null }] } },
        { code: 'M3NBVC', name: 'Greenwar duel', hostName: 'Ash', hostRtt: 35, players: 1, maxPlayers: 4, access: 'invite',
          inGame: false, customWads: false, game: { iwad: 'freedoom2', episode: 'freedoom2', map: 1, mapName: 'MAP01', mode: 'dm',
            wads: [{ sha1: 'cc', name: 'GREENWAR.WAD', size: 1, title: 'Greenwar', source: 'catalog', catalogId: 'greenwar' }] } },
      ];
      window.__fake = this;
    }
    get isHost() { return !!(this.room && this.room.host === this.you); }
    get me() { return this.room?.members.find((m) => m.id === this.you) || null; }
    async list() { return this.rooms; }
    async info(code) { return { exists: true, access: 'public', code, customWads: !!this.customInfo?.[code] }; }
    async create(opts) { this.created = opts; return 'K7RQ2M'; }
    async join(code, who) {
      this.who = who;
      if (this.refuse) {
        const r = this.refuse;
        this.refuse = null;
        const e = new Error(r.reason);
        e.need = r.need;
        throw e;
      }
      this.code = code;
      this.you = 'me';
      const c = this.created;
      const me = { id: 'me', name: who.name, peer: c ? 0 : 1, players: who.players || 1, ready: false, rtt: 24, host: !!c, missing: { iwad: false, wads: [] } };
      const members = c ? [me] : [{ id: 'h0', name: 'Vio', peer: 0, players: 1, ready: true, rtt: 31, host: true, missing: { iwad: false, wads: [] } }, me];
      this.room = {
        code, name: c?.name || "Vio's room", host: c ? 'me' : 'h0', access: c?.access || 'public', inGame: this.inGame,
        game: c?.game || { iwad: 'freedoom2', iwadSha1: null, commercial: false, episode: 'freedoom2', map: 1, mapName: 'MAP01',
          mode: 'coop', skill: 2, monsters: true, rules: {}, wads: [], overlay: false, music: 'freedoom' },
        botQuota: c?.botQuota ?? 1, members,
      };
      if (!c && this.nextGame) Object.assign(this.room.game, this.nextGame);
      this.slots();
      setTimeout(() => this.on.room?.(this.room), 0);
      return this.room;
    }
    slots() {
      const r = this.room;
      const s = [];
      for (const m of r.members) for (let l = 0; l < (m.players || 1); l++) s.push({ kind: 'human', member: m.id, local: l, name: m.name });
      let bots = r.botQuota || 0;
      while (s.length < 4) s.push(bots-- > 0 ? { kind: 'bot', member: null, local: 0, name: '' } : { kind: 'empty', member: null, local: 0, name: '' });
      r.slots = s.slice(0, 4);
      // (the net branch's flag: any WAD that is not a curated catalog entry)
      r.customWads = (r.game?.wads || []).some((w) => w.source !== 'catalog');
    }
    emit() { this.slots(); this.room = JSON.parse(JSON.stringify(this.room)); this.on.room?.(this.room); }
    leave() { this.room = null; this.code = null; this.you = null; this.created = null; }
    send(m) { this.sent.push(m); }
    setGame(game, botQuota) { this.sent.push({ type: 'settings', game, botQuota }); this.room.game = game; this.room.botQuota = botQuota; this.emit(); }
    setSettings(name, game) { this.sent.push({ type: 'settings', name, game }); this.room.game = game; this.emit(); }
    setAccess(access, password) { this.sent.push({ type: 'access', access, password }); this.room.access = access; this.emit(); }
    chat(text) {
      this.sent.push({ type: 'chat', text });
      setTimeout(() => this.on.chat?.({ type: 'chat', from: this.you, name: this.me.name, text, slot: this.room.slots.findIndex((s) => s.member === this.you) }), 10);
    }
    ready(on) { this.me.ready = !!on; this.emit(); }
    kick(id) { this.sent.push({ type: 'kick', member: id }); this.removeMember(id); }
    start() { this.sent.push({ type: 'start' }); }
    ended() { this.sent.push({ type: 'ended' }); }
    joinGame() { this.sent.push({ type: 'dropin' }); }
    have(h) { this.sent.push({ type: 'have', ...h }); }
    requestWad(sha1) { this.sent.push({ type: 'wadreq', sha1 }); return Promise.resolve(new Uint8Array(16)); }
    serveWads(f) { this.serving = f; }
    sendPacket() {}
    // ---- test controls ----
    addMember(name, extra = {}) {
      const id = 'p' + next++;
      this.room.members.push({ id, name, peer: this.room.members.length, players: 1, ready: false, rtt: 40 + next * 7, host: false, missing: { iwad: false, wads: [] }, ...extra });
      this.on.joined?.({ type: 'joined', member: id, name });
      this.emit();
      return id;
    }
    removeMember(id) {
      const m = this.room.members.find((x) => x.id === id);
      this.room.members = this.room.members.filter((x) => x.id !== id);
      this.on.left?.({ type: 'left', member: id, name: m?.name });
      this.emit();
    }
    say(id, text) {
      const m = this.room.members.find((x) => x.id === id);
      this.on.chat?.({ type: 'chat', from: id, name: m?.name || '?', text, slot: this.room.slots.findIndex((s) => s.member === id) });
    }
    patch(f) { f(this.room); this.emit(); }
  }
  window.__FakeOnline = FakeOnline;
})();
