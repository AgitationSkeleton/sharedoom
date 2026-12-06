// Unit checks of the desktop app's update setup, in plain Node (no Electron,
// no update server, no network):  cd client; npm test
//
// - updateMode: which copies update themselves and which only say so;
// - setupUpdates with a fake electron-updater: background download, the
//   page told, restart only once downloaded, errors swallowed, the 4-hour check;
// - electron-builder.js: found and accepted by electron-builder's own
//   schema, GitHub provider for the repository in src/offline/native.js, the
//   targets electron-updater needs, signing (publisherName) only with a certificate.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { updateMode, macDeveloperSigned, setupUpdates, CHECK_EVERY } = require('../updates');

const CLIENT = path.join(__dirname, '..');

test('updateMode: NSIS install, zip, macOS, AppImage, deb', () => {
  const win = (exists) => updateMode({ platform: 'win32', env: {}, exePath: 'C:\\Apps\\ShareDoom\\ShareDoom.exe', exists, macSigned: () => false });
  assert.strictEqual(win((p) => p.endsWith('Uninstall ShareDoom.exe')), 'auto');
  assert.strictEqual(win(() => false), 'notify');
  assert.strictEqual(updateMode({ platform: 'darwin', env: {}, exePath: '/A.app/Contents/MacOS/A', exists: () => true, macSigned: () => true }), 'auto');
  assert.strictEqual(updateMode({ platform: 'darwin', env: {}, exePath: '/A.app/Contents/MacOS/A', exists: () => true, macSigned: () => false }), 'notify');
  assert.strictEqual(updateMode({ platform: 'linux', env: { APPIMAGE: '/x/ShareDoom.AppImage' }, exePath: '/tmp/.mount/sharedoom', exists: () => false, macSigned: () => false }), 'auto');
  assert.strictEqual(updateMode({ platform: 'linux', env: {}, exePath: '/opt/ShareDoom/sharedoom', exists: () => false, macSigned: () => false }), 'notify');
});

test('macDeveloperSigned: Developer ID yes, ad-hoc or no codesign no', () => {
  const run = (stderr, fail) => macDeveloperSigned(() => { const e = new Error('x'); e.stderr = stderr; if (fail) throw e; return stderr; }, '/A.app/Contents/MacOS/A');
  assert.strictEqual(run('Authority=Developer ID Application: Someone (TEAM)\nAuthority=Apple Root CA', true), true);
  assert.strictEqual(run('Signature=adhoc', true), false);
  assert.strictEqual(macDeveloperSigned(() => { throw new Error('ENOENT'); }, '/A'), false);
});

function fakeUpdater({ reject = false } = {}) {
  const u = new EventEmitter();
  u.checks = 0;
  u.installs = [];
  u.checkForUpdates = () => { u.checks++; return reject ? Promise.reject(new Error('HttpError: 404')) : Promise.resolve(null); };
  u.quitAndInstall = (...a) => u.installs.push(a);
  return u;
}

test('auto: background download, page told, restart only when downloaded', () => {
  const u = fakeUpdater();
  const sent = [];
  const timers = [];
  const up = setupUpdates({ autoUpdater: u, mode: 'auto', send: (c, p) => sent.push([c, p]), releasesPage: () => 'x', setInterval: (f, ms) => timers.push([f, ms]) });
  assert.strictEqual(u.autoDownload, true);
  assert.strictEqual(u.autoInstallOnAppQuit, true);
  assert.strictEqual(u.allowDowngrade, false);
  assert.strictEqual(u.allowPrerelease, false);
  assert.strictEqual(u.checks, 1, 'checked at start');
  assert.deepStrictEqual(timers.map((t) => t[1]), [CHECK_EVERY]);
  assert.ok(CHECK_EVERY >= 60 * 60 * 1000 && CHECK_EVERY <= 12 * 60 * 60 * 1000, 'every few hours');
  timers[0][0]();
  assert.strictEqual(u.checks, 2);
  assert.strictEqual(up.restart(), false, 'nothing to install yet');
  u.emit('update-available', { version: '0.2.0' });
  assert.deepStrictEqual(sent, [], 'auto mode says nothing until downloaded');
  u.emit('update-downloaded', { version: '0.2.0' });
  assert.deepStrictEqual(sent, [['update-ready', '0.2.0']]);
  assert.strictEqual(up.restart(), true);
  assert.deepStrictEqual(u.installs, [[true, true]]);
});

test('notify: no download, the page gets the version and its release page', () => {
  const u = fakeUpdater();
  const sent = [];
  setupUpdates({ autoUpdater: u, mode: 'notify', send: (c, p) => sent.push([c, p]), releasesPage: (v) => `https://github.com/o/r/releases/tag/v${v}`, setInterval: () => {} });
  assert.strictEqual(u.autoDownload, false);
  assert.strictEqual(u.autoInstallOnAppQuit, false);
  u.emit('update-available', { version: '0.3.1' });
  assert.deepStrictEqual(sent, [['update-available', { version: '0.3.1', url: 'https://github.com/o/r/releases/tag/v0.3.1' }]]);
});

