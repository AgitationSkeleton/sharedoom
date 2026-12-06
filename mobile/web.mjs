// The game's files for the Android app (mobile/www/, which Capacitor puts in
// the app): the published site, build/site/ (tools/build_site.py: the shell,
// the built engine, the WADs), without the service worker, which the app does
// not use (it has its files already). Then the launcher icons with Doomguy's
// face (tools/gen_icons.py --android) into android/app/src/sharedoom/res/,
// which is gitignored and layered over the neutral icons by app/build.gradle.
//
//   node web.mjs        (npm run web; npm run sync also copies them into android/)

import { cpSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, basename } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const site = join(here, '..', 'build', 'site');
const www = join(here, 'www');
if (!existsSync(join(site, 'index.html')) || !existsSync(join(site, 'dist', 'engine', 'sharedoom.wasm'))) {
  console.error('build/site is missing: run tools/build_site.py (after building the engine) first');
  process.exit(1);
}
rmSync(www, { recursive: true, force: true });
mkdirSync(www, { recursive: true });
cpSync(site, www, { recursive: true, filter: (src) => basename(src) !== 'sw.js' });
console.log('mobile/www: build/site (without sw.js)');

// The launcher icons: any Python 3 will do (the script needs nothing else).
const res = join(here, 'android', 'app', 'src', 'sharedoom', 'res');
const gen = join(here, '..', 'tools', 'gen_icons.py');
let drawn = false;
for (const py of [process.env.PYTHON, 'python3', 'python', 'py'].filter(Boolean)) {
  const r = spawnSync(py, [gen, '--android', res], { stdio: 'inherit' });
  if (r.status === 0) { drawn = true; break; }
}
if (!drawn) console.warn('no Python 3 found (set PYTHON): the app keeps its neutral launcher icons');
