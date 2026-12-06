// The CRT filter: one WebGL pass inside the engine's own context.
//
// I_FinishUpdate (engine/src/i_video.c, SD_CrtFrame) calls Module.sdCrtDraw
// with SDL's frame texture bound, instead of SDL's own copy to the canvas. So
// there is no second canvas and no canvas-to-texture copy: the shader reads
// Doom's 320x200 (or 640x400) frame directly. Off, the engine never calls in
// here and nothing is compiled.
//
// Per pixel: 1 texture fetch (scanlines, curvature, mask), 2 with glow. Glow
// adds two tiny passes (the frame shrunk to 1/4 or 1/8 and blurred).

/** The options: [id, label] lists (Options > Video). */
export const CRT_PRESETS = [['off', 'Off'], ['scan', 'Scanlines'], ['crt', 'CRT'], ['glow', 'CRT + glow']];
export const CRT_LEVELS = [['off', 'Off'], ['low', 'Low'], ['med', 'Medium'], ['high', 'High']];
export const CRT_CURVES = [['off', 'Off'], ['light', 'Light'], ['strong', 'Strong']];
export const CRT_MASKS = [['off', 'Off'], ['aperture', 'Aperture'], ['slot', 'Slot']];
export const CRT_GLOWS = [['off', 'Off'], ['low', 'Low'], ['high', 'High']];

/** What each preset sets (the detail settings start from these). */
export const CRT_PRESET_VALUES = {
  scan: { crtScan: 'med', crtCurve: 'off', crtMask: 'off', crtGlow: 'off' },
  crt: { crtScan: 'med', crtCurve: 'light', crtMask: 'aperture', crtGlow: 'off' },
  glow: { crtScan: 'med', crtCurve: 'light', crtMask: 'aperture', crtGlow: 'low' },
};

const SCAN = { off: 0, low: 0.35, med: 0.6, high: 0.85 };
// barrel amount x, y; border (fraction of the picture); corner radius and bevel (fractions of its height); vignette
const CURVE = {
  light: { k: [0.025, 0.035], border: 0.02, radius: 0.025, vig: 0.12 },
  strong: { k: [0.05, 0.07], border: 0.04, radius: 0.06, vig: 0.22 },
};
const MASK = { off: 0, aperture: 1, slot: 2 };
const GLOW = { off: 0, low: 0.45, high: 0.9 };

/**
 * The shader settings from shell settings, or null when off.
 * (s: crtPreset, crtScan, crtCurve, crtMask, crtGlow)
 */
export function crtConfig(s) {
  if (!s || s.crtPreset === 'off') return null;
  return {
    scan: SCAN[s.crtScan] ?? 0,
    curve: CURVE[s.crtCurve] || null,
    mask: MASK[s.crtMask] || 0,
    glow: GLOW[s.crtGlow] ?? 0,
  };
}

const VERT = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() { v_uv = a_pos * 0.5 + 0.5; gl_Position = vec4(a_pos, 0.0, 1.0); }`;

// The picture. Defines: SCAN, CURVE, MASK (1 aperture grille, 2 slot mask), GLOW, COPY (plain copy: benchmarks).
const FRAG = `
// colours in mediump (twice as fast on many phone GPUs); positions need highp
precision mediump float;
#ifdef GL_FRAGMENT_PRECISION_HIGH
#define HP highp
#else
#define HP mediump
#endif
uniform sampler2D u_src;
uniform sampler2D u_glow;
uniform HP vec2 u_srcSize;   // Doom's frame in texels
uniform HP float u_sharp;    // picture pixels per texel across
uniform HP float u_lines;    // scanlines over the picture (Doom's rows, or every other row)
uniform float u_scan;        // scanline strength
uniform HP vec4 u_curve;     // barrel x, y; border; vignette
uniform HP vec3 u_edge;      // half picture in pixels (x, y); corner radius in pixels
uniform HP float u_bevel;    // bevel width in pixels
uniform float u_mask;        // mask strength
uniform float u_glowAmt;
varying HP vec2 v_uv;

