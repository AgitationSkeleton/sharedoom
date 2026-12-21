// The WADs tab, like a workshop: cards in a grid of Doom boxes.
//
//   Curated     the catalog (src/wads/catalog.json): DWANGO packs, Green War...
//   idgames     the idgames level folders: search, sort, filter by game and type, more on scroll
//   Subscribed  what the player subscribed to (kept for good; Unsubscribe removes it), and in a
//               lobby, the lobby's own temporary files (subscribe to keep one)
//   My WADs     the player's uploads (Delete), and Upload WAD
//
// Every card has Subscribe / Unsubscribe; Enter, a click or a tap opens its detail page with the
// full text file. Opened from a lobby (mode 'lobby': onPick(entry) adds a PWAD to the game) and
// from Singleplayer as "Add-ons / WADs" (mode 'single': onPick plays it).
//
//   app.menu.push(wadsTab(app.menu, { mode, onPick, tab }))
//
// Also: the Singleplayer rows for library IWADs and PWADs (libraryGames) and the credits page for
// the catalog (wadCredits).

import { library, catalog, idgames, wotd, IWAD_KINDS, basesFor, iwadNeeds, iwadGame, pwadEpisodes, SORT_NAMES, isNerve } from '../wads/library.js';
import { IWADS } from './catalog.js';
import { mlAvailable, isMlEntry } from '../wads/masterlevels.js';
import { clone } from './theme.js';

const H = (label) => ({ type: 'heading', label });
const P = (text, extra = {}) => ({ type: 'para', text, ...extra });
const GAP = { type: 'gap' };
const RULE = { type: 'rule' };
const mb = (n) => (!n ? '' : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const PAGE = 24;
const CARD_W = 150;                       // the narrowest card, in Doom pixels (style.css .wgrid)
const GAME_NAME = { doom: 'Doom', doom2: 'Doom II', chex: 'Chex Quest', plutonia: 'Plutonia', tnt: 'TNT', freedoom1: 'Freedoom 1', freedoom2: 'Freedoom 2', freedm: 'FreeDM' };
// An "advanced engine" line that still means vanilla Doom
const VANILLA_ENGINE = /^(none|no|n\/?a|nope|vanilla|doom2?(\.exe)?|any|-+|nothing|not really|limit[- ]?removing.*)?\.?$/i;

// Repaint the open WADs screens when the library or a download changes (at most once a frame).
let menuRef = null, pending = false;
library.onChange(() => {
  if (!menuRef || pending || !menuRef.screen?._wads) return;
  pending = true;
  requestAnimationFrame(() => { pending = false; if (menuRef.screen?._wads) menuRef.render(); });
});

const message = (title, lines, extra = []) => ({ title, _wads: true, items: [...lines.map((l) => P(l, { center: true })), ...extra] });
const errText = (e) => e?.text || e?.message || String(e);

/** Run a library task, then show its outcome (or error) as a message screen. */
async function task(menu, title, fn, after = null) {
  try {
    const out = await fn();
    if (out !== undefined && after) after(out);
  } catch (e) {
    console.warn(e);
    menu.push(message(title, [errText(e)]));
  }
}

function entryAuthors(e) { return (e.authors || []).join(', '); }

// ---- cards ---------------------------------------------------------------------------------
//
// A card: { key, src: 'catalog'|'idgames'|'stored', title, author, description, year, size,
//           game, rating, votes, engine, catalogId?, path?, sha1?, deathmatch? }

const fromCatalog = (c) => ({
  key: 'c:' + c.id, src: 'catalog', catalogId: c.id, title: c.title, short: c.short, author: entryAuthors(c),
  description: c.notes || c.text || '', year: c.year, size: c.size, game: c.base, rating: null, votes: null,
  engine: '', deathmatch: !!c.deathmatch, maps: c.maps?.length || 0, entry: c,
});
const fromIdgames = (x) => ({
  key: 'i:' + x.path, src: 'idgames', path: x.path, title: x.title, author: x.author, description: x.description,
  year: x.year, date: x.date, size: x.size, game: x.game, rating: x.rating, votes: x.votes, engine: x.engine,
  deathmatch: x.deathmatch, filename: x.filename,
});
const fromStored = (e) => {
  if (e.catalogId && catalog.get(e.catalogId)) return { ...fromCatalog(catalog.get(e.catalogId)), stored: e };
  return {
    key: 's:' + e.sha1, src: e.idgames?.path ? 'idgames' : 'stored', path: e.idgames?.path || null, sha1: e.sha1,
    title: e.title, author: e.author || '', description: e.warnings?.join(' ') || '', year: e.added ? new Date(e.added).getFullYear() + '' : '',
    size: e.size, game: e.kind === 'iwad' ? e.game : e.game || null, rating: null, votes: null, engine: '',
    deathmatch: e.deathmatch, iwad: e.kind === 'iwad', stored: e,
  };
};

/** The stored entry behind a card, if this device has it. */
const storedOf = (c) => (c.stored && library.has(c.stored.sha1) ? library.entry(c.stored.sha1)
  : library.find({ catalogId: c.catalogId, idgames: c.path, sha1: c.sha1 }));

/** Five stars, filled to the rating (0-5), drawn in Doom pixels. */
function stars(rating, S) {
  const c = document.createElement('canvas');
  c.width = 5 * 8; c.height = 7;
  const g = c.getContext('2d');
  const shape = ['...#...', '..###..', '#######', '.#####.', '..###..', '.##.##.', '##...##'];
  for (let k = 0; k < 5; k++) {
    const fill = Math.max(0, Math.min(1, rating - k));
    for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
      if (shape[y][x] !== '#') continue;
      g.fillStyle = x / 7 < fill ? '#f0c040' : '#4a4a4a';
      g.fillRect(k * 8 + x, y, 1, 1);
    }
  }
  c.style.width = c.width * S + 'px';
  c.style.height = c.height * S + 'px';
  c.className = 'stars';
  return c;
}

