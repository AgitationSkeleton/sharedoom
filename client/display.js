// Linux display server: XWayland in a Wayland session. Mouse look needs pointer lock, and on native
// Wayland players found Chromium's lock broken (the view stopped turning; the pointer left the
// window), while the same app on XWayland (--ozone-platform=x11) worked: a player's report.
//
// Electron 38 picks the display server by itself (--ozone-platform defaults to auto, so a Wayland
// session runs natively), and it picks it before main.js runs (app.commandLine.appendSwitch is too
// late), so the fix is to start again with --ozone-platform=x11. Only in a Wayland session that has
// XWayland (DISPLAY set). Never when the player chose a platform (--ozone-platform=...), with
// SHAREDOOM_WAYLAND=1 (keep native Wayland), or twice.

/** Whether this is a Wayland session. */
function waylandSession(env) {
  return !!env.WAYLAND_DISPLAY || env.XDG_SESSION_TYPE === 'wayland';
}

/**
 * How to start again on XWayland, or null to carry on.
 * ozone: the platform Chromium chose (app.commandLine.getSwitchValue('ozone-platform')).
 * argv: this process's arguments (process.argv), to see whether the player chose one.
 * Returns { execPath, args } for app.relaunch().
 */
function x11Relaunch({ platform, env, argv, ozone, execPath = process.execPath }) {
  if (platform !== 'linux' || ozone === 'x11') return null;
  if (env.SHAREDOOM_WAYLAND === '1' || env.SHAREDOOM_X11_RELAUNCHED === '1') return null;
  const args = argv.slice(1);
  if (args.some((a) => a === '--ozone-platform' || a.startsWith('--ozone-platform='))) return null;
  if (!waylandSession(env) || !env.DISPLAY) return null;     // (no XWayland: stay as we are)
  // An AppImage runs from a mount that goes away when this process ends: start the AppImage itself.
  return { execPath: env.APPIMAGE || execPath, args: [...args, '--ozone-platform=x11'] };
}

/**
 * Features for native Wayland (SHAREDOOM_WAYLAND=1), merged into any the player gave: window
 * decorations drawn by the app itself (GNOME draws none for Wayland clients).
 */
function waylandFeatures(existing) {
  const have = (existing || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!have.includes('WaylandWindowDecorations')) have.push('WaylandWindowDecorations');
  return have.join(',');
}

module.exports = { waylandSession, x11Relaunch, waylandFeatures };
