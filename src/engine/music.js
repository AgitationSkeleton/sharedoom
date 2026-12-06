// The music synth (Options > Sound): which synthesizer plays Doom's music.
//
// - OPL3, OPL2 and OPL3 (DMXOPL) are Crispy Doom's own OPL emulation, set
//   through its config (snd_dmxoption; sharedoom_genmidi names a GENMIDI
//   lump file, here DMXOPL3 by sneakernets, src/engine/dmxopl/).
// - General MIDI: the engine hands every song over as a MIDI file
//   (engine/web/sd_music.c) and SpessaSynth (src/vendor/spessasynth/) plays it
//   with the TimGM6mb SoundFont. The SoundFont is not part of the site: it is
//   downloaded the first time and kept in the browser (IndexedDB). Until it is
//   ready, or if it cannot be had, the music stays on OPL3.
//
// The synthesizer and its audio context outlive the engine instances; each
// engine drives it while it runs, and its notes stop when that engine stops.

import { fileUrl } from '../offline/files.js';

// (the WAD library's IndexedDB 'cache' store, loaded when needed)
const cacheStore = () => import('../wads/library.js').then((m) => m.cacheStore);

/** Where the engine finds the DMXOPL3 bank (written into every engine's file system). */
const GENMIDI_PATH = '/sharedoom/dmxopl3.op2';
const GENMIDI_URL = new URL('./dmxopl/GENMIDI.op2', import.meta.url);

/** The General MIDI SoundFont: TimGM6mb (GPL-2), pinned to one commit and checked by its hash. */
const SF_COMMIT = '0c1f25dc3cdd2f9332118fa221a344eb8f6ee702';
export const SOUNDFONT = {
  key: 'soundfont:TimGM6mb',
  size: 5969788,
  sha256: 'c5378b62028c920cb11e4803327983fee2f2cdff5dc89c708e39da417e51c854',
  urls: [
    `https://raw.githubusercontent.com/musescore/musescore-old/${SF_COMMIT}/mscore/share/sound/TimGM6mb.sf2`,
    `https://cdn.jsdelivr.net/gh/musescore/musescore-old@${SF_COMMIT}/mscore/share/sound/TimGM6mb.sf2`,
  ],
};

// Phones and tablets: fewer voices and no reverb or chorus (SoundFont synthesis costs CPU).
const LOW_END = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const VOICES = LOW_END ? 32 : 64;
// TimGM6mb at full volume is about 10 dB louder than Crispy's OPL music: level them.
const GM_GAIN = 0.35;
const LIB = '../vendor/spessasynth/spessasynth_lib.min.js';
const WORKLET = '../vendor/spessasynth/spessasynth_processor.min.js';

/** Engine config variables for a synth choice (src/engine/config.js). */
export function musicVars(choice) {
  const synth = choice === 'gm' && !gm.ready ? 'opl3' : choice;    // (General MIDI waits for its SoundFont)
  return {
    snd_musicdevice: synth === 'gm' ? 8 : 3,
    snd_dmxoption: JSON.stringify(synth === 'opl2' ? '' : '-opl3'),
    sharedoom_genmidi: JSON.stringify(synth === 'dmxopl' ? GENMIDI_PATH : ''),
  };
}

let genmidi = null;
/** Files every engine gets: the DMXOPL3 bank, so the synth can change while a game runs. */
export async function musicFiles() {
  genmidi ??= fetch(fileUrl(GENMIDI_URL)).then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => b && new Uint8Array(b)).catch(() => null);
  const bytes = await genmidi;
  if (!bytes) genmidi = null;
  return bytes ? [{ path: GENMIDI_PATH, bytes }] : [];
}

async function sha256(buf) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function download(url, onProgress) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const total = SOUNDFONT.size;
  if (!r.body) return new Uint8Array(await r.arrayBuffer());
  const reader = r.body.getReader();
  const out = new Uint8Array(total);
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.length > total) throw new Error('the SoundFont is bigger than expected');
    out.set(value, got);
    got += value.length;
    onProgress(got / total);
  }
  if (got !== total) throw new Error('the download was cut short');
  return out;
}

// A module path through the page's import map (the published site names every file by its hash).
const resolve = (p) => { try { return import.meta.resolve(p); } catch { return new URL(p, import.meta.url).href; } };

class GeneralMidi {
  state = 'off';          // off | loading | ready | failed
  progress = 0;           // download, 0..1
  error = '';
  notes = 0;              // note-ons played (tests)
  listeners = new Set();
  ctx = null; synth = null; seq = null; gain = null;
  song = false;           // a song was started (and not stopped)
  looping = false;
  enginePaused = false;
  volume = GM_GAIN / 2;