const narrow = () => innerWidth < 640;

/** The WADs tab. */
export function wadsTab(menu, { mode = 'single', onPick = null, isPicked = null, onUnpick = null, tab = 'curated' } = {}) {
  menuRef = menu;
  const pick = (entry) => onPick?.(entry);
  const pickLabel = mode === 'lobby' ? 'Use in this lobby' : 'Play';
  // in a lobby, a WAD the room already uses offers to take it out again
  const pickRow = (e) => (mode === 'lobby' && isPicked?.(e)
    ? { type: 'action', label: 'Disable in lobby', run: () => { onUnpick?.(e); menu.render(); } }
    : { type: 'action', label: pickLabel, run: () => pick(e) });
  const busy = new Map();                 // card key -> 'subscribing' | 'removing'
  const st = {
    tab, q: '', game: 'all', type: 'all', sort: 'new', results: [], total: 0, loading: false, error: '',
    fields: { rating: false, votes: false }, gen: 0,
  };

  // -- idgames: query the index (loaded once), more on scroll
  let timer = 0;
  const effectiveSort = () => ((st.sort === 'rating' || st.sort === 'votes') && !st.fields[st.sort] ? 'new' : st.sort);
  async function load(more = false) {
    const gen = more ? st.gen : ++st.gen;
    if (st.loading && more) return;
    st.loading = true; st.error = '';
    if (!more) { st.results = []; st.total = 0; }
    menu.render();
    try {
      const idx = await idgames.index();
      st.fields = idx.fields;
      const r = await idgames.query({ q: st.q, game: st.game, type: st.type, sort: effectiveSort(), offset: more ? st.results.length : 0, limit: PAGE });
      if (gen !== st.gen) return;
      st.results = more ? [...st.results, ...r.results] : r.results;
      st.total = r.total;
    } catch (e) { if (gen === st.gen) st.error = errText(e); }
    if (gen === st.gen) { st.loading = false; menu.render(); }
  }
  const reload = (delay = 0) => { clearTimeout(timer); timer = setTimeout(() => load(false), delay); };

  async function subscribe(c) {
    if (busy.has(c.key)) return;
    busy.set(c.key, 'subscribing');
    menu.render();
    try {
      await library.subscribe(c.catalogId ? { catalogId: c.catalogId } : c.path ? { idgames: c.path, title: c.title !== c.filename ? c.title : null, author: c.author || null } : { sha1: c.sha1 });
    } catch (e) {
      menu.push(message("Can't subscribe", [`${c.title}:`, errText(e)]));
    }
    busy.delete(c.key);
    menu.render();
  }
  async function unsubscribe(c, e) {
    // in a lobby, a WAD the room uses comes out of the room first (else the lobby fetches it again)
    if (mode === 'lobby' && isPicked?.(e)) onUnpick?.(e);
    busy.set(c.key, 'removing');
    menu.render();
    try { await library.unsubscribe(e.sha1); } catch (err) { menu.push(message('Unsubscribe', [errText(err)])); }
    busy.delete(c.key);
    menu.render();
  }

  // -- one card
  function cardItem(c, { button = 'subscribe' } = {}) {
    return {
      type: 'custom', cls: 'wad-card', card: c.key,
      run: () => menu.push(detail(c)),
      render: ({ t, S, sel }) => {
        // card text one step smaller than the menu's on big screens, so a card holds more
        const k = S >= 3 ? S - 1 : S;
        const txt = (s, color, scale = k) => clone(t.smallText(String(s).toUpperCase(), { color }), scale);
        const e = storedOf(c);
        const el = document.createElement('div');
        el.className = 'wcard' + (sel ? ' sel' : '') + (e?.subscribed ? ' subscribed' : '');
        el.dataset.key = c.key;
        const row = (cls, ...nodes) => { const d = document.createElement('div'); d.className = cls; d.append(...nodes.filter(Boolean)); return d; };
        const name = c.short && c.title.length > 26 ? c.short : c.title;
        const nameLines = menu.wrap(t, name, Math.floor((CARD_W - 16) * S / k));
        const title = row('wt', txt(nameLines.length > 1 ? nameLines[0].replace(/[\s,;:(/-]+$/, '') + '...' : name, sel ? 'white' : 'gold'));
        const mark = e?.subscribed ? txt('Subscribed', 'green') : e?.temporary ? txt('This lobby', 'blue') : e ? txt('On this device', 'gray') : null;
        // two lines of description, cut to the card
        const width = Math.floor((CARD_W - 16) * S / k);   // the narrowest card, in text pixels
        // the author line: one line, cut at a word with "..." (never mid-word at the card's edge)
        const by = c.author ? 'by ' + c.author : c.src === 'idgames' ? c.filename || '' : '';
        const byLines = menu.wrap(t, by, width);
        const author = row('wa', txt(byLines.length > 1 ? byLines[0].replace(/[\s,;(/-]+$/, '') + '...' : by, 'gray'));
        const lines = menu.wrap(t, c.description || '', width).slice(0, 2);
        if ((menu.wrap(t, c.description || '', width).length > 2) && lines[1]) lines[1] = lines[1].replace(/\s*\S*$/, '') + '...';
        const desc = row('wd', ...lines.map((l) => row('wl', txt(l, 'white'))));
        const meta = row('wm',
          c.rating != null ? stars(c.rating, k) : null,
          c.votes != null ? txt(`(${c.votes})`, 'gray') : null,
          c.year ? txt(c.year, 'white') : null,
          c.size ? txt(mb(c.size), 'white') : null);
        const game = c.game ? txt(c.iwad ? 'IWAD' : GAME_NAME[c.game] || c.game, 'gold') : null;
        const needs = c.engine && !VANILLA_ENGINE.test(c.engine.trim()) ? txt('Needs ' + c.engine.slice(0, 12), 'red') : null;
        const b = busy.get(c.key);
        const btn = document.createElement('button');
        btn.className = 'wsub';
        btn.type = 'button';
        let label, color;
        if (b) { label = b === 'removing' ? 'Removing' : 'Getting'; color = 'gray'; btn.disabled = true; }
        else if (button === 'delete') { label = 'Delete'; color = 'red'; }
        else if (e?.subscribed) { label = 'Unsubscribe'; color = 'red'; }
        else { label = 'Subscribe'; color = 'green'; }
        btn.append(txt(label, color));

        btn.setAttribute('aria-label', label);
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (b) return;
          if (button === 'delete' || e?.subscribed) menu.push(confirmRemove(c, e, button === 'delete'));
          else subscribe(c);
        });
        if (game) game.classList.add('wmark');
        // (the button gets its own row, so "Unsubscribe" never collides with the tags)
        el.append(title, author, desc, meta, row('wf', game, needs || mark), row('wb', btn));
        return el;
      },
    };
  }

  const confirmRemove = (c, e, upload) => ({
    title: upload ? 'Delete?' : 'Unsubscribe?', _wads: true,
    items: [
      P(`${upload ? 'Delete' : 'Unsubscribe from'} ${c.title}? The WAD is removed from this device.`, { center: true }),
      GAP,
      { type: 'action', label: upload ? 'Delete' : 'Unsubscribe', run: () => { menu.pop(); unsubscribe(c, e); } },
      { type: 'action', label: 'Cancel', run: () => menu.pop() },
    ],
  });

  // -- the detail page: everything about one card, and its full text file
  function detail(c) {
    const info = { text: null, loading: false };
    if (c.src === 'idgames' && c.path) {
      info.loading = true;
      idgames.text(c.path).then((x) => { info.text = x; }, (e) => { info.text = errText(e); }).then(() => { info.loading = false; menu.render(); });
    }
    return {
      title: (c.short || c.title).slice(0, 22), page: true, _wads: true,
      items: () => {
        const e = storedOf(c);
        const b = busy.get(c.key);
        const cat = c.catalogId && catalog.get(c.catalogId);
        const upload = e && !e.subscribed && !e.temporary;
        return [
          P(c.title, { center: true, color: 'gold' }),
          c.author ? P(`By ${c.author}.`, { center: true }) : null,
          P([c.year, mb(c.size), c.game && (c.iwad ? `IWAD: ${IWAD_KINDS[c.game]?.title || c.game}` : `For ${IWAD_KINDS[c.game]?.title || c.game}`),
            c.deathmatch ? 'Deathmatch' : null].filter(Boolean).join('  -  '), { center: true }),
          c.rating != null ? P(`Rating ${c.rating.toFixed(1)} / 5 (${c.votes ?? '?'} votes)`, { center: true, color: 'gray' }) : null,
          c.engine && !VANILLA_ENGINE.test(c.engine.trim()) ? P(`Needs ${c.engine}. May not run.`, { center: true, color: 'red' }) : null,
          e?.subscribed ? P('Subscribed', { center: true, color: 'green' }) : null,
          e?.temporary ? P('From this lobby: removed when you leave.', { center: true, color: 'gray' }) : null,
          RULE,
          e && e.kind === 'pwad' && onPick ? pickRow(e) : null,
          b ? { type: 'action', label: b === 'removing' ? 'Removing...' : 'Downloading...', disabled: true }
            : upload ? { type: 'action', label: 'Delete from this device', run: () => menu.push(confirmRemove(c, e, true)) }
              : e?.subscribed ? { type: 'action', label: 'Unsubscribe', run: () => menu.push(confirmRemove(c, e, false)) }
                : { type: 'action', label: 'Subscribe', run: () => subscribe(c) },
          RULE,
          ...(cat ? [P(cat.notes || ''), cat.text ? P(cat.text) : null, P(cat.licence || '', { color: 'gray' }),
            P(cat.idgames ? `idgames: ${cat.idgames.path}` : sourceHost(cat.page), { color: 'gray' })].filter(Boolean) : []),
          ...(c.src === 'idgames' && c.path ? [P(c.description || ''), P(`idgames: ${c.path}`, { color: 'gray' })] : []),
          ...(e?.warnings?.length ? [H('Notes'), ...e.warnings.map((w) => P(w, { color: 'gray' }))] : []),
          ...(info.loading ? [P('Loading the text file...', { center: true, color: 'gray' })] : []),
          ...(info.text ? textItems([{ name: (c.filename || c.title).replace(/\.zip$/i, '') + '.txt', text: info.text }]) : textItems(e?.texts)),
        ].filter(Boolean);
      },
    };
  }

  // -- the screen
  const TABS = [['curated', 'Curated'], ['idgames', 'idgames'], ['subscribed', 'Subscribed'], ['mine', 'My WADs']];
  const tabItem = ([id, label]) => ({
    type: 'custom', cls: 'wad-tab', tab: id,
    run: () => { if (st.tab !== id) { st.tab = id; if (id === 'idgames' && !st.results.length) load(false); menu.render(); } },
    render: ({ t, S, sel }) => {
      const el = document.createElement('div');
      el.className = 'wtab' + (st.tab === id ? ' on' : '') + (sel ? ' sel' : '');
      el.dataset.tab = id;
      el.append(clone(t.smallText(label.toUpperCase(), { color: st.tab === id ? 'gold' : sel ? 'white' : 'gray' }), S));
      return el;
    },
  });
  const sortOptions = () => SORT_NAMES.map(([v, l]) => [v, (v === 'rating' || v === 'votes') && !st.fields[v] ? `${l} (n/a)` : l]);

  const upload = () => task(menu, 'Upload WAD', () => library.pickFile({}), (e) => {
    if (!e) return;
    menu.push(message('Added', [`${e.title} is in your library.`, ...(e.warnings || [])], [
      GAP,
      ...(e.kind === 'pwad' && onPick ? [pickRow(e)] : []),
      { type: 'action', label: 'OK', run: () => menu.pop() },
    ]));
  });

  function cards() {
    if (st.tab === 'curated') return catalog.list().map((c) => cardItem(fromCatalog(c)));
    if (st.tab === 'subscribed') {
      const subs = library.list({ subscribed: true }).filter((e) => e.kind !== 'deh');
      const temps = mode === 'lobby' ? library.list({ temporary: true }).filter((e) => e.temporary) : [];
      return [
        ...subs.map((e) => cardItem(fromStored(e))),
        ...(subs.length ? [] : [P('No subscriptions yet.', { center: true, color: 'gray', wide: true })]),
        ...(temps.length ? [H('From this lobby'), ...temps.map((e) => cardItem(fromStored(e)))] : []),
      ];
    }
    if (st.tab === 'mine') {
      // (a room: the Wad of the Day too, when it has co-op and deathmatch starts)
      const day = mode === 'lobby' ? library.list({ wotd: true }).filter((e) => e.source === 'wotd' && e.multi) : [];
      const mine = [...library.list({ subscribed: false }).filter((e) => e.kind !== 'deh'), ...day];
      return [
        ...mine.map((e) => cardItem(fromStored(e), { button: 'delete' })),
        ...(mine.length ? [] : [P('No uploads yet.', { center: true, color: 'gray' })]),
      ];
    }
    // idgames
    const out = st.results.map((x) => cardItem(fromIdgames(x)));
    if (st.loading && !st.results.length) out.push(P('Loading the idgames list...', { center: true, color: 'gray' }));
    if (st.error) out.push(P(st.error, { center: true, color: 'red' }));
    if (!st.loading && !st.error && !st.results.length) out.push(P('Nothing found.', { center: true, color: 'gray' }));
    if (st.results.length < st.total) {
      out.push({
        type: 'custom', cls: 'wad-more', more: true, run: () => load(true),
        render: ({ t, S, sel }) => {
          const el = document.createElement('div');
          el.className = 'wmore' + (sel ? ' sel' : '');
          el.append(clone(t.smallText(st.loading ? 'LOADING...' : `MORE (${st.total - st.results.length} LEFT)`, { color: sel ? 'white' : 'gold' }), S));
          // infinite scroll: load the next page when this comes into view
          const io = new IntersectionObserver((en) => { if (en.some((x) => x.isIntersecting) && !st.loading) { io.disconnect(); load(true); } });
          requestAnimationFrame(() => (el.isConnected ? io.observe(el) : null));
          return el;
        },
      });
    }
    return out;
  }

  const screen = {
    title: 'WADs', _wads: true, spatial: true,
    layout: () => (narrow() ? 'wads wads1' : 'wads'),
    scale: () => (narrow() ? 2 : Math.max(2, Math.min(4, Math.floor(Math.min(innerWidth / 480, innerHeight / 300))))),
    panels: () => {
      const ps = [{ id: 'tabs', row: true, items: TABS.map(tabItem) }];
      if (st.tab === 'idgames') {
        ps.push({
          id: 'controls', row: true, items: [
            { type: 'text', label: 'Search', max: 30, live: true, placeholder: 'Title, author, file', get: () => st.q, set: (v) => { st.q = v; reload(250); } },
            { type: 'dropdown', label: 'Sort', options: sortOptions(), get: () => st.sort, set: (v) => { st.sort = v; reload(); } },
            { type: 'dropdown', label: 'Game', options: [['all', 'All'], ['doom', 'Doom'], ['doom2', 'Doom II']], get: () => st.game, set: (v) => { st.game = v; reload(); } },
            { type: 'dropdown', label: 'Type', options: [['all', 'All'], ['dm', 'Deathmatch'], ['sp', 'Single player']], get: () => st.type, set: (v) => { st.type = v; reload(); } },
          ],
        });
      }
      if (st.tab === 'mine') ps.push({ id: 'controls', row: true, items: [{ type: 'action', label: 'Upload WAD', run: upload }] });
      const note = st.tab === 'idgames'
        ? `${st.total ? `${st.total} files` : ''}${(st.sort === 'rating' || st.sort === 'votes') && !st.fields[st.sort] ? `${st.total ? '. ' : ''}No ratings; sorted by date.` : ''}`
        : '';
      ps.push({ id: 'cards', cls: 'wgrid', items: [...(note ? [P(note, { center: true, color: 'gray' })] : []), ...cards()] });
      return ps;
    },
  };
  if (st.tab === 'idgames') load(false);
  screen.state = st;
  return screen;
}

