// Unit checks of the Linux display-server choice (client/display.js), in plain Node:  cd client; npm test
//
// A Wayland session that Chromium put on XWayland starts again on native Wayland (pointer lock
// needs it), and nothing else ever does: not X11, Windows or macOS, not a player's own
// --ozone-platform, not without the Wayland socket, never twice.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { waylandRelaunch, waylandFeatures, waylandSocket } = require('../display');

const SOCK = '/run/user/1000/wayland-0';
const exists = (p) => p === SOCK;
const base = {
  platform: 'linux', ozone: 'x11', execPath: '/tmp/.mount_X/sharedoom', exists,
  argv: ['/tmp/.mount_X/sharedoom', '--no-update'],
  env: { WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: '/run/user/1000', DISPLAY: ':0' },
};

test('a Wayland session on XWayland starts again with --ozone-platform=wayland', () => {
  const r = waylandRelaunch(base);
  assert.deepStrictEqual(r, { execPath: base.execPath, args: ['--no-update', '--ozone-platform=wayland'] });
});

test('an AppImage starts the AppImage itself (its mount goes away)', () => {
  const r = waylandRelaunch({ ...base, env: { ...base.env, APPIMAGE: '/home/p/ShareDoom.AppImage' } });
  assert.strictEqual(r.execPath, '/home/p/ShareDoom.AppImage');
});

test('XDG_SESSION_TYPE=wayland with no WAYLAND_DISPLAY: the default socket', () => {
  const env = { XDG_SESSION_TYPE: 'wayland', XDG_RUNTIME_DIR: '/run/user/1000', DISPLAY: ':0' };
  assert.ok(waylandRelaunch({ ...base, env }));
  assert.strictEqual(waylandSocket(env, exists), SOCK);
});

test('never otherwise', () => {
  const no = [
    { ...base, platform: 'win32' },
    { ...base, platform: 'darwin' },
    { ...base, ozone: 'wayland' },                                   // already native
    { ...base, ozone: '' },                                          // no ozone at all
    { ...base, env: { DISPLAY: ':0' } },                             // plain X11 session
    { ...base, exists: () => false },                                // no socket: Chromium would not start
    { ...base, env: { ...base.env, XDG_RUNTIME_DIR: undefined } },   // relative name, nowhere to look
    { ...base, argv: [...base.argv, '--ozone-platform=x11'] },       // the player's choice
    { ...base, argv: [...base.argv, '--ozone-platform', 'x11'] },
    { ...base, env: { ...base.env, SHAREDOOM_NO_WAYLAND: '1' } },
    { ...base, env: { ...base.env, SHAREDOOM_WAYLAND_RELAUNCHED: '1' } },   // never twice
  ];
  for (const c of no) assert.strictEqual(waylandRelaunch(c), null, JSON.stringify({ ...c, exists: undefined }));
});

test('waylandFeatures keeps the features already asked for', () => {
  assert.strictEqual(waylandFeatures(''), 'WaylandWindowDecorations');
  assert.strictEqual(waylandFeatures('Foo,Bar'), 'Foo,Bar,WaylandWindowDecorations');
  assert.strictEqual(waylandFeatures('WaylandWindowDecorations'), 'WaylandWindowDecorations');
});

test('main.js relaunches before the single-instance lock and ships display.js', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.ok(main.indexOf('if (RELAUNCH)') < main.indexOf('requestSingleInstanceLock'));
  assert.match(main, /app\.relaunch\(RELAUNCH\)/);
  assert.ok(require('../electron-builder.js').files.includes('display.js'));
});