  get ready() { return this.state === 'ready'; }

  changed() { for (const f of this.listeners) { try { f(this); } catch (e) { console.warn(e); } } }

  /** Get the SoundFont (cache or network) and start the synthesizer. Resolves true when ready. */
  load() {
    if (this.ready) return Promise.resolve(true);
    if (this.loading) return this.loading;
    this.state = 'loading';
    this.progress = 0;
    this.error = '';
    this.changed();
    this.loading = this.start().then(() => {
      this.state = 'ready';
      this.changed();
      return true;
    }, (e) => {
      console.warn('General MIDI:', e);
      this.state = 'failed';
      this.error = e?.message || String(e);
      this.changed();
      return false;
    }).finally(() => { this.loading = null; });
    return this.loading;
  }

  /** True if the SoundFont is already kept in this browser. */
  async cached() {
    try { return !!(await (await cacheStore()).get(SOUNDFONT.key)); } catch { return false; }
  }

  async soundFont() {
    try {
      const kept = await (await cacheStore()).get(SOUNDFONT.key);
      if (kept) return kept instanceof ArrayBuffer ? kept : kept.buffer;
    } catch { /* no storage: download */ }
    let last = null;
    for (const url of SOUNDFONT.urls) {
      try {
        const bytes = await download(url, (p) => { this.progress = p; this.changed(); });
        if ((await sha256(bytes)) !== SOUNDFONT.sha256) throw new Error('the SoundFont did not match its checksum');
        try { await (await cacheStore()).put(SOUNDFONT.key, bytes.buffer); } catch (e) { console.warn('SoundFont not kept:', e); }
        return bytes.buffer;
      } catch (e) {
        last = e;
        this.progress = 0;
      }
    }
    throw last || new Error('no source');
  }

  async start() {
    const [bank, lib] = await Promise.all([this.soundFont(), import(LIB)]);
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC({ latencyHint: 'playback' });
    const resume = () => ctx.state === 'suspended' && ctx.resume().catch(() => {});
    for (const ev of ['pointerdown', 'keydown', 'touchend']) window.addEventListener(ev, resume, { capture: true });
    resume();
    await ctx.audioWorklet.addModule(resolve(WORKLET));
    const synth = new lib.WorkletSynthesizer(ctx);
    await synth.isReady;
    await synth.soundBankManager.addSoundBank(bank.slice(0), 'main');
    synth.setSystemParameter('voiceCap', VOICES);
    if (LOW_END) synth.setSystemParameter('effectsEnabled', false);
    synth.eventHandler.addEvent('noteOn', 'sharedoom', () => { this.notes++; });
    const gain = ctx.createGain();
    gain.gain.value = this.volume;
    synth.connect(gain);
    gain.connect(ctx.destination);
    Object.assign(this, { ctx, synth, gain, seq: new lib.Sequencer(synth) });
  }

  /** Stop the notes (an engine stopped or switched synth). */
  stop() {
    this.song = false;
    if (!this.seq) return;
    try { this.seq.pause(); this.synth.stopAll(true); } catch (e) { console.warn(e); }
  }

  /** Calls from the engine (engine/web/sd_music.c). */
  handle(cmd, data, arg) {
    if (cmd === 0) return this.ready ? 1 : 0;                  // init
    if (!this.ready) return 0;
    switch (cmd) {
      case 1: this.stop(); break;                               // shutdown
      case 2:                                                   // volume 0..127
        this.volume = (Math.max(0, Math.min(127, arg)) / 127) * GM_GAIN;
        this.gain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
        break;
      case 3: this.enginePaused = true; if (this.song) this.seq.pause(); break;
      case 4: this.enginePaused = false; if (this.song && !this.seq.isFinished) this.seq.play(); break;
      case 5:                                                   // play (a MIDI file), arg: looping
        this.synth.stopAll(true);
        this.seq.loadNewSongList([{ binary: data.buffer, fileName: 'music.mid' }]);
        this.seq.loopCount = arg ? Infinity : 0;
        this.looping = !!arg;
        this.song = true;
        this.enginePaused = false;
        this.seq.play();
        break;
      case 6: this.stop(); break;                               // stop
      case 7: return this.song && (this.looping || !this.seq.isFinished) ? 1 : 0;
      default: break;
    }
    return 0;
  }
}

export const gm = new GeneralMidi();
