// WAD downloads for the game's pages. WAD archives send no CORS headers, so the
// browser fetches through here. This is not an open proxy: it fetches only
//   - curated catalog files (src/wads/catalog.json), by catalog id, from their
//     listed idgames path or direct source (e.g. SIGIL from romero.com);
//   - idgames files under levels/doom/, levels/doom2/ and themes/ (and the
//     catalog's helper files), from the idgames mirrors below;
//   - the Wad of the Day: soulsphere.org's daily SLIGE megawad (public domain);
//   - idgames search results (the idgames API, else a search of a mirror's
//     file list).
// Every reply is capped in size; requests are rate-limited per IP (per
// isolate, best effort); catalog files are kept in the Cloudflare cache.
//
//   GET /wads/catalog/<id>            the file (a zip from idgames, or a bare WAD)
//   GET /wads/idgames/<path>[?txt=1]  an idgames zip (or its text file); path like levels/doom2/deathmatch/d-f/dwango8
//   GET /wads/wotd                    today's Wad of the Day (soulsphere.org/hacks/slige/megawad.zip), a zip
//   GET /wads/search?q=<words>        { results: [{ path, filename, dir, title, author, size, date }], via }
//   GET /wads/idgames/index           the idgames metadata index (gzipped JSON, ~9,100 vanilla level and theme files:
//                                     path, title, author, description, date, size, advanced-engine line, game),
//                                     made by tools/gen_idgames_index.py from a mirror's file list and text
//                                     files. Doomworld's idgames API (the only source of ratings and votes)
//                                     answers servers and cross-origin pages with a bot check, so the index
//                                     has no ratings or vote counts. The page searches and sorts it itself.

import catalog from '../../src/wads/catalog.json';
import { json, cors, clientIp, ipKey } from './http.js';
import idgamesIndex from '../data/idgames-meta.bin';          // a Data module: the gzipped index

const MAX_BYTES = 64 * 1024 * 1024;
const MIRRORS = [
  'https://www.gamers.org/pub/idgames/',
  'https://youfailit.net/pub/idgames/',
  'https://ftpmirror1.infania.net/pub/idgames/',
  'https://ftp.fu-berlin.de/pc/games/idgames/',
];
const API = 'https://www.doomworld.com/idgames/api/api.php';
const HOSTS = new Set(['www.gamers.org', 'youfailit.net', 'ftpmirror1.infania.net', 'ftp.fu-berlin.de',
  'www.doomworld.com', 'allfearthesentinel.com', 'static.allfearthesentinel.com',
  // SIGIL and SIGIL II: Romero Games' own download links, which redirect to its Squarespace file host
  'romero.com', 'static1.squarespace.com',
  // the Xbox levels (Sewers, Betray): ClassicDOOM.com's xboxspec.zip, passed through, never kept
  'classicdoom.com', 'www.classicdoom.com',
  // the Wad of the Day: Simon Howard's daily SLIGE megawad
  'soulsphere.org']);
const WOTD_URL = 'https://soulsphere.org/hacks/slige/megawad.zip';
const WOTD_TTL = 15 * 60;          // (a new one each day: kept a quarter of an hour, so a busy hour asks soulsphere.org a few times)
const UA = 'ShareDoom-server (WAD fetcher for the ShareDoom browser game)';
const INDEX_TTL = 24 * 3600;
// What is read into memory, at most: an idgames text file (the reply has 200,000 characters of
// it), an API reply, the mirror's file list unpacked.
const TXT_BYTES = 256 * 1024;
const API_BYTES = 4 * 1024 * 1024;
const LIST_BYTES = 48 * 1024 * 1024;

const list = (v, d) => (v ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : d);
const mirrors = (env) => list(env.IDGAMES_MIRRORS, MIRRORS);
// Hosts come from this file and the server's own configuration only, never from a request.
const allowed = (env, url) => {
  try {
    const u = new URL(url);
    if (HOSTS.has(u.host)) return u.protocol === 'https:';
    return [...mirrors(env), env.IDGAMES_API, env.IDGAMES_INDEX, env.WOTD_URL].filter(Boolean).some((m) => new URL(m).host === u.host);
  } catch { return false; }
};

// ---- rate limits ----------------------------------------------------------------

const buckets = new Map();
function limited(request, kind, max) {
  const key = kind + '|' + ipKey(clientIp(request));
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now > b.reset) { b = { n: 0, reset: now + 60000 }; buckets.set(key, b); }
  if (buckets.size > 5000) for (const [k, v] of buckets) if (now > v.reset) buckets.delete(k);
  return ++b.n > max;
}

// ---- fetching -------------------------------------------------------------------

