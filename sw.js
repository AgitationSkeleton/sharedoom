// ShareDoom's service worker: the installed web app plays offline.
//
// tools/build_site.py writes the published site (build/site/) and fills in the
// block below: this version's id and every file the game needs, each named by
// its contents (?v=<sha256 prefix>). A file that did not change keeps its
// address, so a new version only downloads what changed (the WADs, ~90 MB,
// stay put); a changed sw.js is how the browser learns of a new version.
//
// - install: the page and the small files (code, engine, icons) are fetched
//   past the HTTP cache (GitHub Pages keeps files 10 minutes) and checked
//   against their hash, so two versions can never mix in the cache.
// - the WADs are fetched in the background once the page asks ('wads'), after
//   the title screen is up, so the first visit stays fast. A WAD the page loads
//   itself is kept as it passes through.
// - a new version waits after installing (its files sit beside the running
//   version's) until the page says so ('skipWaiting', when the player accepts
//   the "new version ready" notice, never mid-game); the very first install
//   takes over at once.
// - activate: files of older versions are let go.
// - navigations: the network first (the newest version when online), the kept
//   page when offline or slow. Other sites (the online server) are not touched.
//
// In the repository (served as is for development) the block is empty and the
// page does not register this worker (src/offline/offline.js).

// stamp: tools/build_site.py
const VERSION = 'dev';
const PAGE_HASH = '';
const CORE = [];
const LAZY = [];
// /stamp

const CACHE = 'sharedoom-files';
const SCOPE = self.registration.scope;
const PAGE = new URL('index.html', SCOPE).href;
const SLOW = 4000;                        // ms the page waits for the network
const abs = (u) => new URL(u, SCOPE).href;
const WANT = new Set([PAGE, ...CORE.map(abs), ...LAZY.map(abs)]);

// The expected hash of a kept file: its ?v=, or the page's own.
function expected(url) {
  if (url === PAGE) return PAGE_HASH;
  return new URL(url).searchParams.get('v') || '';
}

async function sha(buf) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

// Keep a response if its contents match the hash its address names.
async function keep(cache, url, res) {
  if (!res || !res.ok || res.type === 'opaque') return false;
  const buf = await res.arrayBuffer();
  const want = expected(url);
  if (want && !(await sha(buf)).startsWith(want)) return false;   // another version's file
  await cache.put(url, new Response(buf, { status: 200, headers: res.headers }));
  return true;
}

async function fetchKeep(cache, url) {
  if (await cache.match(url)) return true;
  try {
    const fetchUrl = url === PAGE ? SCOPE : url;
    return await keep(cache, url, await fetch(fetchUrl, { cache: 'reload' }));
  } catch {
    return false;
  }
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const results = await Promise.all([PAGE, ...CORE.map(abs)].map((u) => fetchKeep(cache, u)));
    // A version that could not be kept whole does not take over.
    if (results.includes(false)) throw new Error('sharedoom: precache incomplete');
    if (!self.registration.active) await self.skipWaiting();     // the first version: nothing to wait for
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('sharedoom') && k !== CACHE) await caches.delete(k);
    const cache = await caches.open(CACHE);
    for (const req of await cache.keys()) if (!WANT.has(req.url)) await cache.delete(req);
    await self.clients.claim();
  })());
});

let lazyRun = null;
async function keepLazy() {
  const cache = await caches.open(CACHE);
  for (const u of LAZY) await fetchKeep(cache, abs(u));     // one at a time: gentle on phones
}

self.addEventListener('message', (e) => {
  const d = e.data || {};
  if (d.type === 'skipWaiting') {
    e.waitUntil(self.skipWaiting());
  } else if (d.type === 'wads') {
    lazyRun = lazyRun || keepLazy().finally(() => { lazyRun = null; });
    e.waitUntil(lazyRun);
  } else if (d.type === 'status') {
    e.waitUntil((async () => {
      const cache = await caches.open(CACHE);
      const kept = new Set((await cache.keys()).map((r) => r.url));
      const count = (list) => list.filter((u) => kept.has(abs(u))).length;
      e.source?.postMessage({ type: 'status', version: VERSION, core: [count(CORE), CORE.length], wads: [count(LAZY), LAZY.length] });
    })());
  }
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(SCOPE)) return;
  if (req.mode === 'navigate') e.respondWith(page(req));
  else if (WANT.has(req.url)) e.respondWith(file(e));
});

// The page: from the network if it answers in time, else the kept copy (the
// one that goes with this worker's files), whatever its query (?join= links).
async function page(req) {
  const net = fetch(req, { cache: 'no-cache' });
  const late = new Promise((resolve) => setTimeout(resolve, SLOW, null));
  try {
    const r = await Promise.race([net, late]);
    if (r && r.ok) return r;
  } catch {
    // offline
  }
  const kept = await caches.match(PAGE, { cacheName: CACHE });
  return kept || net;
}

// One of this version's files: the kept copy, else the network's (kept as it
// passes, once its hash checks out).
async function file(e) {
  const cache = await caches.open(CACHE);
  const kept = await cache.match(e.request.url);
  if (kept) return kept;
  const r = await fetch(e.request);
  if (r.ok) e.waitUntil(keep(cache, e.request.url, r.clone()));
  return r;
}
