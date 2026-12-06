// Where the page runs: a browser tab, the installed web app, the desktop app
// (client/, Electron, app://game) or the Android app (mobile/, Capacitor).

export const REPO = 'AgitationSkeleton/sharedoom';
export const RELEASES = `https://github.com/${REPO}/releases/latest`;
export const RELEASES_API = `https://api.github.com/repos/${REPO}/releases/latest`;
export const SITE = 'https://doom.viosarcade.xyz/';

/** The desktop app's bridge (client/preload.js), or null. */
export const desktopApp = () => window.sharedoomApp || null;

export function isAndroidApp() {
  const C = window.Capacitor;
  return !!(C?.isNativePlatform?.() && C.getPlatform?.() === 'android');
}

/** An app that carries its own files (no service worker, no install offer). */
export const native = () => location.protocol === 'app:' || !!desktopApp() || isAndroidApp();

export const ios = /iPad|iPhone|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export const android = {
  version: null,        // this app's version, once known
  update: null,         // { version, url } of a newer .apk on GitHub Releases
};

/** Is version a newer than b? ("1.0.12" > "1.0.9") */
export function newer(a, b) {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0;
  }
  return false;
}

/** Only links into this repository's own release downloads are ever offered. */
export const DOWNLOADS = `https://github.com/${REPO}/releases/download/`;

/** Is url a file in this repository's release downloads (as written, with no '..' or '%2e')? */
function inDownloads(url) {
  try {
    const u = new URL(String(url || ''));
    return u.href === String(url) && u.href.startsWith(DOWNLOADS) && !/%2e|%2f|\/\.\.?(\/|$)/i.test(String(url));
  } catch {
    return false;
  }
}

/**
 * The latest published release on GitHub (drafts and pre-releases are not
 * "latest"), or null: no repository yet (404), rate-limited (403/429),
 * offline, slow or malformed answers all quietly give null.
 * -> { version, page, apk: url|null }
 */
export async function latestRelease() {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10000);
  try {
    const r = await fetch(RELEASES_API, { cache: 'no-store', signal: ctl.signal, headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) return null;
    const rel = await r.json();
    const version = String(rel.tag_name || '').replace(/^v/, '');
    if (!/^\d+(\.\d+)*$/.test(version) || rel.draft || rel.prerelease) return null;
    const apk = (rel.assets || []).find((a) => /\.apk$/i.test(a.name || '') && inDownloads(a.browser_download_url));
    const page = String(rel.html_url || '').startsWith(`https://github.com/${REPO}/releases/`) ? rel.html_url : RELEASES;
    return { version, page, apk: apk ? apk.browser_download_url : null };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The Android app cannot update itself (no store, and no silent installs):
 * ask GitHub for the latest release and remember a newer .apk, which the
 * notice (src/shell/updates.js) and Options > App offer to open in the
 * system browser. Android installs it only if it carries the same signing key.
 */
export async function checkAndroid(changed) {
  if (!isAndroidApp()) return;
  try {
    if (!android.version) {
      const info = await window.Capacitor.Plugins.App.getInfo();
      android.version = info.version;
      changed?.();
    }
    const rel = await latestRelease();
    if (rel?.apk && newer(rel.version, android.version) && rel.version !== android.update?.version) {
      android.update = { version: rel.version, url: rel.apk };
      changed?.();
    }
  } catch {
    // no answer: asked again later
  }
}

/** Open a page outside the game: the system browser in the apps, a new tab on the web. */
export function openOutside(url) {
  if (isAndroidApp()) location.href = url;          // Capacitor hands other hosts to the browser
  else window.open(url, '_blank', 'noopener');      // the desktop app opens it in the browser
}