async function upstream(env, url, accept = null) {
  for (let hops = 0; hops < 4; hops++) {
    if (!allowed(env, url)) return null;
    const r = await fetch(url, { redirect: 'manual', headers: { 'User-Agent': UA, ...(accept ? { Accept: accept } : {}) } });
    if (r.status >= 300 && r.status < 400 && r.headers.get('Location')) {
      url = new URL(r.headers.get('Location'), url).href;
      continue;
    }
    if (!r.ok) return null;
    const len = Number(r.headers.get('Content-Length') || 0);
    if (len > MAX_BYTES) return null;
    return r;
  }
  return null;
}

/** A body that errors past the size cap. */
function capped(body) {
  let n = 0;
  return body.pipeThrough(new TransformStream({
    transform(chunk, c) {
      n += chunk.byteLength;
      if (n > MAX_BYTES) c.error(new Error('too big'));
      else c.enqueue(chunk);
    },
  }));
}

// The whole body, at most `max` bytes: past that, an error (or with `cut`, the first `max` bytes).
async function readCapped(r, max = MAX_BYTES, cut = false) {
  const reader = (r.body || new Response('').body).getReader();
  const parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.byteLength > max) {
      reader.cancel().catch(() => {});
      if (!cut) throw new Error('too big');
      parts.push(value.subarray(0, max - n));
      n = max;
      break;
    }
    n += value.byteLength;
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.byteLength; }
  return out;
}

const fileHeaders = (env, request, type, len, name) => cors(env, request, {
  'Content-Type': type, 'Content-Length': String(len), 'Cache-Control': 'public, max-age=86400',
  'Content-Disposition': `attachment; filename="${name.replace(/[^A-Za-z0-9_.-]/g, '')}"`,
});

// ---- /wads/catalog/<id> -----------------------------------------------------------

