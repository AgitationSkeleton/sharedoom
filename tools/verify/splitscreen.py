"""Splitscreen test (headless; gamepads are faked inside the page by
fakepads.js, keys are simulated in the page, never on real hardware).

    "C:/Program Files/Python313/python.exe" tools/verify/splitscreen.py [--shots DIR]

2 players (keyboard + gamepad) and 4 players (keyboard + 3 gamepads) on Doom
Shareware E1M1, co-op: the game starts as a local netgame with every player
in it, every view is drawn (each half / quadrant lit) with its own camera,
each player moves and turns only from its own gamepad, player 1's keyboard
still works, a pad fires, the automap opens in one view only, a pad's Start
pauses (and time stops), then a 3-player deathmatch on FreeDM starts, every
layout's walls are as textured across x as the single view's (no smearing),
each pad's D-pad picks its own player's weapon pairs (a Nintendo pad among them), and a 2-player deathmatch with 2 bots (sd_rules.bots) fills slots 3-4 with
bots that move.
"""
import argparse, base64, functools, http.server, json, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

FAKEPADS = os.path.join(os.path.dirname(__file__), 'fakepads.js')

HELPERS = r"""
window.__t = {
  w: (ms) => new Promise(r => setTimeout(r, ms)),
  kd: (c) => window.dispatchEvent(new KeyboardEvent('keydown', { code: c, bubbles: true })),
  ku: (c) => window.dispatchEvent(new KeyboardEvent('keyup', { code: c, bubbles: true })),
  ps: (i) => Array.from(__shell.engine.playerStatus(i)),
  pos: (i) => { const s = __t.ps(i); return [s[4], s[5]]; },
  ang: (i) => __t.ps(i)[6],
  dist: (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]),
  async pad(i, state, ms) { __padSet(i, state); await __t.w(ms); __padSet(i, {}); await __t.w(150); },
  // the views: mean brightness, spread and a coarse picture per rectangle (fractions of the canvas)
  views(rects) {
    const src = __shell.engine.canvas;
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    const g = c.getContext('2d');
    g.drawImage(src, 0, 0);
    return rects.map(([x, y, w, h]) => {
      // the inner 70% of the view, clear of HUD numbers and dividers
      const X = Math.round((x + w * 0.15) * c.width), Y = Math.round((y + h * 0.15) * c.height);
      const W = Math.round(w * 0.7 * c.width), H = Math.round(h * 0.7 * c.height);
      const d = g.getImageData(X, Y, W, H).data;
      let sum = 0, sq = 0;
      const n = W * H, grid = new Array(64).fill(0), cnt = new Array(64).fill(0);
      for (let p = 0, k = 0; p < d.length; p += 4, k++) {
        const v = (d[p] + d[p + 1] + d[p + 2]) / 3;
        sum += v; sq += v * v;
        const gx = Math.min(7, Math.floor((k % W) * 8 / W)), gy = Math.min(7, Math.floor(Math.floor(k / W) * 8 / H));
        grid[gy * 8 + gx] += v; cnt[gy * 8 + gx]++;
      }
      const mean = sum / n;
      return { mean, std: Math.sqrt(Math.max(0, sq / n - mean * mean)), grid: grid.map((v, i) => v / cnt[i]) };
    });
  },
  differ: (a, b) => a.grid.reduce((s, v, i) => s + Math.abs(v - b.grid[i]), 0) / 64,
  // texture detail across x vs down y in the wall band of each view: the mean
  // brightness step between horizontal neighbours over the one between
  // vertical neighbours. Walls smeared along x (one texture column per wall)
  // have no steps across x, so the ratio falls far below a correct view's.
  detail(rects) {
    const src = __shell.engine.canvas;
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    const g = c.getContext('2d');
    g.drawImage(src, 0, 0);
    return rects.map(([x, y, w, h]) => {
      // left and right of the weapon, between the ceiling and the floor
      const Y = Math.round((y + h * 0.3) * c.height), H = Math.round(h * 0.3 * c.height);
      let sx = 0, sy = 0;
      for (const [fx, fw] of [[0.04, 0.3], [0.66, 0.3]]) {
        const X = Math.round((x + w * fx) * c.width), W = Math.round(w * fw * c.width);
        const d = g.getImageData(X, Y, W, H).data;
        const L = (i) => d[i] + d[i + 1] + d[i + 2];
        for (let r = 0; r < H - 1; r++) {
          for (let q = 0; q < W - 1; q++) {
            const i = (r * W + q) * 4;
            sx += Math.abs(L(i + 4) - L(i));
            sy += Math.abs(L(i + W * 4) - L(i));
          }
        }
      }
      return sx / Math.max(1, sy);
    });
  },
  async start(patch) {
    const L = await import('/src/shell/screens-local.js');
    const S = await import('/src/shell/settings.js');
    __shell.menu.reset(__shell.menu.stack[0]);
    await __shell.startLocal(L.localStart({ ...S.settings.local, ...patch }));
    await __t.w(2500);
  },
};
"""

