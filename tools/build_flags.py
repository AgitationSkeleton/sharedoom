"""Build the lobby list's flag sprite sheet from the country-flag-icons package (MIT).

    npm pack country-flag-icons && tar xzf country-flag-icons-*.tgz
    "C:/Program Files/Python313/python.exe" tools/build_flags.py <path to package/>

Writes src/shell/flags/flags.png (one 24x16 cell per flag, in rows of 16), flags.json (the
two-letter codes in sheet order) and LICENSE (the package's MIT licence). The SVGs are drawn
by headless Chromium as images (no scripts), never fetched by the page.
"""
import base64, json, os, shutil, sys
from playwright.sync_api import sync_playwright

W, H, COLS = 24, 16, 16
OUT = os.path.join(os.path.dirname(__file__), '..', 'src', 'shell', 'flags')


def main():
    pkg = sys.argv[1]
    src = os.path.join(pkg, '3x2')
    codes = sorted(f[:-4] for f in os.listdir(src) if f.endswith('.svg') and len(f) == 6)
    urls = []
    for c in codes:
        with open(os.path.join(src, c + '.svg'), 'rb') as f:
            urls.append('data:image/svg+xml;base64,' + base64.b64encode(f.read()).decode())
    os.makedirs(OUT, exist_ok=True)
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        page = b.new_page()
        png = page.evaluate("""async ([urls, W, H, COLS]) => {
          const rows = Math.ceil(urls.length / COLS);
          const c = document.createElement('canvas');
          c.width = W * COLS; c.height = H * rows;
          const g = c.getContext('2d');
          g.imageSmoothingQuality = 'high';
          for (let i = 0; i < urls.length; i++) {
            const img = new Image();
            img.src = urls[i];
            await img.decode();
            g.drawImage(img, (i % COLS) * W, Math.floor(i / COLS) * H, W, H);
          }
          return c.toDataURL('image/png');
        }""", [urls, W, H, COLS])
        b.close()
    with open(os.path.join(OUT, 'flags.png'), 'wb') as f:
        f.write(base64.b64decode(png.split(',', 1)[1]))
    with open(os.path.join(OUT, 'flags.json'), 'w') as f:
        json.dump({'w': W, 'h': H, 'cols': COLS, 'codes': codes}, f, separators=(',', ':'))
    shutil.copy(os.path.join(pkg, 'LICENSE'), os.path.join(OUT, 'LICENSE'))
    print(len(codes), 'flags')


if __name__ == '__main__':
    main()
