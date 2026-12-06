"""Music synths (Options > Sound > Music synth): every choice plays music.

    "C:/Program Files/Python313/python.exe" tools/verify/music.py [--verbose]

Headless Chromium only (browser.py: nolock.js on every page). Its own static
server on SHAREDOOM_TEST_PORT (8790). An analyser is tapped in front of every
AudioContext's output, so the test hears what the page plays.

- The setting defaults to OPL3, old saved settings get OPL3, bad values too.
- OPL3, OPL2 and OPL3 (DMXOPL): a Doom Shareware game plays music from the
  engine's audio (effects muted), the engine reports the mode / the bank, the
  music goes on while the shell's pause menu is open, and the synth changes
  live inside the game.
- General MIDI: the SoundFont download is mocked (route interception) with a
  tiny SoundFont made here (a looped sine for every program and the drum kit);
  the first source fails, so the second is used. Asked before downloading;
  then the game's song reaches the synth (note-ons) and the synth's output is
  not silent while the engine's own is; Music volume 0 silences it; the shell's
  pause behaves as with OPL; stopping the engine stops its notes; a reload keeps
  the choice and loads the SoundFont from IndexedDB with the network cut off;
  switching back to OPL3 is live. A failed download falls back to OPL3 with a
  message.
"""
import argparse
import functools
import hashlib
import http.server
import os
import struct
import sys
import threading
import time

from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from browser import launch, new_page  # noqa: E402
from smoke import Quiet, ROOT, PORT  # noqa: E402

failures = []


def check(cond, what, info=''):
    print(('PASS ' if cond else 'FAIL ') + what + (f'  ({info})' if info != '' else ''), flush=True)
    if not cond:
        failures.append(what)


# ---- a tiny General MIDI SoundFont ----------------------------------------

def chunk(cid, data):
    data = bytes(data)
    pad = b'\0' if len(data) % 2 else b''
    return cid + struct.pack('<I', len(data)) + data + pad


def name20(s):
    return s.encode()[:19].ljust(20, b'\0')


def tiny_soundfont():
    """A valid SF2: one looped 441 Hz sine sample, one instrument, presets 0-127 and drums."""
    import math
    rate, length = 44100, 4410                          # 100 whole periods: a seamless loop
    smpl = b''.join(struct.pack('<h', int(12000 * math.sin(2 * math.pi * i / 100))) for i in range(length))
    smpl += b'\0' * 92                                  # 46 zero samples after each sample
    info = b'INFO' + chunk(b'ifil', struct.pack('<HH', 2, 1)) + chunk(b'isng', b'EMU8000\0') + chunk(b'INAM', b'ShareDoom test\0\0')
    sdta = b'sdta' + chunk(b'smpl', smpl)
    presets = [(p, 0) for p in range(128)] + [(0, 128)]
    phdr = b''.join(name20(f'P{b}:{p}') + struct.pack('<HHHIII', p, b, i, 0, 0, 0) for i, (p, b) in enumerate(presets))
    phdr += name20('EOP') + struct.pack('<HHHIII', 0, 0, len(presets), 0, 0, 0)
    pbag = b''.join(struct.pack('<HH', i, 0) for i in range(len(presets) + 1))
    pmod = b'\0' * 10
    pgen = b''.join(struct.pack('<HH', 41, 0) for _ in presets) + b'\0' * 4        # instrument 0
    inst = name20('sine') + struct.pack('<H', 0) + name20('EOI') + struct.pack('<H', 1)
    ibag = struct.pack('<HH', 0, 0) + struct.pack('<HH', 2, 0)
    imod = b'\0' * 10
    igen = struct.pack('<HH', 54, 1) + struct.pack('<HH', 53, 0) + b'\0' * 4        # loop, sample 0
    shdr = name20('sine') + struct.pack('<IIIIIBbHH', 0, length, 0, length, rate, 69, 0, 0, 1)
    shdr += name20('EOS') + b'\0' * 26
    pdta = b'pdta' + b''.join(chunk(c, d) for c, d in [(b'phdr', phdr), (b'pbag', pbag), (b'pmod', pmod), (b'pgen', pgen),
                                                          (b'inst', inst), (b'ibag', ibag), (b'imod', imod), (b'igen', igen), (b'shdr', shdr)])
    body = b'sfbk' + chunk(b'LIST', info) + chunk(b'LIST', sdta) + chunk(b'LIST', pdta)
    return b'RIFF' + struct.pack('<I', len(body)) + body


