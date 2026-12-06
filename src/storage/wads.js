// Bundled WAD files. Each is fetched once per page and shared by the shell
// (themes, fonts, sounds) and every engine instance.
// The service worker (sw.js) keeps them for offline play. Files from the
// player's WAD library (src/wads/library.js, IndexedDB) are registered under
// an engine file name with registerWad() and then load through the same functions.

import { Wad } from '../wad/wad.js';
import { fileUrl } from '../offline/files.js';

const BASE = new URL('../../wads/', import.meta.url);
const bytes = new Map();       // file -> Promise<Uint8Array>
const parsed = new Map();      // file -> Promise<Wad>
const registered = new Map();  // file -> { key, load: () => Promise<Uint8Array> }

/**
 * A library file under an engine file name (e.g. 'doom2.wad'). key names its
 * contents (the sha1): registering other contents under the name drops the cached copy.
 */
export function registerWad(file, key, load) {
  const old = registered.get(file);
  if (old && old.key === key) return;
  registered.set(file, { key, load });
  bytes.delete(file);
  parsed.delete(file);
}

export function wadBytes(file) {
  if (!bytes.has(file)) {
    const reg = registered.get(file);
    bytes.set(file, reg ? reg.load() : fetch(fileUrl(new URL(file, BASE))).then((r) => {
      if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
      return r.arrayBuffer();
    }).then((b) => new Uint8Array(b)));
    bytes.get(file).catch(() => bytes.delete(file));
  }
  return bytes.get(file);
}

export function wad(file) {
  if (!parsed.has(file)) parsed.set(file, wadBytes(file).then((b) => new Wad(b, file)));
  return parsed.get(file);
}
