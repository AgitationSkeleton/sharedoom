"""The local test server for the development copy (http://localhost:8780 by default).

    "C:/Program Files/Python313/python.exe" tools/devserve.py [port]

Like `python -m http.server`, but every response says Cache-Control: no-cache, so a browser
checks each file on every load (a 304 when it has not changed) instead of reusing an old
engine or old modules after a rebuild. Serves the repository root on 127.0.0.1 only.
"""
import functools
import http.server
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))


class NoCache(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm',
                      '.webmanifest': 'application/manifest+json'}

    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

    def log_message(self, *args):
        pass


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8780
    handler = functools.partial(NoCache, directory=ROOT)
    with http.server.ThreadingHTTPServer(('127.0.0.1', port), handler) as srv:
        print(f'ShareDoom dev server: http://localhost:{port}/', flush=True)
        srv.serve_forever()


if __name__ == '__main__':
    main()
