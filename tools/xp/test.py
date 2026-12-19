"""The Windows XP edition's launcher, tested here (no browser, no window): tools/xp/build.sh's
launcher in its --serve-only mode serves a packed edition's site folder on 127.0.0.1.

    "C:/Program Files/Python313/python.exe" tools/xp/test.py [EDITION FOLDER]

Default folder: the newest dist/xp/*-windows-xp. Checks: index.html and the engine's .wasm with
their types (application/wasm: the browser compiles it as it arrives), HEAD, a missing file 404,
and nothing outside the site: "..", encoded "..", a drive path and backslashes are refused;
POST is refused. The launcher's imports were checked for Windows XP when it was built.
"""
import glob, os, socket, subprocess, sys, tempfile, time, urllib.error, urllib.request

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


def raw(port, request):
    s = socket.create_connection(('127.0.0.1', port), timeout=10)
    s.sendall(request.encode('latin1'))
    out = b''
    while True:
        b = s.recv(65536)
        if not b:
            break
        out += b
    s.close()
    return out.split(b'\r\n', 1)[0].decode('latin1')


def main():
    eds = sorted(glob.glob(os.path.join(ROOT, 'dist', 'xp', '*-windows-xp')), key=os.path.getmtime)
    ed = sys.argv[1] if len(sys.argv) > 1 else (eds[-1] if eds else None)
    exe = ed and next(iter(glob.glob(os.path.join(ed, '*.exe'))), None)
    if not exe:
        print('SKIP: no edition built (sh tools/xp/build.sh)')
        return
    pf = os.path.join(tempfile.mkdtemp(prefix='xp-test-'), 'port')
    p = subprocess.Popen([exe, '--serve-only', pf], creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    try:
        for _ in range(100):
            if os.path.exists(pf) and open(pf).read().strip():
                break
            time.sleep(0.1)
        port = int(open(pf).read())
        base = f'http://127.0.0.1:{port}'
        r = urllib.request.urlopen(base + '/')
        check('/ is the game page (index.html)', r.status == 200 and 'text/html' in r.headers['Content-Type'] and b'<html' in r.read(2000).lower())
        wasm = next(iter(glob.glob(os.path.join(ed, 'site', 'dist', 'engine', '*.wasm'))), None)
        if wasm:
            rel = '/' + os.path.relpath(wasm, os.path.join(ed, 'site')).replace('\\', '/')
            r = urllib.request.urlopen(base + rel)
            body = r.read()
            check('the engine: application/wasm, every byte', r.headers['Content-Type'] == 'application/wasm' and len(body) == os.path.getsize(wasm), (r.headers['Content-Type'], len(body)))
        req = urllib.request.Request(base + '/index.html', method='HEAD')
        r = urllib.request.urlopen(req)
        check('HEAD: the length, no body', r.status == 200 and int(r.headers['Content-Length']) > 0 and r.read() == b'')
        try:
            urllib.request.urlopen(base + '/no-such-file.js'); code = 200
        except urllib.error.HTTPError as e:
            code = e.code
        check('a missing file: 404', code == 404, code)
        for bad in ['/../README.txt', '/%2e%2e/README.txt', '/site/..%5c..%5cREADME.txt', '/C:/Windows/win.ini', '/..\\README.txt']:
            line = raw(port, f'GET {bad} HTTP/1.1\r\nHost: x\r\n\r\n')
            check(f'outside the site refused: {bad}', ' 200 ' not in line, line)
        line = raw(port, 'POST /index.html HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n')
        check('POST refused', '405' in line, line)
    finally:
        p.kill()
    print('xp: ALL PASS' if not fails else f'xp: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
