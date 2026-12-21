// The player's WAD library: IWADs and PWADs kept in IndexedDB on this device,
// named by SHA-1. Files come from an upload (the file browser), the curated
// catalog (catalog.json, fetched through ShareDoom's server), an idgames
// search, or a lobby's host. Commercial IWADs never leave this device.
//
// Lobby rule: a WAD that arrives only because of a lobby is kept only if it is
// a curated catalog entry. Anything else (the host's upload, an idgames file
// the host picked) is stored as temporary and deleted when the player leaves
// the lobby (dropTemporary), or at the next start-up after a crash. A file the
// player already had for themselves is never made temporary.
//
// API (docs/ROUND2.md): library.list/has/get/addFile/pickFile/ensure/remove/
// dropTemporary, catalog.list/fetch, idgames.search/fetch, IWAD_KINDS.

import { identify, IWAD_KINDS, basesFor as formatBases } from './identify.js';
import { sha1 } from './sha1.js';
import { isZip, unpack } from './zip.js';
import { registerWad, wad as bundledWad } from '../storage/wads.js';
import { Wad } from '../wad/wad.js';
import { previewFromWad, unpack as unpackPreview } from './preview.js';
import { fileUrl } from '../offline/files.js';
import { serverRoot } from '../online/net.js';
import { isRetailMl } from './mldata.js';
import { NERVE_EPISODE } from './nerve.js';

export { IWAD_KINDS };

/** The catalog entry a stored file is, or is another release of (SIGIL from the re-release), or null. */
const catalogOf = (entry) => (entry && ((entry.catalogId && catalog.get(entry.catalogId)) || (entry.alt && catalog.get(entry.alt)))) || null;

/** The IWADs a PWAD can be played on, best first: a catalog entry's own list, else by its levels' format. */
export const basesFor = (entry) => catalogOf(entry)?.bases || formatBases(entry);

/** Levels the IWAD must have for a PWAD (SIGIL's episodes 5 and 6: E4M1, i.e. The Ultimate Doom). */
export const iwadNeeds = (entry) => catalogOf(entry)?.iwadMaps || [];

const DB_NAME = 'sharedoom-wads';
const TAB = Math.random().toString(36).slice(2, 10);       // this tab, for its temporary files
const BEAT_KEY = 'sharedoom-wads-tab-';
const BEAT_MS = 10000;

// ---- IndexedDB --------------------------------------------------------------

let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const rq = indexedDB.open(DB_NAME, 2);
      rq.onupgradeneeded = () => {
        const d = rq.result;
        if (!d.objectStoreNames.contains('files')) d.createObjectStore('files');
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'sha1' });
        if (!d.objectStoreNames.contains('cache')) d.createObjectStore('cache');      // v2: the idgames index
      };
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => reject(rq.error);
      rq.onblocked = () => reject(new Error('the WAD library is open in an older tab'));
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

/** The 'cache' store for other downloads kept in the browser (e.g. the music SoundFont). */
export const cacheStore = {
  get: (key) => tx(['cache'], 'readonly', (s) => req(s.get(key))),
  async put(key, value) { await tx(['cache'], 'readwrite', (s) => s.put(value, key)); },
};

// ---- the library ------------------------------------------------------------

const metas = new Map();               // sha1 -> stored entry (all of them, temporary included)
const listeners = new Set();
const changed = () => { for (const f of listeners) { try { f(); } catch (e) { console.warn(e); } } };

/**
 * Subscribed: kept for good because the player chose it from the WADs tab (a curated
 * or idgames card, or a lobby file they subscribed to). Uploads are not subscriptions.
 */
const isSubscribed = (m) => !m.temporary && !!(m.subscribed || m.source === 'catalog' || m.source === 'idgames');

/** The public face of a stored entry (ROUND2 Entry, plus extras). */
const view = (m) => ({
  subscribed: isSubscribed(m),
  sha1: m.sha1, name: m.name, kind: m.kind, game: m.game, title: m.title, author: m.author, size: m.size,
  source: m.source, catalogId: m.catalogId || null, commercial: !!m.commercial, temporary: !!m.temporary,
  maps: m.maps || [], format: m.format || null, warnings: m.warnings || [], release: m.release || null,
  deathmatch: !!m.deathmatch, texts: m.texts || [], idgames: m.idgames || null, added: m.added, deh: !!m.deh,
  alt: m.alt || null, multi: !!m.multi,
});

function beat() { try { localStorage.setItem(BEAT_KEY + TAB, String(Date.now())); } catch { /* private mode */ } }
function tabAlive(tab) {
  if (tab === TAB) return true;
  try { return Date.now() - Number(localStorage.getItem(BEAT_KEY + tab) || 0) < BEAT_MS * 3; } catch { return false; }
}

async function init() {
  const all = await tx(['meta'], 'readonly', (m) => req(m.getAll()));
  const rows = await all;
  for (const m of rows) metas.set(m.sha1, m);
  beat();
  setInterval(beat, BEAT_MS);
  // temporary files left by a tab that is gone (a crash, a closed tab)
  const stale = rows.filter((m) => m.temporary && !tabAlive(m.tab));
  for (const m of stale) await removeStored(m.sha1);
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(BEAT_KEY) && !tabAlive(k.slice(BEAT_KEY.length))) localStorage.removeItem(k);
    }
  } catch { /* fine */ }
  changed();
}

const readyP = (typeof indexedDB !== 'undefined' ? init() : Promise.resolve()).catch((e) => console.warn('WAD library:', e));

async function removeStored(hash) {
  await tx(['files', 'meta'], 'readwrite', (f, m) => { f.delete(hash); m.delete(hash); });
  metas.delete(hash);
}

