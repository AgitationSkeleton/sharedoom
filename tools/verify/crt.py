"""CRT filter test (headless; nothing touches the real mouse or keyboard).

    "C:/Program Files/Python313/python.exe" tools/verify/crt.py [--shots DIR] [--no-perf] [--gpu]

Checks, on Doom Shareware E1M1: every preset applies live (paused: the held
frame is drawn again; playing: at once): scanline rows darker than line
centres, dark curved corners, the mask's 3-pixel stripes, glow brightening;
Off adds no canvas and draws nothing; the menu stays crisp over the filtered
backdrop; the title demo, 4:3, splitscreen (2 players), the CSS fallback and a
phone viewport (touch layer still the whole view). Prints the filter's cost per
preset at 1080p and 1440p (draw timed between one-pixel reads), on SwiftShader and,
with --gpu, on the GPU, beside the second-canvas approach's cost.
"""
import argparse, base64, functools, http.server, io, json, os, sys, threading, time
from PIL import Image
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

FAKEPADS = os.path.join(os.path.dirname(__file__), 'fakepads.js')

HELPERS = r"""
window.__c = {
  w: (ms) => new Promise(r => setTimeout(r, ms)),
  S: null,
  async init() { this.S = await import('/src/shell/settings.js'); this.C = await import('/src/engine/crt.js'); },
  preset(id) { this.S.update({ crtPreset: id, ...(this.C.CRT_PRESET_VALUES[id] || {}) }); },
  set(p) { this.S.update(p); },
  mod: () => __shell.engine.mod,
  // the engine canvas' pixels
  grab() {
    const src = __shell.engine.canvas;
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(src, 0, 0);
    return { w: c.width, h: c.height, d: g.getImageData(0, 0, c.width, c.height).data };
  },
  lum(img, x0, y0, x1, y1) {
    let s = 0, n = 0;
    for (let y = Math.max(0, y0 | 0); y < Math.min(img.h, y1 | 0); y++)
      for (let x = Math.max(0, x0 | 0); x < Math.min(img.w, x1 | 0); x++) { const i = (y * img.w + x) * 4; s += img.d[i] + img.d[i + 1] + img.d[i + 2]; n++; }
    return n ? s / n / 3 : 0;
  },
  // scanline depth: the row brightness' modulation at the scanline frequency (about 0: none);
  // rows from the middle of the picture, searched +-15% around the period (curvature shrinks it)
  scan(img, r, lines) {
    const p = r.h / lines, R = [];
    const y0 = Math.round(r.y + r.h * 0.25), y1 = Math.round(r.y + r.h * 0.6);
    for (let y = y0; y < y1; y++) R.push(this.lum(img, r.x + r.w * 0.4, y, r.x + r.w * 0.6, y + 1));
    const m = R.reduce((a, b) => a + b, 0) / R.length;
    let best = 0;
    for (let k = 0; k <= 30; k++) {
      const f = (0.85 + 0.01 * k) / p;
      let re = 0, im = 0;
      R.forEach((v, i) => { re += (v - m) * Math.cos(2 * Math.PI * f * i); im += (v - m) * Math.sin(2 * Math.PI * f * i); });
      best = Math.max(best, 2 * Math.hypot(re, im) / R.length);
    }
    return best / Math.max(1, m);
  },
  // the bottom corners of the picture (Doom's status bar: lit without the filter)
  corners(img, r) {
    const s = Math.max(3, Math.round(r.h * 0.015));
    return Math.max(this.lum(img, r.x, r.y + r.h - s, r.x + s, r.y + r.h), this.lum(img, r.x + r.w - s, r.y + r.h - s, r.x + r.w, r.y + r.h));
  },
  // red over green+blue, per column phase mod 3 (the aperture grille: one phase much redder)
  mask(img, r) {
    const acc = [[0, 0], [0, 0], [0, 0]];
    for (let y = Math.round(r.y + r.h * 0.3); y < r.y + r.h * 0.6; y += 2)
      for (let x = Math.round(r.x + r.w * 0.2); x < r.x + r.w * 0.8; x++) {
        const i = (y * img.w + x) * 4, k = x % 3;
        acc[k][0] += img.d[i]; acc[k][1] += (img.d[i + 1] + img.d[i + 2]) / 2 + 1;
      }
    const q = acc.map(([a, b]) => a / b);
    return Math.max(...q) / Math.min(...q);
  },
  rect(img) {
    const i = __shell.engine.mod.sdCrtInfo;
    return i ? { x: i.x, y: i.y, w: i.w, h: i.h } : { x: 0, y: 0, w: img.w, h: img.h };
  },
  measure(lines) {
    const img = this.grab(), r = this.rect(img);
    lines = lines || __shell.engine.mod.sdCrtInfo?.lines || 200;
    return { scan: this.scan(img, r, lines), corners: this.corners(img, r), mask: this.mask(img, r),
             mean: this.lum(img, r.x, r.y, r.x + r.w, r.y + r.h), rect: r, lines, canvas: [img.w, img.h] };
  },
  frames: () => __shell.engine.mod.sdCrtBench?.frames || 0,
};
"""

