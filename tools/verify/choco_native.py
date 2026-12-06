"""Native Chocolate/Crispy interop checks for chocolate.py (needs CHOCO_BIN).

- syn_compare: for each bundled IWAD, the SYN connect data and the server's query answer when
  ShareDoom is the first client equal a native chocolate-doom's (a UDP spy between client and a
  fresh crispy-server decodes the packets).
- controller_native_play: ShareDoom controls a FreeDM lobby, a native client joins (and sees the
  same WAD checksum), the game runs >= 60 s with ShareDoom moving, turning, firing at the native.
- native_host_play: a native non-dedicated host (FreeDM, autostart at 3 nodes); two ShareDoom
  pages join with the default IWAD pick (Freedoom 2, same game type), switch to FreeDM by the
  controller's WAD checksum, and fight >= 60 s. No consistency failure on the native host.
- wrong_wads_leave: a native host with a PWAD ShareDoom cannot match: the page leaves before the
  game can start, with a plain message.
"""
import os, re, shutil, socket, struct, subprocess, threading, time


# ---- driven native clients (tools/verify/sdlinput) --------------------------------------------
VCVARS = os.environ.get('VCVARS32', r'C:\BuildTools\VC\Auxiliary\Build\vcvars32.bat')
SDLINPUT = os.path.join(os.path.dirname(__file__), 'sdlinput')


def driven_client(exe):
    """A copy of a native client whose SDL2.dll is the input proxy (built once per SDL2.dll):
    <CHOCO_BIN>/driven/<exe folder>/. Returns the copied exe's path, or None (no MSVC)."""
    src = os.path.dirname(exe)
    dst = os.path.join(os.path.dirname(src), 'driven', os.path.basename(src))
    out = os.path.join(dst, os.path.basename(exe))
    if os.path.exists(out) and os.path.exists(os.path.join(dst, 'sdlinput.ok')):
        return out
    os.makedirs(dst, exist_ok=True)
    for f in os.listdir(src):
        if f.lower().endswith(('.exe', '.dll')) and f.lower() != 'sdl2.dll':
            shutil.copy2(os.path.join(src, f), dst)
    shutil.copy2(os.path.join(src, 'SDL2.dll'), os.path.join(dst, 'SDL2_real.dll'))
    bindir = os.path.join(os.path.dirname(VCVARS), '..', '..', 'Tools', 'MSVC')
    dumpbin = None
    for root, _, files in os.walk(bindir):
        if 'dumpbin.exe' in files and root.lower().endswith(os.path.join('hostx64', 'x86')):
            dumpbin = os.path.join(root, 'dumpbin.exe')
            break
    if not dumpbin or not os.path.exists(VCVARS):
        return None
    exports = subprocess.run([dumpbin, '/exports', os.path.join(dst, 'SDL2_real.dll')], capture_output=True, text=True).stdout
    names = re.findall(r'^\s+\d+\s+[0-9A-F]+\s+[0-9A-F]{8}\s+(\w+)\s*$', exports, re.M)
    with open(os.path.join(dst, 'forwards.h'), 'w') as d:
        for n in names:
            if n != 'SDL_PollEvent':
                d.write(f'#pragma comment(linker, "/export:{n}=SDL2_real.{n}")\n')
    shutil.copy2(os.path.join(SDLINPUT, 'sdlinput.c'), dst)
    r = subprocess.run(f'"{VCVARS}" >nul && cl /nologo /O2 /LD sdlinput.c /link /OUT:SDL2.dll',
                       cwd=dst, shell=True, capture_output=True, text=True)
    if r.returncode or not os.path.exists(os.path.join(dst, 'SDL2.dll')):
        print('  (sdlinput build failed)', r.stdout[-400:], r.stderr[-400:])
        return None
    open(os.path.join(dst, 'sdlinput.ok'), 'w').close()
    return out


def _rstr(b, p):
    e = b.index(0, p)
    return b[p:e].decode('latin1'), e + 1


def _read_diff(b, p, lowres=False):
    """NET_ReadTiccmdDiff -> (fields dict of what changed, new p)."""
    fl = b[p]; p += 1
    d = {}
    if fl & 1: d['fwd'] = struct.unpack('b', b[p:p + 1])[0]; p += 1
    if fl & 2: d['side'] = struct.unpack('b', b[p:p + 1])[0]; p += 1
    if fl & 4:
        if lowres: d['turn'] = struct.unpack('b', b[p:p + 1])[0] * 256; p += 1
        else: d['turn'] = struct.unpack('>h', b[p:p + 2])[0]; p += 2
    if fl & 8: d['buttons'] = b[p]; p += 1
    if fl & 16: d['cons'] = b[p]; p += 1
    if fl & 32: d['chat'] = b[p]; p += 1
    if fl & 64: d['lookfly'], d['arti'] = b[p], b[p + 1]; p += 2
    if fl & 128: d['buttons2'], d['inv'] = b[p], struct.unpack('>H', b[p + 1:p + 3])[0]; p += 3
    return fl, d, p


