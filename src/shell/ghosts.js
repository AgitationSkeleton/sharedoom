// Ultra Nightmare's death ghosts (server: server/src/ghosts.js; engine: engine/src/doom/sd_un.c).
//
// A run starts with a start token from the master server. When the player dies, the death
// goes to the server: name, IWAD, map, spot and the run's play time, with the token (the
// server checks the time against when the token was made). Death restarts the run, so a new
// token follows. When a level starts, that map's ghosts come back and the engine draws them.
//
// Randomizer runs send no spot and fetch no ghosts: a seed moves every monster and item, so a
// death spot means nothing to anyone else. Their deaths are still reported, marked rando.
// Games with PWADs have no ghosts (their maps are not the IWAD's).

import { serverRoot } from '../online/net.js';
import { settings } from './settings.js';

const two = (n) => String(n).padStart(2, '0');
export const clock = (secs) => {
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
};

export function initGhosts(app) {
  let run = null;
  let timer = 0;
  // (for the tests: what was sent and fetched)
  const log = { posted: [], fetched: [], tokens: 0, errors: [] };

  const api = async (path, body) => {
    const r = await fetch(serverRoot() + path, body ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    } : {});
    return { ok: r.ok, status: r.status, json: await r.json().catch(() => ({})) };
  };

  const newToken = async (r) => {
    r.token = null;
    try {
      const res = await api('/ghosts/start', { iwad: r.iwad });
      if (res.ok && res.json.token && run === r) { r.token = res.json.token; log.tokens++; }
    } catch (e) { log.errors.push(String(e)); }
  };

  const mapName = (eng, episode, map) => (eng.status()[20] ? 'MAP' + two(map) : `E${episode}M${map}`);

  async function fetchGhosts(r, map) {
    try {
      const res = await api(`/ghosts?iwad=${encodeURIComponent(r.iwad)}&map=${map}`);
      if (run !== r || !res.ok || r.eng !== app.engine) return;
      log.fetched.push(map);
      r.eng.ghostsClear();
      for (const g of res.json.ghosts || []) r.eng.ghostAdd(g.x, g.y, g.name ? `${g.name} - ${clock(g.secs | 0)}` : '');
    } catch (e) { log.errors.push(String(e)); }
  }

  async function report(r, st) {
    const map = mapName(r.eng, st[5], st[6]);
    const body = { token: r.token, name: settings.name, iwad: r.iwad, map, secs: Math.floor(st[7] / 35) };
    if (r.rando) body.rando = true;
    else Object.assign(body, { x: st[2], y: st[3], angle: Math.round((st[4] / 65536) * 360) % 360 });
    log.posted.push(body);
    try { await api('/ghosts', body); } catch (e) { log.errors.push(String(e)); }
    if (run === r) newToken(r);           // death restarts the run
  }

  function poll() {
    const r = run;
    if (!r) return;
    if (r.eng !== app.engine || !r.eng.running) { stop(); return; }
    const st = r.eng.unStatus();
    if (!st?.[0]) return;
    if (st[8] !== r.levels && r.eng.status()[0] === 0) {
      r.levels = st[8];
      const gs = r.eng.gameStatus();
      if (!r.rando) fetchGhosts(r, mapName(r.eng, gs[1] || 1, gs[2] || 1));
    }
    if (st[1] > r.deaths) {
      r.deaths = st[1];
      report(r, st);
    }
  }

  function stop() {
    run = null;
    clearInterval(timer);
    timer = 0;
  }

  app.ghosts = {
    log,
    /** A game started: an Ultra Nightmare run of an IWAD without PWADs takes part. */
    start(eng, current) {
      stop();
      if (!current?.un || (current.files || []).length) return;
      run = { eng, iwad: current.iwad.game || current.iwad.id, rando: !!current.rando, deaths: 0, levels: -1, token: null };
      newToken(run);
      timer = setInterval(poll, 500);
    },
    stop,
  };
}
