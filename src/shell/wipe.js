// Doom's screen melt (f_wipe.c wipe_doMelt) for the moments the shell
// switches engines: menu -> game, game -> menu, swapping assets. The old
// picture is frozen in an overlay while the next engine starts, then melts
// away in Doom's 160 columns at 35 steps a second.

const MAX_W = 640;

export class Wipe {
  constructor(host) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'wipe-layer';
    host.append(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.shown = false;
    this.token = 0;
  }

  /** Freeze `source` (the engine canvas) over the view. Returns false if there was nothing to freeze. */
  capture(source) {
    if (!source || !source.width) return false;
    // At most MAX_W wide (the layer is stretched to the view by CSS): the picture is Doom's 320
    // (Crispy's 640) columns anyway, and redrawing 160 strips of a phone's full-resolution canvas
    // every frame, while the next engine starts, made the melt stutter on phones.
    const c = this.canvas, k = Math.min(1, MAX_W / source.width);
    c.width = Math.max(1, Math.round(source.width * k));
    c.height = Math.max(1, Math.round(source.height * k));
    try {
      this.ctx.drawImage(source, 0, 0, c.width, c.height);
    } catch { return false; }
    // an engine that has not drawn (or a cleared canvas) gives a black frame: melting that only
    // shows black columns over the backdrop, so there is nothing to freeze
    if (isBlank(c)) { this.hide(); return false; }
    this.token++;
    this.shown = true;
    c.style.display = 'block';
    return true;
  }

  /** Melt the frozen picture away (resolves when done). */
  melt() {
    if (!this.shown) return Promise.resolve();
    const token = ++this.token;
    const c = this.canvas, g = this.ctx;
    const snap = document.createElement('canvas');
    snap.width = c.width; snap.height = c.height;
    snap.getContext('2d').drawImage(c, 0, 0);
    // wipe_initMelt: column start offsets in Doom's 200-line space
    const COLS = 160;
    const y = new Array(COLS);
    y[0] = -(Math.random() * 16 | 0);
    for (let i = 1; i < COLS; i++) y[i] = Math.max(-15, Math.min(0, y[i - 1] + ((Math.random() * 3 | 0) - 1)));
    const colW = c.width / COLS, unit = c.height / 200;
    let last = performance.now(), acc = 0;
    return new Promise((resolve) => {
      const step = (now) => {
        if (token !== this.token) return resolve();
        acc += now - last; last = now;
        let done = true;
        while (acc >= 1000 / 35) {          // one Doom tic
          acc -= 1000 / 35;
          for (let i = 0; i < COLS; i++) {
            if (y[i] < 0) { y[i]++; done = false; continue; }
            if (y[i] < 200) { y[i] += y[i] < 16 ? y[i] + 1 : 8; done = false; }
          }
        }
        if (!done || y.some((v) => v < 200)) {
          g.clearRect(0, 0, c.width, c.height);
          for (let i = 0; i < COLS; i++) {
            const off = Math.max(0, y[i]) * unit;
            if (off >= c.height) continue;
            const x = Math.floor(i * colW), w = Math.ceil(colW) + 1;
            g.drawImage(snap, x, 0, w, c.height - off, x, off, w, c.height - off);
          }
          requestAnimationFrame(step);
        } else {
          this.hide();
          resolve();
        }
      };
      requestAnimationFrame(step);
    });
  }

  hide() {
    this.shown = false;
    this.token++;                       // (a melt under way stops)
    this.canvas.style.display = 'none';
  }
}

/** True if a canvas is (nearly) all black: a few hundred pixels sampled on a grid. */
function isBlank(c) {
  try {
    const s = document.createElement('canvas');
    s.width = 32; s.height = 20;
    const g = s.getContext('2d');
    g.drawImage(c, 0, 0, 32, 20);
    const d = g.getImageData(0, 0, 32, 20).data;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 12 || d[i + 1] > 12 || d[i + 2] > 12) return false;
    return true;
  } catch { return false; }
}

/** Resolve when an engine has drawn a few frames of its new game (or after a timeout). */
export function engineReady(engine, timeout = 6000) {
  const t0 = performance.now();
  return new Promise((resolve) => {
    const check = () => {
      if (!engine?.running) return resolve(false);
      let tic = 0;
      try { tic = engine.status()[29]; } catch { /* starting */ }
      if (tic > 3 || performance.now() - t0 > timeout) return resolve(true);
      setTimeout(check, 50);
    };
    check();
  });
}
