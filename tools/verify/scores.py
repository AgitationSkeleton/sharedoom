"""High Scores test against a local master server (headless; menus and keys are driven inside
the page, never on real hardware; wrangler dev with a mock webhook, never the real one).

    "C:/Program Files/Python313/python.exe" tools/verify/scores.py

Ports: static 8897 (SHAREDOOM_TEST_PORT), wrangler 8898, mock webhook 8899 (SCORES_SERVER_PORT,
SCORES_HOOK_PORT). Wrangler: server/node_modules, else WRANGLER_JS.

Checks: High Scores sits right above Options; a finished level is recorded and listed (Levels,
Weekly and All Time, each player's best); an Ultra Nightmare finish goes to its own table; a
skirmish map goes to Deathmatch (wins, losses, K:D); nothing from a game with a cheat, a
Randomizer run or a name outside the name rules; the webhook gets each accepted score; the
screen has the Find Game look with Back in its box.
"""
import functools, http.server, json, os, shutil, subprocess, sys, tempfile, threading, time, urllib.request
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from smoke import Quiet, ROOT  # noqa: E402
from browser import launch, new_page  # noqa: E402

PORT = int(os.environ.get('SHAREDOOM_TEST_PORT', '8897'))
SPORT = int(os.environ.get('SCORES_SERVER_PORT', '8898'))
HPORT = int(os.environ.get('SCORES_HOOK_PORT', '8899'))
SERVER = f'http://127.0.0.1:{SPORT}'
HOOKED = []
RULES = json.dumps({'strong': ['zorp'], 'weak': ['gnu'], 'allow': ['zorpington']})


class Hook(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get('Content-Length') or 0))
        try:
            HOOKED.append(json.loads(body).get('content', ''))
        except Exception:
            pass
        self.send_response(204)
        self.end_headers()

    def log_message(self, *a):
        pass