GAME = r"""
async () => {
  const c = __c, r = {};
  await c.init();
  // the title demo with the filter, behind the menu
  c.preset('crt'); await c.w(800);
  r.title = { state: __shell.state, ...c.measure() };
  c.preset('off'); await c.w(300);
  r.titleDrawHook = !!__shell.engine.mod.sdCrtDraw;   // (installed now: it was used)
  // a game, Off: nothing installed in this engine
  __shell.menu.reset(__shell.menu.stack[0]);
  const cat = await import('/src/shell/catalog.js');
  await __shell.startGame(cat.IWADS[0], cat.IWADS[0].episodes[0], 2);
  await c.w(2500);
  r.offHook = !!__shell.engine.mod.sdCrtDraw;
  r.canvasesOff = document.querySelectorAll('#game canvas').length;
  r.layersOff = document.querySelectorAll('#game > *').length;
  // pause: the held frame; every change below must still show
  __shell.pause(); await c.w(600);
  r.paused = __shell.state;
  const lines = 200;
  r.off = c.measure(lines);
  r.offShot = __shell.engine.canvas.toDataURL('image/png');
  for (const id of ['scan', 'crt', 'glow']) {
    c.preset(id); await c.w(500);
    r[id] = c.measure();
    r[id + 'Shot'] = __shell.engine.canvas.toDataURL('image/png');
  }
  // details
  // a detail changed from the menu row: the preset becomes Custom
  const items = (await import('/src/shell/crt.js')).crtItems(__shell);
  items.find((i) => i.label === 'Mask').set('slot'); await c.w(400);
  r.slot = c.measure(); r.slotPreset = c.S.settings.crtPreset;
  r.slotShot = __shell.engine.canvas.toDataURL('image/png');
  c.set({ crtCurve: 'strong', crtScan: 'high', crtGlow: 'high' }); await c.w(400);
  r.strong = c.measure();
  r.strongShot = __shell.engine.canvas.toDataURL('image/png');
  // the Video screen over the filtered backdrop (shot from Python)
  c.preset('crt'); await c.w(400);
  const sc = await import('/src/shell/screens.js');
  __shell.menu.push(sc.screens(__shell).video()); await c.w(300);
  r.items = c.itemLabels();
  return r;
}
"""

# the same menu, the engine's filter switched off underneath (the rows stay the same)
MENU_RAW = r"""
async () => { __shell.engine.setCrt(null); await __c.w(500); }
"""

GAME2 = r"""
async () => {
  const c = __c, r = {};
  const lines = 200;
  c.preset('off'); await c.w(400);
  r.offAgain = c.measure(lines);
  // Off: no new canvas or layer, and the filter draws no more frames
  __shell.engine.mod.sdCrtBench = {};
  await c.w(300);
  r.offFrames = c.frames();
  r.canvasesOff2 = document.querySelectorAll('#game canvas').length;
  r.layersOff2 = document.querySelectorAll('#game > *').length;
  delete __shell.engine.mod.sdCrtBench;
  // playing: the filter turns on at once
  __shell.resume(); await c.w(300);
  c.preset('scan'); await c.w(250);
  r.live = c.measure();
  // 4:3: the picture letterboxed, its corners curved
  c.set({ aspect: '4:3' }); c.preset('crt'); await c.w(1500);
  r.aspect = c.measure();
  { const img = c.grab(); r.aspectBar = c.lum(img, 0, img.h * 0.3, Math.max(1, r.aspect.rect.x - 2), img.h * 0.7); }
  r.aspectShot = __shell.engine.canvas.toDataURL('image/png');
  c.set({ aspect: 'fill' }); await c.w(1200);
  // the CSS layer (no WebGL): engine filter off, the layer on over the picture
  __shell.crt.forceCss = true; __shell.crt.apply(); await c.w(300);
  const layer = document.querySelector('#game .crt-css');
  r.css = { on: layer.classList.contains('on'), engineCfg: __shell.engine.mod.sdCrtCfg, curve: layer.classList.contains('curve'),
            line: layer.style.getPropertyValue('--crt-line'), items: c.itemLabels() };
  __shell.crt.forceCss = false; __shell.crt.apply(); await c.w(300);
  r.cssOff = !layer.classList.contains('on');
  c.preset('off'); await c.w(300);
  r.itemsOff = c.itemLabels();
  return r;
}
"""

