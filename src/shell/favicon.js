// The page's icon is the status-bar face looking straight ahead (STFST01),
// drawn at runtime from a loaded IWAD, so no id art is ever in the repository:
//   - Doomguy (doom1.wad, the bundled shareware IWAD) when the Doom look is on,
//     the Doom theme is used, or Doom Shareware is being played;
//   - otherwise the face of the theme's Freedoom IWAD (Freedoom or FreeDM).
// Sets <link rel="icon"> and <link rel="apple-touch-icon"> to PNG data URLs,
// scaled by whole numbers (nearest neighbour) so the pixels stay crisp.
// (The installed apps' and manifest's icons are drawn at build time by
// tools/gen_icons.py.)

import { wad } from '../storage/wads.js';
import { WadStack, toCanvas } from '../wad/wad.js';
import { settings, listeners } from './settings.js';
import { themeName } from './theme.js';
import { THEME_WAD, iwadById } from './catalog.js';

const LUMP = 'STFST01';
const drawn = new Map();       // wad file -> Promise<{ icon, touch } | null>
let shown = null;

/** The IWAD whose face to show now. */
export function faceSource(app) {
  const playing = app.state !== 'title' && app.current?.iwad;
  if (playing?.theme === 'doom' || settings.doom1Overlay || themeName(settings) === 'doom') return 'doom1.wad';
  if (playing) return playing.file;
  return iwadById(THEME_WAD[themeName(settings)] || 'freedoom2').file;
}

function scaled(face, size, bg) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  if (bg) {
    const grad = g.createLinearGradient(0, 0, 0, size);
    grad.addColorStop(0, 'rgb(34,6,4)');
    grad.addColorStop(1, 'rgb(6,4,4)');
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
  }
  const k = Math.max(1, Math.floor((size * (bg ? 0.8 : 1)) / Math.max(face.width, face.height)));
  g.imageSmoothingEnabled = false;
  g.drawImage(face, Math.floor((size - face.width * k) / 2), Math.floor((size - face.height * k) / 2), face.width * k, face.height * k);
  return c.toDataURL('image/png');
}

function draw(file) {
  if (!drawn.has(file)) {
    drawn.set(file, wad(file).then((w) => {
      const img = new WadStack([w]).patch(LUMP);
      if (!img) return null;
      const face = toCanvas(img);
      return { icon: scaled(face, 64, false), touch: scaled(face, 180, true) };
    }).catch(() => null));
  }
  return drawn.get(file);
}

function link(rel) {
  let el = document.querySelector(`link[rel="${rel}"]`);
  if (!el) {
    el = document.createElement('link');
    el.rel = rel;
    document.head.append(el);
  }
  return el;
}

async function refresh(app) {
  const file = faceSource(app);
  if (file === shown) return;
  shown = file;
  const icons = await draw(file);
  if (!icons || shown !== file) return;       // no face (keep the built icon), or changed meanwhile
  const icon = link('icon');
  icon.type = 'image/png';
  icon.href = icons.icon;
  icon.dataset.face = file;                   // (tests)
  link('apple-touch-icon').href = icons.touch;
}

export function initFavicon(app) {
  const go = () => { refresh(app); };
  listeners.add(go);                          // Doom look, theme, title IWAD
  new MutationObserver(go).observe(document.body, { attributes: true, attributeFilter: ['data-state'] });
  go();
}
