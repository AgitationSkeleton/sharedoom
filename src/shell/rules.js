// Game rules for deathmatch, co-op and skirmish: the shell's side of the
// engine's sd_rules contract (engine/src/doom/sd_rules.h). Rules are built
// from scratch for every game start and passed as engine arguments, so
// nothing from one mode (or a demo) can reach another.

// SD_RULE_*: which game modes a rule applies to
export const RULE_OFF = 0, RULE_DM = 1, RULE_COOP = 2, RULE_BOTH = 3;

// Teams (sd_team.h SD_TEAM_*): team deathmatch has up to four, CTF red and blue
export const TEAMS = [[0, 'Red'], [1, 'Blue'], [2, 'Green'], [3, 'Brown']];
export const TEAM_COLOURS = [['#d70000', '#7b0000'], ['#5353ff', '#0000b3'], ['#37a32f', '#0f4f07'], ['#a3734f', '#5b3b1f']];
export const isTeamMode = (mode) => mode === 'tdm' || mode === 'ctf';
/** The teams a mode offers: [value, label]. */
export const teamsOf = (mode) => (mode === 'ctf' ? TEAMS.slice(0, 2) : TEAMS);

// Mutators (sd_mutators.h SD_MUT_*), after Doom 64 Splitscreen; one of each group at a time
export const MUTATORS = [
  [1, 'Items', 'random'], [2, 'Full', 'random'],
  [4, 'Rocket arena', 'loadout'], [8, 'Super shotguns', 'loadout'], [16, 'Slappers only', 'loadout'],
];
// Mutators that may place Doom II's things: a Doom 1 game then gets stand-ins (src/wad/randopool.js)
export const STANDIN_MUTATORS = 1 | 2 | 8;
/** Tick or untick a mutator bit; ticking one clears the others of its group. */
export function setMutator(bits, bit, on) {
  const group = MUTATORS.find(([b]) => b === bit)?.[2];
  let m = bits & ~bit;
  if (on) m = (m & ~MUTATORS.filter(([, , g]) => g === group).reduce((s, [b]) => s | b, 0)) | bit;
  return m;
}

/**
 * Each slot's team: a person's own choice (else the slot's default: red, blue, red, blue);
 * bots join the smallest team (ties: the first). `want[i]` is slot i's choice or null; `bot[i]`
 * says the slot is a bot. Every node computes the same from the same slots.
 */
export function slotTeams(mode, want, bot) {
  const mask = mode === 'ctf' ? 1 : 3;
  const team = [0, 1, 2, 3].map((i) => (bot[i] ? -1 : (Number.isInteger(want[i]) ? want[i] : i & 1) & mask));
  const count = [0, 0, 0, 0];
  team.forEach((t) => { if (t >= 0) count[t]++; });
  const choices = [0, 1, ...team.filter((t) => t > 1)];
  for (let i = 0; i < 4; i++) {
    if (team[i] >= 0) continue;
    const t = choices.reduce((b, c) => (count[c] < count[b] || (count[c] === count[b] && c < b) ? c : b), choices[0]);
    team[i] = t;
    count[t]++;
  }
  return team;
}

/** Vanilla behaviour: what the engine does with no -sdrules at all. */
export const RULE_DEFAULTS = Object.freeze({
  mode: 'coop',            // coop | deathmatch | altdeath | tdm | ctf
  fraglimit: 0,            // 0 = none
  timelimit: 0,            // minutes, 0 = none
  weaponstay: RULE_BOTH,   // vanilla: every netgame but altdeath
  itemrespawn: RULE_OFF,   // altdeath always respawns items
  itemrespawntime: 30,     // seconds
  powerupsrespawn: 0,      // never invulnerability or invisibility
  friendlyfire: 1,
  dmexit: 1,
  suicidefrags: 1,
  spawnfarthest: 0,
  spawnprotect: 0,         // seconds
  keepkeys: 0,
  bots: 0,
  botskill: 1,             // 0 Easy .. 3 Nightmare
  maploop: 0,
  mapset: [],              // map rotation: MAPxx numbers, or episode*10+map
  capturelimit: 5,         // CTF captures that win (0 = none)
  mutators: 0,             // MUTATORS bits
  seed: 0,                 // the randomizer mutators' seed (the same on every node)
  team: [0, 1, 0, 1],      // each slot's team (team games)
  lagcomp: 1,              // online: unlagged hits (engine -sdunlagged; not an -sdrules rule)
});

export const BOT_SKILLS = [[0, 'Easy'], [1, 'Normal'], [2, 'Hard'], [3, 'Nightmare']];

/** A fresh rules object: the defaults with some changes. */
export const makeRules = (patch = {}) => ({ ...RULE_DEFAULTS, mapset: [], team: [0, 1, 0, 1], ...patch });

/** Is this game (IWAD + episode) a deathmatch set, started as a skirmish? */
export const isSkirmish = (iwad, ep) => !!(ep.deathmatch || (iwad.deathmatch && !ep.files));

/**
 * Singleplayer skirmish (the user's spec): deathmatch to 25 frags or 10
 * minutes against three bots in slots 2-4, looping through the set's maps, with
 * Deathmatch 3.0 rules (weapons stay, items respawn).
 */
export function skirmishRules(ep, botskill) {
  return makeRules({
    mode: 'deathmatch', fraglimit: 25, timelimit: 10, bots: 3, botskill,
    weaponstay: RULE_BOTH, itemrespawn: RULE_BOTH,   // Deathmatch 3.0: weapons stay, items respawn
    maploop: 1, mapset: [...(ep.mapset || [])],
  });
}

const KEYS = ['fraglimit', 'timelimit', 'weaponstay', 'itemrespawn', 'itemrespawntime', 'powerupsrespawn',
  'friendlyfire', 'dmexit', 'suicidefrags', 'spawnfarthest', 'spawnprotect', 'keepkeys', 'bots', 'botskill',
  'maploop'];

/**
 * Engine arguments for a rules object (every rule written out). Teams, CTF and mutators only
 * when they are on, so a game without them has exactly the arguments it always had.
 */
export function rulesArgs(r) {
  const args = [];
  if (r.mode === 'deathmatch' || isTeamMode(r.mode)) args.push('-deathmatch');
  else if (r.mode === 'altdeath') args.push('-altdeath');
  const items = KEYS.map((k) => `${k}=${Math.trunc(Number(r[k]) || 0)}`);
  if (r.mapset?.length) items.push('mapset=' + r.mapset.map((m) => Math.trunc(m)).join('/'));
  if (isTeamMode(r.teams || r.mode)) {
    items.push('teamplay=1');
    if ((r.teams || r.mode) === 'ctf') items.push('ctf=1', `capturelimit=${Math.trunc(Number(r.capturelimit) || 0)}`);
    items.push('team=' + [0, 1, 2, 3].map((i) => (Number(r.team?.[i]) || 0) & 3).join('/'));
  }
  if (r.mutators) items.push(`mutators=${Math.trunc(Number(r.mutators)) & 31}`, `seed=${Math.trunc(Number(r.seed) || 0) & 0x7fffffff}`);
  args.push('-sdrules', items.join(','));
  return args;
}
