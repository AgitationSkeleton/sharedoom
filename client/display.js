// Linux display server: native Wayland whenever the session is Wayland, so the
// mouse look's pointer lock uses the compositor's pointer-constraints and
// relative-pointer protocols. Under XWayland, Chromium fakes the lock by
// warping the cursor back to the middle, which XWayland does not allow: the
// view then stops turning at the screen's edge and the cursor leaves the window.
//
// Electron 38 already picks the display server by itself (--ozone-platform
// defaults to auto), but Chromium only takes Wayland when XDG_SESSION_TYPE says
// so if X11 is there too (DISPLAY set, as it is under XWayland), and some
// launchers leave that variable out. The choice is made before main.js runs
// (app.commandLine.appendSwitch is too late for it), so the fix is to start
// again with --ozone-platform=wayland. Never when the player chose a platform
// (--ozone-platform=x11 forces XWayland), with SHAREDOOM_NO_WAYLAND=1, when
// the Wayland socket is not there (Chromium would fail to start), or twice.

const fs = require('fs');
const path = require('path').posix;   // (Linux paths, also when the tests run elsewhere)

/** The Wayland socket the session names, if it exists. */
function waylandSocket(env, exists = fs.existsSync) {
  const name = env.WAYLAND_DISPLAY || (env.XDG_SESSION_TYPE === 'wayland' ? 'wayland-0' : '');
  if (!name) return null;
  const p = path.isAbsolute(name) ? name : env.XDG_RUNTIME_DIR ? path.join(env.XDG_RUNTIME_DIR, name) : null;
  return p && exists(p) ? p : null;
}

/**
 * How to start again on native Wayland, or null to carry on.
 * ozone: the platform Chromium chose (app.commandLine.getSwitchValue('ozone-platform')).
 * argv: this process's arguments (process.argv), to see whether the player chose one.
 * Returns { execPath, args } for app.relaunch().
 */
function waylandRelaunch({ platform, env, argv, ozone, execPath, exists }) {
  if (platform !== 'linux' || ozone !== 'x11') return null;
  if (env.SHAREDOOM_NO_WAYLAND === '1' || env.SHAREDOOM_WAYLAND_RELAUNCHED === '1') return null;
  const args = argv.slice(1);
  if (args.some((a) => a === '--ozone-platform' || a.startsWith('--ozone-platform='))) return null;
  if (!waylandSocket(env, exists)) return null;
  // An AppImage runs from a mount that goes away when this process ends: start the AppImage itself.
  return { execPath: env.APPIMAGE || execPath, args: [...args, '--ozone-platform=wayland'] };
}

/**
 * Features for native Wayland, merged into any the player gave: window decorations drawn by the
 * app itself (GNOME draws none for Wayland clients).
 */
function waylandFeatures(existing) {
  const have = (existing || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!have.includes('WaylandWindowDecorations')) have.push('WaylandWindowDecorations');
  return have.join(',');
}

module.exports = { waylandSocket, waylandRelaunch, waylandFeatures };
