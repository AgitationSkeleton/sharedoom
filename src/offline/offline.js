// The installable web app: registers the service worker (sw.js) in the
// published site, keeps the browser's install offer for Options > App, asks
// the worker to fetch the WADs once the title is up, and notices when a new
// version is waiting: the new worker installs (its files kept beside the
// running version's) and waits; the shell's notice (src/shell/updates.js)
// offers "reload", and only then does it take over (skipWaiting by message)
// and the page reload. Nothing changes under a running game.
//
// Not in the desktop or Android apps (they carry their files), not in the
// repository's unstamped development pages, not with ?test.

import { native, ios } from './native.js';
import { stamped } from './files.js';

export const offline = {
  enabled: false,             // a service worker is in use
  installed: matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || navigator.standalone === true,
  prompt: null,               // the browser's install offer, while it has one
  updateReady: false,         // a newer version is waiting (or took over): applyUpdate() to use it
  waiting: null,              // the waiting worker
  status: null,               // { version, core:[kept,total], wads:[kept,total] }
  ios,
  listeners: new Set(),
  changed() { for (const f of this.listeners) f(this); },
  /** Show the browser's install dialog; true if the user accepted. */
  async install() {
    const p = this.prompt;
    if (!p) return false;
    this.prompt = null;
    p.prompt();
    const choice = await p.userChoice.catch(() => null);
    this.changed();
    return choice?.outcome === 'accepted';
  },
  /** Ask the worker how much of this version is kept. */
  async refreshStatus() {
    const reg = this.enabled && await navigator.serviceWorker.ready;
    reg?.active?.postMessage({ type: 'status' });
  },
  /** Use the new version: let the waiting worker take over, then reload. */
  applyUpdate() {
    applying = true;
    if (this.waiting && this.waiting.state === 'installed') this.waiting.postMessage({ type: 'skipWaiting' });
    else location.reload();                   // it took over already (another tab)
  },
  /** Start keeping the WADs (after the title screen is up). */
  async keepWads() {
    const reg = this.enabled && await navigator.serviceWorker.ready;
    reg?.active?.postMessage({ type: 'wads' });
  },
};

let applying = false;

function waitingFound(w) {
  if (!navigator.serviceWorker.controller) return;     // the first install: nothing to update
  offline.waiting = w;
  offline.updateReady = true;
  offline.changed();
}

function watch(reg) {
  if (reg.waiting) waitingFound(reg.waiting);
  reg.addEventListener('updatefound', () => {
    const w = reg.installing;
    w?.addEventListener('statechange', () => { if (w.state === 'installed') waitingFound(w); });
  });
  // a long-open page (the installed app) still hears of new versions
  setInterval(() => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); }, 60 * 60 * 1000);
}

// The development copy (unstamped, e.g. the local test server) never keeps a service worker: one
// left by an earlier version would go on serving old files. Drop it and its caches, then reload
// once so the page comes straight from the server.
function dropDevWorker() {
  if (!('serviceWorker' in navigator)) return;
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.getRegistrations().then(async (regs) => {
    await Promise.all(regs.map((r) => r.unregister()));
    if (window.caches) await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
    if (had && !sessionStorage.getItem('sharedoom.devsw')) {
      sessionStorage.setItem('sharedoom.devsw', '1');
      location.reload();
    }
  }).catch(() => {});
}

export function initOffline() {
  const params = new URLSearchParams(location.search);
  if (!native() && !stamped()) dropDevWorker();
  if (native() || params.has('test') || !stamped() || !('serviceWorker' in navigator) || !window.isSecureContext) return offline;
  offline.enabled = true;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    offline.prompt = e;
    offline.changed();
  });
  window.addEventListener('appinstalled', () => {
    offline.installed = true;
    offline.prompt = null;
    offline.changed();
  });
  const sw = navigator.serviceWorker;
  let hadController = !!sw.controller;
  sw.addEventListener('controllerchange', () => {
    // the first install takes control quietly; a later one is a new version
    if (applying) { location.reload(); return; }
    if (hadController) { offline.updateReady = true; offline.waiting = null; offline.changed(); }
    hadController = true;
  });
  sw.addEventListener('message', (e) => {
    if (e.data?.type === 'status') { offline.status = e.data; offline.changed(); }
  });
  sw.register(new URL('../../sw.js', import.meta.url).href, { scope: new URL('../../', import.meta.url).href })
    .then(watch)
    .catch((e) => console.warn('no service worker:', e));
  return offline;
}