SPLIT = r"""
async () => {
  const c = __c, r = {};
  await c.init();
  __padConnect(0);
  c.preset('crt');
  const L = await import('/src/shell/screens-local.js');
  __shell.menu.reset(__shell.menu.stack[0]);
  await __shell.startLocal(L.localStart({ ...c.S.settings.local, players: 2, devices: ['kbd', 'pad0'], game: 'doom1:0', map: 1, mode: 'coop', side: false }));
  await c.w(3000);
  const img = c.grab(), R = c.rect(img), lines = __shell.engine.mod.sdCrtInfo.lines;
  const top = { x: R.x, y: R.y, w: R.w, h: R.h / 2 }, bot = { x: R.x, y: R.y + R.h / 2, w: R.w, h: R.h / 2 };
  r.views = __shell.engine.playerStatus(0)[10];
  r.top = c.scan(img, top, lines / 2); r.bottom = c.scan(img, bot, lines / 2);
  r.topLum = c.lum(img, R.x, R.y + R.h * 0.1, R.x + R.w, R.y + R.h * 0.4);
  r.botLum = c.lum(img, R.x, R.y + R.h * 0.6, R.x + R.w, R.y + R.h * 0.9);
  r.corners = c.corners(img, R);
  r.shot = __shell.engine.canvas.toDataURL('image/png');
  c.preset('off');
  return r;
}
"""

PHONE = r"""
async () => {
  const c = __c, r = {};
  await c.init();
  c.preset('crt');
  __shell.menu.reset(__shell.menu.stack[0]);
  const cat = await import('/src/shell/catalog.js');
  await __shell.startGame(cat.IWADS[0], cat.IWADS[0].episodes[0], 2);
  await c.w(3000);
  r.m = c.measure();
  r.touch = __shell.touch.active;
  const host = document.getElementById('game').getBoundingClientRect();
  const tl = document.querySelector('#game .touch-layer').getBoundingClientRect();
  r.touchRect = [tl.x - host.x, tl.y - host.y, tl.width - host.width, tl.height - host.height];
  r.dpr = devicePixelRatio;
  r.shot = __shell.engine.canvas.toDataURL('image/png');
  c.preset('off');
  return r;
}
"""

