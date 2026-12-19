"""Performance on slower machines, measured (headless): frames the engine draws per second while a
game runs, at several CPU speeds (Chromium's own CPU throttling, through CDP) and settings.

    "C:/Program Files/Python313/python.exe" tools/verify/perf.py [--rates 1,4,8] [--secs 6]
        [--configs default,nocrt,crt,lores,capped,lowest] [--gpu]

For each CPU rate (1 = this machine, 4 = four times slower...) and each config, a single-player game
of Freedoom: Phase 2 MAP01 runs with the player turning (so every frame redraws), and the page
records, over --secs: the engine's frames drawn per second (sharedoom_view()[4]), the page's
animation frames per second, and the 95th percentile of the time between animation frames.
Without --gpu, WebGL runs on SwiftShader (software): a weak GPU, as old machines have.

A measuring tool, not a pass/fail test: it prints a table to compare before and after a change.
"""
import argparse, os, sys, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from online import serve, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

RIGHT = 0xae
CONFIGS = {
    'default': {},
    'nocrt': {'crtPreset': 'off'},
    'crt': {'crtPreset': 'crt'},
    'lores': {'hires': False},
    'capped': {'uncapped': False},
    'lowest': {'hires': False, 'uncapped': False, 'crtPreset': 'off'},
}

MEASURE = """(async ([secs]) => {
  const e = __shell.engine, m = e.mod;
  const drawn = () => m.HEAP32[(m._sharedoom_view() >> 2) + 4];
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  e.key(true, %d);
  await new Promise((r) => setTimeout(r, 500));
  const d0 = drawn(), t0 = performance.now();
  const gaps = [];
  let last = t0;
  while (performance.now() - t0 < secs * 1000) {
    await frame();
    const now = performance.now();
    gaps.push(now - last);
    last = now;
  }
  const t = (performance.now() - t0) / 1000;
  e.key(false, %d);
  gaps.sort((a, b) => a - b);
  return { fps: (drawn() - d0) / t, raf: gaps.length / t, p95: gaps[Math.floor(gaps.length * 0.95)] || 0 };
})""" % (RIGHT, RIGHT)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--rates', default='1,4,8')
    ap.add_argument('--configs', default='default,crt,lores,capped,lowest')
    ap.add_argument('--secs', type=float, default=6)
    ap.add_argument('--gpu', action='store_true')
    a = ap.parse_args()
    srv = serve()
    try:
        with sync_playwright() as p:
            b = launch(p, gpu=a.gpu)
            print(f'{"cpu":>4} {"config":10} {"engine fps":>10} {"page fps":>9} {"p95 ms":>7}', flush=True)
            for rate in [float(x) for x in a.rates.split(',')]:
                for name in a.configs.split(','):
                    page = new_page(b, viewport={'width': 1280, 'height': 720})
                    page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
                    page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=120000)
                    page.evaluate("(s) => import('/src/shell/settings.js').then((m) => m.update(s))", CONFIGS[name])
                    page.evaluate("""(async () => { const c = await import('/src/shell/catalog.js');
                        const w = c.IWADS.find(x => x.id === 'freedoom2'); __shell.menu.reset(__shell.menu.stack[0]);
                        await __shell.startGame(w, w.episodes[0], 2); })()""")
                    page.wait_for_function('__shell.engine && __shell.engine.running && __shell.engine.gameStatus()[0] === 0 && __shell.engine.gameStatus()[5] > 35', timeout=120000)
                    cdp = page.context.new_cdp_session(page)
                    cdp.send('Emulation.setCPUThrottlingRate', {'rate': rate})
                    time.sleep(1)
                    r = page.evaluate(MEASURE, [a.secs])
                    cdp.send('Emulation.setCPUThrottlingRate', {'rate': 1})
                    print(f'{rate:>4g} {name:10} {r["fps"]:>10.1f} {r["raf"]:>9.1f} {r["p95"]:>7.1f}', flush=True)
                    page.close()
            b.close()
    finally:
        srv.shutdown()


if __name__ == '__main__':
    main()
