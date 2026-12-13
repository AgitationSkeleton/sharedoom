// Unit checks of the Linux display-server choice (client/display.js), in plain Node:  cd client; npm test
//
// A Wayland session with XWayland starts again on XWayland (pointer lock works there; players
// found it broken on native Wayland), and nothing else ever does: not X11, Windows or macOS, not
// a player's own --ozone-platform, not SHAREDOOM_WAYLAND=1, not without XWayland, never twice.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { x11Relaunch, waylandFeatures, waylandSession } = require('../display');

const base = {
  platform: 'linux', ozone: 'wayland', execPath: '/tmp/.mount_X/sharedoom',
  argv: ['/tmp/.mount_X/sharedoom', '--no-update'],
  env: { WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: '/run/user/1000', DISPLAY: ':0' },
};

test('a Wayland session starts again with --ozone-platform=x11', () => {
  assert.deepStrictEqual(x11Relaunch(base), { execPath: base.execPath, args: ['--no-update', '--ozone-platform=x11'] });
  assert.ok(x11Relaunch({ ...base, ozone: '' }), 'whatever Chromium picked, unless x11');
  assert.ok(x11Relaunch({ ...base, ozone: 'auto' }));
});

test('an AppImage starts the AppImage itself (its mount goes away)', () => {
  const r = x11Relaunch({ ...base, env: { ...base.env, APPIMAGE: '/home/p/ShareDoom.AppImage' } });
  assert.strictEqual(r.execPath, '/home/p/ShareDoom.AppImage');
});

test('XDG_SESSION_TYPE=wayland alone counts as Wayland', () => {
  assert.ok(waylandSession({ XDG_SESSION_TYPE: 'wayland' }));
  assert.ok(x11Relaunch({ ...base, env: { XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0' } }));
});

test('never otherwise', () => {
  const no = [
    { ...base, platform: 'win32' },
    { ...base, platform: 'darwin' },
    { ...base, ozone: 'x11' },                                       // already XWayland
    { ...base, env: { DISPLAY: ':0' } },                             // plain X11 session
    { ...base, env: { WAYLAND_DISPLAY: 'wayland-0' } },              // no XWayland
    { ...base, argv: [...base.argv, '--ozone-platform=wayland'] },   // the player's choice
    { ...base, argv: [...base.argv, '--ozone-platform', 'wayland'] },
    { ...base, env: { ...base.env, SHAREDOOM_WAYLAND: '1' } },
    { ...base, env: { ...base.env, SHAREDOOM_X11_RELAUNCHED: '1' } },     // never twice
  ];
  for (const c of no) assert.strictEqual(x11Relaunch(c), null, JSON.stringify(c));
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
