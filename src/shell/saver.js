// Screensaver (main menu): random levels watched from a bot, one engine start
// per level. The engine side is engine/src/doom/sd_saver.c (-sdsaver): there
// player 1 is a bot too, no intermission ever shows, and it says when the
// level is over (an exit, a frag or time limit, the bot's death in single
// player, or the time cap). Then the next roll starts behind the melt.
// No input reaches the game; Esc or Start pauses. Nothing is saved or sent.

import { IWADS, LIMEWAR_INFO, mapsOf, gameArgs } from './catalog.js';
import { makeRules, RULE_BOTH } from './rules.js';
import { PAD_START } from './settings.js';
import { clone } from './theme.js';

// How often each source is picked (one table). Doom 1's E1M1-E1M9 get about half.
export const SAVER_WEIGHTS = {
  doom1: 50,          // Doom Shareware E1M1-E1M9
  freedoom1: 12,
  freedoom2: 12,
  freedm: 9,          // deathmatch only
  limewar: 9,         // deathmatch only, on FreeDM; never its secret MAP32
  library: 8,         // the player's own IWADs, all together
};
export const SAVER_SKIRMISH = 0.3;              // other IWADs: chance of a skirmish instead of single player
export const SAVER_CAP = { sp: 300, dm: 240 };  // seconds per level
export const SAVER_SKILL = 3;                   // Ultra-Violence
export const SAVER_CAPTION_MS = 5000;

const bundled = (id) => IWADS.find((w) => w.id === id);

// Every map of a game's own episodes (not add-on episodes such as FreeDM's LIMEWAR).
function gameMaps(iwad) {
  const out = [];
  for (const ep of iwad.episodes) {
    if (ep.files?.length || ep.id?.endsWith('.dm')) continue;
    let maps = mapsOf(iwad, ep, { xbox: false });
    if (iwad.game === 'chex') maps = maps.slice(0, 5);      // Chex Quest has five
    for (const m of maps) out.push({ ep: { ...ep, episode: m.episode || ep.episode, map: m.map }, lump: m.lump, name: m.name });
  }
  return out;
}

/** The sources a roll picks from: [{ id, weight, iwad, maps, dm }]. library: iwadGame() objects. */
export function saverPool(library = []) {
  const fdm = bundled('freedm');
  const lw = LIMEWAR_INFO;
  const pool = [
    { id: 'doom1', iwad: bundled('doom1'), maps: gameMaps(bundled('doom1')).filter((m) => m.ep.episode === 1) },
    { id: 'freedoom1', iwad: bundled('freedoom1'), maps: gameMaps(bundled('freedoom1')) },
    { id: 'freedoom2', iwad: bundled('freedoom2'), maps: gameMaps(bundled('freedoom2')) },
    { id: 'freedm', iwad: fdm, maps: gameMaps(fdm), dm: true },
    { id: 'limewar', iwad: fdm, title: lw.title, dm: true,
      maps: lw.mapset.filter((n) => n !== 32).map((n) => ({ ep: { ...lw, map: n }, lump: 'MAP' + String(n).padStart(2, '0'),
        name: (lw.maps.find(([k]) => k === n) || [])[1] || null })) },
  ].map((s) => ({ ...s, weight: SAVER_WEIGHTS[s.id] }));
  // the player's own IWADs share the library weight
  const own = library.map((g) => ({ id: 'library', iwad: g, maps: gameMaps(g), dm: !!g.deathmatch })).filter((s) => s.maps.length);
  for (const s of own) pool.push({ ...s, weight: SAVER_WEIGHTS.library / own.length });
  return pool.filter((s) => s.iwad && s.maps.length && s.weight > 0);
}

/**
 * One roll: { source, iwad, ep, lump, name, mode: 'sp' | 'dm', game }. rand() is in [0, 1);
 * `last` (a previous roll) is not repeated at once.
 */
export function rollSaver(rand = Math.random, { library = [], last = null, pool = null } = {}) {
  pool = pool || saverPool(library);
  const total = pool.reduce((n, s) => n + s.weight, 0);
  let roll = null;
  for (let tries = 0; tries < 4 && (!roll || (last && roll.iwad === last.iwad && roll.lump === last.lump && roll.ep.id === last.ep.id)); tries++) {
    let r = rand() * total, src = pool[pool.length - 1];
    for (const s of pool) { if ((r -= s.weight) < 0) { src = s; break; } }
    const m = src.maps[Math.min(src.maps.length - 1, Math.floor(rand() * src.maps.length))];
    const mode = src.dm || rand() < SAVER_SKIRMISH ? 'dm' : 'sp';
    roll = { source: src.id, iwad: src.iwad, ep: m.ep, lump: m.lump, name: m.name, mode, game: src.title || src.iwad.title };
  }
  return roll;
}

