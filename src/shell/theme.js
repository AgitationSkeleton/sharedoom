// Themes: the look of the shell, drawn at runtime from one IWAD's lumps.
//   doom     -> doom1.wad      (menu pictures cut into a font, red STCFN)
//   freedoom -> freedoom2.wad  (DBIGFONT)
//   freedm   -> freedm.wad     (DBIGFONT)

import { WadStack, ensureApostrophe, ensureHyphen, decodeFon2, menuPictureFont, menuPictureFor, tableFont, smallFont, renderText, toCanvas, recolor } from '../wad/wad.js';
import { DOOM_MENU_FONT } from '../wad/doomfont.js';
import { wad } from '../storage/wads.js';
import { THEME_WAD, iwadById, iwadInfo } from './catalog.js';

const cache = new Map();

/** Resolve the "auto" theme from the title IWAD. */
/**
 * The theme to use. Auto follows the game being played or last played (else the title screen's):
 * Doom games look like Doom, and so does Freedoom with the Doom 1 look on; Freedoom and FreeDM
 * without it have their own look.
 */
export function themeName(settings) {
  if (settings.theme !== 'auto') return settings.theme;
  const id = settings.lastGame?.iwad || settings.titleIwad;
  const theme = (iwadInfo(id) || iwadById(settings.titleIwad)).theme;
  return theme !== 'doom' && settings.doom1Overlay ? 'doom' : theme;
}

export function loadTheme(name) {
  if (!cache.has(name)) cache.set(name, build(name));
  return cache.get(name);
}

