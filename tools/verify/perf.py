"""Performance on slower machines, measured (headless): frames the engine draws per second while a
game runs, at several CPU speeds (Chromium's own CPU throttling, through CDP) and settings.

    "C:/Program Files/Python313/python.exe" tools/verify/perf.py [--rates 1,4,8] [--secs 6]
        [--configs default,nocrt,crt,lores,capped,lowest] [--gpu]

For each CPU rate (1 = this machine, 4 = four times slower...) and each config, a single-player game
of Freedoom: Phase 2 MAP01 runs with the player turning (so every frame redraws), and the page
records, over --secs: the engine's frames drawn per second (sharedoom_view()[4]), the page's
animation frames per second, and the 95th percentile of the time between animation frames.
Without --gpu, WebGL runs on SwiftShader (software): a weak GPU, as old machines have.

The main number is CPU time: milliseconds of CPU the browser's processes (page, GPU with
SwiftShader, the rest) spend per frame the engine draws, read from Windows for this script's own
process tree. Unlike frames per second it does not depend on how busy the machine is (the tests run
at low priority beside other programs). CPU throttling (--rates) only slows the page's thread
by sleeping, so it leaves CPU time alone; use rate 1 for CPU time.

A measuring tool, not a pass/fail test: it prints a table to compare before and after a change.
"""
import argparse, json, os, subprocess, sys, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from online import serve, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

RIGHT = 0xae
CONFIGS = {
    'default': {},
    'full': {'videoQuality': 'high'},
    'light': {'videoQuality': 'low'},
    'full+crt': {'videoQuality': 'high', 'crtPreset': 'crt'},
    'nocrt': {'crtPreset': 'off'},
    'crt': {'crtPreset': 'crt'},
    'lores': {'hires': False},
    'capped': {'uncapped': False},
    'lowest': {'hires': False, 'uncapped': False, 'crtPreset': 'off'},
    'lores+uncapped': {'hires': False},
}

def tree_cpu_ms():
    """CPU time (user + kernel, ms) of every process descended from this one (Windows CIM)."""
    ps = ("Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,UserModeTime,KernelModeTime"
          " | ConvertTo-Json -Compress")
    out = subprocess.run(['powershell', '-NoProfile', '-Command', ps], capture_output=True, text=True).stdout
    rows = json.loads(out)
    kids = {}
    for r in rows:
        kids.setdefault(r['ParentProcessId'], []).append(r)
    total, stack = 0, [os.getpid()]
    while stack:
        for r in kids.get(stack.pop(), []):
            total += (r['UserModeTime'] or 0) + (r['KernelModeTime'] or 0)
            stack.append(r['ProcessId'])
    return total / 10000.0          # (100 ns units)


FRAMES = "(() => { const m = __shell.engine.mod; return m.HEAP32[(m._sharedoom_view() >> 2) + 4]; })()"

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
    ap.add_argument('--rates', default='1')
    ap.add_argument('--configs', default='default,crt,lores,capped,lowest')
    ap.add_argument('--secs', type=float, default=4)
    ap.add_argument('--runs', type=int, default=3)
    ap.add_argument('--gpu', action='store_true')
    a = ap.parse_args()
    srv = serve()
    try:
        with sync_playwright() as p:
            b = launch(p, gpu=a.gpu)
            print(f'{"rate":>4} {"config":15} {"cpu ms/frame":>12} {"engine fps":>10} {"p95 ms":>7}  (median of {a.runs})', flush=True)
            # one page for everything (no page loads between runs); each config starts a new game
            # with its settings, plays 3 s to settle, then is measured a.runs times
            page = new_page(b, viewport={'width': 1280, 'height': 720})
            page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
            page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=120000)
            cdp = page.context.new_cdp_session(page)
            for rate in [float(x) for x in a.rates.split(',')]:
                for name in a.configs.split(','):
                    page.evaluate("(s) => import('/src/shell/settings.js').then((m) => m.update(s))", {**CONFIGS['lowest'], **{'hires': True, 'uncapped': True, 'videoQuality': 'auto'}, **CONFIGS[name]})
                    page.evaluate("""(async () => { const c = await import('/src/shell/catalog.js');
                        const w = c.IWADS.find(x => x.id === 'freedoom2'); __shell.menu.reset(__shell.menu.stack[0]);
                        await __shell.startGame(w, w.episodes[0], 2); })()""")
                    page.wait_for_function('__shell.engine && __shell.engine.running && __shell.engine.gameStatus()[0] === 0 && __shell.engine.gameStatus()[5] > 35', timeout=120000)
                    cdp.send('Emulation.setCPUThrottlingRate', {'rate': rate})
                    time.sleep(3)
                    rs = []
                    for _ in range(a.runs):
                        c0, f0 = tree_cpu_ms(), page.evaluate(FRAMES)
                        r = page.evaluate(MEASURE, [a.secs])
                        c1, f1 = tree_cpu_ms(), page.evaluate(FRAMES)
                        r['cpu'] = (c1 - c0) / max(1, f1 - f0)
                        rs.append(r)
                    cdp.send('Emulation.setCPUThrottlingRate', {'rate': 1})
                    med = lambda k: sorted(x[k] for x in rs)[len(rs) // 2]
                    print(f'{rate:>4g} {name:15} {med("cpu"):>12.2f} {med("fps"):>10.1f} {med("p95"):>7.1f}   cpu runs {[round(x["cpu"], 2) for x in rs]}', flush=True)
            page.close()
            b.close()
    finally:
        srv.shutdown()


if __name__ == '__main__':
    main()