const userError = (reason, text) => Object.assign(new Error(text), { reason, text });

// PWADs the library knows by their lumps (identify.js `known`), whoever made the copy: SIGIL and
// SIGIL II, also as the 2024 re-release's sigil.wad and sigil2.wad.
const KNOWN = { sigil: { title: 'SIGIL', author: 'John Romero' }, sigil2: { title: 'SIGIL II', author: 'John Romero' },
  nerve: { title: 'No Rest for the Living', author: 'Nerve Software', retail: true } };
/** No Rest for the Living (retail: every player brings their own, as the Master Levels). */
export const isNerve = (m) => !!m && m.kind === 'pwad' && m.alt === 'nerve';
/** This device's No Rest for the Living, as a room's WAD ref (retail: never sent; members bring the same release). */
export function nerveRef() {
  const m = [...metas.values()].find(isNerve);
  return m ? { sha1: m.sha1, name: 'nerve.wad', size: m.size, title: 'No Rest for the Living', author: 'Nerve Software', episode: true, retail: true, nerve: true } : null;
}

async function store(info, extra) {
  const old = metas.get(info.sha1);
  const known = info.kind === 'pwad' && KNOWN[info.known];
  if (known && !extra.title && !old?.title) extra = { ...extra, title: known.title, author: extra.author ?? known.author };
  const meta = {
    sha1: info.sha1, name: info.name, kind: info.kind, game: info.game,
    title: extra.title || old?.title || titleFromName(info.name, info),
    author: extra.author ?? old?.author ?? '', size: info.bytes.length,
    source: extra.source || 'upload', catalogId: extra.catalogId || old?.catalogId || null,
    commercial: info.kind === 'iwad' && !!IWAD_KINDS[info.game]?.commercial,
    maps: info.maps, format: info.format, warnings: info.warnings || [], release: info.release || null,
    deathmatch: !!(extra.deathmatch ?? old?.deathmatch ?? info.deathmatch), texts: extra.texts || old?.texts || [],
    idgames: extra.idgames || old?.idgames || null, deh: !!info.deh, added: old?.added || Date.now(),
    temporary: false, tab: null, subscribed: !!(extra.subscribed || old?.subscribed),
    alt: (known && info.known) || old?.alt || null,
    // (the Wad of the Day: it has co-op and deathmatch starts, so rooms may use it)
    multi: !!(extra.multi ?? old?.multi),
  };
  if (old) {
    // a file already kept for good stays for good; a temporary one stays temporary only if asked again
    meta.source = old.temporary ? meta.source : old.source;
    meta.temporary = old.temporary && !!extra.temporary;
  } else meta.temporary = !!extra.temporary;
  if (extra.subscribed) meta.temporary = false;
  if (meta.temporary) meta.tab = TAB;
  await tx(['files', 'meta'], 'readwrite', (f, m) => {
    if (!old) f.put(info.bytes, info.sha1);
    m.put(meta);
  });
  metas.set(meta.sha1, meta);
  if (!meta.temporary) navigator.storage?.persist?.().catch(() => {});
  changed();
  return view(meta);
}

function titleFromName(name, info) {
  if (info.kind === 'iwad') return info.release || IWAD_KINDS[info.game]?.title || name;
  return name.replace(/\.WAD$/i, '');
}

/** Add bytes to the library after identifying them. Rejects with {reason, text}. */
async function addBytes(bytes, fileName, extra = {}) {
  const info = await identify(bytes, fileName);
  if (extra.expectSha1 && info.sha1 !== extra.expectSha1) throw userError('checksum', `${fileName}: the file differs from the one expected (SHA-1 mismatch).`);
  return store(info, extra);
}