def start_wrangler(state):
    js = os.path.join(ROOT, 'server', 'node_modules', 'wrangler', 'bin', 'wrangler.js')
    if not os.path.exists(js):
        js = os.environ.get('WRANGLER_JS')
        if not js:
            sys.exit('wrangler not found: npm install in server/, or set WRANGLER_JS')
    admin = os.urandom(16).hex()
    proc = subprocess.Popen([shutil.which('node'), js, 'dev', '--port', str(SPORT), '--ip', '127.0.0.1', '--show-interactive-dev-session=false',
                             '--var', f'DISCORD_WEBHOOK:http://127.0.0.1:{HPORT}/hook', '--var', f'NAME_RULES:{RULES}',
                             '--var', f'SCORES_ADMIN:{admin}', '--persist-to', state],
                            cwd=os.path.join(ROOT, 'server'), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(120):
        time.sleep(0.5)
        try:
            if urllib.request.urlopen(SERVER + '/health', timeout=2).status == 200:
                return proc
        except Exception:
            pass
    stop(proc)
    sys.exit('wrangler dev did not start')


def stop(proc):
    if proc and proc.poll() is None:
        if os.name == 'nt':
            subprocess.run(['taskkill', '/PID', str(proc.pid), '/T', '/F'], capture_output=True)
        else:
            proc.kill()


HELPERS = r"""
window.__t = {
  w: (ms) => new Promise(r => setTimeout(r, ms)),
  kd: (c) => window.dispatchEvent(new KeyboardEvent('keydown', { code: c, bubbles: true })),
  ku: (c) => window.dispatchEvent(new KeyboardEvent('keyup', { code: c, bubbles: true })),
  async tap(c) { __t.kd(c); await __t.w(40); __t.ku(c); await __t.w(80); },
  labels: () => __shell.menu.items.map(it => it.label || it.text || it.type),
  async until(f, ms = 10000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (f()) return true; await __t.w(50); } return false; },
  async inLevel() { await __t.until(() => __shell.engine?.running && __shell.engine.status()[0] === 0 && __shell.engine.status()[4], 20000); await __t.w(500); },
  async name(n) { const s = await import('/src/shell/settings.js'); s.update({ name: n }); },
  async game(iwadId, ep, map, skill, opts = {}) {
    const c = await import('/src/shell/catalog.js');
    const w = c.IWADS.find(x => x.id === iwadId);
    __shell.menu.reset(__shell.menu.stack[0]);
    await __shell.startGame(w, { ...w.episodes[ep], map }, skill, opts);
    await __t.inLevel();
  },
  // play a little, leave the level, wait for the record to go out
  async finish(ms = 2500) {
    const n = __shell.records.log.replies.length, p = __shell.records.log.posted.length;
    await __t.until(() => __shell.records.log.tokens > 0 || !__shell.records.log, 3000);
    await __t.w(ms);
    __shell.engine.mod._sharedoom_test_exit();
    await __t.until(() => __shell.records.log.replies.length > n, 5000);
    await __t.w(600);
    return { posted: __shell.records.log.posted.length - p, reply: __shell.records.log.replies[n] || null };
  },
  async toMain() { if (__shell.state !== 'title') { __shell.quitToTitle(); await __t.until(() => __shell.state === 'title'); await __t.w(1200); } __shell.menu.reset(__shell.menu.stack[0]); },
  item: (label) => __shell.menu.items.find(it => it.label === label),
  cards: () => [...document.querySelectorAll('#menu .scorerow')].map(c => c.textContent || c.querySelector('.rl1')?.dataset?.text || ''),
  async scoresScreen() {
    await __t.toMain();
    const i = __shell.menu.items.findIndex(it => it.label === 'High Scores');
    __shell.menu.sel = i; await __t.tap('Enter');
    await __t.until(() => __shell.menu.screen?.state?.rows !== null, 8000);
    await __t.w(300);
  },
  async show(table, period, game = '') {
    const s = __shell.menu.screen;
    __t.item('Game').set(game); __t.item('Table').set(table); __t.item('Period').set(period);
    await __t.until(() => s.state.rows !== null, 8000);
    await __t.w(300);
    return { rows: s.state.rows.map(r => ({ ...r })), cards: document.querySelectorAll('#menu .scorerow').length };
  },
};
"""

FLOW = r"""
async () => {
  const t = __t, r = {};
  r.main = t.labels();
  await t.name('Vio');
  // a finished level
  await t.game('doom1', 0, 1, 2);
  r.level = await t.finish();
  // a second, faster finish of the same map: the list keeps the best
  await t.game('doom1', 0, 1, 2);
  r.level2 = await t.finish(1500);
  // Ultra Nightmare
  const c = await import('/src/shell/catalog.js');
  await t.game('freedoom2', 0, 1, c.UN_SKILL);
  r.un = await t.finish();
  // a cheat: nothing recorded
  await t.game('doom1', 0, 2, 2);
  for (const ch of 'iddqd') { __shell.engine.key(true, ch.charCodeAt(0), ch.charCodeAt(0)); await t.w(60); __shell.engine.key(false, ch.charCodeAt(0), ch.charCodeAt(0)); await t.w(60); }
  await t.w(300);
  r.cheated = __shell.engine.recordStatus()[0];
  r.cheat = await t.finish();
  // no cheats on Nightmare or Ultra Nightmare: god mode, weapons, the full map, a level warp
  const typed = async (s) => { for (const ch of s) { __shell.engine.key(true, ch.charCodeAt(0), ch.charCodeAt(0)); await t.w(60); __shell.engine.key(false, ch.charCodeAt(0), ch.charCodeAt(0)); await t.w(60); } };
  r.nm = {};
  for (const [label, skill] of [['nightmare', 4], ['un', c.UN_SKILL]]) {
    await t.game('doom1', 0, 1, skill);
    const map0 = __shell.engine.scoreboard().map;
    await typed('iddqd'); await typed('idkfa'); await typed('iddt'); await typed('idclev13');
    await t.w(1500);
    r.nm[label] = { cheated: __shell.engine.recordStatus()[0], map: [map0, __shell.engine.scoreboard().map] };
  }
  // a Randomizer run: nothing recorded
  await t.game('doom1', 0, 3, 2, { rando: { seed: 7 } });
  r.rando = await t.finish();
  // a name outside the name rules: refused
  await t.name('ZORP');
  await t.game('doom1', 0, 4, 2);
  r.badName = await t.finish();
  await t.name('Vio');
  // a skirmish map: a deathmatch result
  const fdm = c.IWADS.find(w => w.id === 'freedm');
  __shell.menu.reset(__shell.menu.stack[0]);
  await __shell.startGame(fdm, fdm.episodes[0], 0);
  await t.inLevel();
  r.dm = await t.finish(4000);
  // the screen
  await t.scoresScreen();
  r.title = __shell.menu.screen.title;
  r.layout = __shell.menu.root.querySelector('.panels')?.className;
  r.labels = t.labels();
  r.weekLevels = await t.show('level', 'week');
  r.allLevels = await t.show('level', 'all');
  r.doom1Only = await t.show('level', 'all', 'freedoom1');
  r.un = { ...r.un, list: await t.show('un', 'week') };
  r.dmList = await t.show('dm', 'all');
  return r;
}
"""


def main():
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    hook = http.server.ThreadingHTTPServer(('127.0.0.1', HPORT), Hook)
    threading.Thread(target=hook.serve_forever, daemon=True).start()
    state = tempfile.mkdtemp(prefix='sd-scores-')
    proc = start_wrangler(state)
    fails = []

    def check(name, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
        if not ok:
            fails.append(name)

    try:
        with sync_playwright() as p:
            b = launch(p)
            page = new_page(b, viewport={'width': 1200, 'height': 800})
            page.add_init_script(HELPERS)
            errors = []
            page.on('pageerror', lambda e: errors.append(e.stack or str(e)))
            page.goto(f'http://127.0.0.1:{PORT}/index.html?test&server={SERVER}')
            page.wait_for_function('window.__shell !== undefined', timeout=30000)
            time.sleep(2)
            r = page.evaluate(FLOW)
            m = r['main']
            check('High Scores sits right above Options', 'High Scores' in m and m.index('High Scores') + 1 == m.index('Options'), m)
            lv = r['level']
            check('a finished level is recorded', lv['posted'] == 1 and (lv['reply'] or {}).get('ok'), lv)
            check('the Ultra Nightmare finish is recorded', (r['un'].get('reply') or {}).get('ok'), r['un'].get('reply'))
            check('a game with a cheat records nothing', r['cheated'] == 1 and r['cheat']['posted'] == 0, (r['cheated'], r['cheat']))
            check('no cheats on Nightmare or Ultra Nightmare (IDDQD, IDKFA, IDDT, IDCLEV)',
                  all(v['cheated'] == 0 and v['map'][0] == v['map'][1] for v in r['nm'].values()), r['nm'])
            check('a Randomizer run records nothing', r['rando']['posted'] == 0, r['rando'])
            check('a name outside the name rules is refused', (r['badName']['reply'] or {}).get('error') == 'name', r['badName'])
            check('a skirmish map is recorded as a deathmatch result', (r['dm']['reply'] or {}).get('ok') and r['dm']['posted'] == 1, r['dm'])
            check('the screen has the Find Game look', r['title'] == 'High Scores' and 'layout-find' in (r['layout'] or ''), r['layout'])
            check('Table, Period, Game and Search, with Back in the box', all(x in r['labels'] for x in ('Table', 'Period', 'Game', 'Search', 'Back')), r['labels'])
            wk = r['weekLevels']['rows']
            check('Levels, Weekly: each player\'s best per map', len(wk) == 1 and wk[0]['name'] == 'Vio' and wk[0]['map'] == 'E1M1'
                  and wk[0]['time'] <= 35 * 3 and wk[0]['kills'] <= 100 and wk[0]['skill'] == 2 and r['weekLevels']['cards'] == 1, wk)
            check('Levels, All Time', len(r['allLevels']['rows']) == 1)
            check('one game only', len(r['doom1Only']['rows']) == 0)
            ul = r['un']['list']['rows']
            check('Ultra Nightmare has its own table', len(ul) == 1 and ul[0]['iwad'] == 'freedoom2' and ul[0]['map'] == 'MAP01', ul)
            dl = r['dmList']['rows']
            check('Deathmatch: wins, losses, K:D', len(dl) == 1 and dl[0]['name'] == 'Vio' and dl[0]['wins'] + dl[0]['losses'] == 1 and 'kd' in dl[0]
                  and r['dmList']['cards'] == 1, dl)
            time.sleep(1)
            check('the webhook gets each accepted score', any(h.startswith('Level finished: Vio, Doom Shareware E1M1') for h in HOOKED)
                  and any(h.startswith('Ultra Nightmare finish: Vio') for h in HOOKED) and any(h.startswith('Deathmatch: Vio') for h in HOOKED)
                  and not any('ZORP' in h for h in HOOKED), HOOKED)
            check('no page errors', not errors, errors[0][:300] if errors else '')
            b.close()
    finally:
        stop(proc)
        srv.shutdown()
        hook.shutdown()
        shutil.rmtree(state, ignore_errors=True)
    print('scores:', 'ALL PASS' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