/** Engine arguments for a roll: Ultra-Violence, single player with a bot, or a skirmish with four bots. */
export function saverArgs(roll, botskill, cap = SAVER_CAP[roll.mode]) {
  const rules = roll.mode === 'dm'
    ? makeRules({ mode: 'deathmatch', fraglimit: 25, timelimit: 10, bots: 3, botskill, weaponstay: RULE_BOTH, itemrespawn: RULE_BOTH })   // Deathmatch 3.0
    : makeRules({ botskill });
  const args = gameArgs(roll.iwad, roll.ep, SAVER_SKILL, { rules });
  if (roll.mode === 'dm') args.push('-nomonsters');
  args.push('-sdsaver', String(cap));
  return args;
}

/**
 * The running screensaver. run(roll) starts a roll's engine (main.js) and resolves to it.
 * opts: { library() -> iwadGame list, rand, cap }
 */
export class Saver {
  constructor(app, run, opts = {}) {
    this.app = app;
    this.run = run;
    this.opts = opts;
    this.last = null;
    this.levels = 0;
    this.busy = false;
    this.token = 0;
    this.hold = false;                 // (tests: no new roll by itself)
    this.stopped = false;
    this.timer = setInterval(() => this.poll(), 250);
    this.padHeld = true;               // (the press that chose Screensaver is not a pause)
    this.padLoop = () => { if (!this.stopped) { this.pads(); requestAnimationFrame(this.padLoop); } };
    requestAnimationFrame(this.padLoop);
    this.onTap = (e) => { if (e.pointerType === 'touch' && app.state === 'game') app.pause(); };
    document.getElementById('game')?.addEventListener('pointerdown', this.onTap);
  }

  async next() {
    let library = [];
    try { library = this.opts.library?.() || []; } catch (e) { /* no library */ }
    const roll = rollSaver(this.opts.rand || Math.random, { library, last: this.last });
    return this.play(roll);
  }

  /** The same roll again (e.g. the Doom 1 look changed). */
  replay() { return this.last ? this.play(this.last) : this.next(); }

  async play(roll) {
    const token = ++this.token;
    this.busy = true;
    this.last = roll;
    this.levels++;
    this.hideCaption();
    try {
      const eng = await this.run(roll, saverArgs(roll, this.opts.botSkill?.() ?? 1, this.opts.cap));
      if (eng && !this.stopped && token === this.token) this.caption(roll, eng);
      return eng;
    } finally {
      if (token === this.token) this.busy = false;
    }
  }

  poll() {
    const app = this.app;
    if (this.stopped || this.busy || this.hold || app.state !== 'game' || !app.engine?.running) return;
    const s = app.engine.saverStatus();
    if (s && s[0] && s[1]) { this.lastDone = Array.from(s); this.next(); }   // (lastDone: tests)
  }

  // Start (any pad) pauses; nothing else on a pad does anything.
  pads() {
    let start = false;
    for (const p of navigator.getGamepads?.() || []) if (p?.buttons[PAD_START]?.pressed) start = true;
    if (start && !this.padHeld && this.app.state === 'game') this.app.pause();
    this.padHeld = start;
  }

  caption(roll, eng) {
    const t = this.app.themeData;
    if (!t) return;
    let title = '';
    try { title = eng.scoreboard()?.title || ''; } catch (e) { /* older engine */ }
    if (!title) title = roll.name ? `${roll.lump}: ${roll.name}` : roll.lump;
    const mode = roll.mode === 'dm' ? 'Deathmatch' : 'Ultra-Violence';
    let el = document.getElementById('saverinfo');
    if (!el) {
      el = document.createElement('div');
      el.id = 'saverinfo';
      document.body.appendChild(el);
    }
    const scale = Math.max(1, Math.round((this.app.menu.scale || 2) * 0.6));
    el.replaceChildren(...[title, `${roll.game} - ${mode}`].map((s, i) => {
      const c = clone(t.smallText(s, { color: i ? 'gray' : 'white' }), scale);
      c.style.display = 'block';
      return c;
    }));
    el.dataset.text = `${title} | ${roll.game} - ${mode}`;     // (tests)
    el.classList.add('show');
    clearTimeout(this.captionTimer);
    this.captionTimer = setTimeout(() => this.hideCaption(), SAVER_CAPTION_MS);
  }

  hideCaption() {
    clearTimeout(this.captionTimer);
    document.getElementById('saverinfo')?.classList.remove('show');
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.hideCaption();
    document.getElementById('game')?.removeEventListener('pointerdown', this.onTap);
  }
}
