// What the desktop app's window may do outside the game (docs/SECURITY-REVIEW-CLIENT.md).
// Kept free of `require('electron')` so it can be tested in plain Node (client/test/policy.test.js).
//
// - Links out open in the system browser only if they are https pages of the repository on
//   GitHub (releases, notes) or the ShareDoom site: nothing the page is given by others (a release's
//   data, a server's answer) can make the app open a file, a custom scheme or another site.
// - Web permissions: only what the game uses (full screen, pointer and keyboard lock, writing an
//   invite link to the clipboard, keeping its storage). Camera, microphone, location,
//   notifications, MIDI, screen capture and the rest are refused.

const SITE = 'https://doom.viosarcade.xyz/';

/** May the app open this URL in the system browser? repo: "owner/name" (or null: no GitHub links). */
function externalOk(url, repo) {
  let u;
  try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  if (u.href.startsWith(SITE)) return true;
  return !!repo && u.hostname === 'github.com' && (u.pathname === `/${repo}` || u.pathname.startsWith(`/${repo}/`));
}

const PERMISSIONS = new Set(['fullscreen', 'pointerLock', 'keyboardLock', 'clipboard-sanitized-write', 'persistent-storage']);

/** May the page have this web permission? */
const permissionOk = (permission) => PERMISSIONS.has(String(permission));

module.exports = { externalOk, permissionOk, SITE };