def _expand(seq_bytes):
    """Low-byte tic numbers in arrival order -> full numbers (resends included)."""
    out, hi, last = [], 0, None
    for v in seq_bytes:
        full = hi + v
        if last is not None:
            while full < last - 128: full += 256
            while full > last + 128: full -= 256
        out.append(full)
        last = max(last, full) if last is not None else full
        hi = (last // 256) * 256
    return out


def _rebuild(entries):
    """[(tic, fl, d)] -> {tic: cmd} applying diffs in tic order (first copy of each tic)."""
    seen = {}
    for tic, fl, d in entries:
        seen.setdefault(tic, (fl, d))
    cur = {'fwd': 0, 'side': 0, 'turn': 0, 'buttons': 0, 'cons': 0, 'chat': 0, 'lookfly': 0, 'arti': 0, 'buttons2': 0, 'inv': 0}
    out = {}
    for tic in sorted(seen):
        fl, d = seen[tic]
        cur = dict(cur, chat=0, arti=0, inv=0)
        cur.update(d)
        out[tic] = dict(cur)
    return out


def compare_streams(spy, sender, receiver, player):
    sent = spy.sent.get(sender, [])
    fwd = spy.fwd.get(receiver, [])
    a = _rebuild([(t, fl, d) for t, (_, fl, d) in zip(_expand([x[0] for x in sent]), sent)])
    rows = [(t, r[player]) for t, (_, r) in zip(_expand([x[0] for x in fwd]), fwd) if player in r]
    b = _rebuild([(t, fl, d) for t, (fl, d) in rows])
    common = sorted(set(a) & set(b))
    diffs = [(t, a[t], b[t]) for t in common if a[t] != b[t]]
    return {'sent tics': len(a), 'forwarded tics': len(b), 'common': len(common), 'first diffs': diffs[:4], 'n diffs': len(diffs)}


class UdpSpy:
    """127.0.0.1:lport -> 127.0.0.1:sport, one upstream socket per client; decodes packets."""

    def __init__(self, lport, sport):
        self.s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.s.bind(('127.0.0.1', lport))
        self.sport = sport
        self.ups = {}
        self.syn, self.wait, self.query = [], [], []
        self.cmds = {}
        self.gamestart = []
        self.fwd, self.sent = {}, {}
        self.stop = threading.Event()
        threading.Thread(target=self.run, daemon=True).start()

    def decode(self, b, frm, client):
        if len(b) < 2:
            return
        t = struct.unpack('>H', b[:2])[0]
        p = 2
        if t & 0x8000:
            t &= 0x7fff
            p += 1
        try:
            if t == 0 and frm == 'C':
                p += 4
                _, p = _rstr(b, p)
                n = b[p]; p += 1
                for _ in range(n):
                    _, p = _rstr(b, p)
                gm, mi, lr, dr, mx, fd = b[p:p + 6]; p += 6
                wad, deh = b[p:p + 20].hex(), b[p + 20:p + 40].hex()
                self.syn.append({'client': client, 'gamemode': gm, 'gamemission': mi, 'lowres_turn': lr, 'drone': dr,
                                 'max_players': mx, 'is_freedoom': fd, 'wad': wad, 'deh': deh})
            elif t == 4 and frm == 'S':
                np_ = b[p]; p += 6
                for _ in range(np_):
                    _, p = _rstr(b, p); _, p = _rstr(b, p)
                self.wait.append({'client': client, 'players': np_, 'wad': b[p:p + 20].hex(), 'is_freedoom': b[p + 40]})
            elif t == 5:
                self.gamestart.append({'from': frm, 'client': client, 'bytes': b[p:].hex(),
                                       'num_players': b[p + 18] if len(b) > p + 19 else None,
                                       'consoleplayer': struct.unpack('b', b[p + 19:p + 20])[0] if len(b) > p + 19 else None})
            elif t == 6 and frm == 'S':
                start, n = b[p], b[p + 1]; p += 2
                lst = self.fwd.setdefault(client, [])
                for k in range(n):
                    p += 2
                    bits = b[p]; p += 1
                    row = {}
                    for pl in range(8):
                        if bits & (1 << pl):
                            fl, d, p = _read_diff(b, p)
                            row[pl] = (fl, d)
                    lst.append(((start + k) & 0xff, row))
            elif t == 6 and frm == 'C':
                q = p + 1
                start2, n2 = b[q], b[q + 1]; q += 2
                lst = self.sent.setdefault(client, [])
                for k in range(n2):
                    q += 2
                    fl, d, q = _read_diff(b, q)
                    lst.append(((start2 + k) & 0xff, fl, d))
                p += 1
                start, n = b[p], b[p + 1]; p += 2
                st = self.cmds.setdefault(client, {'flags': {}, 'cons': [], 'fwd': set(), 'side': set(), 'buttons': set(), 'raven': set()})
                for _ in range(n):
                    p += 2
                    fl = b[p]; p += 1
                    st['flags'][fl] = st['flags'].get(fl, 0) + 1
                    if fl & 1: st['fwd'].add(struct.unpack('b', b[p:p + 1])[0]); p += 1
                    if fl & 2: st['side'].add(struct.unpack('b', b[p:p + 1])[0]); p += 1
                    if fl & 4: p += 2
                    if fl & 8: st['buttons'].add(b[p]); p += 1
                    if fl & 16: st['cons'].append(b[p]); p += 1
                    if fl & 32: p += 1
                    if fl & 64: st['raven'].add((b[p], b[p + 1])); p += 2
                    if fl & 128: p += 3
            elif t == 14:
                _, p = _rstr(b, p)
                st, npl, mx, gm, mi = b[p:p + 5]
                self.query.append({'state': st, 'players': npl, 'max': mx, 'gamemode': gm, 'gamemission': mi})
        except Exception:
            pass

    def run(self):
        import select
        while not self.stop.is_set():
            socks = [self.s] + list(self.ups.values())
            r, _, _ = select.select(socks, [], [], 0.3)
            for s in r:
                try:
                    data, addr = s.recvfrom(4096)
                except OSError:
                    continue
                if s is self.s:
                    if addr not in self.ups:
                        u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                        u.bind(('127.0.0.1', 0))
                        self.ups[addr] = u
                    self.decode(data, 'C', addr[1])
                    self.ups[addr].sendto(data, ('127.0.0.1', self.sport))
                else:
                    ca = next(a for a, u in self.ups.items() if u is s)
                    self.decode(data, 'S', ca[1])
                    self.s.sendto(data, ca)

    def ask(self):
        """A query through the spy: the server's answer is recorded."""
        q = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        q.settimeout(2)
        try:
            q.sendto(b'\x00\x0d', ('127.0.0.1', self.s.getsockname()[1]))
            q.recvfrom(999)
        except OSError:
            pass
        q.close()
        time.sleep(0.2)
        return self.query[-1] if self.query else None

    def close(self):
        self.stop.set()
        time.sleep(0.4)
        self.s.close()
        for u in self.ups.values():
            u.close()


ADD_AND_PICK = r"""
async ([addr]) => {
  const w = (ms) => new Promise((r) => setTimeout(r, ms));
  if (__shell.menu.screen.id !== 'choco-list') { while (__shell.menu.stack.length > 1 && __shell.menu.screen.id !== 'choco-list') __shell.menu.pop(); }
  if (__shell.menu.screen.id !== 'choco-list') { __shell.menu.push(__shell.onlineUI.multiplayer()); __item('choco-servers').run(); await w(400); }
  __shell.choco.st.rows.delete(addr);
  __shell.choco.st.addr = addr;
  __shell.menu.items.find((i) => i.label === 'Add').run();
  await __until(() => __shell.choco.st.rows.get(addr)?.info && __shell.menu.items.some((i) => i.addr === addr), 8000);
  __shell.menu.items.find((i) => i.addr === addr).run();
  await __until(() => ['choco-setup', 'choco-join', 'choco-msg'].includes(__shell.menu.screen.id), 5000);
  return __shell.menu.screen.id;
}
"""

SETUP_CONNECT = r"""
async ([iwad, mode]) => {
  __item('choco-iwad').set(iwad);
  if (__item('choco-mode')) {
    __item('choco-mode').set(mode); __item('choco-map').set(1); __item('choco-episode')?.set(1);
    for (const k of ['nomonsters', 'fast', 'respawn', 'avg', 'oldsync']) __item('choco-' + k).set(k === 'nomonsters' && !window.__monsters);
    for (const k of ['timer', 'dup', 'extratics', 'extra']) __item('choco-' + k).set('');
  }
  __run('choco-connect');
  const ok = await __until(() => __shell.choco.session?.wait?.got, 15000);
  return { ok, wait: __shell.choco.session?.wait };
}
"""

JOIN_DEFAULT = r"""
async () => {
  __run('choco-connect');
  await __until(() => __shell.choco.note || __shell.menu.screen.id === 'choco-msg' || __shell.choco.session?.wait?.wadOk, 25000);
  await __until(() => __shell.menu.screen.id === 'choco-msg' || (__shell.choco.session?.wait?.got && __shell.choco.session?.wait?.wadOk), 25000);
  return { screen: __shell.menu.screen.id, note: __shell.choco.note || '', wadOk: !!__shell.choco.session?.wait?.wadOk,
    iwad: __shell.choco.session?.choice?.label || '', msg: __shell.menu.screen.id === 'choco-msg' ? __shell.menu.items.map((i) => i.text || '').join(' ') : '' };
}
"""

FIGHT = r"""
async (secs) => {
  const w = (ms) => new Promise((r) => setTimeout(r, ms));
  const e = __shell.engine;
  const t0 = performance.now();
  let tick = 0, turned = 0;
  while (performance.now() - t0 < secs * 1000 && e.running) {
    if (window.__fwdonly) {
      if (window.__dbg && e.mod._sharedoom_player_mobj) { const q = e.mod._sharedoom_player_mobj(0) >> 2; (window.__trail ||= []).push([Array.from(e.mod.HEAP32.subarray(q, q + 17)), []]); }
      if (window.__fwdonly === 'mouse') { for (let j = 0; j < 6; j++) { e.mouseMove(30, 0); await w(30); } }
      if (window.__fwdonly === 'weapon') { window.__wn = ((window.__wn || 0) + 1) % 4; const n = 50 + window.__wn; e.key(true, n); await w(60); e.key(false, n); }
      if (window.__fwdonly === 'keyturn') { e.key(true, 0xae); await w(150); e.key(false, 0xae); }
      const k = window.__fwdonly === 'side' ? 0xbb : 0xad; e.key(true, k); await w(400); e.key(false, k); await w(200); continue;
    }
    const ns = Array.from(e.netStatus()), me = ns[2];
    if (window.__dbg && e.mod._sharedoom_player_mobj) {
      const pm = (i) => { const q = e.mod._sharedoom_player_mobj(i) >> 2; return Array.from(e.mod.HEAP32.subarray(q, q + 17)); };
      (window.__trail ||= []).push([pm(0), pm(1)]); if (window.__trail.length > 300) window.__trail.shift();
    }
    const ps = Array.from(e.playerStatus(0));
    let best = null, bd = 1e9;
    for (let i = 0; i < 4; i++) {
      const q = ns.slice(8 + 6 * i, 14 + 6 * i);
      if (i === me || !q[0] || q[3] <= 0 || (window.__target !== undefined && i !== window.__target)) continue;
      const d = Math.hypot(q[1] - ps[4], q[2] - ps[5]);
      if (d < bd) { bd = d; best = q; }
    }
    if (ps[1] !== 0) { e.key(true, 32); await w(60); e.key(false, 32); }            // dead: respawn
    else if (best) {
      const want = Math.atan2(best[2] - ps[5], best[1] - ps[4]) * 32768 / Math.PI;
      const diff = ((want - ps[6]) % 65536 + 65536 + 32768) % 65536 - 32768;
      const dx = Math.max(-120, Math.min(120, Math.round(-diff / 40)));
      if (dx) turned++;
      if (window.__keyturn) { if (dx) { const kk = dx > 0 ? 0xae : 0xac; e.key(true, kk); await w(Math.min(60, Math.abs(dx))); e.key(false, kk); } }
      else e.mouseMove(dx, 0);
      const k = tick % 40 < 28 ? 0xad : tick % 40 < 34 ? 0xbb : 0xbc;          // forward, strafe
      e.key(true, k); e.key(!window.__nofire && Math.abs(diff) < 3000, 0x9d);
      await w(30);
      e.key(false, k);
    } else {
      e.mouseMove(40, 0); e.key(true, 0xad); await w(30); e.key(false, 0xad);
    }
    if (++tick % 150 === 0 && !window.__noswitch) { const n = 50 + (tick / 150) % 4; e.key(true, n); await w(40); e.key(false, n); }
  }
  e.key(false, 0x9d);
  const sb = e.running ? e.scoreboard() : null;
  return { running: e.running, gametic: e.running ? e.netStatus()[4] : null, turned,
    frags: sb ? sb.players.map((p) => p.frags) : null, deaths: sb ? sb.players.map((p) => p.deaths) : null };
}
"""


def _native(choco, args, work, name, start, drive=None):
    """drive: None (idle), or {'seed': n, 'delay': ms, 'fire': 0|1} (needs a driven_client copy)."""
    env = dict(os.environ, SDL_VIDEODRIVER='dummy', SDL_AUDIODRIVER='dummy')
    if drive:
        env.update(SDLINPUT_SEED=str(drive.get('seed', 1)), SDLINPUT_DELAY_MS=str(drive.get('delay', 8000)),
                   SDLINPUT_FIRE=str(drive.get('fire', 1)))
    cfg = os.path.join(work, 'choco-native')
    os.makedirs(cfg, exist_ok=True)
    return start([choco, *args, '-nosound', '-nomusic', '-nograbmouse', '-window',
                  '-config', os.path.join(cfg, 'c.cfg'), '-extraconfig', os.path.join(cfg, 'x.cfg')],
                 cfg, os.path.join(work, f'choco-{name}.log'), env=env)


def _kill(p):
    try:
        p.kill()
        p.wait(5)
    except Exception:
        pass


def _log(work, name):
    try:
        return open(os.path.join(work, f'choco-{name}.log'), errors='replace').read()
    except OSError:
        return ''


SPY, SPORT = 2393, 2394
FIELDS = ('gamemode', 'gamemission', 'is_freedoom', 'wad', 'max_players', 'drone', 'lowres_turn')


def syn_compare(A, crispy, choco, wads, check, work, start, LEAVE):
    for iwad in ('freedm', 'freedoom2', 'freedoom1', 'doom1'):
        got = {}
        for who in ('native', 'sharedoom'):
            srv = start([crispy, '-privateserver', '-servername', 'Spy', '-port', str(SPORT)], os.path.dirname(crispy),
                        os.path.join(work, 'choco-spy-server.log'))
            spy = UdpSpy(SPY, SPORT)
            time.sleep(0.8)
            if who == 'native':
                n = _native(choco, ['-iwad', os.path.join(wads, iwad + '.wad'), '-connect', f'127.0.0.1:{SPY}'], work, 'syn', start)
                for _ in range(40):
                    if spy.syn and spy.wait:
                        break
                    time.sleep(0.25)
                q = spy.ask()
                _kill(n)
            else:
                A.evaluate(ADD_AND_PICK, [f'127.0.0.1:{SPY}'])
                A.evaluate(SETUP_CONNECT, ['b:' + iwad, 'dm'])
                q = spy.ask()
                A.evaluate(LEAVE)
            got[who] = {'syn': spy.syn[0] if spy.syn else None, 'query': q, 'wait': spy.wait[-1] if spy.wait else None}
            spy.close()
            _kill(srv)
        n, s = got['native'], got['sharedoom']
        same = bool(n['syn'] and s['syn']) and all(n['syn'][k] == s['syn'][k] for k in FIELDS) \
            and n['query'] and s['query'] and all(n['query'][k] == s['query'][k] for k in ('gamemode', 'gamemission', 'max', 'players')) \
            and n['wait'] and s['wait'] and n['wait']['wad'] == s['wait']['wad'] and n['wait']['is_freedoom'] == s['wait']['is_freedoom']
        info = {k: (n['syn'] or {}).get(k) for k in FIELDS}
        check(f'{iwad}: SYN, query and waiting data equal a native client\'s', same,
              {'native': n, 'sharedoom': s} if not same else {**info, 'query': (s['query'] or {})})


def controller_native_play(A, crispy, choco, wads, check, work, start, LEAVE, QUIT, secs=60, server='crispy', client=None):
    client = client or choco
    if server == 'crispy':
        srv = start([crispy, '-privateserver', '-servername', 'Spy', '-port', str(SPORT)], os.path.dirname(crispy),
                    os.path.join(work, 'choco-spy-server.log'))
    else:
        srv = start([choco, '-server', '-dedicated', '-privateserver', '-servername', 'Spy', '-port', str(SPORT)], os.path.dirname(choco),
                    os.path.join(work, 'choco-spy-server.log'))
    spy = UdpSpy(SPY, SPORT)
    time.sleep(0.8)
    try:
        A.evaluate(ADD_AND_PICK, [f'127.0.0.1:{SPY}'])
        r = A.evaluate(SETUP_CONNECT, ['b:freedm', os.environ.get('CHOCO_MODE', 'dm')])
        if not (r['ok'] and r['wait']['controller']):
            check('FreeDM lobby: ShareDoom controls it', False, r)
            return
        rec = (['-record', os.path.join(work, 'natdemo2'), '-longtics', '-netlog', os.path.join(work, 'native-net.log')] if os.environ.get('NATREC') else [])
        n = _native(client, ['-iwad', os.path.join(wads, 'freedm.wad'), '-connect', f'127.0.0.1:{SPY}', *rec], work, 'join-freedm', start,
                    drive={'seed': 3, 'delay': 9000, 'fire': 0} if 'driven' in client else None)
        ok = A.evaluate("async () => __until(() => __shell.choco.session?.wait?.numPlayers === 2, 20000)")
        mine = [x for x in spy.syn if x['wad']]
        native_wait = [x for x in spy.wait if mine and x['client'] == mine[-1]['client']]
        sees = bool(native_wait) and native_wait[-1]['wad'] == mine[-1]['wad']
        check('native client joins ShareDoom\'s FreeDM lobby, same WAD checksum', ok and sees,
              {'ok': ok, 'native_syn': mine[-1:] , 'native_wait': native_wait[-1:]})
        A.evaluate("() => __run('choco-start')")
        st = A.evaluate("async () => __until(() => __shell.choco.session?.started && __shell.engine?.netStatus()?.[4] > 10, 20000)")
        if os.environ.get('SD_IDLE'):
            t0 = time.time(); samples = []
            while time.time() - t0 < secs:
                s = A.evaluate("() => __shell.engine?.running ? Array.from(__shell.engine.netStatus()) : null")
                if not s: break
                samples.append((s[4], s[9], s[10], s[15], s[16])); time.sleep(2)
            print('  SD idle view (tic, p0 x, y, p1 x, y):', samples)
            res = {'running': bool(A.evaluate("() => !!__shell.engine?.running")), 'gametic': samples[-1][0] if samples else None}
        else:
            if os.environ.get('LATE'): time.sleep(float(os.environ['LATE']))
            res = A.evaluate(FIGHT, secs)
        alive = n.poll() is None
        if os.environ.get('CHOCO_DEBUG'): print('  RES', res, 'native alive', alive)
        if os.environ.get('CHOCO_DEBUG'):
            sd = [x['client'] for x in spy.syn if x['max_players']][:1]
            nat = [c for c in spy.fwd if not sd or c != sd[0]]
            demo = os.path.join(work, 'natdemo2.lmp')
            time.sleep(3)
            if sd and os.path.exists(demo):
                d = open(demo, 'rb').read()
                hdr, body = d[:13], d[13:]
                np_ = sum(hdr[9:13])
                tics = []
                i = 0
                while i + 5 * np_ <= len(body) and body[i] != 0x80:
                    row = []
                    for k in range(np_):
                        f, sd_, t, bt = struct.unpack('<bbhB', body[i:i + 5]); i += 5
                        row.append((f, sd_, t, bt))
                    tics.append(row)
                sent = spy.sent.get(sd[0], [])
                a = _rebuild([(t, fl, dd) for t, (_, fl, dd) in zip(_expand([x[0] for x in sent]), sent)])
                mism = [(t, (a[t]['fwd'], a[t]['side'], a[t]['turn'], a[t]['buttons']), tics[t][0]) for t in range(min(len(tics), len(a)))
                        if t in a and (a[t]['fwd'], a[t]['side'], a[t]['turn'], a[t]['buttons']) != tics[t][0]]
                print('  DEMO header', list(hdr), 'tics', len(tics), 'p0 mismatches vs sent:', len(mism), mism[:6])
                print('  DEMO p0 first firing tics:', [t for t, r in enumerate(tics) if r[0][3] & 1][:8], ' sent:', [t for t in sorted(a) if a[t]['buttons'] & 1][:8])
                print('  STREAM p0 (ours) as forwarded to native:', compare_streams(spy, sd[0], nat[0], 0))
                fw = spy.fwd.get(nat[0], [])
                tics = _expand([x[0] for x in fw])
                print('  FWD to native, first rows (tic, players):', [(t, sorted(r)) for t, (_, r) in list(zip(tics, fw))[:12]])
                print('  FWD rows without p0:', [(t, sorted(r)) for t, (_, r) in zip(tics, fw) if 0 not in r][:12])
                sent = spy.sent.get(sd[0], [])
                a = _rebuild([(t, fl, d) for t, (_, fl, d) in zip(_expand([x[0] for x in sent]), sent)])
                trail = A.evaluate('() => (window.__trail || []).map((r) => [r[0][16], r[0][3] >>> 0])')
                out = []
                for g, ang in trail[::max(1, len(trail) // 12)]:
                    turns = sum(a[t]['turn'] for t in a if t < g)
                    out.append((g, hex(ang), hex((ang - (turns << 16)) & 0xffffffff)))
                print('  ANGLE (tic, our angle, our angle minus every sent turn = spawn angle?):', out)
            print('  GAMESTART', spy.gamestart[:6])
            for c, st in spy.cmds.items():
                print('  cmds from', c, {k: (sorted(v)[:20] if isinstance(v, set) else v if isinstance(v, dict) else v[-30:]) for k, v in st.items()})
        log = _log(work, 'join-freedm')
        check(f'ShareDoom controller + native {os.path.basename(client)} via {server}-server: {secs} s moving, turning, firing, no consistency failure',
              st and res['running'] and alive and 'consisten' not in log.lower(),
              {'res': res, 'native alive': alive, 'log': log[-300:]})
        A.evaluate(QUIT)
        _kill(n)
    finally:
        spy.close()
        _kill(srv)


def native_host_play(A, B, choco, wads, check, work, start, QUIT, secs=60):
    host = _native(choco, ['-iwad', os.path.join(wads, 'freedm.wad'), '-server', '-privateserver', '-port', '2396',
                           '-deathmatch', '-warp', '1', '-nodes', '3'], work, 'host-freedm', start)
    time.sleep(2)
    try:
        rs = []
        for pg in (A, B):
            scr = pg.evaluate(ADD_AND_PICK, ['127.0.0.1:2396'])
            pg.evaluate("() => __item('choco-iwad').set('b:freedoom2')")      # same game type, other WADs
            r = pg.evaluate(JOIN_DEFAULT)
            r['screen0'] = scr
            rs.append(r)
        check('joining a FreeDM host with Freedoom 2 picked: switched to FreeDM by the WAD checksum',
              all(r['wadOk'] and 'FreeDM' in r['note'] for r in rs), rs)
        st = [pg.evaluate("async () => __until(() => __shell.choco.session?.started && __shell.engine?.netStatus()?.[4] > 10, 25000)") for pg in (A, B)]
        for pg in (A, B):
            pg.evaluate(f'() => {{ window.__fight = ({FIGHT})({secs}); return 1; }}')
        time.sleep(secs + 2)
        res = [pg.evaluate('() => window.__fight') for pg in (A, B)]
        alive = host.poll() is None
        log = _log(work, 'host-freedm')
        check(f'native host + 2 ShareDoom players: {secs} s fighting, no consistency failure',
              all(st) and all(r and r['running'] for r in res) and alive and 'consisten' not in log.lower(),
              {'started': st, 'res': res, 'host alive': alive, 'log': log[-300:]})
        print(f"  frags {res[0] and res[0]['frags']}, deaths {res[0] and res[0]['deaths']}, turning inputs {[r and r['turned'] for r in res]}")
        for pg in (A, B):
            pg.evaluate(QUIT)
    finally:
        _kill(host)


def wrong_wads_leave(A, choco, wads, root, check, work, start):
    host = _native(choco, ['-iwad', os.path.join(wads, 'freedm.wad'), '-file', os.path.join(wads, 'limewar.wad'), '-server',
                           '-privateserver', '-port', '2396', '-deathmatch', '-warp', '1', '-nodes', '2'], work, 'host-pwad', start)
    time.sleep(2)
    try:
        A.evaluate(ADD_AND_PICK, ['127.0.0.1:2396'])
        r = A.evaluate(JOIN_DEFAULT)
        time.sleep(1.5)
        alive = host.poll() is None
        check('no matching WADs: ShareDoom leaves before the game, with a message', r['screen'] == 'choco-msg'
              and 'differ' in r['msg'].lower() and alive and 'consisten' not in _log(work, 'host-pwad').lower(), r)
        A.evaluate("() => __shell.menu.pop()")
    finally:
        _kill(host)


# ---- the interop matrix: IWAD x native client x server setup ------------------------------------
# Each cell: the joiner connects (no IWAD/WAD refusal), the controller starts, ShareDoom moves,
# turns and fires (FIGHT) while the driven native client moves and turns (sdlinput), for `secs`;
# ShareDoom's game tic must keep pace (a native that hits an error stops the lockstep), the
# native must still run, and neither side may report a consistency failure.

BUNDLED = [  # id, file, native warp args, ShareDoom setup (episode, map, mode)
    ('doom1', 'doom1.wad', ['-warp', '1', '1'], (1, 1, 'coop')),
    ('freedoom1', 'freedoom1.wad', ['-warp', '2', '1'], (2, 1, 'coop')),
    ('freedoom2', 'freedoom2.wad', ['-warp', '01'], (1, 1, 'coop')),
    ('freedm', 'freedm.wad', ['-warp', '01', '-deathmatch'], (1, 1, 'dm')),
]
COMMERCIAL = [  # file name on the share, warp, setup
    ('doom', 'DOOM.WAD', ['-warp', '4', '1'], (4, 1, 'coop')),
    ('doom2', 'DOOM2.WAD', ['-warp', '01'], (1, 1, 'coop')),
    ('plutonia', 'PLUTONIA.WAD', ['-warp', '01'], (1, 1, 'coop')),
    ('tnt', 'TNT.WAD', ['-warp', '01'], (1, 1, 'coop')),
]

SETUP_CELL = r"""
async ([iwad, ep, map, mode]) => {
  __item('choco-iwad').set(iwad);
  __shell.menu.render();
  if (__item('choco-mode')) {
    __item('choco-episode')?.set(ep);
    __item('choco-map').set(map);
    __item('choco-mode').set(mode);
    __item('choco-skill').set(2);
    for (const k of ['nomonsters', 'fast', 'respawn', 'avg', 'oldsync']) __item('choco-' + k).set(false);
    for (const k of ['timer', 'dup', 'extratics', 'extra']) __item('choco-' + k).set('');
  }
  __run('choco-connect');
  const ok = await __until(() => __shell.choco.session?.wait?.got || __shell.menu.screen.id === 'choco-msg', 20000);
  return { ok: !!__shell.choco.session?.wait?.got, wait: __shell.choco.session?.wait || null,
    msg: __shell.menu.screen.id === 'choco-msg' ? __shell.menu.items.map((i) => i.text || '').join(' ') : '' };
}
"""

UPLOAD = r"""
async ([url, name]) => {
  const { library } = await import('/src/wads/library.js');
  await library.ready();
  try {
    const b = await (await fetch(url)).arrayBuffer();
    const e = await library.addFile(new File([b], name));
    return { sha1: e.sha1, game: e.game, kind: e.kind };
  } catch (err) { return { error: err.text || err.message || String(err) }; }
}
"""


def _tail(work, name, n=200):
    return _log(work, name)[-n:].replace('\n', ' ')


def run_cell(A, iwad, client, setup, crispy, work, start, LEAVE, QUIT, secs, LIST):
    """One matrix cell; returns (ok, reason)."""
    wid, nfile, warp, (ep, mp, mode), sdvalue = iwad
    drive = {'seed': hash((wid, os.path.basename(client), setup)) & 0xffff, 'delay': 3000, 'fire': 0}
    procs = []
    addr = f'127.0.0.1:{SPORT}' if setup != 'native-host' else '127.0.0.1:2396'
    logname = f'cell-{wid}-{os.path.splitext(os.path.basename(client))[0]}-{setup}'
    try:
        if setup != 'native-host':
            procs.append(start([crispy, '-privateserver', '-servername', 'Cell', '-port', str(SPORT)], os.path.dirname(crispy),
                               os.path.join(work, 'choco-cell-server.log')))
            time.sleep(0.8)
        if setup == 'sd-ctrl':
            A.evaluate(LIST)
            scr = A.evaluate(ADD_AND_PICK, [addr])
            if scr == 'choco-msg':
                A.evaluate('() => __shell.menu.pop()'); time.sleep(2); scr = A.evaluate(ADD_AND_PICK, [addr])
            if scr != 'choco-setup':
                return False, f'setup screen not shown ({scr})'
            r = A.evaluate(SETUP_CELL, [sdvalue, ep, mp, mode])
            if not r['ok'] or not r['wait']['controller']:
                return False, 'ShareDoom not controller: ' + (r['msg'] or str(r['wait']))[:120]
            n = _native(client, ['-iwad', nfile, '-connect', addr], work, logname, start, drive=drive)
            procs.append(n)
            if not A.evaluate("async () => __until(() => __shell.choco.session?.wait?.numPlayers === 2, 25000)"):
                return False, 'native did not join: ' + _tail(work, logname)
            A.evaluate("() => __run('choco-start')")
        else:
            nargs = ['-iwad', nfile, *warp, '-nodes', '2']
            nargs += ['-connect', addr] if setup == 'native-ctrl' else ['-server', '-privateserver', '-port', '2396']
            n = _native(client, nargs, work, logname, start, drive=drive)
            procs.append(n)
            time.sleep(2.5)
            A.evaluate(LIST)
            scr = A.evaluate(ADD_AND_PICK, [addr])
            if scr == 'choco-msg':
                A.evaluate('() => __shell.menu.pop()'); time.sleep(2); scr = A.evaluate(ADD_AND_PICK, [addr])
            if scr != 'choco-join':
                return False, f'join screen not shown ({scr}): ' + _tail(work, logname)
            A.evaluate(f"() => __item('choco-iwad').set('{sdvalue}')")
            r = A.evaluate(JOIN_DEFAULT)
            if r['screen'] != 'choco-lobby' or not r['wadOk']:
                return False, 'join refused: ' + (r['msg'] or r['note'] or 'WADs differ')[:160]
        if not A.evaluate("async () => __until(() => __shell.choco.session?.started && __shell.engine?.netStatus()?.[4] > 5, 30000)"):
            return False, 'game did not start: ' + _tail(work, logname)
        t0 = A.evaluate("() => __shell.engine.netStatus()[4]")
        res = A.evaluate(FIGHT, secs)
        log = _log(work, logname).lower()
        moved = A.evaluate("() => { const s = Array.from(__shell.engine?.netStatus() || []); return s.length ? s : null; }")
        if not res['running']:
            return False, 'ShareDoom stopped: ' + A.evaluate("() => (window.__eng?.log || []).slice(-2).join(' ')")[:160]
        if 'consisten' in log:
            return False, 'native: consistency failure'
        if n.poll() is not None:
            return False, 'native exited: ' + _tail(work, logname)
        pace = (res['gametic'] - t0) / (35 * secs)
        if pace < 0.85:
            return False, f'lockstep stalled (pace {pace:.2f}; native hung?)'
        return True, f'{res["gametic"] - t0} tics, turned {res["turned"]}, frags {res["frags"][:2]}'
    finally:
        try:
            if A.evaluate('() => !!__shell.choco.session'):
                A.evaluate(QUIT if A.evaluate('() => !!__shell.choco.session?.started') else LEAVE)
        except Exception:
            pass
        for p in procs:
            _kill(p)
        time.sleep(1)


def matrix(A, crispy, choco_dir, wads, iwads_dir, check, work, start, LEAVE, QUIT, LIST, secs=30, only=None, setups=None):
    """Run every cell; print the table; one check per cell."""
    clients = [driven_client(os.path.join(choco_dir, e)) for e in ('chocolate-doom.exe', 'crispy-doom.exe')]
    if not all(clients):
        check('matrix: driven native clients built (MSVC x86 needed)', False, clients)
        return
    for c in clients:  # each eats its own config files: keep them apart
        pass
    iwads = [(i, os.path.join(wads, f), w, s, 'b:' + i) for i, f, w, s in BUNDLED]
    if iwads_dir:
        for i, f, w, s in COMMERCIAL:
            path = os.path.join(iwads_dir, f)
            if not os.path.exists(path):
                continue
            up = A.evaluate(UPLOAD, [f'http://127.0.0.1:{IWAD_PORT}/{f}', f.lower()])
            if up.get('sha1'):
                iwads.append((i, path, w, s, 'l:' + up['sha1']))
            else:
                check(f'{i}: uploaded to the library', False, up)
    rows = []
    for iw in iwads:
        if only and iw[0] not in only:
            continue
        for c in clients:
            for setup in setups or ('sd-ctrl', 'native-ctrl', 'native-host'):
                ok, why = run_cell(A, iw, c, setup, crispy, work, start, LEAVE, QUIT, secs, LIST)
                name = os.path.splitext(os.path.basename(c))[0]
                rows.append((iw[0], name, setup, ok, why))
                check(f'matrix {iw[0]} / {name} / {setup}', ok, why)
    print('\n  IWAD        client          setup          result')
    for wid, name, setup, ok, why in rows:
        print(f'  {wid:<11} {name:<15} {setup:<14} {"PASS" if ok else "FAIL"}  {why}')
    print()


IWAD_PORT = 8813


def sd_join_switch(A, B, crispy, check, work, start, LEAVE, QUIT):
    """A ShareDoom joiner that picked Freedoom 2 for a FreeDM game switches by the WAD checksum."""
    srv = start([crispy, '-privateserver', '-servername', 'Switch', '-port', str(SPORT)], os.path.dirname(crispy),
                os.path.join(work, 'choco-switch-server.log'))
    time.sleep(0.8)
    try:
        scr = A.evaluate(ADD_AND_PICK, [f'127.0.0.1:{SPORT}'])
        if scr != 'choco-setup':
            if scr == 'choco-msg':
                A.evaluate('() => __shell.menu.pop()')
            time.sleep(2)
            scr = A.evaluate(ADD_AND_PICK, [f'127.0.0.1:{SPORT}'])
        if scr != 'choco-setup':
            check('joiner switch: setup screen for the empty server', False,
                  (scr, A.evaluate("() => [__shell.menu.screen.title, __shell.menu.items.map((i) => i.text || i.label).join(' | ')]")))
            return
        r = A.evaluate(SETUP_CELL, ['b:freedm', 1, 1, 'dm'])
        B.evaluate(ADD_AND_PICK, [f'127.0.0.1:{SPORT}'])
        B.evaluate("() => __item('choco-iwad').set('b:freedoom2')")
        j = B.evaluate(JOIN_DEFAULT)
        two = A.evaluate("async () => __until(() => __shell.choco.session?.wait?.numPlayers === 2, 15000)")
        check('joiner with Freedoom 2 picked switches to FreeDM by the controller\'s WAD checksum',
              r['ok'] and j['wadOk'] and 'FreeDM' in j['note'] and two, (r.get('msg'), j))
        A.evaluate("() => __run('choco-start')")
        st = [pg.evaluate("async () => __until(() => __shell.choco.session?.started, 20000)") for pg in (A, B)]
        res = A.evaluate(FIGHT, 10)
        check('...and both play', all(st) and res['running'] and B.evaluate('() => !!__shell.engine?.running'), (st, res))
    finally:
        for pg in (A, B):
            try:
                if pg.evaluate('() => !!__shell.choco.session'):
                    pg.evaluate(QUIT if pg.evaluate('() => !!__shell.choco.session?.started') else LEAVE)
            except Exception:
                pass
        _kill(srv)
        time.sleep(1)