void main() {
  HP vec2 uv = vec2(v_uv.x, 1.0 - v_uv.y);     // (SDL's texture: row 0 at the top)
#ifdef COPY
  gl_FragColor = vec4(texture2D(u_src, uv).bgr, 1.0);
#else
#ifdef CURVE
  HP vec2 q = (uv * 2.0 - 1.0) * (1.0 + u_curve.z);
  q *= 1.0 + u_curve.xy * (q.yx * q.yx);
  uv = q * 0.5 + 0.5;
  // signed distance to the rounded picture edge, in pixels
  HP vec2 e = (abs(q) - 1.0) * u_edge.xy + u_edge.z;   // (> 0 on both axes: a corner's rounding)
  HP float em = max(e.x, e.y);
  uv = clamp(uv, 0.0, 1.0);
#endif
  // across: sharp pixels with a one-pixel soft edge; down: the scanline's own row
  HP float tx = uv.x * u_srcSize.x;
  tx = floor(tx) + 0.5 + clamp((fract(tx) - 0.5) * u_sharp, -0.5, 0.5);
  HP float row = uv.y * u_lines;
  vec3 col = texture2D(u_src, vec2(tx / u_srcSize.x, (floor(row) + 0.5) / u_lines)).bgr;
#ifdef SCAN
  // a beam per line, wider where it is brighter
  float f = fract(row) - 0.5;
  float w = mix(0.28, 0.46, dot(col, vec3(0.3, 0.59, 0.11)));
  float beam = clamp(1.0 - f * f / (8.0 * w * w), 0.0, 1.0);   // (1 - x^2/8)^4: a Gaussian without exp()
  beam *= beam; beam *= beam;
  col *= mix(1.0, beam * 1.4, u_scan);
#endif
#if MASK > 0
  HP float px = mod(floor(gl_FragCoord.x), 3.0);
  vec3 m = clamp(1.0 - abs(vec3(px) - vec3(0.0, 1.0, 2.0)), 0.0, 1.0);
#if MASK == 2
  HP float py = mod(floor(gl_FragCoord.y) + 2.0 * mod(floor(gl_FragCoord.x / 3.0), 2.0), 4.0);
  m *= step(0.5, py);
#endif
  col *= mix(vec3(1.0 - u_mask), vec3(1.0), m) / (1.0 - u_mask * 0.6);
#endif
#ifdef GLOW
  vec3 g = texture2D(u_glow, uv).bgr;
  col += u_glowAmt * g * (0.4 + g);
#endif
#ifdef CURVE
  vec2 v = q * q;
  col *= 1.0 - u_curve.w * dot(v, v);               // vignette
  if (em > 0.0) {                                   // (only near the edge: the rest skips this)
    // signed distance to the rounded edge in pixels; outside, the bevel: the tube's glass lip, lit from above
    HP float d = length(max(e, 0.0)) - u_edge.z;
    float inside = clamp(0.5 - d, 0.0, 1.0);
    float lip = clamp(1.0 - d / u_bevel, 0.0, 1.0);
    float light = 0.55 - 0.35 * sign(q.y) * min(abs(q.y), 1.0) * (abs(q.y) > abs(q.x) ? 1.0 : 0.3);
    col = col * inside + (1.0 - inside) * vec3(0.16, 0.15, 0.14) * lip * lip * light;
  }
#endif
  gl_FragColor = vec4(col, 1.0);
#endif
}`;

// Glow passes: the frame shrunk (4 taps), then blurred (5 taps).
const DOWN = `
precision mediump float;
uniform sampler2D u_src;
uniform vec2 u_step;     // tap offset in source uv
varying vec2 v_uv;
void main() {
  vec2 uv = v_uv;           // (the buffers keep the frame's row order)
  vec3 c = texture2D(u_src, uv + u_step * vec2(-1.0, -1.0)).rgb + texture2D(u_src, uv + u_step * vec2(1.0, -1.0)).rgb
         + texture2D(u_src, uv + u_step * vec2(-1.0, 1.0)).rgb + texture2D(u_src, uv + u_step * vec2(1.0, 1.0)).rgb;
  gl_FragColor = vec4(c * 0.25, 1.0);
}`;
const BLUR = `
precision mediump float;
uniform sampler2D u_src;
uniform vec2 u_step;
varying vec2 v_uv;
void main() {
  vec2 uv = v_uv;           // (the buffers keep the frame's row order)
  vec3 c = texture2D(u_src, uv).rgb * 0.2
         + (texture2D(u_src, uv + u_step * vec2(-1.2, -0.6)).rgb + texture2D(u_src, uv + u_step * vec2(1.2, 0.6)).rgb
          + texture2D(u_src, uv + u_step * vec2(-0.6, 1.2)).rgb + texture2D(u_src, uv + u_step * vec2(0.6, -1.2)).rgb) * 0.2;
  gl_FragColor = vec4(c, 1.0);
}`;
// (the glow buffers keep SDL's channel order; the picture shader swaps it once)

function compile(gl, defines, frag) {
  const sh = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('CRT shader: ' + gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, VERT));
  gl.attachShader(p, sh(gl.FRAGMENT_SHADER, defines + frag));
  gl.bindAttribLocation(p, 0, 'a_pos');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('CRT program: ' + gl.getProgramInfoLog(p));
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const name = gl.getActiveUniform(p, i).name;
    u[name] = gl.getUniformLocation(p, name);
  }
  return { p, u };
}

/** Give an engine module the filter's hooks. mod.sdCrtCfg (crtConfig) picks what it draws. */
export function installCrt(mod) {
  if (mod.sdCrtDraw) return;
  let st = null;        // this context's objects; saved: SDL's state from before the filter took over

  const setup = (gl) => {
    st = { gl, progs: new Map(), buf: gl.createBuffer(), fbo: [], saved: null, tex: null };
    gl.bindBuffer(gl.ARRAY_BUFFER, st.buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);   // one triangle over the view
  };

  const prog = (key, defines, frag) => {
    if (!st.progs.has(key)) st.progs.set(key, compile(st.gl, defines, frag));
    return st.progs.get(key);
  };

  // a glow buffer: a small linear-filtered texture with its framebuffer
  const target = (i, w, h) => {
    const gl = st.gl;
    let t = st.fbo[i];
    if (t && t.w === w && t.h === h) return t;
    if (!t) { t = st.fbo[i] = { tex: gl.createTexture(), fb: gl.createFramebuffer() }; }
    t.w = w; t.h = h;
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return t;
  };

  // (benchmarks: a one-pixel read waits until the GPU has drawn everything so far; finish() does not)
  const px = new Uint8Array(4);
  const sync = (gl) => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);

  const tri = (gl) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, st.buf);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  // x, y, w, h: the picture in canvas pixels (top-left origin); ow, oh the canvas; sw, sh Doom's frame
  mod.sdCrtDraw = (gl, x, y, w, h, ow, oh, sw, sh) => {
    const cfg = mod.sdCrtCfg;
    if (!gl || !gl.drawArrays) { mod.sdCrtNoGL = true; return 0; }
    if (!cfg || w <= 0 || h <= 0) return 0;
    try {
      if (!st || st.gl !== gl) setup(gl);
      const bench = mod.sdCrtBench;
      let t1 = 0;
      if (bench) { sync(gl); t1 = performance.now(); }
      if (!st.saved) {
        st.saved = { program: gl.getParameter(gl.CURRENT_PROGRAM), viewport: gl.getParameter(gl.VIEWPORT), blend: gl.isEnabled(gl.BLEND) };
      }
      // SDL's frame texture (bound by SD_CrtFrame): linear filtering while the filter draws
      const src = gl.getParameter(gl.TEXTURE_BINDING_2D);
      if (src !== st.tex) {
        st.tex = src;
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      }
      gl.disable(gl.BLEND);
      // SDL's other attributes (colour, texture coordinates) may have no buffer yet: off while the filter draws
      const on1 = gl.getVertexAttrib(1, gl.VERTEX_ATTRIB_ARRAY_ENABLED), on2 = gl.getVertexAttrib(2, gl.VERTEX_ATTRIB_ARRAY_ENABLED);
      if (on1) gl.disableVertexAttribArray(1);
      if (on2) gl.disableVertexAttribArray(2);
      const copy = bench?.copy;
      const glow = !copy && cfg.glow > 0;
      let glowTex = null;
      if (glow) {
        // the frame at 1/4 (1/8 in high resolution: the glow keeps its size on screen), blurred
        const f = sh >= 400 ? 8 : 4;
        const gw = Math.max(1, Math.ceil(sw / f)), gh = Math.max(1, Math.ceil(sh / f));
        const a = target(0, gw, gh), b = target(1, gw, gh);
        let pr = prog('down', '', DOWN);
        gl.useProgram(pr.p);
        gl.uniform1i(pr.u.u_src, 0);
        gl.uniform2f(pr.u.u_step, f / 4 / sw, f / 4 / sh);
        gl.bindFramebuffer(gl.FRAMEBUFFER, a.fb);
        gl.viewport(0, 0, gw, gh);
        tri(gl);
        pr = prog('blur', '', BLUR);
        gl.useProgram(pr.p);
        gl.uniform1i(pr.u.u_src, 1);
        gl.uniform2f(pr.u.u_step, 1 / gw, -1 / gh);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, a.tex);
        gl.bindFramebuffer(gl.FRAMEBUFFER, b.fb);
        tri(gl);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.bindTexture(gl.TEXTURE_2D, b.tex);
        gl.activeTexture(gl.TEXTURE0);
        glowTex = b;
      }
      const key = copy ? 'copy' : `s${cfg.scan > 0 ? 1 : 0}c${cfg.curve ? 1 : 0}m${cfg.mask}g${glow ? 1 : 0}`;
      const defs = copy ? '#define COPY\n'
        : (cfg.scan > 0 ? '#define SCAN\n' : '') + (cfg.curve ? '#define CURVE\n' : '') + `#define MASK ${cfg.mask}\n` + (glow ? '#define GLOW\n' : '');
      const pr = prog(key, defs, FRAG);
      const u = pr.u;
      gl.useProgram(pr.p);
      gl.viewport(x, oh - y - h, w, h);
      gl.uniform1i(u.u_src, 0);
      if (!copy) {
        // scanlines follow Doom's rows; high resolution: every other row when a line would be under 3 pixels
        const lines = h / sh >= 3 || sh < 400 ? sh : sh / 2;
        const perLine = h / lines;
        const info = mod.sdCrtInfo || (mod.sdCrtInfo = {});     // (tests)
        info.x = x; info.y = y; info.w = w; info.h = h; info.sw = sw; info.sh = sh; info.lines = lines;
        gl.uniform2f(u.u_srcSize, sw, sh);
        gl.uniform1f(u.u_sharp, Math.max(1, w / sw));
        gl.uniform1f(u.u_lines, lines);
        if (u.u_scan) gl.uniform1f(u.u_scan, cfg.scan * Math.min(1, Math.max(0, (perLine - 1.5) / 1.5)));
        if (cfg.curve) {
          const c = cfg.curve, inner = 1 + c.border;
          gl.uniform4f(u.u_curve, c.k[0], c.k[1], c.border, c.vig);
          gl.uniform3f(u.u_edge, w / 2 / inner, h / 2 / inner, c.radius * h);
          gl.uniform1f(u.u_bevel, Math.max(2, c.border * h * 0.6));
        }
        if (u.u_mask) gl.uniform1f(u.u_mask, 0.3);
        if (glow) { gl.uniform1i(u.u_glow, 1); gl.uniform1f(u.u_glowAmt, cfg.glow); }
      }
      tri(gl);
      if (on1) gl.enableVertexAttribArray(1);
      if (on2) gl.enableVertexAttribArray(2);
      if (bench) { sync(gl); bench.ms = (bench.ms || 0) + performance.now() - t1; bench.frames = (bench.frames || 0) + 1; }
      return 1;
    } catch (e) {
      console.warn(e);
      mod.sdCrtCfg = null;          // (a driver that cannot: SDL draws as before)
      return 0;
    }
  };

  // The filter went off: SDL's own copy draws again, with the state it left.
  mod.sdCrtEnd = (gl) => {
    if (!gl || !st || st.gl !== gl || !st.saved) return;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const s = st.saved;
    gl.useProgram(s.program);
    gl.viewport(s.viewport[0], s.viewport[1], s.viewport[2], s.viewport[3]);
    if (s.blend) gl.enable(gl.BLEND); else gl.disable(gl.BLEND);
    st.saved = null;
    st.tex = null;
  };
}
