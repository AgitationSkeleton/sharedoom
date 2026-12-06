// Options > Video > CRT filter: the menu rows, and keeping the running engine
// in step (src/engine/crt.js draws it inside the engine's WebGL context).
// Without WebGL (SDL's software renderer) a CSS layer gives scanlines and
// curved corners only. The filter is only drawn: touch areas, the canvas size
// and the picture's rectangle stay as they are.

import { settings, listeners, update } from './settings.js';
import { crtConfig, CRT_PRESETS, CRT_PRESET_VALUES, CRT_LEVELS, CRT_CURVES, CRT_MASKS, CRT_GLOWS } from '../engine/crt.js';

const ASPECT = { '4:3': 4 / 3, '16:10': 16 / 10, '16:9': 16 / 9, '21:9': 64 / 27 };
const CSS_SCAN = { off: 0, low: 0.2, med: 0.35, high: 0.5 };

export function initCrt(app, host) {
  const layer = document.createElement('div');
  layer.className = 'crt-css';
  host.prepend(layer);
  const crt = { forceCss: false };
  let recheck = 0;

  // no WebGL to filter with: CSS only
  crt.cssOnly = () => crt.forceCss || (app.engine ? !app.engine.crtGL : false);

  let last = null, lastEng = null;
  crt.apply = () => {
    const cfg = crtConfig(settings);
    const eng = app.engine;
    const css = !!cfg && crt.cssOnly();
    // (any setting change comes here: only a change to the filter reaches the engine)
    const key = JSON.stringify([cfg, css, settings.aspect, settings.crtScan, settings.crtCurve]);
    if (key === last && eng === lastEng) return;
    last = key; lastEng = eng;
    if (eng?.running) eng.setCrt(css ? null : cfg);
    layer.classList.toggle('on', css);
    if (css) place();
    // the engine says whether it has WebGL on its first filtered frame
    clearTimeout(recheck);
    if (cfg && !css && eng) recheck = setTimeout(() => { if (!eng.crtGL && eng === app.engine) { crt.apply(); app.menu.render(); } }, 400);
  };

  /** A new engine: the filter as set. */
  crt.started = () => crt.apply();

  // the CSS layer covers the picture: the whole view, or the letterboxed ratio
  function place() {
    const W = host.clientWidth, H = host.clientHeight;
    const r = ASPECT[settings.aspect];
    const w = r ? Math.min(W, H * r) : W, h = r ? Math.min(H, W / r) : H;
    const s = layer.style;
    s.left = `${(W - w) / 2}px`; s.top = `${(H - h) / 2}px`; s.width = `${w}px`; s.height = `${h}px`;
    const a = CSS_SCAN[settings.crtScan] || 0;
    s.setProperty('--crt-line', `${h / 200}px`);          // Doom's 200 lines
    s.setProperty('--crt-dark', `rgba(0,0,0,${a})`);
    layer.classList.toggle('curve', settings.crtCurve !== 'off');
    layer.classList.toggle('strong', settings.crtCurve === 'strong');
  }

  listeners.add(() => crt.apply());
  new ResizeObserver(() => { if (layer.classList.contains('on')) place(); }).observe(host);
  return crt;
}

/** The Video screen's rows. */
export function crtItems(app) {
  const css = app.crt?.cssOnly();
  const presets = css ? CRT_PRESETS.filter(([id]) => id !== 'glow') : CRT_PRESETS;
  const items = [{ type: 'dropdown', label: 'CRT filter',
    options: settings.crtPreset === 'custom' ? [...presets, ['custom', 'Custom']] : presets,
    get: () => settings.crtPreset, set: (v) => update({ crtPreset: v, ...(CRT_PRESET_VALUES[v] || {}) }) }];
  if (settings.crtPreset === 'off') return items;
  // a changed detail: the preset it now matches, or Custom
  const detail = (label, options, key) => ({ type: 'choice', label, options, get: () => settings[key],
    set: (v) => {
      const next = { ...settings, [key]: v };
      const match = Object.entries(CRT_PRESET_VALUES).find(([, p]) => Object.entries(p).every(([k, x]) => next[k] === x));
      update({ [key]: v, crtPreset: match ? match[0] : 'custom' });
    } });
  items.push(detail('Scanlines', CRT_LEVELS, 'crtScan'), detail('Curvature', CRT_CURVES, 'crtCurve'));
  if (!css) items.push(detail('Mask', CRT_MASKS, 'crtMask'), detail('Glow', CRT_GLOWS, 'crtGlow'));
  return items;
}
