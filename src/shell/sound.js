// Menu sounds through WebAudio, using the theme IWAD's own effects.
// Browsers start audio suspended; the first click or key resumes it.

let ctx = null;
const buffers = new WeakMap();

function context() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    const resume = () => ctx.state === 'suspended' && ctx.resume().catch(() => {});
    for (const ev of ['pointerdown', 'keydown', 'touchend']) window.addEventListener(ev, resume, { capture: true });
  }
  return ctx;
}

/** Called with (name, snd) for every named sound asked for (tests listen here). */
export const soundListeners = new Set();

/**
 * @param {{rate:number, samples:Float32Array}|null} snd decoded DMX sound
 * @param {number} volume 0..1
 * @param {string} [name] the lump name, for soundListeners
 */
/**
 * The gain of a sound effect at Doom's volume setting v (0..15), as loud as the engine plays a
 * centred sound: Chocolate's SDL mixer gives a channel (254 - 128) * (v * 8) / 127 out of 255.
 * (The menus once played at v / 15: about twice as loud as the game.)
 */
export const sfxGain = (v) => ((254 - 128) * v * 8) / 127 / 255;

export function play(snd, volume = 1, name = '') {
  if (name) for (const f of soundListeners) f(name, snd);
  if (!snd || volume <= 0) return;
  const ac = context();
  if (!ac || ac.state === 'closed') return;
  let buf = buffers.get(snd);
  if (!buf) {
    buf = ac.createBuffer(1, Math.max(1, snd.samples.length), snd.rate);
    buf.copyToChannel(snd.samples, 0);
    buffers.set(snd, buf);
  }
  const src = ac.createBufferSource();
  src.buffer = buf;
  const gain = ac.createGain();
  gain.gain.value = volume;
  src.connect(gain).connect(ac.destination);
  src.start();
}
