// Saved games, kept on this device only (IndexedDB), one list per game: an
// IWAD and its PWADs, e.g. 'doom1', 'freedm+limewar', 'lib:<sha1>', the way
// Crispy keeps a savegame folder per IWAD. 64 slots per game, as Crispy's
// 8 pages of 8. The Doom 1 look and the music source are not part of a game:
// engine saves hold no WAD data.
//
// meta: { id, game, slot, description, map, mapTitle, skill, episode, mapNum,
//         title (the game's), iwad: { id, sha1? }, pwads: [{ file, sha1? }], time, size }
// data: the engine's save file (Uint8Array), under the same id.

export const SLOTS_PER_PAGE = 8;
export const PAGES = 8;
export const SLOTS = SLOTS_PER_PAGE * PAGES;

const DB_NAME = 'sharedoom-saves';

let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const rq = indexedDB.open(DB_NAME, 1);
      rq.onupgradeneeded = () => {
        const d = rq.result;
        const m = d.createObjectStore('meta', { keyPath: 'id' });
        m.createIndex('game', 'game');
        d.createObjectStore('data');
      };
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => reject(rq.error);
      rq.onblocked = () => reject(new Error('saved games are open in an older tab'));
    });
    dbp.catch(() => { dbp = null; });
  }
  return dbp;
}

async function tx(stores, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(stores, mode);
    let out;
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('storage aborted (is the disk full?)'));
    out = fn(...stores.map((s) => t.objectStore(s)));
  });
}
const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

const idOf = (game, slot) => `${game}#${slot}`;

export const saves = {
  /** One game's saves: an array of SLOTS, meta or null. */
  async list(game) {
    const rows = await tx(['meta'], 'readonly', (m) => req(m.index('game').getAll(game)));
    const out = new Array(SLOTS).fill(null);
    for (const r of await rows) if (r.slot >= 0 && r.slot < SLOTS) out[r.slot] = r;
    return out;
  },

  /** Every game with saves: [{ game, title, count, time (newest), latest (meta) }], newest first. */
  async games() {
    const rows = await (await tx(['meta'], 'readonly', (m) => req(m.getAll())));
    const by = new Map();
    for (const r of rows) {
      const g = by.get(r.game) || { game: r.game, title: r.title, count: 0, time: 0, latest: null };
      g.count++;
      if (r.time >= g.time) { g.time = r.time; g.latest = r; g.title = r.title; }
      by.set(r.game, g);
    }
    return [...by.values()].sort((a, b) => b.time - a.time);
  },

  /** Store a save (replaces the slot's old one). */
  async put(meta, bytes) {
    const m = { ...meta, id: idOf(meta.game, meta.slot), size: bytes.length };
    await tx(['meta', 'data'], 'readwrite', (ms, ds) => { ms.put(m); ds.put(bytes, m.id); });
    return m;
  },

  /** A save's file bytes, or null. */
  async bytes(game, slot) {
    const p = await tx(['data'], 'readonly', (d) => req(d.get(idOf(game, slot))));
    const b = await p;
    return b ? new Uint8Array(b) : null;
  },

  async remove(game, slot) {
    await tx(['meta', 'data'], 'readwrite', (ms, ds) => { ms.delete(idOf(game, slot)); ds.delete(idOf(game, slot)); });
  },
};
