// The lobby's art and sounds, from the room's own WADs at runtime: the status
// bar faces (STFST01 over the player's STFBn background), the players'
// colours from PLAYPAL, the join/leave/chat sounds, and the WAD stack the map
// preview reads. Nothing here is stored in the repo.
//
// Everything loads in the background; the getters return null until it has,
// and `onLoad` (set by the lobby) redraws when something arrives.

import { Wad, WadStack, toCanvas } from '../../wad/wad.js';
import { wad } from '../../storage/wads.js';
import { iwadInfo } from '../catalog.js';
import { library } from '../../wads/library.js';
import { ML_SHA1, mlOrderOf } from '../../wads/mldata.js';
import { xboxLevelFor, xboxLevelWad } from '../../wad/xbox.js';

const XBOX_IDS = { sewers: 'xbox-sewers', betray: 'xbox-betray' };

// Doom's player colours: green is the sprite's own range (0x70), the others
// come from its translation tables (r_draw.c R_InitTranslationTables).
export const PLAYER_RANGES = [0x70, 0x60, 0x40, 0x20];
export const PLAYER_NAMES = ['Green', 'Indigo', 'Brown', 'Red'];
/** Text ramps (wad.js RAMPS) closest to each player colour. */
export const PLAYER_RAMPS = ['green', 'blue', 'gold', 'red'];
// Until PLAYPAL is loaded: Doom's own values for each range's 4th and 11th entry.
const FALLBACK = [['#37a32f', '#0f4f07'], ['#6f6f6f', '#2f2f2f'], ['#a3734f', '#5b3b1f'], ['#d70000', '#7b0000']];