TWO = r"""
async () => {
  const t = __t, r = {};
  __padConnect(0);
  await t.start({ players: 2, devices: ['kbd', 'pad0'], game: 'doom1:0', map: 1, mode: 'coop', skill: 2, monsters: true, side: false });
  const s0 = t.ps(0), s1 = t.ps(1);
  r.ingame = [s0[0], s1[0]];
  r.count = s0[9]; r.views = s0[10]; r.netgame = s0[11];
  // player 2's pad: forward
  let a = t.pos(0), b = t.pos(1);
  await t.pad(0, { axes: [0, -1, 0, 0] }, 500);
  r.p2move = t.dist(b, t.pos(1)); r.p1still = t.dist(a, t.pos(0));
  // player 1's keyboard: forward (once player 2 has stopped sliding)
  await t.w(2000);
  a = t.pos(0); b = t.pos(1);
  t.kd('KeyW'); await t.w(500); t.ku('KeyW'); await t.w(200);
  r.p1move = t.dist(a, t.pos(0)); r.p2still = t.dist(b, t.pos(1));
  // player 2 turns with the right stick
  let ang = t.ang(1), ang0 = t.ang(0);
  await t.pad(0, { axes: [0, 0, 1, 0] }, 500);
  r.p2turn = Math.min((t.ang(1) - ang) & 0xffff, (ang - t.ang(1)) & 0xffff);
  r.p1noturn = t.ang(0) === ang0;
  // player 2 fires with RT
  const ammo = t.ps(1)[14];
  await t.pad(0, { buttons: { 7: true } }, 400);
  await t.w(400);
  r.p2fired = ammo - t.ps(1)[14];
  await t.w(300);
  r.shot = __shell.engine.canvas.toDataURL('image/png');
  r.view = t.views([[0, 0, 1, 0.5], [0, 0.5, 1, 0.5]]);
  // Back opens player 2's automap only
  await t.pad(0, { buttons: { 8: true } }, 100);
  r.map = [t.ps(0)[8], t.ps(1)[8]];
  await t.w(300);
  r.mapShot = __shell.engine.canvas.toDataURL('image/png');
  await t.pad(0, { buttons: { 8: true } }, 100);
  r.mapClosed = t.ps(1)[8];
  // Start on the pad pauses; time stops
  __padSet(0, { buttons: { 9: true } }); await t.w(200);
  r.paused = __shell.state;
  const tic = t.ps(1);
  __padSet(0, {}); await t.w(150);
  __padSet(0, { axes: [0, -1, 0, 0] }); await t.w(400); __padSet(0, {});
  r.frozen = t.dist([tic[4], tic[5]], t.pos(1));
  __shell.resume(); await t.w(300);
  r.resumed = __shell.state;
  return r;
}
"""

