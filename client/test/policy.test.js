// Unit checks of the desktop window's policy (client/policy.js), in plain Node:  cd client; npm test
//
// - links out: https pages of the repository on GitHub and the ShareDoom site only;
// - web permissions: only what the game uses;
// - main.js wires both in (setWindowOpenHandler, will-navigate, the permission handlers) and keeps
//   contextIsolation and the sandbox on, with no nodeIntegration.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { externalOk, permissionOk } = require('../policy');

const REPO = 'AgitationSkeleton/sharedoom';

test('externalOk: the repository on GitHub and the site, over https', () => {
  for (const u of [
    `https://github.com/${REPO}/releases/latest`,
    `https://github.com/${REPO}/releases/tag/v1.2.3`,
    `https://github.com/${REPO}/releases/download/v1.2.3/ShareDoom.apk`,
    'https://doom.viosarcade.xyz/',
  ]) assert.ok(externalOk(u, REPO), u);
});

test('externalOk: nothing else', () => {
  for (const u of [
    `http://github.com/${REPO}/releases/latest`,
    `https://github.com/${REPO}/../evil/releases`,
    `https://github.com/${REPO}evil/releases`,
    'https://github.com/someone/else/releases/latest',
    `https://github.com.evil.example/${REPO}/releases`,
    `https://user@github.com/${REPO}/releases`,
    `https://github.com:8443/${REPO}/releases`,
    'https://doom.viosarcade.xyz.evil.example/',
    'file:///C:/Windows/System32/calc.exe',
    'javascript:alert(1)',
    'ms-settings:',
    'smb://evil/share',
    '',
    'not a url',
  ]) assert.ok(!externalOk(u, REPO), u);
  assert.ok(!externalOk(`https://github.com/${REPO}/releases`, null), 'no repository: no GitHub links');
});

test('permissionOk: only what the game uses', () => {
  for (const p of ['fullscreen', 'pointerLock', 'keyboardLock', 'clipboard-sanitized-write']) assert.ok(permissionOk(p), p);
  for (const p of ['media', 'geolocation', 'notifications', 'midi', 'midiSysex', 'display-capture', 'clipboard-read', 'openExternal', 'hid', 'serial', 'usb', 'unknown']) {
    assert.ok(!permissionOk(p), p);
  }
});

test('main.js: the policy is wired in, the window is isolated', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /setWindowOpenHandler\(\(\{ url \}\) => \{\s*openOutside\(url\)/);
  assert.match(src, /will-navigate[\s\S]{0,200}openOutside\(url\)/);
  assert.match(src, /setPermissionRequestHandler\([^)]*\) => callback\(permissionOk\(permission\)\)\)/);
  assert.match(src, /setPermissionCheckHandler/);
  assert.match(src, /contextIsolation: true/);
  assert.match(src, /sandbox: true/);
  assert.doesNotMatch(src, /nodeIntegration: true/);
  // shell.openExternal is reached only through openOutside, which checks externalOk
  const calls = src.match(/shell\.openExternal\(/g) || [];
  assert.strictEqual(calls.length, 1);
  assert.match(src, /const openOutside = \(url\) => \{ if \(externalOk\(url, REPO\)\) shell\.openExternal\(url\); \};/);
  const builder = fs.readFileSync(path.join(__dirname, '..', 'electron-builder.js'), 'utf8');
  assert.match(builder, /'policy\.js'/, 'policy.js is packaged');
});