# the filter's cost: draw timed between one-pixel reads, per preset (and the plain copy SDL does anyway);
# then the second-canvas approach (texImage2D from the engine canvas into a WebGL2 canvas + a pass)
PERF = r"""
async () => {
  const c = __c, out = {};
  await c.init();
  __shell.menu.reset(__shell.menu.stack[0]);
  const cat = await import('/src/shell/catalog.js');
  c.preset('off');
  await __shell.startGame(cat.IWADS[0], cat.IWADS[0].episodes[0], 2);
  await c.w(2500);
  const mod = __shell.engine.mod;
  const raf = async (ms) => {
    const t = []; let last = performance.now();
    await new Promise((res) => { const end = last + ms; const f = (now) => { t.push(now - last); last = now; if (now < end) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
    t.sort((a, b) => a - b);
    return { mean: t.reduce((a, b) => a + b, 0) / t.length, p95: t[Math.floor(t.length * 0.95)] };
  };
  out.offRaf = await raf(1500);
  const run = async (id, copy) => {
    c.preset(id); await c.w(300);
    mod.sdCrtBench = { copy }; await c.w(1500);
    const b = mod.sdCrtBench; delete mod.sdCrtBench;
    const fr = await raf(1500);
    return { ms: b.ms / Math.max(1, b.frames), frames: b.frames, raf: fr };
  };
  out.copy = await run('scan', true);
  for (const id of ['scan', 'crt', 'glow']) out[id] = await run(id, false);
  c.preset('glow'); c.set({ crtScan: 'high', crtCurve: 'strong', crtMask: 'slot', crtGlow: 'high' }); await c.w(300);
  mod.sdCrtBench = {}; await c.w(1500);
  out.max = { ms: mod.sdCrtBench.ms / Math.max(1, mod.sdCrtBench.frames) }; delete mod.sdCrtBench;
  c.preset('off'); await c.w(300);
  // CSS layer: compositing only (rAF intervals)
  __shell.crt.forceCss = true; c.preset('crt'); await c.w(300);
  out.cssRaf = await raf(1500);
  __shell.crt.forceCss = false; c.preset('off'); await c.w(300);
  // the second canvas: copy the engine canvas into a WebGL2 texture each frame, one pass
  const src = __shell.engine.canvas;
  const cv = document.createElement('canvas'); cv.width = src.width; cv.height = src.height;
  cv.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:1';
  document.getElementById('game').append(cv);
  const gl = cv.getContext('webgl2');
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); return o; };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, '#version 300 es\nout vec2 uv; void main(){ vec2 v = vec2((gl_VertexID<<1)&2, gl_VertexID&2); uv = v; gl_Position = vec4(v*2.0-1.0,0,1);}'));
  gl.attachShader(p, sh(gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float; in vec2 uv; uniform sampler2D t; out vec4 o; void main(){ vec3 c = texture(t, vec2(uv.x, 1.0-uv.y)).rgb; float f = fract(uv.y*200.0)-0.5; o = vec4(c*mix(1.0, exp(-8.0*f*f)*1.4, 0.6), 1.0);}'));
  gl.linkProgram(p); gl.useProgram(p);
  const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  let ms = 0, n = 0, ups = 0; const px = new Uint8Array(4);
  await new Promise((res) => {
    const end = performance.now() + 1500;
    const f = () => {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t0 = performance.now();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      const t1 = performance.now();
      gl.drawArrays(gl.TRIANGLES, 0, 3); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      ms += performance.now() - t0; ups += t1 - t0; n++;
      if (performance.now() < end) requestAnimationFrame(f); else res();
    };
    requestAnimationFrame(f);
  });
  out.second = { ms: ms / n, upload: ups / n, raf: await raf(1500) };
  cv.remove();
  out.size = [src.width, src.height];
  return out;
}
"""


def menu_compare(crt_png, raw_png):
    """The menu's text pixels (bright in the unfiltered shot): the share that changed with
    the filter underneath; and each shot's edge sharpness (mean step between neighbours)."""
    a = Image.open(io.BytesIO(crt_png)).convert('L')
    b = Image.open(io.BytesIO(raw_png)).convert('L')
    pa, pb, w = a.tobytes(), b.tobytes(), a.width
    text = [i for i, v in enumerate(pb) if v > 120]
    changed = sum(1 for i in text if abs(pa[i] - pb[i]) > 40) / max(1, len(text))
    crisp = lambda p: sum(abs(p[i + 1] - p[i]) for i in text if i + 1 < len(p)) / max(1, len(text))
    return {'diff': changed, 'crisp': crisp(pa)}, {'diff': 0.0, 'crisp': crisp(pb)}


