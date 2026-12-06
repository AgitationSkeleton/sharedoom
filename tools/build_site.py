"""Builds the published site: build/site/ (or --out DIR), the folder GitHub
Pages serves and the desktop (client/) and Android (mobile/) apps carry.

    "C:/Program Files/Python313/python.exe" tools/build_site.py [--out DIR]
    ... tools/build_site.py --restamp DIR     re-stamp a built folder in place (tests)

It copies index.html, manifest.webmanifest, sw.js, src/, icons/, wads/*.wad and
the built engine (dist/engine/sharedoom.js + .wasm: run tools/build_engine.ps1
or tools/build_engine.sh first), then names every file by its contents:

- index.html gets an import map that sends each module (src/**/*.js and the
  engine's JS) to its address with ?v=<sha256 prefix>, ?v= on its stylesheet,
  entry script and icons, and window.__files: the other files the page fetches
  (the engine's .wasm, the WADs, the DMXOPL3 bank), which src/offline/files.js versions the same
  way.
- sw.js gets this version's id and its file list (sw.js says how it uses them).
- icons/ gets the icons with Freedoom's face, drawn from wads/freedoom2.wad by
  tools/gen_icons.py (id's art is never committed: the repository's icons/ are
  the neutral Freedoom-font ones), and src/version.js the app's version
  (SHAREDOOM_VERSION, else client/package.json).

Why: GitHub Pages lets browsers keep a file for 10 minutes. A deploy inside
that window would otherwise run some new files with some old ones. With the
contents in every address, a changed file is a new address; an unchanged one
(the 90 MB of WADs) stays cached across versions. The repository itself is
never stamped, so parallel branches never conflict over hashes; the stamp
exists only in the build output.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import sys

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
HASH = 12                                         # hex chars of sha256 in ?v=
START, END = '<!-- stamp: tools/build_site.py -->', '<!-- /stamp -->'
SW_BLOCK = re.compile(r'(// stamp: tools/build_site\.py\n)(.*?)(// /stamp\n)', re.S)
ENGINE = ['dist/engine/sharedoom.js', 'dist/engine/sharedoom.wasm']


def sha(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()[:HASH]


def copy_tree(out):
    if os.path.isdir(out):
        shutil.rmtree(out)
    os.makedirs(out)
    for f in ['index.html', 'manifest.webmanifest', 'sw.js']:
        shutil.copy2(os.path.join(ROOT, f), os.path.join(out, f))
    for d in ['src', 'icons']:
        shutil.copytree(os.path.join(ROOT, d), os.path.join(out, d))
    os.makedirs(os.path.join(out, 'wads'))
    for f in sorted(os.listdir(os.path.join(ROOT, 'wads'))):
        if f.lower().endswith('.wad'):
            shutil.copy2(os.path.join(ROOT, 'wads', f), os.path.join(out, 'wads', f))
    os.makedirs(os.path.join(out, 'dist', 'engine'))
    for f in ENGINE:
        src = os.path.join(ROOT, f)
        if not os.path.isfile(src):
            sys.exit(f'{f} is missing: build the engine first (tools/build_engine.ps1 or tools/build_engine.sh)')
        shutil.copy2(src, os.path.join(out, f))
    # Pages: serve folders as they are (no Jekyll)
    open(os.path.join(out, '.nojekyll'), 'w').close()
    faces(out)
    version_js(out)


def faces(out):
    """The icons with Freedoom's status-bar face (BSD), drawn now from freedoom2.wad
    (tools/gen_icons.py). No id art is shipped in builds (the owner's call)."""
    wad = os.path.join(ROOT, 'wads', 'freedoom2.wad')
    if not os.path.isfile(wad):
        print('no wads/freedoom2.wad: keeping the neutral icons')
        return
    sys.path.insert(0, os.path.join(ROOT, 'tools'))
    import gen_icons
    gen_icons.web(gen_icons.face(wad), os.path.join(out, 'icons'))


def app_version():
    """The version: SHAREDOOM_VERSION (the release workflow's tag) or
    client/package.json, the one place it is written."""
    v = os.environ.get('SHAREDOOM_VERSION', '').strip().lstrip('v')
    if not v:
        v = json.load(open(os.path.join(ROOT, 'client', 'package.json'), encoding='utf-8'))['version']
    if not re.fullmatch(r'\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?', v):
        sys.exit(f'not a version: {v!r}')
    return v


def version_js(out):
    path = os.path.join(out, 'src', 'version.js')
    src = open(path, encoding='utf-8').read()
    new, n = re.subn(r"export const VERSION = '[^']*';", lambda m: f"export const VERSION = '{app_version()}';", src, count=1)
    if not n:
        sys.exit('src/version.js has no VERSION line')
    open(path, 'w', encoding='utf-8', newline='\n').write(new)


def listing(out):
    files = {}
    for dirpath, _, names in os.walk(out):
        for n in names:
            p = os.path.relpath(os.path.join(dirpath, n), out).replace('\\', '/')
            if p in ('index.html', 'sw.js', '.nojekyll'):
                continue
            files[p] = sha(os.path.join(dirpath, n))
    return dict(sorted(files.items()))


def stamp(out):
    files = listing(out)
    modules = [p for p in files if p.endswith('.js') and (p.startswith('src/') or p in ENGINE)]
    imports = {'./' + p: './' + p + '?v=' + files[p] for p in modules}
    fetched = {p: files[p] for p in files if p.endswith('.wasm') or p.startswith('wads/') or (p.startswith('src/') and p.endswith(('.json', '.op2')))}
    block = '\n'.join([
        START,
        '<script type="importmap">' + json.dumps({'imports': imports}, separators=(',', ':')) + '</script>',
        '<script>window.__files=' + json.dumps(fetched, separators=(',', ':')) + ';</script>',
        END])
    path = os.path.join(out, 'index.html')
    html = open(path, encoding='utf-8').read()
    if START in html:
        html = re.sub(re.escape(START) + r'.*?' + re.escape(END), lambda m: block, html, flags=re.S)
    else:
        # in the head, before the first stylesheet and so before any module
        html = html.replace('<link rel="stylesheet"', block + '\n<link rel="stylesheet"', 1)
    # attributes naming a file of the site: href="x" / src="x" -> x?v=hash
    def ver(m):
        p = m.group(2).split('?')[0]
        return m.group(1) + p + ('?v=' + files[p] if p in files else '') + m.group(3)
    html = re.sub(r'((?:href|src)=")([^":#]+?)(")', ver, html)
    open(path, 'w', encoding='utf-8', newline='\n').write(html)
    page_hash = sha(path)

    # the service worker: small files on install, the WADs in the background
    core = [p + '?v=' + h for p, h in files.items() if not p.startswith('wads/')]
    lazy = [p + '?v=' + h for p, h in files.items() if p.startswith('wads/')]
    version = hashlib.sha256((page_hash + '\n'.join(core + lazy)).encode()).hexdigest()[:HASH]
    body = (f"const VERSION = '{version}';\nconst PAGE_HASH = '{page_hash}';\n"
            f"const CORE = {json.dumps(core, indent=0)};\nconst LAZY = {json.dumps(lazy, indent=0)};\n")
    sw = os.path.join(out, 'sw.js')
    src = open(sw, encoding='utf-8').read()
    new, n = SW_BLOCK.subn(lambda m: m.group(1) + body + m.group(3), src, count=1)
    if not n:
        sys.exit('sw.js has no stamp block')
    open(sw, 'w', encoding='utf-8', newline='\n').write(new)
    size = sum(os.path.getsize(os.path.join(out, p)) for p in files)
    print(f'{os.path.relpath(out, ROOT)}: version {version}, {len(core)} core files, '
          f'{len(lazy)} WADs, {size / 1e6:.1f} MB')
    return version


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default=os.path.join(ROOT, 'build', 'site'))
    ap.add_argument('--restamp', metavar='DIR', help='stamp an already built folder again')
    a = ap.parse_args()
    if a.restamp:
        stamp(os.path.abspath(a.restamp))
        return
    out = os.path.abspath(a.out)
    copy_tree(out)
    stamp(out)


if __name__ == '__main__':
    main()
