// A room's game (docs/ROUND2.md `room.game`): building it from the host's
// choices, the choices it allows, and turning it into engine arguments.

import { IWADS, PWADS, iwadInfo, episodeById, mapsOf, isCommercialMode } from '../catalog.js';
import { makeRules, rulesArgs, RULE_DEFAULTS } from '../rules.js';
import { wadBytes } from '../../storage/wads.js';
import { settings } from '../settings.js';

export const MODES = [['coop', 'Co-op'], ['dm', 'Deathmatch'], ['altdeath', 'AltDeath'], ['tdm', 'Team DM'], ['ctf', 'CTF']];
export const MODE_NAME = Object.fromEntries(MODES);
export const RULE_MODE = { coop: 'coop', dm: 'deathmatch', altdeath: 'altdeath', tdm: 'tdm', ctf: 'ctf' };
export const ACCESS = [['public', 'Public'], ['password', 'Password'], ['invite', 'Invite only']];

// the sd_rules keys a room carries (mode and bots come from the room itself; teams from its
// slots and the mutators' seed from its code, at the start)
const RULE_KEYS = Object.keys(RULE_DEFAULTS).filter((k) => !['mode', 'bots', 'team', 'seed'].includes(k));
const pickRules = (r) => Object.fromEntries(RULE_KEYS.map((k) => [k, r?.[k] ?? RULE_DEFAULTS[k]]));

const isDeathmatchSet = (iwad, ep) => !!(ep.deathmatch || (iwad.deathmatch && !ep.files));

/** A bundled PWAD as a WadRef; sha1 and size are filled in by finishGame. */
function bundledRef(ep, file) {
  return { sha1: null, name: file.toUpperCase(), size: 0, title: ep.title, author: ep.author || '', source: 'catalog', catalogId: ep.id, bundled: file, episode: true };
}

/** The game a new room starts with (or a saved draft, cleaned up). */
export function makeGame(d = {}) {
  const iwad = iwadInfo(d.iwad) || iwadInfo('freedoom2');
  const ep = episodeById(iwad, d.episode);
  const maps = mapsOf(iwad, ep);
  const map = maps.find((m) => m.map === d.map) || maps[0];
  const g = {
    iwad: iwad.id, iwadSha1: iwad.commercial ? d.iwadSha1 || null : null, commercial: !!iwad.commercial,
    episode: ep.id, map: map.map, mapName: map.label.slice(0, 48),
    mode: MODE_NAME[d.mode] ? d.mode : isDeathmatchSet(iwad, ep) ? 'dm' : 'coop',
    skill: Number.isInteger(d.skill) && d.skill >= 0 && d.skill < 5 ? d.skill : 2,
    monsters: typeof d.monsters === 'boolean' ? d.monsters : !isDeathmatchSet(iwad, ep),
    rules: pickRules({ ...(d.rules || {}), mapset: d.rules?.mapset || ep.mapset || [] }),
    wads: [...(ep.files || []).map((f) => bundledRef(ep, f)), ...(d.wads || []).filter((w) => !w.episode)],
    overlay: !!d.overlay, music: d.music || 'freedoom',
  };
  return g;
}

/** Another IWAD: its first episode and map, the mode that suits it. */
export function withIwad(g, iwadId, sha1 = null) {
  const extra = (g.wads || []).filter((w) => !w.episode);
  return makeGame({ ...g, iwad: iwadId, iwadSha1: sha1, episode: null, map: null, mode: null, monsters: null, rules: { ...g.rules, mapset: null }, wads: extra });
}

/** Another episode of the same IWAD (its own PWAD and map rotation come with it). */
export function withEpisode(g, epId) {
  const extra = (g.wads || []).filter((w) => !w.episode);
  return makeGame({ ...g, episode: epId, map: null, mode: null, monsters: null, rules: { ...g.rules, mapset: null }, wads: extra });
}

export function withMap(g, map) {
  const iwad = iwadInfo(g.iwad);
  const m = mapsOf(iwad, episodeById(iwad, g.episode)).find((x) => x.map === map);
  return m ? { ...g, map: m.map, mapName: m.label.slice(0, 48) } : g;
}

/** The sha1 and size of a file this page ships (wads/), worked out once. */
const sha1s = new Map();
export function bundledSha1(file) {
  if (!sha1s.has(file)) {
    sha1s.set(file, wadBytes(file).then(async (b) => {
      const h = await crypto.subtle.digest('SHA-1', b);
      return { sha1: Array.from(new Uint8Array(h), (x) => x.toString(16).padStart(2, '0')).join(''), size: b.length };
    }));
    sha1s.get(file).catch(() => sha1s.delete(file));
  }
  return sha1s.get(file);
}

// Every file this page ships: the add-ons' (LIMEWAR) and the IWADs' (FreeDM, Freedoom, Doom shareware)
const STOCK_FILES = [...new Set([...PWADS.flatMap((p) => p.episodes.flatMap((e) => e.files || [])), ...IWADS.map((w) => w.file).filter(Boolean)]
  .map((f) => f.toLowerCase()))];
const stockName = (name) => String(name || '').split(/[\\/]/).pop().toLowerCase();

