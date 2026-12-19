// What draws the picture: a real GPU, or a software renderer (SwiftShader, llvmpipe, Microsoft's
// Basic Render Driver) that a browser falls back to on old or blocklisted graphics drivers (and on
// Windows XP machines through Supermium). On a software renderer every pixel the game's canvas has
// costs CPU time: Options > Video > Quality "Auto" then draws a smaller canvas the browser scales
// up (the picture is pixel art: it looks the same). tools/verify/perf.py measured it: 40 ms of CPU
// a frame at 1280x720 on SwiftShader against 6 ms on a GPU.

let probed = null;

/** { software, renderer } of this browser's WebGL (probed once, on a throwaway canvas). */
export function gpuInfo() {
  if (probed) return probed;
  let renderer = '', software = false;
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl', { failIfMajorPerformanceCaveat: false }) || c.getContext('experimental-webgl');
    if (!gl) software = true;
    else {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      renderer = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) || '');
      software = /swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/i.test(renderer);
      // (a browser that would only give WebGL with a "major performance caveat" is drawing in software too)
      const strict = document.createElement('canvas').getContext('webgl', { failIfMajorPerformanceCaveat: true });
      if (!strict) software = true;
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch (e) { software = true; }
  return (probed = { software, renderer });
}

/** Light video: Quality "low", or "auto" on a software renderer. */
export const lightVideo = (quality) => quality === 'low' || (quality !== 'high' && gpuInfo().software);

/** The widest canvas light video draws (the browser scales it up to the window). */
export const LIGHT_WIDTH = 960;
