"""Settings import/export test (headless).

    "C:/Program Files/Python313/python.exe" tools/verify/transfer.py

Checks: Options > Import/Export exists; Export to file downloads the settings;
a changed file imported back applies (and survives a reload); a file that
isn't ShareDoom's is refused and changes nothing; Copy/Paste through the
clipboard round-trips.
"""
import functools, http.server, json, os, sys, tempfile, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT, PORT  # noqa: E402
from browser import launch, new_page  # noqa: E402

HELPERS = r"""
window.__t = {
  top: () => __shell.menu.stack[__shell.menu.stack.length - 1],
  items: () => { const s = __t.top(); return typeof s.items === 'function' ? s.items() : s.items; },
  run: (label) => { const it = __t.items().find((i) => i.label === label); if (!it) throw new Error('no item ' + label); return it.run(); },
  lines: () => __t.items().flatMap((i) => i.lines || []),
};
"""


def main():
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    fails, r = [], {}
    tmp = tempfile.mkdtemp(prefix='sdtransfer-')

    def check(name, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''))
        if not ok:
            fails.append(name)

    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': 1200, 'height': 800}, accept_downloads=True)
        page.context.grant_permissions(['clipboard-read', 'clipboard-write'], origin=f'http://127.0.0.1:{PORT}')
        errors = []
        page.on('pageerror', lambda e: errors.append(e.stack or str(e)))
        page.goto(f'http://127.0.0.1:{PORT}/index.html?test')
        page.wait_for_function('window.__shell !== undefined', timeout=30000)
        time.sleep(2)
        page.evaluate(HELPERS)
        page.evaluate("__shell.menu.reset(__shell.menu.stack[0]); __t.run('Options')")
        r['hasItem'] = page.evaluate("__t.items().some((i) => i.label === 'Import/Export')")
        page.evaluate("__t.run('Import/Export')")

        # export
        with page.expect_download() as dl:
            page.evaluate("__t.run('Export to file')")
        path = os.path.join(tmp, 'out.json')
        dl.value.save_as(path)
        data = json.load(open(path, encoding='utf-8'))
        r['exported'] = data.get('sharedoom') == 'settings' and 'name' in data.get('settings', {})
        r['filename'] = dl.value.suggested_filename

        # import a changed file
        data['settings']['name'] = 'IMPORTED'
        data['settings']['sfxVolume'] = 3
        changed = os.path.join(tmp, 'changed.json')
        json.dump(data, open(changed, 'w', encoding='utf-8'))
        with page.expect_file_chooser() as fc:
            page.evaluate("void __t.run('Import from file')")
        fc.value.set_files(changed)
        time.sleep(0.8)
        r['msgImport'] = page.evaluate("__t.lines()")
        page.evaluate("__shell.menu.pop()")
        r['afterImport'] = page.evaluate("(async () => { const s = (await import('/src/shell/settings.js')).settings; return [s.name, s.sfxVolume]; })()")

        # a file that isn't ours
        bad = os.path.join(tmp, 'bad.json')
        open(bad, 'w').write('{"name": "NOPE"}')
        with page.expect_file_chooser() as fc:
            page.evaluate("void __t.run('Import from file')")
        fc.value.set_files(bad)
        time.sleep(0.8)
        r['msgBad'] = page.evaluate("__t.lines()")
        page.evaluate("__shell.menu.pop()")
        r['afterBad'] = page.evaluate("(async () => (await import('/src/shell/settings.js')).settings.name)()")

        # clipboard round trip
        page.evaluate("__t.run('Copy to clipboard')")
        time.sleep(0.5)
        clip = page.evaluate("navigator.clipboard.readText()")
        r['clipOk'] = json.loads(clip).get('settings', {}).get('name') == 'IMPORTED'
        page.evaluate("__shell.menu.pop()")
        clipped = json.loads(clip)
        clipped['settings']['name'] = 'PASTED'
        page.evaluate("(t) => navigator.clipboard.writeText(t)", json.dumps(clipped))
        page.evaluate("__t.run('Paste from clipboard')")
        time.sleep(0.5)
        page.evaluate("__shell.menu.pop()")
        r['afterPaste'] = page.evaluate("(async () => (await import('/src/shell/settings.js')).settings.name)()")

        # survives a reload
        page.reload()
        page.wait_for_function('window.__shell !== undefined', timeout=30000)
        time.sleep(1)
        r['afterReload'] = page.evaluate("(async () => { const s = (await import('/src/shell/settings.js')).settings; return [s.name, s.sfxVolume]; })()")
        b.close()
    srv.shutdown()
    for f in os.listdir(tmp):
        os.remove(os.path.join(tmp, f))
    os.rmdir(tmp)

    check('Options has Import/Export', r['hasItem'])
    check('export downloads the settings', r['exported'] and r['filename'] == 'sharedoom-settings.json', r['filename'])
    check('import applies', r['afterImport'] == ['IMPORTED', 3], r['afterImport'])
    check('import says so', r['msgImport'] == ['Imported.'], r['msgImport'])
    check('a foreign file is refused', r['msgBad'] == ['Not a ShareDoom settings file.'] and r['afterBad'] == 'IMPORTED', (r['msgBad'], r['afterBad']))
    check('copy to clipboard', r['clipOk'])
    check('paste from clipboard', r['afterPaste'] == 'PASTED', r['afterPaste'])
    check('kept after a reload', r['afterReload'] == ['PASTED', 3], r['afterReload'])
    check('no page errors', not errors, errors[0][:300] if errors else '')
    print('transfer:', 'ALL PASS' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
