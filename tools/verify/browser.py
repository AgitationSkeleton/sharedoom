"""Shared headless browser setup for all verify tools.

Every page gets nolock.js first: no pointer lock, keyboard lock or
fullscreen can ever reach the real machine. Never launch headed.
"""
import os
import subprocess

NOLOCK = os.path.join(os.path.dirname(__file__), 'nolock.js')

# Nothing a test starts may open a window or take the focus on the machine it runs on: on Windows
# every process (a local server, wrangler and the workerd it starts, taskkill...) gets a console of
# its own that is never shown (CREATE_NO_WINDOW; its children inherit it), unless the caller asks
# for a console of its own on purpose.
if os.name == 'nt' and not getattr(subprocess.Popen, '_sd_hidden', False):
    _popen_init = subprocess.Popen.__init__

    def _hidden_init(self, *a, **kw):
        flags = kw.get('creationflags', 0) or 0
        if not flags & (subprocess.CREATE_NEW_CONSOLE | getattr(subprocess, 'DETACHED_PROCESS', 0x8)):
            kw['creationflags'] = flags | subprocess.CREATE_NO_WINDOW
        _popen_init(self, *a, **kw)

    subprocess.Popen.__init__ = _hidden_init
    subprocess.Popen._sd_hidden = True


def launch(p, gpu=False):
    """gpu: WebGL on the real GPU (ANGLE D3D11) instead of SwiftShader (performance numbers)."""
    return p.chromium.launch(headless=True, args=[
        '--autoplay-policy=no-user-gesture-required',
        '--disable-features=PointerLockOptions,KeyboardLockAPI',
    ] + (['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist'] if gpu else []))


def new_page(browser, **kw):
    page = browser.new_page(**kw)
    page.add_init_script(path=NOLOCK)
    return page