async function catalogFile(request, env, id) {
  const e = catalog.entries.find((x) => x.id === id);
  if (!e) return json(env, request, { error: 'not found', message: 'Not a catalog WAD.' }, 404);
  // (cache: false: passed through, never kept: the Xbox levels' zip holds Betray, not to be redistributed)
  const cache = typeof caches !== 'undefined' && e.cache !== false ? caches.default : null;
  const key = new Request(`https://sharedoom-cache.invalid/wads/catalog/${e.id}/${e.sha1}`);
  const hit = cache && await cache.match(key);
  if (hit) {
    const bytes = new Uint8Array(await hit.arrayBuffer());
    const type = hit.headers.get('Content-Type') || 'application/octet-stream';
    return new Response(bytes, { headers: fileHeaders(env, request, type, bytes.length, type === 'application/zip' ? `${e.id}.zip` : e.file) });
  }
  if (limited(request, 'dl', 20)) return json(env, request, { error: 'rate', message: 'Too many downloads: try again in a minute.' }, 429);
  const urls = [
    ...(e.idgames ? mirrors(env).map((m) => `${m}${e.idgames.path}.zip`) : []),
    ...(e.sources || []).map((s) => s.url),
  ];
  for (const url of urls) {
    let r;
    try { r = await upstream(env, url); } catch { r = null; }
    if (!r) continue;
    let bytes;
    try { bytes = await readCapped(r); } catch { continue; }
    if (bytes.length < 12) continue;
    const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
    const wad = (bytes[0] === 0x50 || bytes[0] === 0x49) && bytes[1] === 0x57 && bytes[2] === 0x41 && bytes[3] === 0x44;
    if (!zip && !(wad || e.kind === 'deh')) continue;           // an error page, not the file
    const type = zip ? 'application/zip' : 'application/octet-stream';
    if (cache) {
      try { await cache.put(key, new Response(bytes, { headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=2592000' } })); } catch { /* best effort */ }
    }
    return new Response(bytes, { headers: fileHeaders(env, request, type, bytes.length, zip ? `${e.id}.zip` : e.file) });
  }
  return json(env, request, { error: 'upstream', message: 'No source has this WAD right now. Try again later.' }, 502);
}

// ---- /wads/wotd ------------------------------------------------------------------------

// Today's Wad of the Day: the zip as soulsphere.org has it (public domain). The page checks it is a
// WAD; kept a short while only, so each day's comes through.
async function wotdFile(request, env) {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const key = new Request('https://sharedoom-cache.invalid/wads/wotd');
  const hit = cache && await cache.match(key);
  if (hit) {
    const bytes = new Uint8Array(await hit.arrayBuffer());
    return new Response(bytes, { headers: { ...fileHeaders(env, request, 'application/zip', bytes.length, 'megawad.zip'), 'Cache-Control': 'no-store' } });
  }
  if (limited(request, 'wotd', 10)) return json(env, request, { error: 'rate', message: 'Too many downloads: try again in a minute.' }, 429);
  let r;
  try { r = await upstream(env, env.WOTD_URL || WOTD_URL); } catch { r = null; }
  let bytes = null;
  if (r) { try { bytes = await readCapped(r, 16 * 1024 * 1024); } catch { bytes = null; } }
  if (!bytes || bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    return json(env, request, { error: 'upstream', message: 'The Wad of the Day cannot be fetched right now. Try again later.' }, 502);
  }
  if (cache) {
    try { await cache.put(key, new Response(bytes, { headers: { 'Content-Type': 'application/zip', 'Cache-Control': `public, max-age=${WOTD_TTL}` } })); } catch { /* best effort */ }
  }
  return new Response(bytes, { headers: { ...fileHeaders(env, request, 'application/zip', bytes.length, 'megawad.zip'), 'Cache-Control': 'no-store' } });
}

// ---- /wads/idgames/<path> -----------------------------------------------------------

const IDGAMES_PATH = /^(levels\/(doom|doom2)|themes)\/[A-Za-z0-9_\-/]+$/;

async function idgamesFile(request, env, path, txt) {
  if (path === null) return json(env, request, { error: 'path', message: 'Not a file path.' }, 400);
  // (counted first: an id is looked up in the idgames API, a third party's)
  if (limited(request, txt ? 'txt' : 'dl', txt ? 60 : 20)) return json(env, request, { error: 'rate', message: 'Too many downloads: try again in a minute.' }, 429);
  if (/^\d{1,9}$/.test(path)) {
    const info = await apiGet(env, path);
    if (!info || typeof info.dir !== 'string' || typeof info.filename !== 'string') return json(env, request, { error: 'not found', message: 'No such idgames file.' }, 404);
    path = info.dir.replace(/\/+$/, '') + '/' + info.filename.replace(/\.zip$/i, '');
  }
  if (!IDGAMES_PATH.test(path) || path.includes('//')) return json(env, request, { error: 'path', message: 'Only Doom and Doom II level files can be fetched.' }, 400);
  const name = path.split('/').pop() + (txt ? '.txt' : '.zip');
  for (const m of mirrors(env)) {
    let r;
    try { r = await upstream(env, `${m}${path}${txt ? '.txt' : '.zip'}`); } catch { r = null; }
    if (!r) continue;
    if (txt) {
      const t = new TextDecoder().decode(await readCapped(r, TXT_BYTES, true));
      return new Response(t.slice(0, 200000), { headers: cors(env, request, { 'Content-Type': 'text/plain; charset=iso-8859-1', 'Cache-Control': 'public, max-age=86400' }) });
    }
    const headers = cors(env, request, { 'Content-Type': 'application/zip', 'Cache-Control': 'public, max-age=86400',
      'Content-Disposition': `attachment; filename="${name.replace(/[^A-Za-z0-9_.-]/g, '')}"` });
    const len = r.headers.get('Content-Length');
    if (len) headers['Content-Length'] = len;
    return new Response(capped(r.body), { headers });
  }
  return json(env, request, { error: 'upstream', message: 'No idgames mirror has this file right now.' }, 502);
}

// ---- /wads/search -------------------------------------------------------------------

// (themes: Doom's theme sets; not the adult and prank folders, Hacx (its own IWAD) or TeamTNT's Boom
// releases: tools/gen_idgames_index.py THEMES_OUT, the same list)
const THEMES_OUT = /^themes\/(x-rated|terrywads|hacx|TeamTNT\/boom)(\/|$)/i;
const vanilla = (dir) => (/^levels\/(doom|doom2)\//.test(dir) && !/\/Ports(\/|$)/i.test(dir))
  || (/^themes\//.test(dir) && !THEMES_OUT.test(dir));

async function apiJson(env, query) {
  const base = env.IDGAMES_API || API;
  let r;
  try { r = await upstream(env, `${base}?${query}&out=json`, 'application/json'); } catch { return null; }
  if (!r) return null;
  try { return JSON.parse(new TextDecoder().decode(await readCapped(r, API_BYTES))); } catch { return null; }   // (a bot check page is not JSON)
}

async function apiGet(env, id) {
  const j = await apiJson(env, `action=get&id=${encodeURIComponent(id)}`);
  return j?.content || null;
}

async function apiSearch(env, q) {
  const j = await apiJson(env, `action=search&query=${encodeURIComponent(q)}&type=title&sort=rating&dir=desc`);
  if (!j) return null;
  const j2 = await apiJson(env, `action=search&query=${encodeURIComponent(q)}&type=filename`);
  const files = [];
  for (const res of [j, j2]) {
    const f = res?.content?.file;
    if (f) files.push(...(Array.isArray(f) ? f : [f]));
  }
  const seen = new Set();
  return files.filter((f) => vanilla(f.dir || '') && /\.zip$/i.test(f.filename || '')).map((f) => ({
    path: f.dir.replace(/\/+$/, '') + '/' + f.filename.replace(/\.zip$/i, ''),
    filename: f.filename, dir: f.dir, id: f.id, title: f.title || f.filename, author: f.author || '',
    size: Number(f.size) || 0, date: f.date || '', rating: Number(f.rating) || 0,
  })).filter((x) => !seen.has(x.path) && seen.add(x.path));
}

// The fallback: a mirror's ls-laR.gz, boiled down to the vanilla level files.
let indexMemo = null;
async function levelIndex(env) {
  if (indexMemo && Date.now() - indexMemo.at < INDEX_TTL * 1000) return indexMemo.list;
  const src = env.IDGAMES_INDEX || mirrors(env)[0];
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  // (v2: with the themes folders)
  const key = new Request(`https://sharedoom-cache.invalid/wads/index-v2/${encodeURIComponent(src)}`);
  const hit = cache && await cache.match(key);
  let list = hit ? await hit.json() : null;
  if (!list) {
    const r = await upstream(env, `${src}ls-laR.gz`);
    if (!r) return null;
    // (unpacked with a cap: a gzip of a few MB can unpack to gigabytes)
    let text;
    try {
      text = new TextDecoder().decode(await readCapped(new Response(r.body.pipeThrough(new DecompressionStream('gzip'))), LIST_BYTES));
    } catch { return null; }
    list = [];
    let dir = '';
    for (const line of text.split(/\r?\n/)) {
      if (line.endsWith(':')) { dir = line.slice(0, -1).replace(/^\.\//, ''); continue; }
      if (!vanilla(dir + '/') || line[0] !== '-') continue;
      const m = /^\S+\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\w{3}\s+\d+\s+[\d:]+)\s+(.+\.zip)$/i.exec(line.trim());
      if (m) list.push([dir, m[3], Number(m[1]), m[2]]);
    }
    if (cache && list.length) {
      try { await cache.put(key, new Response(JSON.stringify(list), { headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${INDEX_TTL}` } })); } catch { /* best effort */ }
    }
  }
  indexMemo = { at: Date.now(), list };
  return list;
}

async function indexSearch(env, q) {
  const list = await levelIndex(env);
  if (!list) return null;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter(([dir, file]) => words.every((w) => (dir + '/' + file).toLowerCase().includes(w)))
    .slice(0, 60).map(([dir, file, size, date]) => ({
      path: dir + '/' + file.replace(/\.zip$/i, ''), filename: file, dir: dir + '/', title: file.replace(/\.zip$/i, ''),
      author: '', size, date,
    }));
}

async function search(request, env, url) {
  const q = (url.searchParams.get('q') || '').replace(/[^\w .\-'!]/g, ' ').trim().slice(0, 60);
  if (q.length < 2) return json(env, request, { results: [] });
  if (limited(request, 'search', 20)) return json(env, request, { error: 'rate', message: 'Too many searches: wait a minute.' }, 429);
  let results = await apiSearch(env, q), via = 'api';
  if (!results) { results = await indexSearch(env, q); via = 'index'; }
  if (!results) return json(env, request, { error: 'upstream', message: 'idgames cannot be searched right now.' }, 502);
  return json(env, request, { results: results.slice(0, 60), via });
}

// ---- routing -------------------------------------------------------------------------

// A path's text, or null if its escapes are broken ("%E0%A4%A").
const decoded = (s) => { try { return decodeURIComponent(s); } catch { return null; } };

export async function handleWads(request, env, url) {
  if (request.method !== 'GET') return json(env, request, { error: 'method' }, 405);
  const p = url.pathname;
  if (p === '/wads/search') return search(request, env, url);
  if (p === '/wads/wotd') return wotdFile(request, env);
  if (p === '/wads/catalog') return json(env, request, { entries: catalog.entries.map(({ id, title, file, sha1, size, base }) => ({ id, title, file, sha1, size, base })) });
  if (p.startsWith('/wads/catalog/')) return catalogFile(request, env, decoded(p.slice(14)));
  if (p === '/wads/idgames/index') {
    if (limited(request, 'index', 20)) return json(env, request, { error: 'rate', message: 'Too many requests: try again in a minute.' }, 429);
    return new Response(idgamesIndex, { headers: cors(env, request, { 'Content-Type': 'application/gzip', 'Cache-Control': 'public, max-age=86400' }) });
  }
  if (p.startsWith('/wads/idgames/')) return idgamesFile(request, env, decoded(p.slice(14)), url.searchParams.has('txt'));
  return json(env, request, { error: 'not found' }, 404);
}