export const assets = {
  onLoad: null,
  stacks: new Map(),       // key -> { promise, stack|null }
  faces: new Map(),

  /** The IWAD alone (faces, sounds, colours) of a room's game. */
  iwad(game) {
    if (!game) return null;
    const key = 'I|' + game.iwad + '|' + (game.iwadSha1 || '');
    return this.load(key, async () => [await iwadWad(game)]);
  },

  /** The IWAD and the game's PWADs that this page has (the map preview). */
  game(game) {
    if (!game) return null;
    const refs = game.wads || [];
    const key = 'G|' + game.iwad + '|' + (game.iwadSha1 || '') + '|' + refs.map((r) => r.sha1 || r.bundled || r.name).join(',') + '|' + game.episode;
    return this.load(key, async () => {
      const wads = [await iwadWad(game)];
      for (const r of refs) {
        try {
          if (r.bundled) wads.push(await wad(r.bundled));
          // (the Master Levels in the order the room plays, from this player's own copy)
          else if (r.sha1 === ML_SHA1 && mlOrderOf(game.episode)) {
            const ml = await import('../../wads/masterlevels.js');
            if (ml.mlAvailable()) wads.push(new Wad(await ml.buildMl(mlOrderOf(game.episode)), 'ml.wad'));
          }
          else if (r.sha1 && library.has(r.sha1)) wads.push(new Wad(await library.get(r.sha1), r.name));
        } catch (e) { /* not here yet: drawn without it */ }
      }
      // (the Xbox level in its slot, E1M10 / MAP33, from this page's copy: src/wad/xbox.js)
      try {
        const which = !refs.some((r) => r.bundled || r.episode) && xboxLevelFor(iwadInfo(game.iwad)?.id || game.iwad);
        const have = which && library.find({ catalogId: XBOX_IDS[which] });
        if (have) wads.push(xboxLevelWad(which, await library.get(have.sha1)));
      } catch (e) { /* drawn without it */ }
      return wads;
    });
  },

  load(key, make) {
    let e = this.stacks.get(key);
    if (!e) {
      e = { stack: null, failed: false };
      this.stacks.set(key, e);
      e.promise = make().then((wads) => {
        e.stack = new WadStack(wads);
        this.onLoad?.();
        return e.stack;
      }).catch(() => { e.failed = true; });
    }
    return e.stack;
  },

  /** The status bar face for player `slot`: STFBn with STFST01 on it (a canvas, cached). */
  /**
   * The IWAD whose face and sounds the lobby uses: Doom's whenever the game looks like Doom (a Doom
   * IWAD, the host's Doom 1 look on Freedoom, or the Doom theme); Freedoom's own only for
   * Freedoom without the Doom 1 look.
   */
  look(game) {
    const doomLook = game && (iwadInfo(game.iwad)?.theme === 'doom' || game.overlay || document.documentElement.dataset.theme === 'doom');
    return doomLook && iwadInfo(game.iwad)?.theme !== 'doom' ? this.iwad({ iwad: 'doom1' }) : this.iwad(game);
  },

  face(game, slot) {
    const st = this.look(game);
    if (!st) return null;
    const key = st;
    let per = this.faces.get(key);
    if (!per) this.faces.set(key, (per = []));
    if (per[slot] !== undefined) return per[slot];
    const face = st.patch('STFST01');
    const back = st.patch('STFB' + slot);
    if (!face) return (per[slot] = null);
    const w = back ? back.width : face.width, h = back ? back.height : face.height;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    if (back) g.drawImage(toCanvas(back), 0, 0);
    // both are drawn at the same spot in Doom, each by its own offsets
    const x = back ? face.left * -1 + back.left : 0, y = back ? face.top * -1 + back.top : 0;
    g.drawImage(toCanvas(face), x, y);
    return (per[slot] = c);
  },

  /**
   * Where a game's own art (its face, its marine) comes from, as picture() takes it: a bundled
   * IWAD's id; for a commercial game the player's own copy of its IWAD, or, without one, Doom
   * Shareware's (Doomguy), never Freedoom's. (No id art is in the repository: doom1.wad is the
   * bundled shareware IWAD, and the player's copy is read at runtime.)
   */
  art(iwadId) {
    if (!iwadInfo(iwadId)?.commercial) return iwadId;
    const own = library.list({ kind: 'iwad', game: iwadId }).find((e) => e.commercial);
    return own ? { iwad: iwadId, iwadSha1: own.sha1 } : 'doom1';
  },

  /**
   * A picture lump (TITLEPIC, PLAYA1...) as a canvas (null until loaded): of a bundled IWAD (its
   * id), or of a game ({iwad, iwadSha1}, as art() gives it).
   */
  pics: new Map(),
  picture(src, lump) {
    const game = typeof src === 'string' ? { iwad: src } : src;
    const st = this.iwad(game);
    if (!st) return null;
    const key = game.iwad + '|' + (game.iwadSha1 || '') + '/' + lump;
    if (!this.pics.has(key)) {
      const img = st.patch(lump);
      this.pics.set(key, img ? toCanvas(img) : null);
    }
    return this.pics.get(key);
  },

  /** [light, dark] CSS colours of player `slot` from the IWAD's PLAYPAL. */
  colours(game, slot) {
    const st = this.iwad(game);
    if (!st || !st.lump('PLAYPAL')) return FALLBACK[slot];
    const p = st.lump('PLAYPAL');
    const css = (i) => `rgb(${p[i * 3]},${p[i * 3 + 1]},${p[i * 3 + 2]})`;
    return [css(PLAYER_RANGES[slot] + 3), css(PLAYER_RANGES[slot] + 10)];
  },

  /** A sound effect from the room's IWAD (null until loaded or if missing). */
  sound(game, name) {
    const look = this.look(game);
    // (Doom 1 has no Doom II radio chirp: its own chat sound then, not Freedoom's)
    return look?.sound(name) || (name === 'DSRADIO' && look?.sound('DSTINK')) || this.iwad(game)?.sound(name) || null;
  },
};

async function iwadWad(game) {
  const info = iwadInfo(game.iwad);
  if (info?.file) return wad(info.file);
  if (game.iwadSha1 && library.has(game.iwadSha1)) return new Wad(await library.get(game.iwadSha1), game.iwad);
  // a commercial IWAD this page lacks: Doom Shareware's art stands in
  return wad('doom1.wad');
}