FOUR = r"""
async () => {
  const t = __t, r = {};
  for (const i of [0, 1, 2]) __padConnect(i);
  await t.start({ players: 4, devices: ['kbd', 'pad0', 'pad1', 'pad2'], game: 'doom1:0', map: 1, mode: 'coop', skill: 2, monsters: true });
  r.ingame = [0, 1, 2, 3].map((i) => t.ps(i)[0]);
  r.views = t.ps(0)[10];
  // each pad turns its own player a different amount, then walks
  const before = [0, 1, 2, 3].map((i) => t.pos(i));
  const turns = [];
  for (const [pad, ms] of [[0, 250], [1, 500], [2, 750]]) {
    const ang = [0, 1, 2, 3].map((i) => t.ang(i));
    await t.pad(pad, { axes: [0, 0, -1, 0] }, ms);
    turns.push([0, 1, 2, 3].map((i) => t.ang(i) !== ang[i] ? 1 : 0));
  }
  r.turns = turns;
  const moves = [];
  for (const pad of [0, 1, 2]) {
    await t.w(2000);    // the last player stops sliding
    const p = [0, 1, 2, 3].map((i) => t.pos(i));
    await t.pad(pad, { axes: [0, -1, 0, 0] }, 400);
    moves.push([0, 1, 2, 3].map((i) => t.dist(p[i], t.pos(i)) > 8 ? 1 : 0));
  }
  r.moves = moves;
  const p = t.pos(0);
  t.kd('KeyW'); await t.w(400); t.ku('KeyW'); await t.w(200);
  r.kbd = t.dist(p, t.pos(0));
  await t.w(300);
  r.shot = __shell.engine.canvas.toDataURL('image/png');
  r.view = t.views([[0, 0, 0.5, 0.5], [0.5, 0, 0.5, 0.5], [0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]]);
  // Start on the third pad pauses
  __padSet(2, { buttons: { 9: true } }); await t.w(200); __padSet(2, {});
  r.paused = __shell.state;
  __shell.resume(); await t.w(200);
  return r;
}
"""

THREE_DM = r"""
async () => {
  const t = __t, r = {};
  await t.start({ players: 3, devices: ['pad0', 'pad1', 'pad2'], game: 'freedm:0', map: 1, mode: 'dm', skill: 2, monsters: false });
  const s = t.ps(0);
  r.ingame = [0, 1, 2].map((i) => t.ps(i)[0]);
  r.views = s[10]; r.dm = s[12];
  r.mouse = __shell.mouse;
  r.needLock = document.body.classList.contains('need-lock');
  const p = t.pos(2);
  await t.pad(2, { axes: [0, -1, 0, 0] }, 400);
  r.p3move = t.dist(p, t.pos(2));
  await t.w(300);
  r.shot = __shell.engine.canvas.toDataURL('image/png');
  r.view = t.views([[0, 0, 1, 0.5], [0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]]);
  return r;
}
"""

# Wall texture detail: every layout's views from the players' starts on E1M1
# (monsters off, nobody moves) against the single view from the same start.
WALLS = r"""
async () => {
  const t = __t, r = {};
  const base = { game: 'doom1:0', map: 1, mode: 'coop', skill: 2, monsters: false, bots: 0, side: false, devices: ['kbd', 'pad0', 'pad1', 'pad2'] };
  await t.start({ ...base, players: 1 });
  r.single = t.detail([[0, 0, 1, 0.84]])[0];     // above the status bar
  const H = [[0, 0, 1, 0.5], [0, 0.5, 1, 0.5]], V = [[0, 0, 0.5, 1], [0.5, 0, 0.5, 1]];
  const Q = [[0, 0, 0.5, 0.5], [0.5, 0, 0.5, 0.5], [0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]];
  for (const [name, patch, rects] of [['2P top/bottom', { players: 2, side: false }, H],
                                      ['2P side by side', { players: 2, side: true }, V],
                                      ['3P', { players: 3 }, [[0, 0, 1, 0.5], Q[2], Q[3]]],
                                      ['4P', { players: 4 }, Q]]) {
    await t.start({ ...base, ...patch });
    r[name] = t.detail(rects);
    if (name === '2P top/bottom') r.shot = __shell.engine.canvas.toDataURL('image/png');
  }
  return r;
}
"""