test('offline / 404 / rate limit: quiet', async () => {
  const u = fakeUpdater({ reject: true });
  const logs = [];
  setupUpdates({ autoUpdater: u, mode: 'auto', send: () => assert.fail('nothing sent'), releasesPage: () => null, setInterval: () => {}, log: (...a) => logs.push(a) });
  u.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'));
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(logs.length, 2);
  const thrower = fakeUpdater();
  thrower.checkForUpdates = () => { throw new Error('sync'); };
  setupUpdates({ autoUpdater: thrower, mode: 'auto', send: () => {}, releasesPage: () => null, setInterval: () => {} });
});

function loadConfig(env, platform = 'win32') {
  const file = require.resolve('../electron-builder.js');
  delete require.cache[file];
  const saved = { ...process.env };
  for (const k of ['SHAREDOOM_WIN_PUBLISHER', 'WIN_CSC_LINK', 'CSC_LINK', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']) delete process.env[k];
  Object.assign(process.env, env);
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: platform });
  try { return require(file); } finally {
    Object.defineProperty(process, 'platform', realPlatform);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    delete require.cache[file];
  }
}

test('electron-builder config: GitHub provider, targets, files', () => {
  const c = loadConfig({});
  const native = fs.readFileSync(path.join(CLIENT, '..', 'src', 'offline', 'native.js'), 'utf8');
  const [, owner, repo] = native.match(/export const REPO = '([^/']+)\/([^']+)'/);
  assert.deepStrictEqual(c.publish, [{ provider: 'github', owner, repo, releaseType: 'draft' }]);
  assert.strictEqual(c.extraMetadata.sharedoomRepo, `${owner}/${repo}`);
  const targets = (os) => c[os].target.map((t) => t.target);
  assert.deepStrictEqual(targets('win'), ['nsis', 'zip']);        // latest.yml comes with nsis
  assert.deepStrictEqual(targets('mac'), ['dmg', 'zip']);         // macOS updates from the zip (latest-mac.yml)
  assert.deepStrictEqual(targets('linux'), ['AppImage', 'deb']);  // latest-linux.yml with the AppImage
  for (const f of ['main.js', 'preload.js', 'updates.js', 'package.json']) assert.ok(c.files.includes(f), f);
  assert.ok(!c.win.signtoolOptions, 'no publisherName without a certificate (it would refuse every unsigned update)');
  assert.strictEqual(c.forceCodeSigning, false);
  assert.ok(!c.mac.notarize);
});

test('electron-builder config: signing turns on with a certificate', () => {
  const none = loadConfig({ SHAREDOOM_WIN_PUBLISHER: 'Vio' });
  assert.ok(!none.win.signtoolOptions && !none.forceCodeSigning, 'a publisher name without a certificate: off');
  // a certificate alone: electron-builder takes publisherName from its CN (verifyUpdateCodeSignature stays on)
  const cert = loadConfig({ WIN_CSC_LINK: 'file.pfx' });
  assert.ok(!cert.win.signtoolOptions && cert.forceCodeSigning === true && cert.win.verifyUpdateCodeSignature !== false);
  const c = loadConfig({ SHAREDOOM_WIN_PUBLISHER: 'Vio', WIN_CSC_LINK: 'file.pfx' });
  assert.deepStrictEqual(c.win.signtoolOptions, { publisherName: ['Vio'] });
  assert.strictEqual(c.forceCodeSigning, true);
  assert.strictEqual(loadConfig({ WIN_CSC_LINK: 'file.pfx' }, 'linux').forceCodeSigning, false, 'Linux builds are never signed');
  assert.strictEqual(loadConfig({ CSC_LINK: 'id.p12' }, 'darwin').forceCodeSigning, true);
  assert.strictEqual(loadConfig({ APPLE_ID: 'a', APPLE_APP_SPECIFIC_PASSWORD: 'b', APPLE_TEAM_ID: 'c' }).mac.notarize, true);
});

test('electron-builder finds the config and its schema accepts it', async (t) => {
  let cfg;
  try { cfg = require('app-builder-lib/out/util/config/config'); } catch { t.skip('electron-builder not installed (npm ci)'); return; }
  const { DebugLogger } = require('builder-util');
  for (const env of [{}, { SHAREDOOM_WIN_PUBLISHER: 'Vio', WIN_CSC_LINK: 'file.pfx' }]) {
    const c = loadConfig(env);
    await cfg.validateConfiguration(JSON.parse(JSON.stringify(c)), new DebugLogger(false));
  }
  const found = await cfg.getConfig(CLIENT, null, null);
  assert.strictEqual(found.appId, 'xyz.viosarcade.sharedoom');
  assert.strictEqual(found.publish[0].provider, 'github');
});
