// Small HTTP helpers: CORS for the game's pages, replies, names.

// Is this page allowed? ALLOWED_ORIGINS is a comma-separated list; an entry ending ":*" allows
// any port of that host (for testing on localhost).
export function allowedOrigin(env, origin) {
  if (!origin) return null;
  for (const entry of String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    if (entry === '*' || entry === origin) return origin;
    // (only a port number may follow: never "http://localhost:1@evil.example" or the like)
    if (entry.endsWith(':*') && (origin === entry.slice(0, -2) || (origin.startsWith(entry.slice(0, -1)) && /^\d{1,5}$/.test(origin.slice(entry.length - 1))))) return origin;
  }
  return null;
}

export function cors(env, request, headers = {}) {
  const origin = allowedOrigin(env, request.headers.get('Origin'));
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
  }
  return headers;
}

export function preflight(env, request) {
  const headers = cors(env, request, {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  });
  return new Response(null, { status: 204, headers });
}

export function json(env, request, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: cors(env, request, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }),
  });
}

export function text(env, request, body, status = 200) {
  return new Response(body, { status, headers: cors(env, request, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }) });
}

export async function sha256Hex(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// The caller's address: Cloudflare's own CF-Connecting-IP, never X-Forwarded-For (anyone can
// write that).
export function clientIp(request) {
  return request.headers.get('CF-Connecting-IP') || '0.0.0.0';
}

// An address as rate limits and bans count it: an IPv4 address, or an IPv6 address's /64 (one
// home or server gets a whole /64, so counting single IPv6 addresses would count nothing).
export function ipKey(ip) {
  const s = String(ip || '').trim().toLowerCase();
  if (!s.includes(':')) return s || '0.0.0.0';
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) return v4[1];
  const [head, tail = ''] = s.split('::');
  const a = head ? head.split(':') : [];
  const b = tail ? tail.split(':') : [];
  const groups = s.includes('::') ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a;
  return groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':') + '::/64';
}

// Invisible characters that change how text around them shows: bidi overrides and isolates
// (U+202E shows "kcuf" as its reverse), zero-width joiners and spaces, the BOM, soft hyphens,
// line and paragraph separators (Unicode's Cf and Zl/Zp).
export const INVISIBLE_RE = /[\p{Cf}\u2028\u2029]/gu;
// (at most two combining marks on a letter: no "Zalgo" text towering over the lines around it)
const MARKS_RE = /(\p{M}{2})\p{M}+/gu;
export const visible = (s) => String(s).replace(INVISIBLE_RE, '').replace(MARKS_RE, '$1');

// A name as the game may show it: printable, trimmed, one space at a time, at most `max`
// characters; null if nothing is left.
export function cleanName(v, max = 15) {
  let s = visible(String(v || '').normalize('NFC')).replace(/[\u0000-\u001f\u007f-\u009f<>&"\\]/g, '').replace(/\s+/g, ' ').trim();
  if (s.length > max) s = s.slice(0, max).trim();
  return s || null;
}