# Views against the single view from the same start (E1M1, monsters off,
# nobody moves), with the engine's record of what each view drew
# (sd_split.c sharedoom_view_geometry: rectangle, 3D height, status bar,
# centre, weapon box, framebuffer size, projection):
# - the weapon is the view's size (height over the view's height as in the
#   single view), its bottom at the bottom of the 3D part, centred as there;
# - at screen size 10 every view ends in a status bar that looks like the
#   single view's (sampled over the 320-unit bar, face left out);
# - floors and ceilings match the single view pixel for pixel wherever the
#   projection is the single view's (top/bottom, side by side, 3P top),
#   measured from the views' centres outside the weapons;
# - the - and + keys (screen size 11, then 10) keep all that: the compact
#   HUD at 11 with no bar, the bar back at 10, floors still matching.
HUD = r"""
async () => {
  const t = __t, r = {};
  const base = { game: 'doom1:0', map: 1, mode: 'coop', skill: 2, monsters: false, bots: 0, side: false, devices: ['kbd', 'pad0', 'pad1', 'pad2'] };
  const geo = (v) => { const p = __shell.engine.mod._sharedoom_view_geometry(v) >> 2; return Array.from(__shell.engine.mod.HEAP32.subarray(p, p + 16)); };
  const grab = () => {
    const src = __shell.engine.canvas, c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    const g = c.getContext('2d'); g.drawImage(src, 0, 0);
    return { w: c.width, h: c.height, d: g.getImageData(0, 0, c.width, c.height).data };
  };
  // a framebuffer pixel of a grabbed canvas (the canvas scales the framebuffer)
  const px = (img, G, fx, fy) => {
    const cx = Math.min(img.w - 1, Math.floor((fx + 0.5) * img.w / G[13])), cy = Math.min(img.h - 1, Math.floor((fy + 0.5) * img.h / G[14]));
    const i = (cy * img.w + cx) * 4;
    return [img.d[i], img.d[i + 1], img.d[i + 2]];
  };
  const diff = (a, b) => (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])) / 3;
  // floors (dy > 0) and ceilings (dy < 0) of view g against the single view,
  // pixel for pixel from the centres; outside both weapons and the HUD rows
  const planes = (img, g, simg, sg) => {
    if (g[15] !== sg[15]) return null;               // another projection
    let sum = 0, n = 0;
    const half = Math.min(g[4], sg[4]) / 2;
    for (const [lo, hi] of [[-0.95, -0.35], [0.35, 0.55]]) {
      for (let k = 0; k < 24; k++) {
        const dy = Math.round(half * (lo + (hi - lo) * k / 23));
        for (let dx = -g[7]; dx < g[2] - g[7]; dx += 3) {
          const vx = g[7] + dx, sx = sg[7] + dx;
          if (sx < 0 || sx >= sg[2]) continue;
          if (vx >= g[9] - 4 && vx <= g[10] + 4 && g[8] + dy >= g[11]) continue;
          if (sx >= sg[9] - 4 && sx <= sg[10] + 4 && sg[8] + dy >= sg[11]) continue;
          if (dy < 0 && g[8] + dy < 30 * g[14] / 400) continue;   // messages
          sum += diff(px(img, g, g[0] + vx, g[1] + g[8] + dy), px(simg, sg, sg[0] + sx, sg[1] + sg[8] + dy));
          n++;
        }
      }
    }
    return n ? sum / n : null;
  };
  // the 320-unit status bar of view g against the single view's, face left out
  const bar = (img, g, simg, sg) => {
    if (!g[5]) return 999;
    let sum = 0, n = 0;
    const sw = (sg[13] - sg[6]) / 2;                 // the single bar's left edge
    for (let j = 0; j < 8; j++) {
      for (let i = 0; i < 80; i++) {
        const u = (i + 0.5) / 80, v = (j + 0.5) / 8;
        if (u > 0.43 && u < 0.57) continue;
        const a = px(img, g, g[0] + (g[2] - g[6]) / 2 + u * g[6], g[1] + g[3] - g[5] + v * g[5]);
        const b = px(simg, sg, sw + u * sg[6], sg[14] - sg[5] + v * sg[5]);
        sum += diff(a, b); n++;
      }
    }
    return sum / n;
  };
  await t.start({ ...base, players: 1 });
  const sg = geo(0), simg = grab();
  r.single = sg;
  const views = (n) => [...Array(n).keys()].map((v) => geo(v));
  const measure = (n) => {
    const img = grab();
    return views(n).map((g) => ({ g, planes: planes(img, g, simg, sg), bar: bar(img, g, simg, sg) }));
  };
  for (const [name, patch, n] of [['2P top/bottom', { players: 2, side: false }, 2],
                                  ['2P side by side', { players: 2, side: true }, 2],
                                  ['3P', { players: 3 }, 3], ['4P', { players: 4 }, 4]]) {
    await t.start({ ...base, ...patch });
    r[name] = measure(n);
  }
  // the screen size keys in a 2P game: + (full screen, compact HUD), then -
  await t.start({ ...base, players: 2, side: false });
  const S = await import('/src/shell/settings.js');
  r.size0 = S.settings.screenSize;
  t.kd('Equal'); await t.w(60); t.ku('Equal'); await t.w(700);
  r.sizeUp = S.settings.screenSize;
  r.plus = measure(2);
  r.plusShot = __shell.engine.canvas.toDataURL('image/png');
  t.kd('Minus'); await t.w(60); t.ku('Minus'); await t.w(700);
  r.sizeDown = S.settings.screenSize;
  r.minus = measure(2);
  r.minusShot = __shell.engine.canvas.toDataURL('image/png');
  return r;
}
"""