/**
 * A room's WADs this page ships itself (stock): sha1 -> bundled file name. A WAD is stock when
 * its bytes are one of this page's files (same SHA-1), however the host listed it (the episode's
 * own LIMEWAR, or the host's own copy from its library): never downloaded, never waited for.
 * Only files of the same name are hashed. Resolves (unreadable files are not stock).
 */
export async function stockWads(wads) {
  const out = new Map();
  await Promise.all((wads || []).map(async (w) => {
    const file = STOCK_FILES.find((f) => f === stockName(w.bundled) || f === stockName(w.name));
    if (!file || !w.sha1) return;
    try {
      if ((await bundledSha1(file)).sha1 === w.sha1) out.set(w.sha1, file);
    } catch (e) { /* not this page's */ }
  }));
  return out;
}

/** Fill in what needs the files: the sha1 and size of bundled PWADs. */
export async function finishGame(g) {
  const wads = await Promise.all((g.wads || []).map(async (w) => (!w.bundled || w.sha1 ? w : { ...w, ...(await bundledSha1(w.bundled)) })));
  // every node builds the same WADs: the host's Doom 1 look (Freedoom only) and music choice
  const doomGame = iwadInfo(g.iwad)?.theme === 'doom';
  const overlay = !doomGame && !!settings.doom1Overlay;
  return { ...g, wads, overlay, music: doomGame ? 'doom' : overlay ? settings.music : 'freedoom' };
}

/** The Game drop-down: the bundled IWADs, then commercial ones this player has added. */
export function iwadOptions(libraryIwads, current) {
  const opts = IWADS.map((w) => [w.id, w.title]);
  const seen = new Set();
  for (const e of libraryIwads) {
    const info = iwadInfo(e.game);
    if (!info?.commercial || seen.has(e.sha1)) continue;
    seen.add(e.sha1);
    opts.push([`${e.game}:${e.sha1}`, info.title]);
  }
  // (others see the room's own commercial IWAD even if they lack it)
  const cur = iwadValue(current);
  if (current && !opts.some(([v]) => v === cur)) opts.push([cur, iwadInfo(current.iwad)?.title || current.iwad]);
  return opts;
}
export const iwadValue = (g) => (g ? (g.iwadSha1 ? `${g.iwad}:${g.iwadSha1}` : g.iwad) : '');

export function episodeOptions(g) {
  const iwad = iwadInfo(g.iwad);
  // (Singleplayer's Deathmatch episodes are the Mode setting here)
  const eps = iwad ? iwad.episodes.filter((e) => !/\.dm$/.test(e.id)) : [];
  return eps.length ? eps.map((e) => [e.id, e.author ? `${e.title} by ${e.author}` : e.title]) : [[g.episode, g.episode]];
}

export function mapOptions(g) {
  const iwad = iwadInfo(g.iwad);
  return iwad ? mapsOf(iwad, episodeById(iwad, g.episode)).map((m) => [m.map, m.label]) : [[g.map, g.mapName || String(g.map)]];
}

/** The map lump of a game (E1M1, MAP01...). */
export function mapLump(g) {
  const iwad = iwadInfo(g.iwad);
  if (!iwad) return null;
  return mapsOf(iwad, episodeById(iwad, g.episode)).find((m) => m.map === g.map)?.lump || null;
}

export const gameTitle = (g) => iwadInfo(g?.iwad)?.title || g?.iwad || '';

/** One line about a room's game, for the lobby list. */
export function describeGame(g) {
  if (!g) return 'No game chosen';
  const iwad = iwadInfo(g.iwad);
  const ep = iwad && episodeById(iwad, g.episode);
  const name = !iwad ? g.iwad : ep && ep.title !== iwad.title && iwad.episodes.length > 1 ? `${iwad.title}: ${ep.title}` : iwad.title;
  return `${name} - ${MODE_NAME[g.mode] || g.mode || ''}`;
}

/** The chat sound of a game: Crispy's rule (DSRADIO in Doom 2-style games). */
export function chatSound(g) {
  const iwad = iwadInfo(g?.iwad);
  return iwad ? (isCommercialMode(iwad) ? 'DSRADIO' : 'DSTINK') : 'DSTINK';
}

/** Engine arguments for a netgame (the host's settings win on every node anyway). */
export function netArgs(game, host, players, bots = 0) {
  const iwad = iwadInfo(game.iwad) || iwadInfo('freedoom2');
  const ep = episodeById(iwad, game.episode);
  const a = ['-sdnet', host ? 'host' : 'join', '-sdplayers', String(players), '-skill', String((game.skill ?? 2) + 1)];
  if (iwad.format === 'ExMy') a.push('-warp', String(ep.episode || 1), String(game.map || 1));
  else a.push('-warp', String(game.map || 1).padStart(2, '0'));
  if (game.monsters === false) a.push('-nomonsters');
  const r = game.rules || {};
  if (r.timelimit) a.push('-timer', String(r.timelimit));
  // the shared rules contract (engine/src/doom/sd_rules.h): travels from the host to all
  a.push(...rulesArgs(makeRules({ ...pickRules(r), mode: RULE_MODE[game.mode] || 'coop', bots })));
  return a;
}
