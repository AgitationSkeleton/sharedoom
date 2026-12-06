// What the master server's records (ghosts.js, scores.js) share: games, map names, checks.

export const GHOST_IWADS = {
  doom1: 'Doom Shareware', freedoom1: 'Freedoom: Phase 1', freedoom2: 'Freedoom: Phase 2',
  doom: 'The Ultimate Doom', doom2: 'Doom II', plutonia: 'Plutonia', tnt: 'TNT', chex: 'Chex Quest',
};
export const EXMY = new Set(['doom1', 'freedoom1', 'doom', 'chex']);
export const mapOk = (iwad, map) => (EXMY.has(iwad) ? /^E[1-9]M[1-9]$/ : /^MAP(0[1-9]|[1-9][0-9])$/).test(String(map));
export const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

export const clock = (secs) => {
  const two = (n) => String(n).padStart(2, '0');
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
};