export const library = {
  ready: () => readyP,
  /**
   * Stored entries. kind: 'iwad'|'pwad'; temporary (lobby-only) files only with {temporary: true};
   * the Wad of the Day (its own menu entry, wotd below) only with {wotd: true}.
   */
  list({ kind = null, game = null, temporary = false, subscribed = null, wotd = false } = {}) {
    return [...metas.values()]
      .filter((m) => (!kind || m.kind === kind) && (!game || m.game === game) && (temporary || !m.temporary)
        && (wotd || m.source !== 'wotd')
        && (subscribed === null || isSubscribed(m) === subscribed))
      .sort((a, b) => a.title.localeCompare(b.title)).map(view);
  },
  has: (hash) => metas.has(hash),
  /**
   * The bytes of a stored file the host may send to its room's players, or null: PWADs (and
   * DeHackEd patches) only, never an IWAD, never a commercial file. Resolves.
   */
  async shareable(hash) {
    await readyP;
    const m = metas.get(hash);
    if (!m || m.commercial || (m.kind !== 'pwad' && m.kind !== 'deh')) return null;
    if (isRetailMl(m) || isNerve(m)) return null;       // (the Master Levels and No Rest for the Living are retail: every player brings their own)
    return library.get(hash);
  },
  entry: (hash) => (metas.has(hash) ? view(metas.get(hash)) : null),
  async get(hash) {
    await readyP;
    const b = await tx(['files'], 'readonly', (f) => req(f.get(hash)));
    const bytes = await b;
    if (!bytes) throw userError('missing', 'That WAD is no longer in the library.');
    return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  },
  /** Add a File (upload). Rejects with {reason, text}. */
  async addFile(file, extra = {}) {
    await readyP;
    if (file.size > 400 * 1024 * 1024) throw userError('size', 'This file is too big for a Doom WAD.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    return addBytes(bytes, file.name, { source: 'upload', ...extra });
  },
  addBytes: async (bytes, name, extra = {}) => { await readyP; return addBytes(bytes, name, extra); },
  async remove(hash) { await readyP; await removeStored(hash); changed(); },
  /**
   * Subscribe: download (if needed), check that Crispy can run it, keep it for good.
   * what: { catalogId } | { idgames: path, title?, author? } | { sha1 } (a stored file, e.g. a
   * lobby's temporary one). Resolves the Entry; rejects with {reason, text} (e.g. a WAD
   * Crispy cannot run).
   */
  async subscribe(what, { onProgress = null } = {}) {
    await readyP;
    if (what.catalogId) {
      const e = catalog.get(what.catalogId);
      const have = e && metas.get(e.sha1);
      if (have) return store({ ...have, bytes: { length: have.size }, warnings: have.warnings, maps: have.maps }, { subscribed: true, source: 'catalog', catalogId: e.id });
      return catalog.fetch(what.catalogId, { onProgress });
    }
    if (what.idgames) {
      const have = [...metas.values()].find((m) => m.idgames?.path === what.idgames);
      if (have) return store({ ...have, bytes: { length: have.size } }, { subscribed: true, source: 'idgames' });
      return idgames.fetch(what.idgames, { title: what.title, author: what.author, onProgress });
    }
    const m = what.sha1 && metas.get(what.sha1);
    if (!m) throw userError('missing', 'That WAD is no longer on this device.');
    return store({ ...m, bytes: { length: m.size } }, { subscribed: true, source: m.source });
  },
  /** Unsubscribe: the WAD leaves this device. */
  async unsubscribe(hash) { await readyP; await removeStored(hash); changed(); },
  /** The stored entry a card stands for (catalog id, idgames path or sha1), or null. */
  find({ catalogId = null, idgames: path = null, sha1: hash = null } = {}) {
    const e = catalogId && catalog.get(catalogId);
    const m = (e && metas.get(e.sha1)) || (path && [...metas.values()].find((x) => x.idgames?.path === path)) || (hash && metas.get(hash));
    return m ? view(m) : null;
  },
  /** Delete every temporary (lobby-only) WAD. */
  async dropTemporary() {
    await readyP;
    for (const m of [...metas.values()]) if (m.temporary) await removeStored(m.sha1);
    changed();
  },
  /**
   * Open the file browser. accept: 'iwad'|'pwad'|null; expect: an IWAD_KINDS id
   * the file must be. Resolves the stored Entry, or null if cancelled; rejects with {reason, text}.
   */
  pickFile({ accept = null, expect = null } = {}) {
    return chooseFile().then(async (file) => {
      if (!file) return null;
      await readyP;
      const bytes = new Uint8Array(await file.arrayBuffer());
      const info = await identify(bytes, file.name);
      if (accept && info.kind !== accept) {
        throw userError('kind', accept === 'iwad' ? `${file.name} is a PWAD (an add-on), not an IWAD.` : `${file.name} is an IWAD (a whole game), not an add-on PWAD.`);
      }
      if (expect && (info.kind !== 'iwad' || info.game !== expect)) {
        const want = IWAD_KINDS[expect]?.title || expect;
        const got = info.kind === 'iwad' ? IWAD_KINDS[info.game].title : 'a PWAD';
        throw userError('expect', `That file is ${got}, not ${want}. Choose your ${IWAD_KINDS[expect]?.file || 'IWAD'}.`);
      }
      return store(info, { source: 'upload' });
    });
  },
  /**
   * Make sure every WadRef is stored: catalog files are downloaded (and kept),
   * the rest come from fromPeer(sha1) (the lobby's host), or from idgames for a
   * ref with an idgames path. temporary: non-catalog files are kept only for
   * this lobby (see dropTemporary).
   */
  async ensure(refs, { fromPeer = null, temporary = false, onProgress = null } = {}) {
    await readyP;
    for (const ref of refs || []) {
      const have = metas.get(ref.sha1);
      if (have && !(have.temporary && ref.source === 'catalog')) continue;
      const cat = ref.catalogId && catalog.get(ref.catalogId);
      // (a catalog file free to pass on, e.g. SIGIL: from the host when its source fails)
      const fromHost = !!(cat?.share && fromPeer && ref.sha1 === cat.sha1);
      if (ref.source === 'catalog' && cat) {
        try {
          await catalog.fetch(cat.id, { onProgress: (r, t) => onProgress?.(ref, r, t) });
          continue;
        } catch (e) { if (!fromHost) throw e; }
      }
      if (ref.idgames) {
        try {
          await idgames.fetch(ref.idgames, { temporary, expectSha1: ref.sha1, onProgress: (r, t) => onProgress?.(ref, r, t) });
          continue;
        } catch (e) { if (!fromPeer) throw e; }
      }
      if (!fromPeer) throw userError('missing', `${ref.name || ref.sha1} is not in your library.`);
      const bytes = await fromPeer(ref.sha1);
      if (!bytes) throw userError('missing', `The host could not send ${ref.name || 'a WAD'}.`);
      const hash = await sha1(bytes);
      if (hash !== ref.sha1) throw userError('checksum', `${ref.name || 'A WAD'} from the host failed its SHA-1 check.`);
      const e = fromHost
        ? await addBytes(bytes, cat.file, { source: 'catalog', catalogId: cat.id, title: cat.title, author: cat.authors.join(', ') })
        : await addBytes(bytes, ref.name || 'LOBBY.WAD', { source: 'peer', temporary, title: ref.title, author: ref.author });
      if (e.commercial || isRetailMl(e) || isNerve(e)) { await removeStored(e.sha1); throw userError('commercial', 'Commercial WADs are never shared between players.'); }
    }
  },
  /** A WadRef (ROUND2) for a stored PWAD, for a lobby's game.wads. */
  ref(hash) {
    const m = metas.get(hash);
    if (!m) return null;
    // another release of a catalog file (SIGIL from the re-release): rooms use the catalog's own,
    // which every player can fetch (the host's page fetches it too, like any room WAD)
    const alt = m.alt && catalog.get(m.alt);
    if (alt && alt.sha1 !== m.sha1) {
      return { sha1: alt.sha1, name: alt.file, size: alt.size, title: alt.title, author: alt.authors.join(', '), source: 'catalog', catalogId: alt.id };
    }
    return { sha1: m.sha1, name: m.name, size: m.size, title: m.title, author: m.author || '',
      source: m.catalogId ? 'catalog' : 'upload', catalogId: m.catalogId || null, ...(m.idgames ? { idgames: m.idgames.path } : {}) };
  },
  /** Call f whenever the library changes; returns an unsubscribe function. */
  onChange(f) { listeners.add(f); return () => listeners.delete(f); },
};

// ---- the file browser ---------------------------------------------------------

export function chooseFile(accept = '.wad,.WAD,.deh,.DEH,.bex,.BEX,application/octet-stream') {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';
    let done = false;
    const finish = (f) => {
      if (done) return;
      done = true;
      window.removeEventListener('focus', onFocus);
      input.remove();
      resolve(f || null);
    };
    // Cancel: the 'cancel' event where the browser has it, else focus coming back with no file.
    const onFocus = () => setTimeout(() => { if (!input.files?.length) finish(null); }, 800);
    input.addEventListener('change', () => finish(input.files?.[0]));
    input.addEventListener('cancel', () => finish(null));
    document.body.append(input);
    setTimeout(() => window.addEventListener('focus', onFocus), 300);
    input.click();
  });
}

