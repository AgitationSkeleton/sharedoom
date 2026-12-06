"""Shared headless browser setup for all verify tools.

Every page gets nolock.js first: no pointer lock, keyboard lock or
fullscreen can ever reach the real machine. Never launch headed.
"""
import os

NOLOCK = os.path.join(os.path.dirname(__file__), 'nolock.js')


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