function textItems(texts) {
  if (!texts?.length) return [];
  const out = [RULE, H('Text files')];
  for (const t of texts.slice(0, 30)) {
    out.push(H(t.name.split('/').pop()));
    out.push({ type: 'info', lines: t.text.replace(/\r/g, '').replace(/\t/g, '  ').split('\n').slice(0, 400).map((l) => l.slice(0, 60)), color: 'white' });
  }
  return out;
}

// ---- Singleplayer ---------------------------------------------------------------------

/**
 * Library rows for the Singleplayer menu: your IWADs as games, your PWADs as
 * add-ons (pick the IWAD, then the skill), and the WADs tab itself.
 */
const isHelper = (e) => !!e.catalogId && !!catalog.list({ helpers: true }).find((c) => c.id === e.catalogId)?.helper;

export function libraryGames(app, S) {
  // (Doom II: the Master Levels are an episode once all of them are in the library; their own menu)
  const withMl = (g) => (g.game === 'doom2' && mlAvailable()
    ? { ...g, episodes: [g.episodes[0], { id: 'doom2.ml', title: 'Master Levels', ml: 'menu', map: 1 }, ...g.episodes.slice(1)] } : g);
  const openIwad = (g) => { g = withMl(g); return g.episodes.length > 1 ? app.menu.push(S.episodes(g)) : S.play(g, g.episodes[0]); };
  // Chex Quest needs chex.deh: fetch it (once, from the catalog) before the game can start
  const startIwad = (g) => (g.extra ? task(app.menu, g.title, () => g.extra(), () => openIwad(g)) : openIwad(g));
  const bundled = (id) => IWADS.find((w) => w.id === id);

  // The IWADs a PWAD can run on that this device has: bundled ones (not the shareware IWAD) and library ones
  // that have the levels it needs (SIGIL: E4M1, The Ultimate Doom; Freedoom: Phase 1 has them too).
  const fits = (entry, e) => iwadNeeds(entry).every((n) => (e.maps || []).includes(n));
  const basesOf = (entry) => {
    const out = [];
    for (const id of basesFor(entry)) {
      const b = bundled(id);
      if (b && b.id !== 'doom1') out.push(b);
      for (const e of library.list({ kind: 'iwad', game: id })) if (fits(entry, e)) out.push(iwadGame(e, bundled(id)?.episodes));
    }
    return out;
  };
  // the player's IWADs of the right game that lack levels a PWAD needs (registered Doom for SIGIL)
  const unfit = (entry) => basesFor(entry).flatMap((id) => library.list({ kind: 'iwad', game: id })).filter((e) => !fits(entry, e));

  // An add-on on an IWAD: its episode (or a choice of them: DTWID has three; every add-on also has
  // a Deathmatch), then the skill. play: what picking one does (the Randomizer: its campaigns only)
  const playOn = (g, entry, play = S.play, campaignOnly = false) => {
    const eps = pwadEpisodes(entry, g).filter((e) => !campaignOnly || !e.deathmatch);
    if (!eps.length) return null;
    return eps.length > 1 ? app.menu.push(S.episodes({ ...g, episodes: eps }, play)) : play(g, eps[0]);
  };

  S.libraryBase = (entry, play = S.play, campaignOnly = false) => ({
    title: entry.title.slice(0, 24), _wads: true,
    items: () => {
      const bases = basesOf(entry);
      const want = basesFor(entry)[0];
      return [
        H('Play on'),
        ...bases.map((g) => ({ type: 'action', label: g.title, run: () => playOn(g, entry, play, campaignOnly) })),
        ...(bases.length ? [] : [P(`This needs ${IWAD_KINDS[want].title}. Add your own ${IWAD_KINDS[want].file} first.`, { center: true })]),
        ...(unfit(entry).length ? [P(`Your ${IWAD_KINDS[unfit(entry)[0].game].title} has no ${iwadNeeds(entry).join(', ')}: this needs The Ultimate Doom.`, { center: true, color: 'gray' })] : []),
        ...(IWAD_KINDS[want].commercial && !library.list({ kind: 'iwad', game: want }).length ? [
          GAP,
          { type: 'action', label: `Add ${IWAD_KINDS[want].title}`, run: () => task(app.menu, 'Add IWAD', () => library.pickFile({ accept: 'iwad', expect: want }), () => app.menu.render()) },
        ] : []),
      ];
    },
  });

  // A PWAD goes straight to its free IWAD unless the player has a commercial IWAD it runs on
  // too: only then (or when it needs one they lack) the "Play on" screen. A catalog entry made
  // for a commercial IWAD (SIGIL, Plutonia 2...) always shows it, with the button to add that IWAD.
  const madeFor = (e) => { const c = catalog.get(e.catalogId || e.alt); return !!(c?.bases && IWAD_KINDS[c.bases[0]]?.commercial); };
  const openPwad = (e, play = S.play, campaignOnly = false) => {
    const bases = basesOf(e);
    if (bases.length && !bases.some((g) => g.commercial) && !madeFor(e)) return playOn(bases[0], e, play, campaignOnly);
    return app.menu.push(S.libraryBase(e, play, campaignOnly));
  };

  S.wads = (opts = {}) => wadsTab(app.menu, { mode: 'single', onPick: (e) => openPwad(e), ...opts });

  // The Wad of the Day (library.js wotd): fetched again on every pick, replacing the last. Played on
  // the player's Doom II, else Freedoom: Phase 2 (with the Doom 1 look if it is on); its levels, the
  // Randomizer on them, and a Deathmatch only when every level has co-op and deathmatch starts.
  // Never saved (main.js app.current.wotd).
  let wotdTicket = 0;
  const fetchWotd = () => {
    const ticket = ++wotdTicket;
    const wait = { title: 'Wad of the Day', _wads: true, items: [P('Fetching today\'s Wad of the Day...', { center: true })] };
    app.menu.push(wait);
    wotd.fetch().then((e) => {
      if (ticket !== wotdTicket || app.menu.screen !== wait) return;
      app.menu.pop();
      app.menu.push(S.wotd(e));
    }, (err) => {
      if (ticket !== wotdTicket || app.menu.screen !== wait) return;
      app.menu.pop();
      app.menu.push(message('Wad of the Day', [errText(err)]));
    });
  };
  S.wotd = (e) => {
    const bases = basesOf(e);
    const g = bases.find((b) => b.commercial && b.game === 'doom2') || bases.find((b) => b.id === 'freedoom2') || bases[0];
    const eps = g ? pwadEpisodes(e, g).map((ep) => ({ ...ep, wotd: true })) : [];
    const camp = eps.filter((ep) => !ep.deathmatch);
    const dm = e.multi ? eps.filter((ep) => ep.deathmatch) : [];
    return {
      title: 'Wad of the Day', _wads: true,
      items: [
        P(e.title, { center: true }),
        P(`by ${e.author}, on ${g ? g.title : 'Doom II'}`, { center: true, color: 'gray' }),
        GAP,
        ...camp.map((ep) => ({ type: 'action', label: camp.length > 1 ? ep.title : 'Play', run: () => S.play(g, ep) })),
        ...(camp.length ? [{ type: 'action', label: 'Randomizer', run: () => app.menu.push(S.skill(g, camp[0], { rando: true })) }] : []),
        ...dm.map((ep) => ({ type: 'action', label: 'Deathmatch', run: () => S.play(g, ep) })),
        GAP,
        P(e.multi ? 'A new one every day. Rooms can play it too.' : 'A new one every day. Single player only: it has no deathmatch starts.', { center: true, color: 'gray' }),
      ],
    };
  };

  return {
    // open: what picking one does (default: its episodes or skill; the Randomizer passes its own)
    iwads: (open = null, filter = () => true) => library.list({ kind: 'iwad' }).filter(filter).map((e) => {
      const g = () => iwadGame(e, bundled(e.game)?.episodes);
      return { type: 'action', label: g().title,
        run: () => (open ? (g().extra ? task(app.menu, g().title, () => g().extra(), () => open(g())) : open(g())) : startIwad(g())) };
    }),
    // (the Master Levels' own files are played from Doom II's Master Levels episode)
    // (not the catalog's helpers: the Xbox levels' WADs are played in their Xbox slots, src/wad/xbox.js)
    // (nor No Rest for the Living: Doom II's own episode, library.js iwadGame)
    // play: what picking an episode does (the Randomizer's own: campaigns only, made-for-deathmatch WADs left out)
    pwads: (play = null) => library.list({ kind: 'pwad' }).filter((e) => e.maps.length && !(isMlEntry(e) && mlAvailable()) && !isHelper(e) && !isNerve(e)
        && !(play && e.deathmatch)).map((e) => ({
      type: 'action', label: e.author ? `${e.title.slice(0, 22)}  by ${e.author.split(',')[0].slice(0, 16)}` : e.title.slice(0, 30),
      run: () => (play ? openPwad(e, play, true) : openPwad(e)),
    })),
    tab: () => ({ type: 'action', label: 'Add-ons / WADs', run: () => app.menu.push(S.wads()) }),
    wotd: () => ({ type: 'action', label: 'Wad of the Day', run: fetchWotd }),
  };
}

// ---- credits ------------------------------------------------------------------------------

// "allfearthesentinel.com" from a source page's address (the full address is long and adds nothing).
function sourceHost(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return url || ''; }
}

export function wadCredits() {
  return {
    title: 'Add-on WADs', page: true,
    items: () => [
      ...catalog.list({ helpers: true }).flatMap((c) => [
        RULE,
        H(`${c.title} (${c.year})`),
        P(`By ${entryAuthors(c)}`),
        P(`${c.licence} ${sourceHost(c.page)}`, { color: 'gray' }),
      ]),
      RULE,
      H('Wad of the Day'),
      P('A new SLIGE megawad every day by Simon Howard; SLIGE by David M. Chess.'),
      P('Public domain. soulsphere.org', { color: 'gray' }),
      RULE,
      P('Archives: idgames (Doomworld and mirrors), Sentinel\'s Playground, Romero Games (SIGIL).', { color: 'gray' }),
    ],
  };
}
