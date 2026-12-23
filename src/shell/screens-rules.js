// Menu items for game rules (see rules.js), in the shell's menu style, for
// any screen that sets up a game: skirmish, local multiplayer, the online
// lobby. Use them inside an `items: () => [...]` screen so the list follows
// the mode (deathmatch-only rules hide in co-op and back).
//
//   items: () => [...rulesItems(() => myRules, (patch) => Object.assign(myRules, patch))]

import { BOT_SKILLS, RULE_OFF, RULE_DM, RULE_COOP, RULE_BOTH, MUTATORS, isTeamMode } from './rules.js';

const OFF_ON = [[0, 'Off'], [1, 'On']];
const WHERE = [[RULE_OFF, 'Off'], [RULE_DM, 'Deathmatch'], [RULE_COOP, 'Co-op'], [RULE_BOTH, 'Both']];
export const MODES = [['coop', 'Co-op'], ['deathmatch', 'Deathmatch'], ['altdeath', 'AltDeath'], ['tdm', 'Team DM'], ['ctf', 'CTF']];
export const FRAG_LIMITS = [0, 5, 10, 15, 20, 25, 30, 50, 100].map((n) => [n, n ? String(n) : 'None']);
export const CAPTURE_LIMITS = [0, 1, 3, 5, 10, 15, 20, 50].map((n) => [n, n ? String(n) : 'None']);

/** The mutators: one dropdown per group (one of each group at a time). */
const MUT_GROUPS = [['random', 'Randomizer'], ['loadout', 'Loadout']];
export function mutatorItems(get, set, extra = {}) {
  return MUT_GROUPS.map(([group, label]) => {
    const bits = MUTATORS.filter(([, , g]) => g === group);
    const mask = bits.reduce((m, [b]) => m | b, 0);
    return {
      type: 'dropdown', label, id: 'mut-' + group, ...extra,
      options: [[0, 'Off'], ...bits.map(([b, l]) => [b, l])],
      get: () => get() & mask, set: (v) => set((get() & ~mask) | (Number(v) & mask)),
    };
  });
}
export const TIME_LIMITS = [0, 5, 10, 15, 20, 30, 60].map((n) => [n, n ? `${n} min` : 'None']);
export const RESPAWN_TIMES = [10, 15, 30, 60, 120].map((n) => [n, `${n} s`]);
export const PROTECT_TIMES = [0, 1, 2, 3, 5, 10].map((n) => [n, n ? `${n} s` : 'Off']);

/** Bot skill as a menu choice. */
export const botSkillItem = (get, set, label = 'Bot skill') =>
  ({ type: 'choice', label, options: BOT_SKILLS, get, set });

/**
 * All rule items for a rules object.
 * @param {() => object} rules        current rules (rules.js shape)
 * @param {(patch: object) => void} change
 * @param {object} [o]
 * @param {boolean} [o.mode=true]     show the mode choice
 * @param {number} [o.maxBots=3]      free player slots (0 hides the bot items)
 * @param {boolean} [o.online=false]  online-only rules (lag compensation)
 */
export function rulesItems(rules, change, { mode = true, maxBots = 3, online = false } = {}) {
  const r = rules();
  const dm = r.mode !== 'coop';
  const ctf = r.mode === 'ctf', teams = isTeamMode(r.mode);
  const item = (type, label, key, extra) =>
    ({ type, label, get: () => rules()[key], set: (v) => change({ [key]: v }), ...extra });
  const choice = (label, key, options) => item('choice', label, key, { options });
  const toggle = (label, key) => item('choice', label, key, { options: OFF_ON });
  const items = [];
  if (mode) items.push(choice('Mode', 'mode', MODES));
  if (ctf) items.push(choice('Capture limit', 'capturelimit', CAPTURE_LIMITS));
  else if (dm) items.push(choice('Frag limit', 'fraglimit', FRAG_LIMITS));
  items.push(choice('Time limit', 'timelimit', TIME_LIMITS));
  items.push({ type: 'heading', label: 'Items', left: true });
  if (r.mode !== 'altdeath') {   // altdeath keeps vanilla's own item rules
    items.push(choice('Weapons stay', 'weaponstay', WHERE));
    items.push(choice('Items respawn', 'itemrespawn', WHERE));
  }
  items.push(choice('Respawn time', 'itemrespawntime', RESPAWN_TIMES));
  if (r.mode !== 'altdeath') items.push(toggle('Powerups respawn', 'powerupsrespawn'));
  items.push({ type: 'heading', label: 'Players', left: true });
  if (!dm) items.push(toggle('Friendly fire', 'friendlyfire'), toggle('Keep keys', 'keepkeys'));
  if (teams) items.push(toggle('Friendly fire', 'friendlyfire'));
  if (dm) {
    items.push(toggle('Allow exit', 'dmexit'));
    if (!ctf) items.push(toggle('Suicides cost frags', 'suicidefrags'), toggle('Spawn farthest', 'spawnfarthest'));
  }
  items.push(choice('Spawn protection', 'spawnprotect', PROTECT_TIMES));
  if (online) items.push(toggle('Lag compensation', 'lagcomp'));
  if (maxBots > 0) {
    items.push({ type: 'heading', label: 'Bots', left: true });
    items.push({ type: 'slider', label: 'Bots', min: 0, max: maxBots,
      get: () => Math.min(maxBots, rules().bots), set: (v) => change({ bots: v }) });
    items.push(botSkillItem(() => rules().botskill, (v) => change({ botskill: v })));
  }
  items.push({ type: 'heading', label: 'Mutators', left: true });
  items.push(...mutatorItems(() => rules().mutators || 0, (v) => change({ mutators: v })));
  items.push({ type: 'heading', label: 'Maps', left: true });
  items.push(toggle('Loop the map set', 'maploop'));
  return items;
}