// ---- downloads through ShareDoom's server ------------------------------------

const MAX_DOWNLOAD = 64 * 1024 * 1024;

async function download(url, onProgress) {
  let r;
  try { r = await fetch(url); } catch { throw userError('network', 'Could not reach the ShareDoom server.'); }
  if (!r.ok) {
    let msg = `The server answered ${r.status}.`;
    try { const j = await r.json(); if (j.message || j.error) msg = j.message || j.error; } catch { /* not json */ }
    throw userError(r.status === 429 ? 'rate' : 'download', r.status === 429 ? 'Too many downloads at once: try again in a minute.' : msg);
  }
  const total = Number(r.headers.get('Content-Length')) || 0;
  if (total > MAX_DOWNLOAD) throw userError('size', 'The file is too big.');
  if (!r.body || !onProgress) return new Uint8Array(await r.arrayBuffer());
  const reader = r.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    if (got > MAX_DOWNLOAD) { reader.cancel(); throw userError('size', 'The file is too big.'); }
    onProgress(got, total);
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** The game file (and text files) in a download: a bare WAD, or a zip. */
async function gameFile(bytes, member) {
  if (!isZip(bytes)) return { name: member || 'FILE.WAD', bytes, texts: [] };
  const { files, texts } = await unpack(bytes);
  const pick = (member && files.find((f) => f.name.toLowerCase() === member.toLowerCase()))
    || files.find((f) => /\.wad$/i.test(f.name)) || files.find((f) => /\.(deh|bex)$/i.test(f.name));
  if (!pick) throw userError('format', 'The archive holds no WAD file.');
  return { name: pick.name, bytes: pick.bytes, texts };
}

/**
 * Several WADs of one release as one PWAD (catalog `members`: Back to Saturn X's a and b halves):
 * their lumps in order, as loading them one after the other would give. The layout is fixed
 * (header, each lump's data in turn, the directory; an empty lump at offset 0), so the SHA-1 is
 * the catalog's (tools/merge_wads.py makes the same file).
 */
async function mergedFile(bytes, members, name) {
  if (!isZip(bytes)) throw userError('format', 'Expected an archive.');
  const { files, texts } = await unpack(bytes);
  const lumps = [];
  for (const m of members) {
    const f = files.find((x) => x.name.toLowerCase() === m.toLowerCase());
    if (!f) throw userError('format', `The archive has no ${m}.`);
    const w = new Wad(f.bytes, m);
    for (const l of w.lumps) lumps.push([l.name, f.bytes.subarray(l.pos, l.pos + l.size)]);
  }
  const body = lumps.reduce((a, [, d]) => a + d.length, 0);
  const out = new Uint8Array(12 + body + lumps.length * 16);
  const dv = new DataView(out.buffer);
  out.set([0x50, 0x57, 0x41, 0x44]);
  dv.setInt32(4, lumps.length, true);
  dv.setInt32(8, 12 + body, true);
  let pos = 12, dir = 12 + body;
  for (const [n, d] of lumps) {
    out.set(d, pos);
    dv.setInt32(dir, d.length ? pos : 0, true);
    dv.setInt32(dir + 4, d.length, true);
    for (let c = 0; c < 8 && c < n.length; c++) out[dir + 8 + c] = n.charCodeAt(c);
    pos += d.length;
    dir += 16;
  }
  return { name, bytes: out, texts };
}

// ---- the curated catalog ------------------------------------------------------

const BUNDLED = { doom1: 'doom1.wad', freedoom1: 'freedoom1.wad', freedoom2: 'freedoom2.wad', freedm: 'freedm.wad', limewar: 'limewar.wad' };
const previews = new Map();             // id|map -> Promise<preview|null>
const previewFiles = new Map();         // catalog id -> Promise<previews file>
let catalogData = null;
let catalogP = null;
const downloading = new Map();          // catalog id -> { got, total, promise }

function loadCatalog() {
  if (!catalogP) {
    catalogP = fetch(fileUrl('src/wads/catalog.json')).then((r) => r.json()).then((j) => { catalogData = j; changed(); return j; });
    catalogP.catch(() => { catalogP = null; });
  }
  return catalogP;
}
loadCatalog();

export const catalog = {
  ready: loadCatalog,
  /** Catalog entries (helpers such as chex.deh left out unless asked). */
  // (pinned ones first: Back to Saturn X)
  list({ helpers = false } = {}) { const l = (catalogData?.entries || []).filter((e) => helpers || !e.helper); return [...l.filter((e) => e.pinned), ...l.filter((e) => !e.pinned)]; },
  get: (id) => (catalogData?.entries || []).find((e) => e.id === id) || null,
  /** 'stored' | 'downloading' | 'none' */
  state(id) {
    const e = catalog.get(id);
    if (downloading.has(id)) return 'downloading';
    return e && metas.has(e.sha1) && !metas.get(e.sha1).temporary ? 'stored' : 'none';
  },
  progress: (id) => downloading.get(id) || null,
  /**
   * A catalog entry's maps as [number, title] (titles from its text file, else
   * MAPxx). Also the bundled games: 'doom1', 'freedoom1', 'freedoom2', 'freedm',
   * 'limewar' give their level lumps (numbers e*10+m for ExMy).
   */
  async maps(id) {
    await loadCatalog();
    const e = catalog.get(id);
    if (e) return e.maps || [];
    const file = BUNDLED[id];
    if (!file) return [];
    const w = await bundledWad(file);
    return w.maps().filter((n, i, a) => a.indexOf(n) === i).map((n) => (n.startsWith('MAP') ? [Number(n.slice(3)), n] : [Number(n[1]) * 10 + Number(n[3]), n]));
  },
  /**
   * An automap thumbnail of one map without needing the WAD: { lines: [[x1,y1,x2,y2,kind]...], bounds }
   * (kind 0 wall, 1 floor step, 2 ceiling step), or null. id: a catalog id or a bundled game
   * ('doom1', 'freedoom1', 'freedoom2', 'freedm', 'limewar'); map: 'MAP01' / 'E1M1', or a number
   * (MAPxx, or e*10+m on ExMy games). From the WAD when this device has it, else from the
   * pre-made previews file. Resolves (a Promise).
   */
  async mapPreview(id, map) {
    const key = id + '|' + map;
    if (previews.has(key)) return previews.get(key);
    const p = (async () => {
      await loadCatalog();
      const e = catalog.get(id);
      const file = BUNDLED[id];
      if (!e && !file) return null;
      const exmy = file ? /^(doom1|freedoom1)\.wad$/.test(file) : IWAD_KINDS[e.base]?.format === 'ExMy';
      const name = typeof map === 'number' ? (exmy ? (map === 10 ? 'E1M10' : `E${Math.floor(map / 10)}M${map % 10}`) : `MAP${String(map).padStart(2, '0')}`) : String(map).toUpperCase();
      if (file) return previewFromWad(await bundledWad(file), name);
      if (metas.has(e.sha1)) return previewFromWad(new Wad(await library.get(e.sha1)), name);
      if (!e.preview) return null;
      if (!previewFiles.has(id)) {
        const f = fetch(fileUrl(e.preview)).then((r) => (r.ok ? r.json() : null));
        f.catch(() => previewFiles.delete(id));
        previewFiles.set(id, f);
      }
      const doc = await previewFiles.get(id);
      return doc?.maps?.[name] ? unpackPreview(doc.maps[name]) : null;
    })();
    previews.set(key, p);
    p.then((v) => { if (!v) previews.delete(key); }, () => previews.delete(key));
    return p;
  },
  /** Download a catalog entry through the server, check its SHA-1 and keep it. Resolves the Entry. */
  async fetch(id, { onProgress = null } = {}) {
    await loadCatalog();
    const e = catalog.get(id);
    if (!e) throw userError('catalog', `No catalog entry ${id}.`);
    if (downloading.has(id)) return downloading.get(id).promise;
    const st = { got: 0, total: e.idgames?.zipSize || e.zipSize || e.size };
    st.promise = (async () => {
      const raw = await download(`${serverRoot()}/wads/catalog/${encodeURIComponent(id)}`, (g, t) => {
        st.got = g; if (t) st.total = t; onProgress?.(g, st.total); changed();
      });
      const f = e.members ? await mergedFile(raw, e.members, e.file) : await gameFile(raw, e.idgames?.member || e.member || e.file);
      const hash = await sha1(f.bytes);
      if (e.sha1 && hash !== e.sha1) throw userError('checksum', `${e.title}: the download failed its SHA-1 check.`);
      if (e.kind === 'deh') {
        const meta = { sha1: hash, name: e.file, kind: 'deh', game: e.base, title: e.title, author: e.authors.join(', '),
          size: f.bytes.length, source: 'catalog', catalogId: e.id, commercial: false, maps: [], format: null, warnings: [],
          texts: f.texts, added: Date.now(), temporary: false, tab: null };
        await tx(['files', 'meta'], 'readwrite', (fs, m) => { fs.put(f.bytes, hash); m.put(meta); });
        metas.set(hash, meta);
        return view(meta);
      }
      const info = await identify(f.bytes, e.file);
      info.name = e.file;
      return store(info, { source: 'catalog', catalogId: e.id, title: e.title, author: e.authors.join(', '),
        deathmatch: !!e.deathmatch, texts: f.texts, idgames: e.idgames ? { path: e.idgames.path } : null });
    })();
    downloading.set(id, st);
    changed();
    try { return await st.promise; } finally { downloading.delete(id); changed(); }
  },
};

// ---- idgames ----------------------------------------------------------------------

// An idgames path: folders and a file name, nothing that could climb out of /wads/idgames/
// (paths can come from other players: a room's WadRef.idgames).
const IDGAMES_PATH = /^[A-Za-z0-9_+-]+(\.[A-Za-z0-9_+-]+)*(\/[A-Za-z0-9_+-]+(\.[A-Za-z0-9_+-]+)*)*$/;
const idgamesUrl = (path, query = '') => {
  if (!IDGAMES_PATH.test(String(path || ''))) throw userError('path', 'That is not an idgames file.');
  return `${serverRoot()}/wads/idgames/${path}${query}`;
};

// ---- the Wad of the Day --------------------------------------------------------------

/**
 * Simon Howard's daily SLIGE megawad (soulsphere.org/hacks/slige/, public domain): 32 new levels for
 * Doom II every day, through the server (GET /wads/wotd). Fetched again each time it is picked; the
 * new one replaces the last in the library. Never saved, never in the add-on lists.
 */
export const wotd = {
  /** The current one in the library, or null. */
  current: () => library.list({ kind: 'pwad', wotd: true }).find((e) => e.source === 'wotd') || null,
  /** Download today's, replacing the last. Resolves the library entry (multi: rooms may use it). */
  async fetch({ onProgress = null } = {}) {
    await readyP;
    const raw = await download(`${serverRoot()}/wads/wotd`, onProgress);
    const f = await gameFile(raw, 'megawad.wad');
    const info = await identify(f.bytes, 'MEGAWAD.WAD');
    if (info.kind !== 'pwad' || !info.maps.length) throw userError('format', 'Today\'s Wad of the Day has no levels.');
    const text = (f.texts || []).map((t) => t.text).join('\n');
    const field = (k) => (new RegExp(`^\\s*${k}\\s*:\\s*(.+)$`, 'mi').exec(text)?.[1] || '').trim();
    for (const m of [...metas.values()]) if (m.source === 'wotd' && m.sha1 !== info.sha1) await removeStored(m.sha1);
    const title = field('Title').slice(0, 40) || 'Wad of the Day';
    return store(info, { source: 'wotd', title, author: field('Author').slice(0, 40) || 'Simon Howard (SLIGE)',
      texts: f.texts || [], multi: !!info.multiStarts });
  },
};

export const idgames = {
  /**
   * Search the idgames archive's Doom and Doom II level folders (vanilla
   * categories; Ports folders are left out). Resolves
   * [{ path, filename, title, author, size, date, dir, game, note }].
   */
  async search(query) {
    const q = String(query || '').trim();
    if (q.length < 2) return [];
    const r = await fetch(`${serverRoot()}/wads/search?q=${encodeURIComponent(q)}`);
    if (r.status === 429) throw userError('rate', 'Too many searches: wait a minute.');
    if (!r.ok) throw userError('search', 'The search did not work. Try again later.');
    const j = await r.json();
    return (j.results || []).map((x) => ({ ...x, game: x.game || (/levels\/doom2\//.test(x.dir || x.path) ? 'doom2' : 'doom') }));
  },
  /**
   * The metadata index of the idgames level folders (server/data/idgames-meta.bin through
   * GET /wads/idgames/index), kept in IndexedDB for a week. Resolves
   * { generated, fields: {rating, votes}, files: [Card] } where Card =
   * { path, filename, title, author, description, date, year, size, engine, game, deathmatch,
   *   rating, votes } (rating 0-5 and votes are null when the index has none).
   */
  index({ refresh = false } = {}) {
    if (!indexP || refresh) {
      indexP = loadIndex(refresh);
      indexP.catch(() => { indexP = null; });
    }
    return indexP;
  },
  /**
   * Search, filter and sort the index. game: 'all'|'doom'|'doom2'; type: 'all'|'dm'|'sp';
   * sort: 'rating'|'votes'|'new'|'old'|'title'|'author'|'size'. Resolves { total, results }.
   */
  async query({ q = '', game = 'all', type = 'all', sort = 'new', offset = 0, limit = 24 } = {}) {
    const idx = await idgames.index();
    const words = String(q).toLowerCase().split(/\s+/).filter(Boolean);
    let list = idx.files.filter((c) => (game === 'all' || c.game === game)
      && (type === 'all' || (type === 'dm') === c.deathmatch)
      && (!words.length || words.every((w) => c.hay.includes(w))));
    const by = SORTS[sort] || SORTS.new;
    list = list.slice().sort(by);
    return { total: list.length, results: list.slice(offset, offset + limit) };
  },
  /** The text file of an idgames entry (its description and permissions). */
  async text(path) {
    const r = await fetch(idgamesUrl(path, '?txt=1'));
    if (!r.ok) throw userError('download', 'Could not fetch the text file.');
    return r.text();
  },
  /** Download an idgames file (zip) and keep the WAD in it. temporary: for a lobby only. */
  async fetch(path, { temporary = false, expectSha1 = null, onProgress = null, title = null, author = null } = {}) {
    await readyP;
    const raw = await download(idgamesUrl(path), onProgress);
    const f = await gameFile(raw, null);
    const name = f.name.toUpperCase().endsWith('.WAD') ? f.name.toUpperCase() : f.name;
    return addBytes(f.bytes, name, { source: 'idgames', temporary, expectSha1, texts: f.texts,
      title: title || undefined, author: author ?? undefined, idgames: { path }, deathmatch: /\/deathmatch(\/|$)/.test(path) });
  },
};

// ---- the idgames index -------------------------------------------------------------

let indexP = null;
const INDEX_KEY = 'idgames-index';
const INDEX_AGE = 7 * 24 * 3600 * 1000;
const nullsLast = (f) => (a, b) => (f(a) == null) - (f(b) == null) || (f(b) ?? 0) - (f(a) ?? 0);
// (empty titles and authors go last)
const text = (f) => (a, b) => (!f(a)) - (!f(b)) || String(f(a) || '').localeCompare(String(f(b) || ''), undefined, { sensitivity: 'base' });
const SORTS = {
  rating: (a, b) => nullsLast((c) => c.rating)(a, b) || nullsLast((c) => c.votes)(a, b),
  votes: (a, b) => nullsLast((c) => c.votes)(a, b) || nullsLast((c) => c.rating)(a, b),
  new: (a, b) => b.date.localeCompare(a.date),
  old: (a, b) => a.date.localeCompare(b.date),
  title: (a, b) => text((c) => c.title)(a, b),
  author: (a, b) => text((c) => c.author)(a, b) || text((c) => c.title)(a, b),
  size: (a, b) => b.size - a.size,
};
export const SORT_NAMES = [['rating', 'Rating'], ['votes', 'Votes'], ['new', 'Newest'], ['old', 'Oldest'], ['title', 'Title'], ['author', 'Author'], ['size', 'Size']];

/** One index row -> a card. */
function card(row, fields) {
  const r = Object.fromEntries(fields.map((f, i) => [f, row[i]]));
  const filename = r.path.split('/').pop();
  const c = {
    path: r.path, filename, title: r.title || filename, author: r.author || '', description: r.description || '',
    date: r.date || '', year: (r.date || '').slice(0, 4), size: r.size || 0, engine: r.engine || '',
    // (the themes folders do not say: the index has it from the text file)
    game: r.game || (/^levels\/doom2\//.test(r.path) ? 'doom2' : 'doom'), deathmatch: /\/deathmatch(\/|$)/.test(r.path),
    rating: r.rating ?? null, votes: r.votes ?? null,
  };
  c.hay = `${filename} ${c.title} ${c.author} ${c.description}`.toLowerCase();
  return c;
}

async function loadIndex(refresh) {
  await readyP;
  let doc = null;
  if (!refresh) {
    try {
      const kept = await (await tx(['cache'], 'readonly', (s) => req(s.get(INDEX_KEY))));
      if (kept && Date.now() - kept.at < INDEX_AGE) doc = kept.doc;
    } catch { /* none yet */ }
  }
  if (!doc) {
    let r;
    try { r = await fetch(`${serverRoot()}/wads/idgames/index`); } catch { throw userError('network', 'Could not reach the ShareDoom server.'); }
    if (!r.ok) throw userError('index', r.status === 429 ? 'Too many requests: try again in a minute.' : 'The idgames list is not available right now.');
    const gz = new Uint8Array(await r.arrayBuffer());
    const raw = gz[0] === 0x1f && gz[1] === 0x8b ? new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))) : new Response(gz);
    doc = await raw.json();
    try { await tx(['cache'], 'readwrite', (s) => s.put({ at: Date.now(), doc }, INDEX_KEY)); } catch { /* quota: fine */ }
  }
  const files = doc.files.map((row) => card(row, doc.fields));
  return {
    generated: doc.generated, note: doc.note || '', files,
    fields: { rating: files.some((c) => c.rating != null), votes: files.some((c) => c.votes != null) },
  };
}

// ---- games for the Singleplayer menu and the engine -------------------------------

const EPISODES = {
  doom: [
    { title: 'Knee-Deep in the Dead', episode: 1, map: 1 },
    { title: 'The Shores of Hell', episode: 2, map: 1 },
    { title: 'Inferno', episode: 3, map: 1 },
    { title: 'Thy Flesh Consumed', episode: 4, map: 1 },
  ],
  doom2: [{ title: 'Hell on Earth', map: 1 }],
  plutonia: [{ title: 'The Plutonia Experiment', map: 1 }],
  tnt: [{ title: 'TNT: Evilution', map: 1 }],
  chex: [{ title: 'Chex Quest', episode: 1, map: 1 }],
};

/** The engine file name of a stored IWAD: the canonical name for commercial ones (Crispy tells Plutonia, TNT and Chex Quest apart by it). */
function engineName(m) {
  if (m.kind === 'iwad') return m.commercial ? IWAD_KINDS[m.game].file : `${m.game}-${m.sha1.slice(0, 8)}.wad`;
  if (isNerve(m)) return 'nerve.wad';          // (Crispy knows No Rest for the Living by this name: d_pwad.c)
  const base = m.name.toLowerCase().replace(/\.wad$/, '');
  return `${base}-${m.sha1.slice(0, 6)}.wad`;
}

/** Register a stored file with the engine's WAD loader; returns its engine file name. */
export function engineFile(hash) {
  const m = metas.get(hash);
  if (!m) throw userError('missing', 'That WAD is no longer in the library.');
  const name = engineName(m);
  registerWad(name, hash, () => library.get(hash));
  return name;
}

/**
 * A stored IWAD as a game for app.startGame (the shape of catalog.js IWADS):
 * episodes from the IWAD's levels; bundledEpisodes gives the episodes of a
 * non-commercial IWAD ShareDoom also ships (e.g. your own Freedoom copy).
 */
export function dmEpisode(m) {
  const have = new Set(m.maps || []);
  const two = (n) => String(n).padStart(2, '0');
  let mapset = [];
  if (m.game === 'doom') mapset = [1, 2, 3, 4].flatMap((e) => [1, 2, 3, 4, 5, 6, 7, 8].map((i) => e * 10 + i)).filter((n) => have.has(`E${Math.floor(n / 10)}M${n % 10}`));
  else if (['doom2', 'plutonia', 'tnt'].includes(m.game)) mapset = Array.from({ length: 30 }, (_, i) => i + 1).filter((n) => have.has('MAP' + two(n)));
  if (mapset.length < 2) return null;
  return m.game === 'doom'
    ? { id: 'lib:' + m.sha1 + '.dm', title: 'Deathmatch', episode: 1, map: 1, deathmatch: true, mapset }
    : { id: 'lib:' + m.sha1 + '.dm', title: 'Deathmatch', map: 1, deathmatch: true, mapset };
}

export function iwadGame(entry, bundledEpisodes = null) {
  const m = metas.get(entry.sha1) || entry;
  const k = IWAD_KINDS[m.game];
  let episodes = EPISODES[m.game] || bundledEpisodes || [{ title: k.title, map: 1 }];
  if (m.game === 'doom') episodes = episodes.filter((ep) => (m.maps || []).includes(`E${ep.episode}M1`));
  if (!episodes.length) episodes = [{ title: k.title, episode: 1, map: 1 }];
  // A Deathmatch episode as the bundled games have (a skirmish: catalog.js DM_EXMY): this copy's
  // own maps in rotation, secret ones (ExM9, MAP31/32) out; registered Doom has no episode 4.
  // Doom II with No Rest for the Living in the library: its episode (Crispy plays nerve.wad as its own
  // expansion: level order, names, MAP04's secret exit to MAP09, the ending after MAP08)
  const nerve = m.game === 'doom2' && [...metas.values()].find(isNerve);
  if (nerve) {
    episodes = [...episodes, { ...NERVE_EPISODE, files: [engineFile(nerve.sha1)] }];
  }
  const dm = dmEpisode(m);
  if (dm) episodes = [...episodes, dm];
  const g = {
    id: 'lib:' + m.sha1, game: m.game, sha1: m.sha1, library: true, commercial: !!m.commercial,
    file: engineFile(m.sha1), title: m.commercial ? k.title : `${k.title} (your copy)`,
    theme: m.game.startsWith('free') ? (m.game === 'freedm' ? 'freedm' : 'freedoom') : 'doom',
    format: k.format, deathmatch: m.game === 'freedm', episodes,
  };
  if (m.game === 'chex') g.extra = chexExtra;      // Crispy needs chex.deh next to chex.wad
  return g;
}

async function chexExtra() {
  await loadCatalog();
  const e = catalog.get('chexdeh');
  if (!metas.has(e.sha1)) await catalog.fetch('chexdeh');
  return [{ path: '/chex.deh', bytes: await library.get(e.sha1) }];
}

/** A stored PWAD as an episode to play on an IWAD game (from iwadGame or catalog.js). */
export function pwadEpisode(entry, iwad) {
  const m = metas.get(entry.sha1) || entry;
  const exmy = iwad.format === 'ExMy';
  const maps = (m.maps || []).filter((n) => (exmy ? /^E\dM\d$/.test(n) : /^MAP\d\d$/.test(n)));
  const nums = maps.map((n) => (exmy ? Number(n[1]) * 10 + Number(n[3]) : Number(n.slice(3)))).sort((a, b) => a - b);
  const first = nums[0] || (exmy ? 11 : 1);
  const ep = { title: m.title, author: m.author || '', files: [engineFile(m.sha1)], map: exmy ? first % 10 : first };
  if (exmy) ep.episode = Math.floor(first / 10);
  if (m.deathmatch) { ep.deathmatch = true; ep.mapset = nums; }
  return ep;
}

/**
 * A stored PWAD's episodes on an IWAD game: one per ExMy episode it has levels for (DTWID: 1-3),
 * named as Doom's; else the one pwadEpisode.
 */
export function pwadEpisodes(entry, iwad) {
  const m = metas.get(entry.sha1) || entry;
  const camp = campaignEpisodes(m, iwad);
  // every add-on can be played both ways: its levels as a campaign, or as a deathmatch skirmish
  // (secret levels out, as the games' own Deathmatch); one made for deathmatch (idgames' deathmatch
  // folder, or by its levels: identify.js) lists Deathmatch first
  const exmy = iwad.format === 'ExMy';
  const mapset = (m.maps || []).filter((n) => (exmy ? /^E\dM\d$/.test(n) : /^MAP\d\d$/.test(n)))
    .map((n) => (exmy ? Number(n[1]) * 10 + Number(n[3]) : Number(n.slice(3)))).sort((a, b) => a - b)
    .filter((n) => (exmy ? n % 10 !== 9 : n !== 31 && n !== 32));
  if (!mapset.length) return camp;
  const dm = { title: 'Deathmatch', author: '', files: [engineFile(m.sha1)], deathmatch: true, mapset,
    map: exmy ? mapset[0] % 10 : mapset[0], ...(exmy ? { episode: Math.floor(mapset[0] / 10) } : {}) };
  return m.deathmatch ? [dm, ...camp] : [...camp, dm];
}

/** An add-on's levels as one campaign, or one per episode (ExMy levels from several episodes). */
function campaignEpisodes(m, iwad) {
  const ep = { ...pwadEpisode(m, iwad) };
  delete ep.deathmatch;
  delete ep.mapset;
  if (iwad.format !== 'ExMy') return [ep];
  const firsts = new Map();
  for (const n of m.maps || []) {
    if (!/^E\dM\d$/.test(n)) continue;
    const e = Number(n[1]), k = Number(n[3]);
    if (!firsts.has(e) || k < firsts.get(e)) firsts.set(e, k);
  }
  if (firsts.size < 2) return [ep];
  return [...firsts].sort((a, b) => a[0] - b[0])
    .map(([e, k]) => ({ ...ep, title: EPISODES.doom[e - 1]?.title || `Episode ${e}`, episode: e, map: k }));
}
