// High Scores from games played here (server: server/src/scores.js; the screen: screens-scores.js).
//
// A finished level of a single-player game goes to the master server: map, time, par, kills /
// items / secrets %, skill, and whether it was Ultra Nightmare. A finished deathmatch map
// (a skirmish against bots, or an online room) goes as a result: frags, deaths, won or not.
// Each level or match gets its own start token when it begins (the server checks the time
// claimed against it).
//
// Never recorded: Randomizer runs, Chocolate games (never started through here), splitscreen,
// demos, games where a cheat was used (the engine says so), team games, single-player games
// with PWADs (their maps are not the IWAD's), and players without a name. A level a saved game
// was loaded into (Load Game, F9, a save from the main menu) is not recorded either; the levels
// after it, each entered through its intermission, are. Saving changes nothing, and neither does
// an asset swap (the Doom 1 look, the music: the same game goes on in a new engine).

import { serverRoot } from '../online/net.js';
import { settings } from './settings.js';

const two = (n) => String(n).padStart(2, '0');
const pct = (n, total) => (total > 0 ? Math.min(100, Math.round((100 * n) / total)) : 100);

export function initRecords(app) {
  let run = null;
  let timer = 0;
  const log = { posted: [], replies: [], tokens: 0, errors: [] };

  const api = async (path, body) => {
    const r = await fetch(serverRoot() + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { ok: r.ok, status: r.status, json: await r.json().catch(() => ({})) };
  };

  async function newToken(r) {
    r.token = null;
    if (r.loaded) return;                             // (a loaded level: no score)
    try {
      const res = await api('/scores/start', { iwad: r.iwad });
      if (res.ok && res.json.token && run === r) { r.token = res.json.token; log.tokens++; }
    } catch (e) { log.errors.push(String(e)); }
  }

  async function submit(r, body) {
    if (!r.token || !settings.name) return;
    body = { ...body, token: r.token, name: settings.name, iwad: r.iwad };
    r.token = null;
    log.posted.push(body);
    try { log.replies.push((await api('/scores', body)).json); } catch (e) { log.errors.push(String(e)); }
  }

  function finished(r, st) {
    const eng = r.eng;
    if (r.loaded) { r.loaded = false; r.token = null; return; }   // the loaded level: the next one counts
    if (r.cheated || st[13]) return;                  // a cheat, a demo
    const map = eng.status()[20] ? 'MAP' + two(st[11]) : `E${st[10]}M${st[11]}`;
    if (r.kind === 'level') {
      submit(r, { kind: 'level', map, skill: st[12], time: st[2], par: Math.round(st[3] / 35),
        kills: pct(st[4], st[7]), items: pct(st[5], st[8]), secrets: pct(st[6], st[9]), ...(r.un ? { un: true } : {}) });
      return;
    }
    const sb = eng.scoreboard();
    if (!sb || sb.teams || sb.ctf) return;
    const me = sb.players[sb.consoleplayer];
    const others = sb.players.filter((p, i) => p.ingame && i !== sb.consoleplayer);
    if (!me?.ingame || !others.length) return;
    const best = Math.max(...others.map((p) => p.frags));
    const dmMap = sb.commercial ? 'MAP' + two(sb.map) : `E${sb.episode}M${sb.map}`;
    submit(r, { kind: 'dm', map: dmMap, frags: Math.max(0, me.frags), deaths: me.deaths, win: me.frags > best,
      secs: Math.max(1, Math.floor(sb.leveltime / 35)), ...(r.online ? { online: true } : {}) });
  }

  function poll() {
    const r = run;
    if (!r || r.swap) return;                         // (an asset swap: its new engine is not up yet)
    if (r.eng !== app.engine || !r.eng.running) { stop(); return; }
    const st = r.eng.recordStatus();
    if (!st) return;
    if (st[0]) r.cheated = true;                      // (kept across an asset swap's new engine)
    const gs = st[1];
    if (r.resume) {                                   // an asset swap: until the save is loaded again
      if (gs !== 0) return;
      r.resume = false;
      r.state = 0;
      return;
    }
    if (gs === 0 && r.state !== 0) newToken(r);       // a level or match begins
    if (gs === 1 && r.state === 0) finished(r, st);   // ... and is over
    r.state = gs;
  }

  function stop() {
    run = null;
    clearInterval(timer);
    timer = 0;
  }

  app.records = {
    log,
    /**
     * A game started (app.startGame / app.startNetGame / app.startSaved). net: an online room's
     * game; loaded: it starts from a saved game (that level is not recorded).
     */
    start(eng, current, { net = false, loaded = false } = {}) {
      stop();
      if (!eng || !current) return;
      const args = current.args || [];
      const dm = args.includes('-deathmatch') || args.includes('-altdeath');
      if (current.rando || current.local || args.includes('-sdrando')) return;
      if (!dm && (net || (current.files || []).length)) return;
      run = { eng, iwad: current.iwad.game || current.iwad.id, kind: dm ? 'dm' : 'level', un: !!current.un, online: net,
        state: -1, token: null, loaded: !!loaded, cheated: false, resume: false, swap: false };
      timer = setInterval(poll, 500);
    },
    /** A saved game was loaded into the running engine: this level is not recorded. */
    loaded() {
      if (!run) return;
      run.loaded = true;
      run.token = null;
    },
    /** An asset swap begins (app.swapAssets): the old engine is about to go. */
    swapping() {
      if (run) run.swap = true;
    },
    /** ... and the same game goes on in the new engine, from a save of that moment. */
    moved(eng) {
      if (!run || !eng) return;
      run.eng = eng;
      run.swap = false;
      run.resume = true;
    },
    stop,
  };
}