# ---- in the page --------------------------------------------------------------

# An analyser in front of every AudioContext's output (before any page script).
TAP = r"""
(() => {
  const taps = window.__taps = [];
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (dest, ...rest) {
    if (dest instanceof AudioDestinationNode) {
      let t = taps.find((x) => x.ctx === dest.context);
      if (!t) {
        const an = dest.context.createAnalyser();
        an.fftSize = 2048;
        connect.call(an, dest);
        t = { ctx: dest.context, an };
        taps.push(t);
      }
      connect.call(this, t.an, ...rest);
      return dest;
    }
    return connect.call(this, dest, ...rest);
  };
  // Loudest RMS over ms, from the General MIDI synth ('gm') or the engines ('engine').
  window.__level = async (which, ms = 1200) => {
    const gm = window.__shell?.music?.ctx;
    const buf = new Float32Array(2048);
    let max = 0;
    for (const end = performance.now() + ms; performance.now() < end;) {
      for (const t of taps) {
        if (t.ctx.state === 'closed' || (which === 'gm') !== (t.ctx === gm)) continue;
        t.an.getFloatTimeDomainData(buf);
        let s = 0;
        for (const v of buf) s += v * v;
        max = Math.max(max, Math.sqrt(s / buf.length));
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    return max;
  };
})();
"""

HELPERS = r"""
window.__w = (ms) => new Promise((r) => setTimeout(r, ms));
window.__until = async (f, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; await __w(100)) if (f()) return true; return false; };
window.__game = async () => {
  const c = await import('/src/shell/catalog.js');
  __shell.menu.reset(__shell.menu.stack[0]);
  __shell.startGame(c.IWADS[0], c.IWADS[0].episodes[0], 2);
  await __until(() => __shell.engine && __shell.engine.running && __shell.state === 'game');
  await __w(2500);
};
window.__log = (re) => (__shell.engine?.log || []).filter((l) => re.test(l));
window.__set = async (patch) => { (await import('/src/shell/settings.js')).update(patch); };
"""