# D-pad weapon pairs in a 4-player game (keyboard + 3 pads, the second a Nintendo pad), after
# sharedoom_test_weapons gives everyone every weapon (IDKFA is refused in netgames): each pad's
# D-pad changes only its own player's weapon, to the right one of the pair; the Nintendo pad's
# X (button 3) is next weapon for its player.
DPAD = r"""
async () => {
  const t = __t, r = {};
  for (const i of [0, 2]) __padConnect(i);
  __padConnect(1, 'Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)');
  await t.start({ players: 4, devices: ['kbd', 'pad0', 'pad1', 'pad2'], game: 'freedm:0', map: 1, mode: 'dm', skill: 2, monsters: false, bots: 0, fraglimit: 0, timelimit: 0 });
  const e = __shell.engine;
  r.given = [0, 1, 2, 3].map((i) => e.mod._sharedoom_test_weapons(i));
  await t.w(300);
  r.owned = [0, 1, 2, 3].map((i) => t.ps(i)[15]);
  const ready = () => [0, 1, 2, 3].map((i) => t.ps(i)[3]);
  r.start = ready();
  // pad k (player k + 1): [button, expected weapon of that player] in turn
  const plan = [[12, 8], [12, 2], [13, 4], [13, 7], [14, 6], [14, 5], [15, 3], [15, 1]];
  r.steps = [];
  for (const pad of [0, 1, 2]) {
    for (const [b, want] of plan) {
      const before = ready();
      await t.pad(pad, { buttons: { [b]: true } }, 100);
      await t.w(900);
      const now = ready();
      r.steps.push({ pad, b, want, got: now[pad + 1], others: now.filter((_, i) => i !== pad + 1).join() === before.filter((_, i) => i !== pad + 1).join() });
    }
  }
  // the Nintendo pad (player 3): X is next weapon
  const w0 = t.ps(2)[3];
  await t.pad(1, { buttons: { 3: true } }, 100);
  await t.w(900);
  r.nintendoX = [w0, t.ps(2)[3]];
  __padConnect(1);            // a standard pad again for the next game
  return r;
}
"""