def save(shots, name, data_url):
    if shots and data_url:
        os.makedirs(shots, exist_ok=True)
        open(os.path.join(shots, name + '.png'), 'wb').write(base64.b64decode(data_url.split(',', 1)[1]))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--shots')
    ap.add_argument('--no-perf', action='store_true')
    ap.add_argument('--gpu', action='store_true', help='also measure on the real GPU')
    ap.add_argument('--perf-only', action='store_true')
    a = ap.parse_args()
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    fails = []
    f = lambda v: round(v, 3)

    def check(name, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
        if not ok:
            fails.append(name)

    def open_page(b, **kw):
        page = new_page(b, **kw)
        errors = []
        page.on('pageerror', lambda e: errors.append(e.stack or str(e)))
        page.add_init_script(path=FAKEPADS)
        page.add_init_script(HELPERS + MENU_SHOT)
        page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
        page.wait_for_function('window.__shell !== undefined && window.__shell.engine?.running', timeout=30000)
        time.sleep(1.5)
        return page, errors

    with sync_playwright() as p:
        if not a.perf_only:
            b = launch(p)
            page, errors = open_page(b, viewport={'width': 1280, 'height': 800})
            r = page.evaluate(GAME)
            box = page.locator('#menu .dbox').first.bounding_box()
            clip = {'x': box['x'], 'y': box['y'], 'width': box['width'], 'height': min(box['height'], 260)}
            shot_crt = page.screenshot(clip=clip)
            page.evaluate(MENU_RAW)
            shot_raw = page.screenshot(clip=clip)
            r['pageCrt'], r['pageOff'] = menu_compare(shot_crt, shot_raw)
            r.update(page.evaluate(GAME2))
            page.close()
            print('   off', {k: (f(v) if isinstance(v, float) else v) for k, v in r['off'].items()})
            for k in ('title', 'scan', 'crt', 'glow', 'slot', 'strong', 'live', 'aspect'):
                m = r[k]
                print(f"   {k:7} scan={f(m['scan'])} corners={f(m['corners'])} mask={f(m['mask'])} mean={f(m['mean'])} lines={m['lines']} rect={m['rect']}")
            for k in ('off', 'scan', 'crt', 'glow', 'slot', 'strong', 'aspect'):
                save(a.shots, 'game-' + k, r.get(k + 'Shot'))
            if a.shots:
                open(os.path.join(a.shots, 'menu-crt.png'), 'wb').write(shot_crt)
                open(os.path.join(a.shots, 'menu-raw.png'), 'wb').write(shot_raw)
            check('title demo filtered behind the menu', r['title']['state'] == 'title' and r['title']['scan'] > 0.15, f(r['title']['scan']))
            check('Off: no filter code in a fresh engine', not r['offHook'])
            check('paused (held frame)', r['paused'] == 'paused')
            check('Off: no scanlines', r['off']['scan'] < 0.06, f(r['off']['scan']))
            check('Scanlines: rows darker between lines (held frame redrawn)', r['scan']['scan'] > 0.15, f(r['scan']['scan']))
            check('Scanlines: no curve', r['scan']['corners'] > 10, f(r['scan']['corners']))
            check('CRT: scanlines', r['crt']['scan'] > 0.15, f(r['crt']['scan']))
            check('CRT: dark corners', r['crt']['corners'] < 6 and r['off']['corners'] > 20, f"{f(r['crt']['corners'])} vs off {f(r['off']['corners'])}")
            check('CRT: aperture mask stripes', r['crt']['mask'] > 1.15 and r['scan']['mask'] < 1.08, f"{f(r['crt']['mask'])} vs {f(r['scan']['mask'])}")
            check('CRT + glow: brighter than CRT', r['glow']['mean'] > r['crt']['mean'] * 1.08, f"{f(r['glow']['mean'])} vs {f(r['crt']['mean'])}")
            check('Mask: slot -> Custom preset', r['slotPreset'] == 'custom' and r['slot']['mask'] > 1.1, r['slotPreset'])
            check('Strong curve: darker corners region', r['strong']['corners'] < 6, f(r['strong']['corners']))
            check('Off again: picture restored', r['offAgain']['scan'] < 0.06 and abs(r['offAgain']['mean'] - r['off']['mean']) < 3,
                  f"{f(r['offAgain']['scan'])} mean {f(r['offAgain']['mean'])} vs {f(r['off']['mean'])}")
            check('Off: no extra canvas or layer', r['canvasesOff'] == r['canvasesOff2'] and r['layersOff'] == r['layersOff2'],
                  f"{r['canvasesOff']}->{r['canvasesOff2']} canvases")
            check('Off: the filter draws nothing', r['offFrames'] == 0, r['offFrames'])
            mc, mo = r['pageCrt'], r['pageOff']
            check('menu crisp over the filtered backdrop', mc['diff'] < 0.02 and mc['crisp'] > 0.9 * mo['crisp'],
                  f"text pixels changed {f(mc['diff'])}, edge {f(mc['crisp'])} vs {f(mo['crisp'])}")
            check('live while playing', r['live']['scan'] > 0.15, f(r['live']['scan']))
            check('4:3: letterboxed, corners dark', r['aspect']['rect']['x'] > 50 and r['aspect']['corners'] < 6 and r['aspectBar'] < 2,
                  f"x={r['aspect']['rect']['x']} corners={f(r['aspect']['corners'])}")
            cs = r['css']
            check('CSS fallback: layer on, engine filter off', cs['on'] and cs['engineCfg'] is None and cs['curve'] and cs['line'], cs['line'])
            check('CSS fallback: no Mask or Glow rows', 'Mask' not in cs['items'] and 'Glow' not in cs['items'] and 'Scanlines' in cs['items'], cs['items'])
            check('CSS fallback off again', r['cssOff'])
            check('Video rows', all(x in r['items'] for x in ('CRT filter', 'Scanlines', 'Curvature', 'Mask', 'Glow')), r['items'])
            check('Video rows when Off', 'CRT filter' in r['itemsOff'] and 'Scanlines' not in r['itemsOff'], r['itemsOff'])
            check('no page errors (game)', not errors, errors[0][:300] if errors else '')

            page, errors = open_page(b, viewport={'width': 1280, 'height': 800})
            s = page.evaluate(SPLIT)
            page.close()
            save(a.shots, 'split', s['shot'])
            check('splitscreen: 2 views', s['views'] == 2, s['views'])
            check('splitscreen: both views filtered and lit', s['top'] > 0.15 and s['bottom'] > 0.15 and s['topLum'] > 5 and s['botLum'] > 5,
                  f"{f(s['top'])} {f(s['bottom'])} lum {f(s['topLum'])} {f(s['botLum'])}")
            check('splitscreen: corners dark', s['corners'] < 6, f(s['corners']))
            check('no page errors (split)', not errors, errors[0][:300] if errors else '')

            ctx = b.new_context(viewport={'width': 915, 'height': 412}, device_scale_factor=2.625, is_mobile=True, has_touch=True)
            ctx.add_init_script(path=os.path.join(os.path.dirname(__file__), 'nolock.js'))
            page = ctx.new_page()
            perr = []
            page.on('pageerror', lambda e: perr.append(e.stack or str(e)))
            page.add_init_script(HELPERS + MENU_SHOT)
            page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
            page.wait_for_function('window.__shell !== undefined && window.__shell.engine?.running', timeout=30000)
            time.sleep(1.5)
            ph = page.evaluate(PHONE)
            ctx.close()
            save(a.shots, 'phone', ph['shot'])
            m = ph['m']
            print(f"   phone   scan={f(m['scan'])} corners={f(m['corners'])} lines={m['lines']} canvas={m['canvas']} dpr={ph['dpr']}")
            check('phone: filtered, corners dark', m['scan'] > 0.15 and m['corners'] < 6, f"{f(m['scan'])} {f(m['corners'])}")
            check('phone: scanlines on Doom rows', m['lines'] in (200, 400), m['lines'])
            check('phone: touch layer still the whole view', ph['touch'] and all(abs(v) < 1 for v in ph['touchRect']), ph['touchRect'])
            check('no page errors (phone)', not perr, perr[0][:300] if perr else '')
            b.close()

        if not a.no_perf:
            for gpu in ([False, True] if a.gpu else [False]):
                b = launch(p, gpu=gpu)
                for W, H in ((1920, 1080), (2560, 1440)):
                    page, errors = open_page(b, viewport={'width': W, 'height': H})
                    o = page.evaluate(PERF)
                    page.close()
                    g = 'GPU' if gpu else 'SwiftShader'
                    print(f"PERF {g} {o['size'][0]}x{o['size'][1]}: rAF off {f(o['offRaf']['mean'])} ms (p95 {f(o['offRaf']['p95'])})")
                    print(f"PERF   plain copy (= SDL's own draw) {f(o['copy']['ms'])} ms/frame")
                    for k, label in (('scan', 'Scanlines'), ('crt', 'CRT'), ('glow', 'CRT + glow')):
                        print(f"PERF   {label:11} {f(o[k]['ms'])} ms/frame (+{f(o[k]['ms'] - o['copy']['ms'])}), rAF {f(o[k]['raf']['mean'])} ms (p95 {f(o[k]['raf']['p95'])})")
                    print(f"PERF   everything high {f(o['max']['ms'])} ms/frame")
                    print(f"PERF   CSS layer: rAF {f(o['cssRaf']['mean'])} ms (p95 {f(o['cssRaf']['p95'])})")
                    print(f"PERF   second canvas (copy + pass) {f(o['second']['ms'])} ms/frame (texImage2D {f(o['second']['upload'])}), rAF {f(o['second']['raf']['mean'])} ms")
                    if errors:
                        check(f'no page errors (perf {g} {W}x{H})', False, errors[0][:300])
                b.close()
    srv.shutdown()
    print('crt:', 'ALL PASS' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)


# The menu as the player sees it (a page screenshot of the Video screen over the backdrop):
# how many of its text pixels change with the filter, and how sharp its edges are.
MENU_SHOT = r"""
__c.itemLabels = () => {
  const scr = __shell.menu.stack[__shell.menu.stack.length - 1];
  const items = typeof scr.items === 'function' ? scr.items() : scr.items;
  return items.map((i) => i.label).filter(Boolean);
};
"""

if __name__ == '__main__':
    main()
