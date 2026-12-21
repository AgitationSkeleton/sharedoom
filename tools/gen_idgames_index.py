"""The idgames metadata index the server's WAD browser searches: server/data/idgames-meta.bin (gzipped JSON).

    "C:/Program Files/Python313/python.exe" tools/gen_idgames_index.py [--mirror URL] [--workers N] [--limit N]

Doomworld's idgames API (which has ratings) sits behind a bot check that refuses servers and
cross-origin pages, so the browser works from the archive's own files instead: a mirror's
ls-laR.gz lists every file (folder, size, date), and each upload's .txt gives title, author,
description and the advanced-engine line. This tool reads the vanilla level folders
(levels/doom, levels/doom2 and their deathmatch folders, and themes; the Ports folders and a few
themes folders are left out, THEMES_OUT) and
writes one compact row per file. Ratings and vote counts are not in the archive files, so the
index has none. Files uploaded after the index was made still show up (the server merges the
live ls-laR), with their file name as the title until the index is made again.

Text files already fetched are kept in work/idgames-txt/ so a re-run only fetches new ones.
"""
import argparse, concurrent.futures, gzip, json, os, re, sys, time, urllib.request, datetime

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
OUT = os.path.join(ROOT, 'server', 'data', 'idgames-meta.bin')     # gzip of the JSON (a Data module for the Worker)
CACHE = os.path.join(ROOT, 'work', 'idgames-txt')
UA = 'ShareDoom index builder (one-time metadata index of idgames level text files)'
MONTHS = {m: i + 1 for i, m in enumerate('Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split())}
VANILLA = re.compile(r'^(levels/(doom|doom2)|themes)(/|$)')
# (themes: Doom's theme sets, as the WADs browser lists them; not the adult and prank folders, Hacx
# (its own IWAD) or TeamTNT's Boom releases (server/src/wads.js THEMES_OUT, the same list)
THEMES_OUT = re.compile(r'^themes/(x-rated|terrywads|hacx|TeamTNT/boom)(/|$)', re.I)


def get(url, tries=3):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': UA}), timeout=30) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            time.sleep(2 * (i + 1))
        except Exception:
            time.sleep(2 * (i + 1))
    return None


def listing(mirror):
    text = gzip.decompress(get(mirror + 'ls-laR.gz')).decode('latin1')
    now = datetime.date.today()
    files, txts, cur = {}, set(), ''
    for line in text.splitlines():
        if line.endswith(':'):
            cur = line[:-1].lstrip('./')
            continue
        if not VANILLA.match(cur) or THEMES_OUT.match(cur) or '/Ports' in cur or not line.startswith('-'):
            continue
        m = re.match(r'^\S+\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\w{3})\s+(\d+)\s+([\d:]+)\s+(.+)$', line.strip())
        if not m:
            continue
        size, mon, day, yt, name = m.groups()
        if '.' not in name:
            continue
        base, ext = name.rsplit('.', 1)
        if ext.lower() == 'txt':
            txts.add(cur + '/' + base)
        elif ext.lower() == 'zip':
            year = int(yt) if ':' not in yt else (now.year if (MONTHS[mon], int(day)) <= (now.month, now.day) else now.year - 1)
            files[cur + '/' + base] = (int(size), f'{year:04d}-{MONTHS[mon]:02d}-{int(day):02d}')
    return files, txts


KEY = re.compile(r'^\s*([A-Za-z][A-Za-z0-9 .()/#&-]{1,40}?)\s*:\s?(.*)$')


def parse(txt):
    fields, last = {}, None
    for raw in txt.replace('\r', '').split('\n'):
        if re.match(r'^\s*[=*-]{5,}', raw):
            last = None
            continue
        m = KEY.match(raw)
        if m and not raw.startswith('    ' * 3):
            last = m.group(1).strip().lower()
            fields.setdefault(last, m.group(2).strip())
        elif last and raw.startswith((' ', '\t')) and raw.strip():
            if last in fields:
                fields[last] = (fields[last] + ' ' + raw.strip()).strip()
        else:
            last = None
    pick = lambda *ks: next((fields[k] for k in ks if fields.get(k)), '')
    title = pick('title', 'name', 'wad name', 'level name')
    author = pick('author', 'authors', 'author(s)', 'created by', 'designer')
    desc = re.sub(r'\s+', ' ', pick('description', 'story', 'info'))
    if not desc:
        # free-form text files: the first lines of prose
        prose = []
        for raw in txt.replace('\r', '').split('\n'):
            t = raw.strip()
            if not t or re.match(r'^[=*~_#-]{3,}', t) or KEY.match(raw) or not re.search(r'[a-z]{3}', t) or not re.match(r'^[A-Za-z0-9"(]', t):
                continue
            prose.append(t)
            if sum(len(x) for x in prose) > 180:
                break
        desc = re.sub(r'\s+', ' ', ' '.join(prose))
    engine = pick('advanced engine needed', 'port', 'source port', 'engine')
    # (the game, for the themes folders, where the folder does not say: Doom II if the text says so)
    said = ' '.join([pick('game'), pick('description'), title, pick('base')]).lower()
    game = 'doom2' if re.search(r'doom\s*(2|ii)\b|doom2|final doom|plutonia|tnt|map\d\d', said) else 'doom'
    clean = lambda s, n: re.sub(r'\s+', ' ', re.sub(r'[\x00-\x1f\x7f-\x9f]', '', s)).strip().lstrip(':;-=* ').strip()[:n]
    return clean(title, 70), clean(author, 60), clean(desc, 180), clean(engine, 40), game


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--mirror', default='https://www.gamers.org/pub/idgames/')
    ap.add_argument('--workers', type=int, default=4)
    ap.add_argument('--limit', type=int, default=0)
    a = ap.parse_args()
    os.makedirs(CACHE, exist_ok=True)
    files, txts = listing(a.mirror)
    paths = sorted(files)
    if a.limit:
        paths = paths[:a.limit]
    print(f'{len(paths)} files, {len(txts)} text files', flush=True)

    def text(path):
        c = os.path.join(CACHE, path.replace('/', '__') + '.txt')
        if os.path.exists(c):
            return open(c, 'rb').read()
        if path not in txts:
            return b''
        b = get(a.mirror + path + '.txt') or b''
        open(c, 'wb').write(b)
        return b

    rows, done = [], 0
    with concurrent.futures.ThreadPoolExecutor(a.workers) as ex:
        for path, b in zip(paths, ex.map(text, paths)):
            size, date = files[path]
            title, author, desc, engine, game = parse(b.decode('latin1')) if b else ('', '', '', '', 'doom')
            if path.startswith('levels/'):
                game = 'doom2' if path.startswith('levels/doom2/') else 'doom'
            rows.append([path, title, author, desc, date, size, engine, game])
            done += 1
            if done % 500 == 0:
                print(done, flush=True)
    doc = {'v': 1, 'generated': datetime.date.today().isoformat(), 'mirror': a.mirror,
           'fields': ['path', 'title', 'author', 'description', 'date', 'size', 'engine', 'game'],
           'note': 'From the idgames archive text files; no ratings or vote counts (not in the archive files).',
           'files': rows}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    raw = json.dumps(doc, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    with open(OUT, 'wb') as f:
        f.write(gzip.compress(raw, 9, mtime=0))
    print(f'{OUT}: {len(rows)} files, {os.path.getsize(OUT)} bytes')


if __name__ == '__main__':
    sys.exit(main())
