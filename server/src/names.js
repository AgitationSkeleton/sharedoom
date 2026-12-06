// Name rules for names shown on the server's public lists. The rule set comes from the
// NAME_RULES secret (JSON: { strong: [], weak: [], allow: [] }); without it every name passes.

const SUB = { 0: 'o', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', 9: 'g', '@': 'a', $: 's', '!': 'i', '|': 'l', '+': 't', '€': 'e' };

// (letters of other scripts that look like Latin ones read as those)
const LOOK = {
  '\u0430': 'a', '\u0432': 'b', '\u0435': 'e', '\u0451': 'e', '\u0437': '3', '\u043a': 'k', '\u043c': 'm', '\u043d': 'h',
  '\u043e': 'o', '\u043f': 'n', '\u0440': 'p', '\u0441': 'c', '\u0442': 't', '\u0443': 'y', '\u0445': 'x', '\u044c': 'b',
  '\u0456': 'i', '\u0457': 'i', '\u0458': 'j', '\u0455': 's', '\u0501': 'd', '\u04cf': 'l', '\u051b': 'q', '\u051d': 'w',
  '\u03b1': 'a', '\u03b2': 'b', '\u03b3': 'y', '\u03b5': 'e', '\u03b7': 'n', '\u03b9': 'i', '\u03ba': 'k', '\u03bc': 'u',
  '\u03bd': 'v', '\u03bf': 'o', '\u03c1': 'p', '\u03c4': 't', '\u03c5': 'u', '\u03c7': 'x', '\u03f2': 'c', '\u0131': 'i',
  '\u0251': 'a', '\u0261': 'g', '\u0280': 'r', '\u026a': 'i', '\u1d04': 'c', '\u1d0b': 'k', '\u1d1c': 'u',
};
const strip = (s) => [...String(s || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()].map((c) => LOOK[c] ?? c).join('');
const collapse = (s) => s.replace(/(.)\1+/g, '$1');

function readings(name) {
  const base = strip(name);
  return ['i', 'l'].map((one) => [...base].map((c) => (c === '1' ? one : SUB[c] ?? c)).join(''));
}

function words(text) {
  const parts = text.split(/[^a-z]+/).filter(Boolean);
  const out = [];
  let run = '';
  for (const p of parts) {
    if (p.length === 1) { run += p; continue; }
    if (run) { out.push(run); run = ''; }
    out.push(p);
  }
  if (run) out.push(run);
  return out;
}

const cut = (text, list) => { let t = text; for (const w of list) t = t.split(w).join('.'); return t; };

let cache = { src: null, rules: null };
function rulesOf(env) {
  const src = env && env.NAME_RULES;
  if (!src) return null;
  if (cache.src !== src) {
    let r = null;
    try {
      const j = JSON.parse(src);
      const list = (a) => (Array.isArray(a) ? a.map((w) => strip(w).replace(/[^a-z]/g, '')).filter(Boolean) : []);
      const allow = list(j.allow).sort((a, b) => b.length - a.length);
      const strong = list(j.strong);
      r = { allow, allowC: allow.map(collapse), strong, strongC: strong.map(collapse).filter((w) => w.length >= 4), weak: new Set(list(j.weak)) };
    } catch (e) { r = null; }
    cache = { src, rules: r };
  }
  return cache.rules;
}

/** May this name be shown? */
export function nameOk(env, name) {
  const r = rulesOf(env);
  if (!r) return true;
  const weakHit = (w) => r.weak.has(w) || r.weak.has(w.replace(/(.)\1{2,}/g, '$1$1')) || r.weak.has(collapse(w));
  for (const t of readings(name)) {
    const squashed = t.replace(/[^a-z]/g, '');
    const plain = cut(squashed, r.allow);
    const coll = cut(collapse(squashed), r.allowC);
    if (r.strong.some((w) => plain.includes(w)) || r.strongC.some((w) => coll.includes(w))) return false;
    const ws = words(t).map((w) => cut(w, r.allow)).flatMap((w) => w.split('.').filter(Boolean));
    if ([...ws, squashed].some(weakHit)) return false;
  }
  return true;
}
