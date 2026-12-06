"""Green (GBA) blood: blood drops draw green with crispy_coloredblood 3 and red
with 0, on Doom and Freedoom; the title demo plays the same with it on or off.

    "C:/Program Files/Python313/python.exe" tools/verify/blood.py [--shots DIR]

Headless only (browser.py). Uses SHAREDOOM_TEST_PORT like the other tools.
"""
import argparse, io, os, sys, time
from PIL import Image, ImageChops
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import launch, new_page  # noqa: E402
from smoke import serve, PORT  # noqa: E402

CASES = [('doom1', 'iwad=doom1.wad&args=-warp,1,1,-nomonsters'),
         ('freedoom2', 'iwad=freedoom2.wad&args=-warp,1,-nomonsters')]

STATUS = '''() => { const m = window.__engine, p = m._sharedoom_game_status() >> 2, h = m.HEAP32;
  return [h[p], h[p + 5], h[p + 20], h[p + 21]]; }'''  # gamestate, leveltime, player 1 x, y


def set_blood(page, v):
    return page.evaluate(f"window.__engine.ccall('sharedoom_set_var', 'number', ['string', 'string'], ['crispy_coloredblood', '{v}'])")


def shot(page):
    return Image.open(io.BytesIO(page.locator('#canvas').screenshot())).convert('RGB')


def blood_colours(page, value, before, shots, tag):
    """Set the blood option (live), count the pixels changed from the view before the drops, by colour."""
    set_blood(page, value)
    time.sleep(0.8)
    after = shot(page)
    if shots:
        after.save(os.path.join(shots, f'blood-{tag}-{value}.png'))
    diff = ImageChops.difference(before, after).convert('L')
    red = green = 0
    for (r, g, b), d in zip(after.get_flattened_data(), diff.get_flattened_data()):
        if d < 16:
            continue
        if r > g + 24 and r > b + 24:
            red += 1
        elif g > r + 24 and g > b:
            green += 1
    return red, green


def demo_trace(browser, value, secs, shots=None):
    """Title demo: player 1 position at every level tic seen, with the blood option set."""
    page = new_page(browser, viewport={'width': 640, 'height': 400})
    page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad=doom1.wad')
    page.wait_for_function('window.__started === true', timeout=30000)
    page.wait_for_function(f'({STATUS})()[0] === 0 && ({STATUS})()[1] > 0', timeout=30000)
    set_blood(page, value)
    page.evaluate(f'''() => {{ window.__trace = {{}}; const f = {STATUS};
      window.__poll = setInterval(() => {{ const s = f(); if (s[0] === 0) window.__trace[s[1]] = [s[2], s[3]]; }}, 2); }}''')
    time.sleep(secs)
    if shots:
        shot(page).save(os.path.join(shots, f'demo-{value}.png'))
    trace = page.evaluate('window.__trace')
    got = page.evaluate("window.__engine.ccall('sharedoom_get_var', 'number', ['string'], ['crispy_coloredblood'])")
    page.close()
    return {int(k): tuple(v) for k, v in trace.items()}, got


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--shots')
    ap.add_argument('--secs', type=float, default=15)
    a = ap.parse_args()
    if a.shots:
        os.makedirs(a.shots, exist_ok=True)
    srv = serve()
    failed = 0
    with sync_playwright() as p:
        browser = launch(p)
        for name, query in CASES:
            page = new_page(browser, viewport={'width': 960, 'height': 600})
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?{query}')
            page.wait_for_function('window.__started === true', timeout=30000)
            page.wait_for_function(f'({STATUS})()[0] === 0 && ({STATUS})()[1] > 35', timeout=30000)
            before = shot(page)
            n = page.evaluate('window.__engine._sharedoom_test_blood(9, 40)')
            for value, want in ((3, 'green'), (0, 'red')):
                red, green = blood_colours(page, value, before, a.shots, name)
                ok = n > 0 and not errors and (green > 200 and red < green // 10 if want == 'green'
                                               else red > 200 and green < red // 10)
                failed += not ok
                print(f"{'PASS' if ok else 'FAIL'} {name:9} blood={value} drops={n} red px={red} green px={green} (want {want})")
            # corpses and gibs (zombieman, imp, player, demon, crushed gibs) on a fresh page
            page.close()
            page = new_page(browser, viewport={'width': 960, 'height': 600})
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?{query}')
            page.wait_for_function('window.__started === true', timeout=30000)
            page.wait_for_function(f'({STATUS})()[0] === 0 && ({STATUS})()[1] > 35', timeout=30000)
            before = shot(page)
            n = page.evaluate('window.__engine._sharedoom_test_corpses(110)')
            res = {v: blood_colours(page, v, before, a.shots, name + '-corpses') for v in (0, 3)}
            # (Doom's marine is green anyway; the demon's flesh stays pink, as on the GBA)
            ok = n == 8 and not errors and res[3][1] > res[0][1] + 5000 and res[3][0] < res[0][0] // 3
            failed += not ok
            print(f"{'PASS' if ok else 'FAIL'} {name:9} corpses: blood=0 red/green px {res[0]}, blood=3 {res[3]}")
            for e in errors[:5]:
                print('   pageerror:', e[:300])
            page.close()

        off, v0 = demo_trace(browser, 0, a.secs, a.shots)
        on, v3 = demo_trace(browser, 3, a.secs, a.shots)
        common = sorted(set(off) & set(on))
        bad = [t for t in common if off[t] != on[t]]
        ok = v0 == 0 and v3 == 3 and len(common) > 100 and not bad
        failed += not ok
        last = common[-1] if common else None
        print(f"{'PASS' if ok else 'FAIL'} demo sync: {len(common)} common tics, last tic {last} "
              f"pos off {off.get(last)} on {on.get(last)}, mismatches {len(bad)}")
        browser.close()
    srv.shutdown()
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