BOTS = r"""
async () => {
  const t = __t, r = {};
  await t.start({ players: 2, devices: ['pad0', 'pad1'], game: 'freedm:0', map: 1, mode: 'dm', skill: 2,
                  monsters: false, bots: 2, botskill: 1, fraglimit: 0, timelimit: 0 });
  const slots = (g) => [0, 1, 2, 3].map((p) => g[16 + p * 8]);
  const at = (g) => [0, 1, 2, 3].map((p) => [g[16 + p * 8 + 4], g[16 + p * 8 + 5]]);
  const g = __shell.engine.gameStatus();
  r.bots = g[6]; r.slots = slots(g); r.views = t.ps(0)[10]; r.count = t.ps(0)[9];
  const a = at(g);
  await t.w(6000);
  const b = at(__shell.engine.gameStatus());
  r.moved = [2, 3].map((p) => t.dist(a[p], b[p]));
  return r;
}
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--shots')
    a = ap.parse_args()
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    fails = []

    def check(name, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''))
        if not ok:
            fails.append(name)

    def save(r, key, name):
        if a.shots and r.get(key):
            os.makedirs(a.shots, exist_ok=True)
            with open(os.path.join(a.shots, name), 'wb') as f:
                f.write(base64.b64decode(r[key].split(',', 1)[1]))

    def views_ok(label, vs):
        for i, v in enumerate(vs):
            check(f'{label}: view {i + 1} drawn', v['mean'] > 12 and v['std'] > 8, f"mean {v['mean']:.0f} std {v['std']:.0f}")

    def distinct(label, vs, js):
        for i in range(len(vs)):
            for k in range(i + 1, len(vs)):
                d = js(vs[i], vs[k])
                check(f'{label}: views {i + 1} and {k + 1} differ', d > 4, f'{d:.1f}')

    def differ(x, y):
        return sum(abs(p - q) for p, q in zip(x['grid'], y['grid'])) / 64

    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': 1200, 'height': 800})
        page.add_init_script(path=FAKEPADS)
        errors = []
        page.on('pageerror', lambda e: errors.append(e.stack or str(e)))
        page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
        page.wait_for_function('window.__shell !== undefined', timeout=30000)
        time.sleep(2)
        page.evaluate(HELPERS)

        r = page.evaluate(TWO)
        save(r, 'shot', 'split2.png')
        save(r, 'mapShot', 'split2-automap.png')
        check('2P: local netgame with 2 players', r['ingame'] == [1, 1] and r['count'] == 2 and r['netgame'] == 1, r['ingame'])
        check('2P: 2 views', r['views'] == 2, r['views'])
        views_ok('2P', r['view'])
        distinct('2P', r['view'], differ)
        check('2P: pad moves player 2', r['p2move'] > 40, r['p2move'])
        check('2P: ...and not player 1', r['p1still'] == 0, r['p1still'])
        check('2P: keyboard moves player 1', r['p1move'] > 40, r['p1move'])
        check('2P: ...and not player 2', r['p2still'] == 0, r['p2still'])
        check('2P: right stick turns player 2', r['p2turn'] > 1500, r['p2turn'])
        check('2P: ...and not player 1', r['p1noturn'])
        check('2P: RT fires', r['p2fired'] > 0, r['p2fired'])
        check('2P: Back opens player 2\'s automap only', r['map'] == [0, 1], r['map'])
        check('2P: D-pad up closes it', r['mapClosed'] == 0, r['mapClosed'])
        check('2P: pad Start pauses', r['paused'] == 'paused', r['paused'])
        check('2P: paused time stops', r['frozen'] == 0, r['frozen'])
        check('2P: resume', r['resumed'] == 'game', r['resumed'])

        r = page.evaluate(FOUR)
        save(r, 'shot', 'split4.png')
        check('4P: 4 players in game', r['ingame'] == [1, 1, 1, 1], r['ingame'])
        check('4P: 4 views', r['views'] == 4, r['views'])
        views_ok('4P', r['view'])
        distinct('4P', r['view'], differ)
        check('4P: each pad turns only its player', r['turns'] == [[0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], r['turns'])
        check('4P: each pad moves only its player', r['moves'] == [[0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], r['moves'])
        check('4P: keyboard moves player 1', r['kbd'] > 40, r['kbd'])
        check('4P: third pad Start pauses', r['paused'] == 'paused', r['paused'])

        r = page.evaluate(THREE_DM)
        save(r, 'shot', 'split3-dm.png')
        check('3P DM: 3 players, deathmatch', r['ingame'] == [1, 1, 1] and r['dm'] == 1, (r['ingame'], r['dm']))
        check('3P DM: 3 views', r['views'] == 3, r['views'])
        views_ok('3P DM', r['view'])
        check('3P DM: pads only, no mouse capture', r['mouse'] is False and not r['needLock'], r['mouse'])
        check('3P DM: pad 3 moves player 3', r['p3move'] > 40, r['p3move'])

        r = page.evaluate(WALLS)
        save(r, 'shot', 'split2-walls.png')
        check('walls: single view textured', r['single'] > 0.5, f"{r['single']:.2f}")
        for name in ('2P top/bottom', '2P side by side', '3P', '4P'):
            for i, d in enumerate(r[name]):
                check(f'walls: {name} view {i + 1} as detailed across x as the single view',
                      d > 0.6 * r['single'], f"{d:.2f} vs {r['single']:.2f}")

        r = page.evaluate(HUD)
        save(r, 'plusShot', 'split2-size11.png')
        save(r, 'minusShot', 'split2-size10.png')
        sg = r['single']
        s_scale = sg[6] / 320                       # single view: pixels per weapon unit
        s_wh = sg[12] - sg[11]                      # its weapon's height
        s_off = ((sg[9] + sg[10]) / 2 - sg[2] / 2) / s_scale

        def hud_checks(label, vs, size10):
            for i, m in enumerate(vs):
                g = m['g']
                scale = g[6] / 320
                # the single view's weapon at the view's size: the smaller of
                # its width and height against the screen's (not the
                # projection's scale, the full screen's in a top/bottom view)
                want = min(g[2] / sg[6], g[3] / sg[3])
                got = (g[12] - g[11]) / s_wh
                off = ((g[9] + g[10]) / 2 - g[2] / 2) / scale
                check(f'{label} view {i + 1}: weapon the view\'s size', abs(got / want - 1) < 0.1,
                      f"{got:.2f} of the single view's weapon, view scale {want:.2f}")
                check(f'{label} view {i + 1}: weapon bottom at the 3D part\'s bottom', abs(g[12] - g[4]) <= 4,
                      f'bottom {g[12]}, 3D height {g[4]}')
                check(f'{label} view {i + 1}: weapon centred', abs(off - s_off) <= 2, f'{off:.1f} vs {s_off:.1f} units')
                if size10:
                    check(f'{label} view {i + 1}: status bar', g[5] > 0 and g[4] == g[3] - g[5] and m['bar'] < 30,
                          f"bar {g[5]} rows, differs from the single bar by {m['bar']:.1f}")
                else:
                    check(f'{label} view {i + 1}: no status bar at size 11', g[5] == 0 and g[4] == g[3], f'bar {g[5]}')
                if i == 0 and m['planes'] is not None:    # player 1 stands where the single view did
                    check(f'{label} view {i + 1}: floors and ceilings match the single view', m['planes'] < 6,
                          f"mean difference {m['planes']:.1f}")

        for name in ('2P top/bottom', '2P side by side', '3P', '4P'):
            hud_checks(name, r[name], True)
        check('size keys: + then -', (r['size0'], r['sizeUp'], r['sizeDown']) == (10, 11, 10),
              (r['size0'], r['sizeUp'], r['sizeDown']))
        hud_checks('size 11 (+)', r['plus'], False)
        hud_checks('size 10 (-)', r['minus'], True)

        r = page.evaluate(DPAD)
        check('D-pad: every player given every weapon', r['given'] == [1, 1, 1, 1] and all(o == 511 for o in r['owned']), (r['given'], r['owned']))
        for pad in (0, 1, 2):
            steps = [s for s in r['steps'] if s['pad'] == pad]
            check(f'D-pad: player {pad + 2} picks each pair in turn', all(s['got'] == s['want'] for s in steps),
                  [(s['b'], s['want'], s['got']) for s in steps])
            check(f'D-pad: ...and nobody else\'s weapon changes', all(s['others'] for s in steps))
        check('D-pad: Nintendo pad X is next weapon', r['nintendoX'][1] not in (r['nintendoX'][0],), r['nintendoX'])

        r = page.evaluate(BOTS)
        check('2P + 2 bots: 2 bots in slots 3-4', r['bots'] == 2 and r['slots'] == [1, 1, 3, 3], (r['bots'], r['slots']))
        check('2P + 2 bots: 2 local players, 2 views', r['count'] == 2 and r['views'] == 2, (r['count'], r['views']))
        check('2P + 2 bots: the bots move', all(d > 100 for d in r['moved']), r['moved'])
        b.close()
    srv.shutdown()
    check('no page errors', not errors, errors[0][:300] if errors else '')
    print('splitscreen:', 'ALL PASS' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