async function build(name) {
  const file = iwadById(THEME_WAD[name] || 'doom1').file;
  const stack = new WadStack([await wad(file)]);
  const small = smallFont(stack);
  const fon2 = stack.lump('DBIGFONT');
  let big = (fon2 && decodeFon2(fon2)) || tableFont(stack, DOOM_MENU_FONT);
  const cut = !fon2 ? menuPictureFont(stack) : null;
  if (big && cut) {
    // characters the crop table lacks (':' etc.) come from the picture cuts
    // (marks that hang from the cap line, like Doom's own apostrophe in M_JKILL, go at the top)
    for (const [ch, g] of cut.glyphs) if (!big.glyphs.has(ch) && !big.glyphs.has(ch.toUpperCase()) && !/[A-Za-z]/.test(ch)) big.glyphs.set(ch, { ...g, top: /['"`^*]/.test(ch) ? 0 : Math.max(0, big.height - g.height) });
  }
  big = big || cut || small;
  ensureApostrophe(big);
  ensureHyphen(big);
  const textCache = new Map();
  const picCache = new Map();

  const t = {
    name, stack, big, small,
    /**
     * Big menu text as a canvas (cached). With Doom's picture font, a label that
     * Doom has as a whole picture (New Game, Options, Quit Game...) uses it.
     */
    bigText(s, opt) {
      if ((big.merge || big.topAligned) && !opt?.color) {
        const lump = menuPictureFor(s);
        const pic = lump && t.pic(lump);
        if (pic) return pic;
      }
      return text(big, s, { fallback: small, ...opt });
    },
    /** Small STCFN text as a canvas (cached); tint recolours it. */
    smallText(s, opt) { return text(small, s, opt); },
    /** A picture lump as a canvas, or null if this IWAD lacks it. */
    pic(lump) {
      if (!picCache.has(lump)) {
        const img = stack.patch(lump);
        picCache.set(lump, img ? toCanvas(img) : null);
      }
      return picCache.get(lump);
    },
    skull: [stack.patch('M_SKULL1'), stack.patch('M_SKULL2')].filter(Boolean).map(toCanvas),
    background: backgroundUrl(stack),
    frame: frameUrl(stack),
    sounds: {
      move: stack.sound('DSPSTOP'),
      select: stack.sound('DSPISTOL'),
      back: stack.sound('DSSWTCHX'),
      open: stack.sound('DSSWTCHN'),
      adjust: stack.sound('DSSTNMOV'),
    },
  };

  function text(font, s, opt) {
    opt = opt || {};
    const key = (font === big ? 'B' : 'S') + (opt.tint || '') + '|' + (opt.color || '') + '|' + s;
    if (!textCache.has(key)) textCache.set(key, renderText(font, s, opt));
    return textCache.get(key);
  }
  return t;
}

/** A 2x2 ordered-dither tile for the darkened backdrop behind menus. */
export function ditherUrl() {
  const c = document.createElement('canvas');
  c.width = 2; c.height = 2;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(0,0,0,.55)';
  g.fillRect(0, 0, 1, 1); g.fillRect(1, 1, 1, 1);
  return `url(${c.toDataURL()})`;
}

// The box frame: a bevelled border cut from a metal flat (FLAT23), 15x15 Doom
// pixels with a 5-pixel border, used as a CSS border-image (slice 5).
function frameUrl(stack) {
  const img = stack.flat('FLAT23') || stack.flat('FLAT20') || stack.flat('FLOOR4_8');
  const N = 15, B = 5;
  const c = document.createElement('canvas');
  c.width = N; c.height = N;
  const g = c.getContext('2d');
  if (img) g.drawImage(toCanvas(img), -20, -24);
  else { g.fillStyle = '#777'; g.fillRect(0, 0, N, N); }
  const shade = (x, y, w, h, col) => { g.fillStyle = col; g.fillRect(x, y, w, h); };
  // outer edge dark, then light top/left and dark bottom/right (raised bevel)
  shade(0, 0, N, 1, 'rgba(0,0,0,.85)'); shade(0, N - 1, N, 1, 'rgba(0,0,0,.85)');
  shade(0, 0, 1, N, 'rgba(0,0,0,.85)'); shade(N - 1, 0, 1, N, 'rgba(0,0,0,.85)');
  shade(1, 1, N - 2, 1, 'rgba(255,255,255,.45)'); shade(1, 1, 1, N - 2, 'rgba(255,255,255,.35)');
  shade(1, N - 2, N - 2, 1, 'rgba(0,0,0,.45)'); shade(N - 2, 1, 1, N - 2, 'rgba(0,0,0,.5)');
  // inner edge: sunken lip into the glass
  shade(B - 1, B - 1, N - 2 * B + 2, 1, 'rgba(0,0,0,.6)'); shade(B - 1, B - 1, 1, N - 2 * B + 2, 'rgba(0,0,0,.6)');
  shade(B - 1, N - B, N - 2 * B + 2, 1, 'rgba(255,255,255,.3)'); shade(N - B, B - 1, 1, N - 2 * B + 2, 'rgba(255,255,255,.25)');
  g.clearRect(B, B, N - 2 * B, N - 2 * B);
  return `url(${c.toDataURL()})`;
}

// The panel background: the flat Doom shows behind its end-of-episode text.
function backgroundUrl(stack) {
  for (const f of ['FLOOR4_8', 'FLOOR7_2', 'FLAT5_4']) {
    const img = stack.flat(f);
    if (img) return toCanvas(img).toDataURL();
  }
  return '';
}

/**
 * Copy a cached canvas so it can be placed in the DOM more than once, scaled
 * to whole DEVICE pixels: with Windows display scaling (125%, 150%...) a CSS
 * scale would give art pixels uneven widths, which shows as faint lines.
 */
export function snapScale(scale) {
  const dpr = window.devicePixelRatio || 1;
  return Math.max(1, Math.round(scale * dpr)) / dpr;
}
export function clone(c, scale = 1) {
  const out = document.createElement('canvas');
  out.width = c.width;
  out.height = c.height;
  out.getContext('2d').drawImage(c, 0, 0);
  const s = snapScale(scale);
  out.style.width = c.width * s + 'px';
  out.style.height = c.height * s + 'px';
  return out;
}