SILENT_START = "async () => { await __set({ sfxVolume: 0, uiSounds: false, musicVolume: 8 }); }"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--verbose', action='store_true')
    a = ap.parse_args()
    sf2 = tiny_soundfont()
    sf2_hash = hashlib.sha256(sf2).hexdigest()

    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{PORT}/index.html?test'
    hits = {'raw': 0, 'cdn': 0}

    def route_ok(route):
        # the first source (GitHub raw) fails, the second (jsDelivr) has the file
        url = route.request.url
        if 'raw.githubusercontent.com' in url:
            hits['raw'] += 1
            route.abort()
        elif 'cdn.jsdelivr.net' in url:
            hits['cdn'] += 1
            route.fulfill(status=200, body=sf2, headers={'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/octet-stream'})
        else:
            route.abort()

    def open_page(b):
        page = new_page(b, viewport={'width': 1000, 'height': 700})
        page.add_init_script(TAP)
        page.add_init_script(HELPERS)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        if a.verbose:
            page.on('console', lambda m: print('   console:', m.text[:200], flush=True))
        # nothing may leave the machine: every other site is cut off unless a test routes it
        page.route(lambda u: not u.startswith(f'http://127.0.0.1:{PORT}/'), lambda r: r.abort())
        return page, errors

    def boot(page):
        page.goto(base)
        page.wait_for_function('window.__shell !== undefined && __shell.engine && __shell.engine.running', timeout=60000)
        page.evaluate(SILENT_START)

    def mock_hash(page):
        page.evaluate("async ([size, hash]) => { const m = await import('/src/engine/music.js'); m.SOUNDFONT.size = size; m.SOUNDFONT.sha256 = hash; }",
                      [len(sf2), sf2_hash])

    with sync_playwright() as p:
        b = launch(p)
        page, errors = open_page(b)
        boot(page)

        # ---- the setting ---------------------------------------------------
        r = page.evaluate("""async () => {
          const s = await import('/src/shell/settings.js');
          return { now: s.settings.musicSynth, def: s.DEFAULTS.musicSynth, old: s.validate({ version: 3, musicVolume: 5 }).musicSynth,
                   bad: s.validate({ musicSynth: 'adlib' }).musicSynth, keep: s.validate({ musicSynth: 'dmxopl' }).musicSynth };
        }""")
        check(r['now'] == 'opl3' and r['def'] == 'opl3', 'Music synth defaults to OPL3', r)
        check(r['old'] == 'opl3' and r['bad'] == 'opl3' and r['keep'] == 'dmxopl', 'older and bad saved settings load as OPL3', r)
        labels = page.evaluate("""() => { __shell.menu.push(__shell.screens.sound()); const it = __shell.menu.items.find((i) => i.label === 'Music synth');
          const o = it && it.options.map((x) => x[1]).join(' / '); __shell.menu.pop(); return o; }""")
        check(labels == 'OPL3 / OPL2 / OPL3 (DMXOPL) / General MIDI', 'Sound screen: Music synth options', labels)

        # ---- OPL synths ------------------------------------------------------
        for synth, logline in [('opl3', 'OPL3 mode'), ('opl2', 'OPL2 mode'), ('dmxopl', 'instruments from /sharedoom/dmxopl3.op2')]:
            page.evaluate(f"() => __set({{ musicSynth: '{synth}' }})")
            page.evaluate('() => __game()')
            r = page.evaluate(f"""async () => ({{ dev: __shell.engine.getVar('snd_musicdevice'), log: __log(/{logline.replace('/', '\\/')}/).length,
              opl3: __log(/OPL3 mode/).length, level: await __level('engine') }})""")
            ok_mode = r['log'] > 0 and (synth == 'opl2' or r['opl3'] > 0) and r['dev'] == 3
            check(ok_mode, f'{synth}: engine plays OPL ({logline})', r)
            check(r['level'] > 0.003, f'{synth}: music is heard in a game (effects muted)', round(r['level'], 4))
        # the shell's pause: OPL music goes on (as before this change)
        lv = page.evaluate("async () => { __shell.pause(); await __w(300); const l = await __level('engine'); __shell.resume(); return l; }")
        check(lv > 0.003, 'OPL: music goes on behind the pause menu', round(lv, 4))
        # live: DMXOPL -> OPL2 inside the game (no restart)
        r = page.evaluate("""async () => { const e = __shell.engine; const n = __log(/OPL2 mode/).length; await __set({ musicSynth: 'opl2' }); await __w(1500);
          return { same: e === __shell.engine, more: __log(/OPL2 mode/).length > n, level: await __level('engine') }; }""")
        check(r['same'] and r['more'] and r['level'] > 0.003, 'OPL synth changes live in a game', r)
        page.evaluate("() => __shell.quitToTitle()")

        # ---- General MIDI ---------------------------------------------------
        page.route('**/TimGM6mb.sf2', route_ok)
        mock_hash(page)
        r = page.evaluate("""async () => {
          __shell.menu.reset(__shell.menu.stack[0]);
          __shell.menu.push(__shell.screens.sound());
          const it = __shell.menu.items.find((i) => i.label === 'Music synth');
          it.set('gm');
          await __until(() => __shell.menu.screen.title === 'General MIDI');
          const asked = __shell.menu.screen.title === 'General MIDI' && __shell.music.state === 'off';
          __shell.menu.items.find((i) => i.label === 'Download').run();
          const ready = await __until(() => __shell.music.ready, 30000);
          const s = await import('/src/shell/settings.js');
          return { asked, ready, setting: s.settings.musicSynth, state: __shell.music.state, error: __shell.music.error };
        }""")
        check(r['asked'], 'General MIDI asks before downloading the SoundFont', r)
        check(r['ready'] and r['setting'] == 'gm', 'SoundFont downloaded (second source after the first failed)', {**r, **hits})
        check(hits['raw'] >= 1 and hits['cdn'] == 1, 'no real download: both sources mocked', hits)
        page.evaluate('() => __game()')
        r = page.evaluate("""async () => { const m = __shell.music, n = m.notes; await __w(1500);
          return { dev: __shell.engine.getVar('snd_musicdevice'), notes: m.notes - n, gm: await __level('gm'), engine: await __level('engine') }; }""")
        check(r['dev'] == 8, 'General MIDI: the engine uses the web music module', r['dev'])
        check(r['notes'] > 0, 'General MIDI: the synth gets the song\'s notes', r['notes'])
        check(r['gm'] > 0.003 and r['engine'] < 0.001, 'General MIDI: the synth is heard, OPL is not', r)
        r = page.evaluate("""async () => { await __set({ musicVolume: 0 }); await __w(400); const off = await __level('gm', 800);
          await __set({ musicVolume: 8 }); await __w(400); return { off, on: await __level('gm', 800) }; }""")
        check(r['off'] < 0.001 and r['on'] > 0.003, 'General MIDI follows the Music volume', r)
        r = page.evaluate("""async () => { const m = __shell.music; __shell.pause(); await __w(300); const n = m.notes; const l = await __level('gm');
          const out = { notes: m.notes - n, level: l }; __shell.resume(); return out; }""")
        check(r['level'] > 0.003, 'General MIDI goes on behind the pause menu, like OPL', r)
        r = page.evaluate("""async () => { const m = __shell.music; __shell.engine.stop(); await __w(800);
          const out = { song: m.song, level: await __level('gm', 600) }; __shell.quitToTitle(); return out; }""")
        check(not r['song'] and r['level'] < 0.001, 'stopping the engine stops the synth\'s notes', r)
        r = page.evaluate("""async () => { await __until(() => __shell.engine && __shell.engine.running && __shell.state === 'title'); const m = __shell.music, n = m.notes;
          await __w(2500); return { notes: m.notes - n, level: await __level('gm') }; }""")
        check(r['notes'] > 0 and r['level'] > 0.003, 'a fresh engine (title) plays through the synth again', r)

        # persistence: a reload keeps General MIDI; the SoundFont comes from IndexedDB, the network cut off
        page.unroute('**/TimGM6mb.sf2')
        before = dict(hits)
        page.reload()
        page.wait_for_function('window.__shell !== undefined && __shell.engine && __shell.engine.running', timeout=60000)
        page.evaluate(SILENT_START)
        mock_hash(page)
        r = page.evaluate("""async () => { const s = await import('/src/shell/settings.js'); const ready = await __until(() => __shell.music.state !== 'loading' && __shell.music.state !== 'off', 30000);
          return { setting: s.settings.musicSynth, state: __shell.music.state, error: __shell.music.error }; }""")
        check(r['setting'] == 'gm', 'the choice is kept across a reload', r)
        check(r['state'] == 'ready' and hits == before, 'the SoundFont loads from the browser cache (no network)', r)
        page.evaluate('() => __game()')
        r = page.evaluate("""async () => { const m = __shell.music, n = m.notes; await __w(1200);
          const gmOn = { dev: __shell.engine.getVar('snd_musicdevice'), notes: m.notes - n };
          await __set({ musicSynth: 'opl3' }); await __w(1500);
          return { gmOn, dev: __shell.engine.getVar('snd_musicdevice'), gm: await __level('gm'), engine: await __level('engine') }; }""")
        check(r['gmOn']['dev'] == 8 and r['gmOn']['notes'] > 0, 'after the reload a game plays General MIDI', r['gmOn'])
        check(r['dev'] == 3 and r['gm'] < 0.001 and r['engine'] > 0.003, 'General MIDI -> OPL3 live in a game', r)
        page.close()

        # ---- a failed download: back to OPL3, with a message -----------------
        page2, errors2 = open_page(b)
        boot(page2)
        r = page2.evaluate("""async () => {
          __shell.menu.push(__shell.screens.sound());
          __shell.menu.items.find((i) => i.label === 'Music synth').set('gm');
          await __until(() => __shell.menu.screen.title === 'General MIDI');
          __shell.menu.items.find((i) => i.label === 'Download').run();
          await __until(() => __shell.music.state === 'failed', 30000);
          await __w(300);
          const s = await import('/src/shell/settings.js');
          return { state: __shell.music.state, setting: s.settings.musicSynth, title: __shell.menu.screen.title,
                   text: JSON.stringify(__shell.menu.items.map((i) => i.lines || i.text || i.label)),
                   dev: __shell.engine.getVar('snd_musicdevice') };
        }""")
        check(r['state'] == 'failed' and r['setting'] == 'opl3' and r['dev'] == 3 and 'could not be downloaded' in r['text'],
              'a failed SoundFont download falls back to OPL3 with a message', r)
        page2.close()
        errors += errors2
        check(not errors, 'no page errors', errors[:3])
        b.close()
    srv.shutdown()
    print('music: ' + ('all passed' if not failures else f'{len(failures)} failed'))
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
